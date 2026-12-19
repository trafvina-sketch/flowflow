const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const https = require('https');
const { spawn, execFile } = require('child_process');
const pkg = require('./package.json');
const {
  snapshotDir,
  sanitizeFileStem,
  extractProjectIdFromLogs,
  renameGeneratedOutputs,
  normalizeBatchRunOutputs,
} = require('./lib/flow-helpers');

let mainWindow = null;
let activeChild = null;

function getConfigPath() {
  return path.join(app.getPath('userData'), 'config.json');
}

function getDefaultConfig() {
  return {
    outputDir: path.join(os.homedir(), 'Downloads', 'flow-veo-studio'),
    proxy: '',
    browserVisibility: 'auto',
    activeProfile: '',
    activeProjectId: '',
  };
}

function loadConfig() {
  try {
    const p = getConfigPath();
    if (fs.existsSync(p)) {
      return { ...getDefaultConfig(), ...JSON.parse(fs.readFileSync(p, 'utf-8')) };
    }
  } catch (_e) {}
  return getDefaultConfig();
}

function saveConfig(cfg) {
  const merged = { ...loadConfig(), ...cfg };
  fs.mkdirSync(path.dirname(getConfigPath()), { recursive: true });
  fs.writeFileSync(getConfigPath(), JSON.stringify(merged, null, 2), 'utf-8');
  return merged;
}

function resolveGflowBin() {
  const localBin = path.join(os.homedir(), '.local', 'bin', 'gflow.exe');
  if (process.platform === 'win32' && fs.existsSync(localBin)) {
    return localBin;
  }
  return 'gflow';
}

function sendLog(text, level = 'info') {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('gflow-log', {
      ts: new Date().toLocaleTimeString('vi-VN', { hour12: false }),
      level,
      text: String(text),
    });
  }
}

function tryParseJsonFromStdout(stdout) {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch (_e) {}
  // Sometimes structlog writes lines before the final JSON payload
  const lines = trimmed.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const candidate = lines.slice(i).join('\n').trim();
    if (candidate.startsWith('{') || candidate.startsWith('[')) {
      try {
        return JSON.parse(candidate);
      } catch (_e) {}
    }
  }
  return null;
}

function runGflow(args, options = {}) {
  return new Promise((resolve) => {
    const cfg = loadConfig();
    const bin = resolveGflowBin();
    const env = {
      ...process.env,
      PYTHONUTF8: '1',
      PYTHONIOENCODING: 'utf-8',
      FORCE_COLOR: '0',
      NO_COLOR: '1',
      ...(options.extraEnv || {}),
    };
    const proxy = options.proxy !== undefined ? options.proxy : cfg.proxy;
    if (proxy && proxy.trim()) {
      env.GFLOW_CLI_BROWSER_PROXY = proxy.trim();
    }

    if (options.streamLogs !== false) {
      sendLog(`> gflow ${args.join(' ')}`, 'cmd');
    }

    const child = spawn(bin, args, {
      env,
      windowsHide: options.windowsHide !== false,
      shell: false,
    });

    if (options.trackActive) {
      activeChild = child;
    }

    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (chunk) => {
      const str = chunk.toString('utf-8');
      stdout += str;
      if (options.streamLogs !== false) {
        str.split(/\r?\n/).filter(Boolean).forEach((line) => sendLog(line, 'stdout'));
      }
    });

    child.stderr.on('data', (chunk) => {
      const str = chunk.toString('utf-8');
      stderr += str;
      if (options.streamLogs !== false) {
        str.split(/\r?\n/).filter(Boolean).forEach((line) => sendLog(line, 'stderr'));
      }
    });

    child.on('error', (err) => {
      if (activeChild === child) activeChild = null;
      sendLog(`Lỗi khởi chạy gflow: ${err.message}`, 'error');
      resolve({ ok: false, code: -1, stdout, stderr: err.message, json: null });
    });

    child.on('close', (code) => {
      if (activeChild === child) activeChild = null;
      const parsed = tryParseJsonFromStdout(stdout);
      if (options.streamLogs !== false) {
        sendLog(`Hoàn tất (exit code: ${code})`, code === 0 ? 'success' : 'error');
      }
      resolve({
        ok: code === 0,
        code,
        stdout,
        stderr,
        json: parsed,
      });
    });
  });
}

function scanLocalProfiles() {
  const profiles = [];
  const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const candidates = process.env.GFLOW_CLI_HOME
    ? [process.env.GFLOW_CLI_HOME]
    : process.platform === 'win32'
      ? [path.join(localApp, 'ffroliva', 'gflow-cli'), path.join(localApp, 'gflow-cli')]
      : [path.join(os.homedir(), '.local', 'share', 'gflow-cli')];

  const seen = new Set();
  for (const baseDir of candidates) {
    if (!fs.existsSync(baseDir)) continue;
    try {
      const entries = fs.readdirSync(baseDir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isDirectory() && entry.name.startsWith('profile_')) {
          const name = entry.name.replace(/^profile_/, '');
          if (seen.has(name)) continue;
          seen.add(name);
          const accFile = path.join(baseDir, entry.name, '.gflow_account');
          let account = '';
          if (fs.existsSync(accFile)) {
            try {
              account = fs.readFileSync(accFile, 'utf-8').trim();
            } catch (_e) {}
          }
          profiles.push({ name, account, dir: path.join(baseDir, entry.name) });
        }
      }
    } catch (_e) {}
  }
  return profiles;
}

function scanGalleryDir(dirPath) {
  const results = [];
  if (!dirPath || !fs.existsSync(dirPath)) return results;

  const imgExts = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
  const vidExts = new Set(['.mp4', '.webm', '.mov']);

  function walk(dir, depth) {
    if (depth > 3) return;
    let items;
    try {
      items = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_e) {
      return;
    }
    for (const item of items) {
      const full = path.join(dir, item.name);
      if (item.isDirectory()) {
        walk(full, depth + 1);
      } else if (item.isFile()) {
        const ext = path.extname(item.name).toLowerCase();
        if (imgExts.has(ext) || vidExts.has(ext)) {
          try {
            const st = fs.statSync(full);
            results.push({
              name: item.name,
              path: full,
              ext,
              type: vidExts.has(ext) ? 'video' : 'image',
              size: st.size,
              mtimeMs: st.mtimeMs,
            });
          } catch (_e) {}
        }
      }
    }
  }

  walk(dirPath, 0);
  results.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return results.slice(0, 200);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 1024,
    minHeight: 700,
    backgroundColor: '#090b10',
    icon: path.join(__dirname, 'renderer', 'logo.png'),
    title: 'Flow Veo Studio — Đường Thọ',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: false, // Allow local file:// preview of generated images/videos
    },
  });

  mainWindow.setMenuBarVisibility(false);
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

app.whenReady().then(() => {
  const cfg = loadConfig();
  try {
    fs.mkdirSync(cfg.outputDir, { recursive: true });
  } catch (_e) {}
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (activeChild && activeChild.pid) {
    try {
      if (process.platform === 'win32') {
        execFile('taskkill', ['/pid', String(activeChild.pid), '/T', '/F']);
      } else {
        activeChild.kill('SIGTERM');
      }
    } catch (_e) {}
  }
  if (process.platform !== 'darwin') app.quit();
});

// ================= IPC HANDLERS =================

ipcMain.handle('get-config', () => ({ ...loadConfig(), appVersion: pkg.version || app.getVersion() }));
ipcMain.handle('save-config', (_e, cfg) => {
  const updated = saveConfig(cfg);
  try {
    fs.mkdirSync(updated.outputDir, { recursive: true });
  } catch (_err) {}
  return updated;
});

const MIN_GFLOW_VERSION = '0.119.0';

function getInstalledGflowVersion() {
  return new Promise((resolve) => {
    const bin = resolveGflowBin();
    execFile(bin, ['--version'], { windowsHide: true }, (err, stdout, stderr) => {
      if (err) return resolve('');
      const m = `${stdout || ''}\n${stderr || ''}`.match(/(\d+\.\d+\.\d+)/);
      resolve(m ? m[1] : '');
    });
  });
}

function installOrUpgradeEngine() {
  return new Promise((resolve) => {
    const psScript = `
      $ErrorActionPreference = 'Stop'
      $localBin = Join-Path $env:USERPROFILE '.local\\bin'
      if ($env:Path -notlike "*$localBin*") { $env:Path = "$localBin;$env:Path" }
      if (-not (Get-Command uv -ErrorAction SilentlyContinue)) {
        Write-Output '>>> Dang tai va cai dat uv...'
        irm https://astral.sh/uv/install.ps1 | iex
        $env:Path = "$localBin;$env:Path"
      }
      Write-Output '>>> Dang cai dat / nang cap gflow-cli ban moi nhat...'
      uv tool install --upgrade gflow-cli
      Write-Output '>>> Dang dong bo Playwright Chromium...'
      uv tool run --from gflow-cli playwright install chromium
      Write-Output '>>> HOAN TAT CAI DAT / NANG CAP LOI!'
    `;
    sendLog('Bắt đầu cài đặt / nâng cấp uv + gflow-cli + Playwright Chromium...', 'cmd');
    const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psScript], {
      windowsHide: true,
    });
    activeChild = child;
    child.stdout.on('data', (d) => d.toString('utf-8').split(/\r?\n/).filter(Boolean).forEach((l) => sendLog(l, 'stdout')));
    child.stderr.on('data', (d) => d.toString('utf-8').split(/\r?\n/).filter(Boolean).forEach((l) => sendLog(l, 'stderr')));
    child.on('close', (code) => {
      if (activeChild === child) activeChild = null;
      sendLog(`Cài đặt / nâng cấp lõi kết thúc (exit code: ${code})`, code === 0 ? 'success' : 'error');
      resolve({ ok: code === 0, code });
    });
    child.on('error', (err) => {
      if (activeChild === child) activeChild = null;
      sendLog(`Lỗi cài đặt: ${err.message}`, 'error');
      resolve({ ok: false, code: -1 });
    });
  });
}

ipcMain.handle('check-env', async () => {
  const gflowLocal = path.join(os.homedir(), '.local', 'bin', 'gflow.exe');
  let hasGflow = process.platform === 'win32' && fs.existsSync(gflowLocal);
  if (!hasGflow) {
    hasGflow = await new Promise((resolve) => {
      execFile(process.platform === 'win32' ? 'where' : 'which', ['gflow'], (err) => resolve(!err));
    });
  }
  const gflowVersion = hasGflow ? await getInstalledGflowVersion() : '';
  const needsCoreUpgrade = Boolean(hasGflow && gflowVersion && compareSemver(gflowVersion, MIN_GFLOW_VERSION) < 0);
  const chromePaths = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ];
  const hasChrome = process.platform !== 'win32' || chromePaths.some((p) => p && fs.existsSync(p));
  return { hasGflow, gflowVersion, minGflowVersion: MIN_GFLOW_VERSION, needsCoreUpgrade, hasChrome };
});

ipcMain.handle('install-engine', async () => installOrUpgradeEngine());

ipcMain.handle('auth-list', async () => {
  const local = scanLocalProfiles();
  const res = await runGflow(['auth', 'list'], { streamLogs: false });
  return { ok: res.ok, profiles: local, raw: res.stdout || res.stderr };
});

ipcMain.handle('auth-login', async (_e, opts = {}) => {
  const args = ['auth', 'login', '--browser', 'chrome'];
  if (opts.profile && opts.profile.trim()) {
    args.push('--profile', opts.profile.trim());
  }
  return runGflow(args, { proxy: opts.proxy, windowsHide: false, trackActive: true });
});

ipcMain.handle('auth-status', async (_e, profile) => {
  const args = ['auth', 'status'];
  if (profile) args.push('--profile', profile);
  return runGflow(args, { streamLogs: true });
});

ipcMain.handle('auth-use', async (_e, profile) => {
  saveConfig({ activeProfile: profile || '' });
  if (!profile) return { ok: true };
  return runGflow(['auth', 'use', profile], { streamLogs: true });
});

ipcMain.handle('auth-open', async (_e, profile) => {
  const args = ['auth', 'open'];
  if (profile && profile.trim()) args.push('--profile', profile.trim());
  return runGflow(args, { windowsHide: false, streamLogs: true, trackActive: false });
});

ipcMain.handle('auth-logout', async (_e, profile) => {
  const name = String(profile || '').trim();
  if (!name) return { ok: false, code: 2, stderr: 'Thiếu tên profile cần xóa.' };
  const res = await runGflow(['auth', 'logout', '--profile', name, '--yes'], { streamLogs: true });
  if (res.ok) {
    const cfg = loadConfig();
    if (cfg.activeProfile === name) {
      saveConfig({ activeProfile: '', activeProjectId: '' });
    }
  }
  return res;
});

ipcMain.handle('credits-user', async (_e, profile) => {
  const args = ['credits', 'user'];
  if (profile) args.push('--profile', profile);
  return runGflow(args, { streamLogs: true });
});

ipcMain.handle('run-doctor', async () => {
  return runGflow(['doctor'], { streamLogs: true });
});

ipcMain.handle('update-gflow', async () => {
  return installOrUpgradeEngine();
});

function compareSemver(a, b) {
  const pa = String(a || '').replace(/^v/i, '').split('.').map(Number);
  const pb = String(b || '').replace(/^v/i, '').split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}

function fetchJsonHttps(url, redirectCount = 0) {
  return new Promise((resolve, reject) => {
    if (redirectCount > 8) return reject(new Error('Quá nhiều lượt chuyển hướng (redirect)'));
    const req = https.get(
      url,
      { headers: { 'User-Agent': 'Flow-Veo-Studio-Updater', Accept: 'application/vnd.github+json' } },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          const nextUrl = new URL(res.headers.location, url).toString();
          return resolve(fetchJsonHttps(nextUrl, redirectCount + 1));
        }
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode}`));
          try { resolve(JSON.parse(data)); } catch (e) { reject(e); }
        });
      }
    );
    req.setTimeout(20000, () => req.destroy(new Error('Hết thời gian chờ kết nối GitHub')));
    req.on('error', reject);
  });
}

function downloadFileHttpsOnce(url, destPath, expectedSize = 0, onProgress = null, redirectCount = 0) {
  return new Promise((resolve, reject) => {
    if (redirectCount > 8) return reject(new Error('Quá nhiều lượt chuyển hướng (redirect)'));
    const req = https.get(url, { headers: { 'User-Agent': 'Flow-Veo-Studio-Updater' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        const nextUrl = new URL(res.headers.location, url).toString();
        return resolve(downloadFileHttpsOnce(nextUrl, destPath, expectedSize, onProgress, redirectCount + 1));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      const totalBytes = Number(res.headers['content-length']) || expectedSize || 0;
      let downloaded = 0;
      let lastReport = 0;
      const file = fs.createWriteStream(destPath);
      res.on('data', (chunk) => {
        downloaded += chunk.length;
        const now = Date.now();
        if (onProgress && (now - lastReport > 250 || (totalBytes > 0 && downloaded >= totalBytes))) {
          lastReport = now;
          onProgress({ downloaded, total: totalBytes });
        }
      });
      res.pipe(file);
      file.on('finish', () => {
        file.close(() => {
          try {
            const actual = fs.statSync(destPath).size;
            if (actual < 5 * 1024 * 1024) {
              try { fs.unlinkSync(destPath); } catch (_e) {}
              return reject(new Error(`File tải về bị thiếu dung lượng (${actual} bytes).`));
            }
            if (totalBytes > 0 && actual !== totalBytes) {
              try { fs.unlinkSync(destPath); } catch (_e) {}
              return reject(new Error(`Tải chưa trọn vẹn (${actual}/${totalBytes} bytes). Vui lòng thử lại.`));
            }
            resolve({ path: destPath, size: actual });
          } catch (err) {
            reject(err);
          }
        });
      });
      file.on('error', (err) => {
        try { fs.unlinkSync(destPath); } catch (_e) {}
        reject(err);
      });
      res.on('error', (err) => {
        try { file.close(); } catch (_e) {}
        try { fs.unlinkSync(destPath); } catch (_e) {}
        reject(err);
      });
    });
    req.setTimeout(30000, () => req.destroy(new Error('Kết nối tải file bị gián đoạn (timeout)')));
    req.on('error', (err) => {
      try { fs.unlinkSync(destPath); } catch (_e) {}
      reject(err);
    });
  });
}

async function downloadFileHttps(url, destPath, expectedSize = 0, onProgress = null) {
  let lastErr = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      return await downloadFileHttpsOnce(url, destPath, expectedSize, onProgress);
    } catch (err) {
      lastErr = err;
      try { fs.unlinkSync(destPath); } catch (_e) {}
      if (attempt < 2) {
        await new Promise((r) => setTimeout(r, 1200));
      }
    }
  }
  throw lastErr;
}

ipcMain.handle('check-app-update', async () => {
  const repo = (pkg.githubRepo || '').trim();
  const currentVersion = pkg.version || app.getVersion();
  if (!repo) return { ok: false, configured: false, currentVersion };
  try {
    const rel = await fetchJsonHttps(`https://api.github.com/repos/${repo}/releases/latest`);
    const latestVersion = String(rel.tag_name || '').replace(/^v/i, '');
    const exeAsset = (rel.assets || []).find((a) => /\.exe$/i.test(a.name));
    const hasUpdate = latestVersion && compareSemver(latestVersion, currentVersion) > 0;
    return {
      ok: true,
      configured: true,
      currentVersion,
      latestVersion,
      hasUpdate,
      releaseUrl: rel.html_url || `https://github.com/${repo}/releases`,
      downloadUrl: exeAsset ? exeAsset.browser_download_url : '',
      assetName: exeAsset ? exeAsset.name : '',
      assetSize: exeAsset ? Number(exeAsset.size || 0) : 0,
      notes: rel.body || '',
    };
  } catch (err) {
    return { ok: false, configured: true, currentVersion, error: err.message };
  }
});

function buildWindowsUpdaterPs1({ tmpExe, targetExe, fallbackExe, parentPid, expectedSize }) {
  const esc = (s) => String(s).replace(/'/g, "''");
  const logPath = path.join(os.tmpdir(), 'flow_veo_updater.log');
  return [
    "$ErrorActionPreference = 'Continue'",
    `$tmpExe = '${esc(tmpExe)}'`,
    `$targetExe = '${esc(targetExe)}'`,
    `$fallbackExe = '${esc(fallbackExe)}'`,
    `$logPath = '${esc(logPath)}'`,
    `$parentPid = ${Number(parentPid) || 0}`,
    `$expectedSize = ${Number(expectedSize) || 0}`,
    'function Write-Log($m) { try { Add-Content -LiteralPath $logPath -Value "$(Get-Date -Format HH:mm:ss) $m" -Encoding UTF8 } catch {} }',
    'Set-Location $env:TEMP',
    'Write-Log "Start update -> $targetExe (size=$expectedSize, pid=$parentPid)"',
    '',
    '# 1. Chờ tiến trình Electron hiện tại thoát hẳn',
    'for ($w = 0; $w -lt 50; $w++) {',
    '  if ($parentPid -le 0 -or -not (Get-Process -Id $parentPid -ErrorAction SilentlyContinue)) { break }',
    '  Start-Sleep -Milliseconds 300',
    '}',
    '# Chờ thêm tiến trình NSIS Portable wrapper (cùng ExecutablePath) dọn temp & thoát hẳn',
    'for ($n = 0; $n -lt 40; $n++) {',
    '  $outer = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.ExecutablePath -eq $targetExe }',
    '  if (-not $outer) { break }',
    '  Start-Sleep -Milliseconds 500',
    '}',
    'Start-Sleep -Milliseconds 800',
    '',
    '# 2. Thử ghi đè file .exe gốc tối đa 90 lần (~45 giây)',
    '$replaced = $false',
    'for ($i = 0; $i -lt 90; $i++) {',
    '  try {',
    '    [System.IO.File]::Copy($tmpExe, $targetExe, $true)',
    '    $copiedSize = (Get-Item -LiteralPath $targetExe).Length',
    '    if ($expectedSize -le 0 -or $copiedSize -eq $expectedSize) {',
    '      $replaced = $true',
    '      Write-Log "Replaced OK on try #$($i+1) ($copiedSize bytes)"',
    '      break',
    '    }',
    '  } catch {',
    '    if ($i % 10 -eq 0) { Write-Log "Retry #$($i+1): $($_.Exception.Message)" }',
    '    Start-Sleep -Milliseconds 500',
    '  }',
    '}',
    '',
    '# 3. Mở đúng bản MỚI (nếu file gốc vẫn bị khóa/chỉ đọc thì lưu bản mới cạnh đó rồi mở)',
    '$launchExe = $targetExe',
    'if (-not $replaced) {',
    '  Write-Log "Target still locked -> saving fallback: $fallbackExe"',
    '  try {',
    '    [System.IO.File]::Copy($tmpExe, $fallbackExe, $true)',
    '    $launchExe = $fallbackExe',
    '  } catch {',
    '    $launchExe = $tmpExe',
    '  }',
    '}',
    '',
    'Start-Sleep -Milliseconds 500',
    'Write-Log "Launching: $launchExe"',
    'if (Test-Path -LiteralPath $launchExe) {',
    '  Start-Process -FilePath $launchExe -WorkingDirectory (Split-Path -Parent $launchExe)',
    '}',
    'if ($launchExe -ne $tmpExe) {',
    '  Remove-Item -LiteralPath $tmpExe -Force -ErrorAction SilentlyContinue',
    '}',
    'Remove-Item -LiteralPath $MyInvocation.MyCommand.Path -Force -ErrorAction SilentlyContinue',
  ].join('\r\n');
}

ipcMain.handle('download-app-update', async (_e, { downloadUrl, assetName, assetSize, latestVersion, releaseUrl }) => {
  if (!downloadUrl) {
    if (releaseUrl) await shell.openExternal(releaseUrl);
    return { ok: true, openedBrowser: true };
  }
  try {
    const safeName = `Flow-Veo-Studio-v${(latestVersion || 'new').replace(/[^0-9.a-zA-Z_-]/g, '')}-${Date.now()}.exe`;
    const tmpExe = path.join(os.tmpdir(), safeName);
    sendLog(`Đang tải bản cập nhật v${latestVersion || 'mới'} từ GitHub...`, 'cmd');

    const { size: downloadedSize } = await downloadFileHttps(downloadUrl, tmpExe, Number(assetSize) || 0, ({ downloaded, total }) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        const pct = total > 0 ? Math.min(100, Math.round((downloaded / total) * 100)) : 0;
        mainWindow.webContents.send('update-progress', { downloaded, total, pct });
      }
    });
    sendLog(`Đã tải xong (${(downloadedSize / (1024 * 1024)).toFixed(1)} MB): ${tmpExe}`, 'success');

    // If running as packaged portable exe on Windows, use UTF-8 PowerShell retry-wait updater
    const portableExe = process.env.PORTABLE_EXECUTABLE_FILE;
    if (process.platform === 'win32' && portableExe && fs.existsSync(portableExe)) {
      const targetDir = path.dirname(portableExe);
      const fallbackExe = path.join(
        targetDir,
        `Flow-Veo-Studio-DuongTho-v${(latestVersion || 'new').replace(/[^0-9.a-zA-Z_-]/g, '')}.exe`
      );
      const ps1Path = path.join(os.tmpdir(), `update_flow_veo_${Date.now()}.ps1`);
      const ps1Body = buildWindowsUpdaterPs1({
        tmpExe,
        targetExe: portableExe,
        fallbackExe,
        parentPid: process.pid,
        expectedSize: downloadedSize,
      });
      // Write UTF-8 with BOM so PowerShell 5.1 reads Vietnamese paths 100% accurately
      fs.writeFileSync(ps1Path, '\uFEFF' + ps1Body, 'utf-8');

      spawn(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', ps1Path],
        { cwd: os.tmpdir(), detached: true, stdio: 'ignore', windowsHide: true }
      ).unref();

      // Terminate any active child cleanly and exit immediately so NSIS wrapper releases lock
      if (activeChild && activeChild.pid) {
        try { execFile('taskkill', ['/pid', String(activeChild.pid), '/T', '/F']); } catch (_err) {}
      }
      setTimeout(() => app.exit(0), 250);
      return { ok: true, restarting: true };
    }

    // Fallback (dev mode / non-portable): move to Downloads & open in Explorer
    const dlDest = path.join(os.homedir(), 'Downloads', assetName || `Flow-Veo-Studio-v${latestVersion || 'new'}.exe`);
    try {
      fs.copyFileSync(tmpExe, dlDest);
      fs.unlinkSync(tmpExe);
      shell.showItemInFolder(dlDest);
      return { ok: true, path: dlDest };
    } catch (_err) {
      shell.showItemInFolder(tmpExe);
      return { ok: true, path: tmpExe };
    }
  } catch (err) {
    sendLog(`Lỗi tải cập nhật: ${err.message}`, 'error');
    return { ok: false, error: err.message };
  }
});

async function fetchLatestProjectId(profile) {
  const args = ['project', 'list', '--limit', '1', '--json'];
  if (profile) args.push('--profile', profile);
  const r = await runGflow(args, { streamLogs: false });
  if (r.ok && r.json && Array.isArray(r.json.projects) && r.json.projects[0]) {
    return r.json.projects[0].project_id || '';
  }
  return '';
}

ipcMain.handle('project-list', async (_e, profile) => {
  const args = ['project', 'list', '--limit', '50', '--json'];
  if (profile) args.push('--profile', profile);
  const res = await runGflow(args, { streamLogs: false });
  const projects = res.ok && res.json && Array.isArray(res.json.projects) ? res.json.projects : [];
  return { ok: res.ok, projects };
});

ipcMain.handle('project-create', async (_e, opts = {}) => {
  const prevPid = await fetchLatestProjectId(opts.profile);
  const args = ['project', 'create', '--json'];
  if (opts.title && opts.title.trim()) args.push('--title', opts.title.trim());
  if (opts.profile) args.push('--profile', opts.profile);
  const res = await runGflow(args, { streamLogs: true, windowsHide: false, trackActive: true });
  let projectId = res.json?.project_id || extractProjectIdFromLogs(res.stdout, res.stderr) || '';
  if (!projectId) {
    const afterPid = await fetchLatestProjectId(opts.profile);
    if (afterPid && afterPid !== prevPid) projectId = afterPid;
  }
  return { ...res, projectId };
});

ipcMain.handle('run-image-batch', async (_e, opts = {}) => {
  const cfg = loadConfig();
  const outDir = path.join(opts.outputDir || cfg.outputDir, 'images');
  fs.mkdirSync(outDir, { recursive: true });
  const beforeMap = snapshotDir(outDir);

  const profile = opts.profile !== undefined ? opts.profile : cfg.activeProfile;
  const projectId = (opts.projectId || '').trim();
  const prevPid = projectId ? '' : await fetchLatestProjectId(profile);
  const runTag = `b${Date.now().toString(36)}`;

  const taggedItems = (Array.isArray(opts.items) ? opts.items : []).map((it, idx) => {
    const cleanPfx = sanitizeFileStem(it.filePrefix || `Scene_${String(idx + 1).padStart(3, '0')}`);
    return {
      ...it,
      filePrefix: cleanPfx,
      runStem: `${runTag}_${String(idx + 1).padStart(3, '0')}_${cleanPfx}`,
    };
  });

  const batchJson = {
    output_dir: outDir,
    prompts: taggedItems.map((it) => {
      const row = {
        text: it.prompt,
        aspect_ratio: it.aspect || '9:16',
        model: it.model || 'nano2',
        count: Math.max(1, Math.min(4, Number(it.count) || 1)),
        output_filename: it.runStem,
      };
      if (it.ref && it.ref.trim()) row.ref = it.ref.trim();
      return row;
    }),
  };
  if (projectId) batchJson.project = projectId;
  if (profile) batchJson.profile = profile;

  const tmpCfgPath = path.join(os.tmpdir(), `flow_veo_batch_${Date.now()}.json`);
  fs.writeFileSync(tmpCfgPath, JSON.stringify(batchJson, null, 2), 'utf-8');

  const delayMin = Math.max(1, Number(opts.delaySec) || 6);
  const delayMax = delayMin + 4;
  const vis = opts.browserVisibility || cfg.browserVisibility || 'headed';

  const args = ['run', '--config', tmpCfgPath, '--output-dir', outDir, '--browser-visibility', vis, '--continue-on-error'];
  if (projectId) args.push('--project', projectId);
  if (profile) args.push('--profile', profile);

  let res;
  try {
    res = await runGflow(args, {
      trackActive: true,
      windowsHide: vis === 'headless',
      extraEnv: { GFLOW_CLI_JITTER_RANGE: `${delayMin}-${delayMax}` },
    });
  } finally {
    try { fs.unlinkSync(tmpCfgPath); } catch (_err) {}
  }

  const results = normalizeBatchRunOutputs(outDir, beforeMap, taggedItems);
  let resolvedProjectId = projectId || extractProjectIdFromLogs(res.stdout, res.stderr) || '';
  if (!resolvedProjectId) {
    const afterPid = await fetchLatestProjectId(profile);
    if (afterPid && afterPid !== prevPid) resolvedProjectId = afterPid;
  }
  const combinedLogs = `${res.stdout || ''}\n${res.stderr || ''}`;
  const wafDetected = /PUBLIC_ERROR_UNUSUAL_ACTIVITY|UNUSUAL_ACTIVITY/i.test(combinedLogs);

  const okCount = results.filter((r) => r.ok).length;
  sendLog(`Hoàn tất phiên SLL chung 1 Chrome: ${okCount}/${results.length} ảnh thành công.`, okCount > 0 ? 'success' : 'error');
  return { ...res, projectId: resolvedProjectId, results, wafDetected };
});

ipcMain.handle('generate-image', async (_e, opts) => {
  const cfg = loadConfig();
  const mode = opts.mode === 'i2i' ? 'i2i' : 't2i';
  const outDir = path.join(opts.outputDir || cfg.outputDir, 'images');
  fs.mkdirSync(outDir, { recursive: true });
  const beforeMap = snapshotDir(outDir);

  const args = ['image', mode];
  if (mode === 'i2i' && Array.isArray(opts.refs)) {
    for (const ref of opts.refs) {
      if (ref && ref.trim()) args.push('--ref', ref.trim());
    }
  }
  if (opts.model) args.push('--model', opts.model);
  if (opts.aspect) args.push('--aspect', opts.aspect);
  if (opts.count && Number(opts.count) >= 1) args.push('-n', String(opts.count));
  args.push('--out', outDir);

  const profile = opts.profile !== undefined ? opts.profile : cfg.activeProfile;
  if (profile) args.push('--profile', profile);

  const projectId = (opts.projectId || '').trim();
  const prevPid = projectId ? '' : await fetchLatestProjectId(profile);
  if (projectId) {
    args.push('--project', projectId);
  } else if (opts.projectTitle && opts.projectTitle.trim()) {
    args.push('--project-title', opts.projectTitle.trim());
  }

  const vis = opts.browserVisibility || cfg.browserVisibility || 'auto';
  if (vis) args.push('--browser-visibility', vis);

  args.push('--json');
  args.push('--', opts.prompt);

  const res = await runGflow(args, { trackActive: true, windowsHide: vis === 'headless' });
  let resolvedProjectId = projectId || res.json?.project_id || extractProjectIdFromLogs(res.stdout, res.stderr) || '';
  if (!resolvedProjectId) {
    const afterPid = await fetchLatestProjectId(profile);
    if (afterPid && afterPid !== prevPid) resolvedProjectId = afterPid;
  }
  if (res.ok) {
    const savedFiles = renameGeneratedOutputs(outDir, beforeMap, res.json, opts.filePrefix);
    if (savedFiles.length && opts.filePrefix) {
      sendLog(`Đã lưu theo STT/Scene: ${savedFiles.map((f) => path.basename(f)).join(', ')}`, 'success');
    }
    return { ...res, projectId: resolvedProjectId, savedFiles };
  }
  return { ...res, projectId: resolvedProjectId };
});

ipcMain.handle('generate-video', async (_e, opts) => {
  const cfg = loadConfig();
  const mode = ['t2v', 'i2v', 'r2v'].includes(opts.mode) ? opts.mode : 't2v';
  const outDir = path.join(opts.outputDir || cfg.outputDir, 'videos');
  fs.mkdirSync(outDir, { recursive: true });
  const beforeMap = snapshotDir(outDir);

  const args = ['video', mode];

  if (mode === 'i2v') {
    if (opts.initialFrame) args.push('--initial-frame', opts.initialFrame);
    if (opts.endFrame) args.push('--end-frame', opts.endFrame);
  } else if (mode === 'r2v' && Array.isArray(opts.refs)) {
    for (const ref of opts.refs) {
      if (ref && ref.trim()) args.push('--ref', ref.trim());
    }
  }

  if (opts.model) args.push('--model', opts.model);
  if (opts.aspect) args.push('--aspect', opts.aspect);
  if (opts.duration) args.push('--duration', String(opts.duration));
  // Resolution is only supported by Omni models
  if (opts.resolution && opts.model && opts.model.startsWith('omni')) {
    args.push('--resolution', opts.resolution);
  }
  if (opts.count && Number(opts.count) >= 1) args.push('--count', String(opts.count));
  if (opts.maxCredits !== undefined && opts.maxCredits !== '' && Number(opts.maxCredits) >= 0) {
    args.push('--max-credits', String(opts.maxCredits));
  }

  args.push('--out-dir', outDir);

  const profile = opts.profile !== undefined ? opts.profile : cfg.activeProfile;
  if (profile) args.push('--profile', profile);

  const projectId = (opts.projectId || '').trim();
  const prevPid = projectId ? '' : await fetchLatestProjectId(profile);
  if (projectId) {
    args.push('--project', projectId);
  } else if (opts.projectTitle && opts.projectTitle.trim()) {
    args.push('--project-title', opts.projectTitle.trim());
  }

  const vis = opts.browserVisibility || cfg.browserVisibility || 'auto';
  if (vis) args.push('--browser-visibility', vis);

  args.push('--json');
  args.push('--', opts.prompt);

  const res = await runGflow(args, { trackActive: true, windowsHide: vis === 'headless' });
  let resolvedProjectId = projectId || res.json?.project_id || extractProjectIdFromLogs(res.stdout, res.stderr) || '';
  if (!resolvedProjectId) {
    const afterPid = await fetchLatestProjectId(profile);
    if (afterPid && afterPid !== prevPid) resolvedProjectId = afterPid;
  }
  if (res.ok) {
    const savedFiles = renameGeneratedOutputs(outDir, beforeMap, res.json, opts.filePrefix);
    if (savedFiles.length && opts.filePrefix) {
      sendLog(`Đã lưu theo STT/Scene: ${savedFiles.map((f) => path.basename(f)).join(', ')}`, 'success');
    }
    return { ...res, projectId: resolvedProjectId, savedFiles };
  }
  return { ...res, projectId: resolvedProjectId };
});

ipcMain.handle('cancel-active', async () => {
  if (!activeChild || !activeChild.pid) return { ok: false, message: 'Không có tác vụ đang chạy.' };
  const pid = activeChild.pid;
  try {
    if (process.platform === 'win32') {
      execFile('taskkill', ['/pid', String(pid), '/T', '/F']);
    } else {
      activeChild.kill('SIGTERM');
    }
    sendLog(`Đã hủy tác vụ (PID ${pid})`, 'error');
    activeChild = null;
    return { ok: true };
  } catch (err) {
    return { ok: false, message: err.message };
  }
});

ipcMain.handle('select-files', async (_e, opts = {}) => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: opts.title || 'Chọn tệp',
    properties: opts.multi ? ['openFile', 'multiSelections'] : ['openFile'],
    filters: opts.filters || [
      { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] },
      { name: 'All Files', extensions: ['*'] },
    ],
  });
  return res.canceled ? [] : res.filePaths;
});

ipcMain.handle('select-folder', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'Chọn thư mục lưu kết quả',
    properties: ['openDirectory', 'createDirectory'],
  });
  return res.canceled ? null : res.filePaths[0];
});

ipcMain.handle('open-external', async (_e, url) => {
  if (url && /^https?:\/\//i.test(url)) {
    await shell.openExternal(url);
  }
});

ipcMain.handle('open-path', async (_e, targetPath) => {
  if (!targetPath) return;
  if (fs.existsSync(targetPath)) {
    const st = fs.statSync(targetPath);
    if (st.isDirectory()) {
      await shell.openPath(targetPath);
    } else {
      shell.showItemInFolder(targetPath);
    }
  }
});

ipcMain.handle('scan-gallery', async (_e, dirPath) => {
  const cfg = loadConfig();
  return scanGalleryDir(dirPath || cfg.outputDir);
});

ipcMain.handle('delete-files', async (_e, filePaths) => {
  const cfg = loadConfig();
  const root = path.resolve(cfg.outputDir);
  let deleted = 0;
  for (const p of Array.isArray(filePaths) ? filePaths : []) {
    try {
      const resolved = path.resolve(p);
      if (resolved.startsWith(root) && fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
        fs.unlinkSync(resolved);
        deleted++;
      }
    } catch (_err) {}
  }
  return { ok: true, deleted };
});

ipcMain.handle('export-bulk', async (_e, { paths, label }) => {
  const list = (Array.isArray(paths) ? paths : []).filter((p) => p && fs.existsSync(p));
  if (!list.length) return { ok: false, message: 'Chưa chọn tệp nào.' };

  const res = await dialog.showOpenDialog(mainWindow, {
    title: `Chọn thư mục để lưu ${list.length} tệp (${label || 'media'})`,
    properties: ['openDirectory', 'createDirectory'],
  });
  if (res.canceled || !res.filePaths[0]) return { ok: false, canceled: true };

  const destDir = res.filePaths[0];
  let copied = 0;
  for (const src of list) {
    try {
      const base = path.basename(src);
      let dest = path.join(destDir, base);
      if (fs.existsSync(dest)) {
        const ext = path.extname(base);
        const stem = path.basename(base, ext);
        dest = path.join(destDir, `${stem}_${Date.now()}_${copied}${ext}`);
      }
      fs.copyFileSync(src, dest);
      copied++;
    } catch (_err) {}
  }
  await shell.openPath(destDir);
  return { ok: true, copied, destDir };
});

ipcMain.handle('read-text-file', async (_e, filePath) => {
  if (!filePath || !fs.existsSync(filePath)) return '';
  return fs.readFileSync(filePath, 'utf-8');
});
