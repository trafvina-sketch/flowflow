const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn, execFile } = require('child_process');
const {
  snapshotDir,
  sanitizeFileStem,
  extractProjectIdFromLogs,
  renameGeneratedOutputs,
  normalizeBatchRunOutputs,
} = require('./lib/flow-helpers');

const PORT = Number(process.env.PORT || 3838);
const HOST = '127.0.0.1';
const RENDERER_DIR = path.join(__dirname, 'renderer');
const DATA_DIR = path.join(__dirname, '.local-data');
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const CONFIG_PATH = path.join(DATA_DIR, 'config.json');

fs.mkdirSync(UPLOADS_DIR, { recursive: true });

let activeChild = null;
const sseClients = new Set();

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
    if (fs.existsSync(CONFIG_PATH)) {
      return { ...getDefaultConfig(), ...JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8')) };
    }
  } catch (_e) {}
  return getDefaultConfig();
}

function saveConfig(cfg) {
  const merged = { ...loadConfig(), ...cfg };
  fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(merged, null, 2), 'utf-8');
  try {
    fs.mkdirSync(merged.outputDir, { recursive: true });
  } catch (_e) {}
  return merged;
}

function resolveGflowBin() {
  const localBin = path.join(os.homedir(), '.local', 'bin', 'gflow.exe');
  if (process.platform === 'win32' && fs.existsSync(localBin)) {
    return localBin;
  }
  return 'gflow';
}

function broadcastLog(text, level = 'info') {
  const payload = JSON.stringify({
    ts: new Date().toLocaleTimeString('vi-VN', { hour12: false }),
    level,
    text: String(text),
  });
  for (const res of sseClients) {
    try {
      res.write(`data: ${payload}\n\n`);
    } catch (_e) {
      sseClients.delete(res);
    }
  }
}

function tryParseJsonFromStdout(stdout) {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch (_e) {}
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
      broadcastLog(`> gflow ${args.join(' ')}`, 'cmd');
    }

    const child = spawn(bin, args, {
      env,
      windowsHide: options.windowsHide !== false,
      shell: false,
    });

    if (options.trackActive) activeChild = child;

    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (chunk) => {
      const str = chunk.toString('utf-8');
      stdout += str;
      if (options.streamLogs !== false) {
        str.split(/\r?\n/).filter(Boolean).forEach((line) => broadcastLog(line, 'stdout'));
      }
    });

    child.stderr.on('data', (chunk) => {
      const str = chunk.toString('utf-8');
      stderr += str;
      if (options.streamLogs !== false) {
        str.split(/\r?\n/).filter(Boolean).forEach((line) => broadcastLog(line, 'stderr'));
      }
    });

    child.on('error', (err) => {
      if (activeChild === child) activeChild = null;
      broadcastLog(`Lỗi khởi chạy gflow: ${err.message}`, 'error');
      resolve({ ok: false, code: -1, stdout, stderr: err.message, json: null });
    });

    child.on('close', (code) => {
      if (activeChild === child) activeChild = null;
      const parsed = tryParseJsonFromStdout(stdout);
      if (options.streamLogs !== false) {
        broadcastLog(`Hoàn tất (exit code: ${code})`, code === 0 ? 'success' : 'error');
      }
      resolve({ ok: code === 0, code, stdout, stderr, json: parsed });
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
      for (const entry of fs.readdirSync(baseDir, { withFileTypes: true })) {
        if (entry.isDirectory() && entry.name.startsWith('profile_')) {
          const name = entry.name.replace(/^profile_/, '');
          if (seen.has(name)) continue;
          seen.add(name);
          const accFile = path.join(baseDir, entry.name, '.gflow_account');
          let account = '';
          if (fs.existsSync(accFile)) {
            try { account = fs.readFileSync(accFile, 'utf-8').trim(); } catch (_e) {}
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
    try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch (_e) { return; }
    for (const item of items) {
      const full = path.join(dir, item.name);
      if (item.isDirectory()) walk(full, depth + 1);
      else if (item.isFile()) {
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

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk.toString('utf-8');
      if (raw.length > 50 * 1024 * 1024) {
        reject(new Error('Body too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
};

const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url, `http://${HOST}:${PORT}`);
  const pathname = urlObj.pathname;

  try {
    // SSE logs
    if (pathname === '/api/logs' && req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write(`data: ${JSON.stringify({ ts: new Date().toLocaleTimeString('vi-VN', { hour12: false }), level: 'info', text: 'Đã kết nối bản Local Web Server (http://127.0.0.1:' + PORT + ')' })}\n\n`);
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return;
    }

    // Config
    if (pathname === '/api/config' && req.method === 'GET') {
      return sendJson(res, 200, loadConfig());
    }
    if (pathname === '/api/config' && req.method === 'POST') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, saveConfig(body));
    }

    // Auth
    if (pathname === '/api/auth/list' && req.method === 'GET') {
      const local = scanLocalProfiles();
      const r = await runGflow(['auth', 'list'], { streamLogs: false });
      return sendJson(res, 200, { ok: r.ok, profiles: local, raw: r.stdout || r.stderr });
    }
    if (pathname === '/api/auth/login' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const args = ['auth', 'login', '--browser', 'chrome'];
      if (body.profile && body.profile.trim()) args.push('--profile', body.profile.trim());
      return sendJson(res, 200, await runGflow(args, { proxy: body.proxy, windowsHide: false, trackActive: true }));
    }
    if (pathname === '/api/auth/status' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const args = ['auth', 'status'];
      if (body.profile) args.push('--profile', body.profile);
      return sendJson(res, 200, await runGflow(args, { streamLogs: true }));
    }
    if (pathname === '/api/auth/use' && req.method === 'POST') {
      const body = await readJsonBody(req);
      saveConfig({ activeProfile: body.profile || '' });
      if (!body.profile) return sendJson(res, 200, { ok: true });
      return sendJson(res, 200, await runGflow(['auth', 'use', body.profile], { streamLogs: true }));
    }
    if (pathname === '/api/auth/open' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const args = ['auth', 'open'];
      if (body.profile && body.profile.trim()) args.push('--profile', body.profile.trim());
      return sendJson(res, 200, await runGflow(args, { windowsHide: false, streamLogs: true }));
    }
    if (pathname === '/api/auth/logout' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const name = String(body.profile || '').trim();
      if (!name) return sendJson(res, 400, { ok: false, code: 2, stderr: 'Thiếu tên profile cần xóa.' });
      const r = await runGflow(['auth', 'logout', '--profile', name, '--yes'], { streamLogs: true });
      if (r.ok) {
        const cfg = loadConfig();
        if (cfg.activeProfile === name) {
          saveConfig({ activeProfile: '', activeProjectId: '' });
        }
      }
      return sendJson(res, 200, r);
    }
    if (pathname === '/api/credits' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const args = ['credits', 'user'];
      if (body.profile) args.push('--profile', body.profile);
      return sendJson(res, 200, await runGflow(args, { streamLogs: true }));
    }
    if (pathname === '/api/doctor' && req.method === 'POST') {
      return sendJson(res, 200, await runGflow(['doctor'], { streamLogs: true }));
    }
    if (pathname === '/api/update' && req.method === 'POST') {
      return sendJson(res, 200, await runGflow(['update'], { streamLogs: true, trackActive: true }));
    }

    // Projects (gom chung vào 1 dự án Flow)
    const fetchLatestProjectId = async (profile) => {
      const args = ['project', 'list', '--limit', '1', '--json'];
      if (profile) args.push('--profile', profile);
      const r = await runGflow(args, { streamLogs: false });
      if (r.ok && r.json && Array.isArray(r.json.projects) && r.json.projects[0]) {
        return r.json.projects[0].project_id || '';
      }
      return '';
    };

    if (pathname === '/api/projects' && req.method === 'GET') {
      const profile = urlObj.searchParams.get('profile') || '';
      const args = ['project', 'list', '--limit', '50', '--json'];
      if (profile) args.push('--profile', profile);
      const r = await runGflow(args, { streamLogs: false });
      const projects = r.ok && r.json && Array.isArray(r.json.projects) ? r.json.projects : [];
      return sendJson(res, 200, { ok: r.ok, projects });
    }

    if (pathname === '/api/projects/create' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const prevPid = await fetchLatestProjectId(body.profile);
      const args = ['project', 'create', '--json'];
      if (body.title && body.title.trim()) args.push('--title', body.title.trim());
      if (body.profile) args.push('--profile', body.profile);
      const r = await runGflow(args, { streamLogs: true, windowsHide: false, trackActive: true });
      let projectId = r.json?.project_id || extractProjectIdFromLogs(r.stdout, r.stderr) || '';
      if (!projectId) {
        const afterPid = await fetchLatestProjectId(body.profile);
        if (afterPid && afterPid !== prevPid) projectId = afterPid;
      }
      return sendJson(res, 200, { ...r, projectId });
    }

    if (pathname === '/api/batch/images' && req.method === 'POST') {
      const opts = await readJsonBody(req);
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
        return { ...it, filePrefix: cleanPfx, runStem: `${runTag}_${String(idx + 1).padStart(3, '0')}_${cleanPfx}` };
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

      let r;
      try {
        r = await runGflow(args, {
          trackActive: true,
          windowsHide: vis === 'headless',
          extraEnv: { GFLOW_CLI_JITTER_RANGE: `${delayMin}-${delayMax}` },
        });
      } finally {
        try { fs.unlinkSync(tmpCfgPath); } catch (_err) {}
      }

      const results = normalizeBatchRunOutputs(outDir, beforeMap, taggedItems);
      let resolvedProjectId = projectId || extractProjectIdFromLogs(r.stdout, r.stderr) || '';
      if (!resolvedProjectId) {
        const afterPid = await fetchLatestProjectId(profile);
        if (afterPid && afterPid !== prevPid) resolvedProjectId = afterPid;
      }
      const combinedLogs = `${r.stdout || ''}\n${r.stderr || ''}`;
      const wafDetected = /PUBLIC_ERROR_UNUSUAL_ACTIVITY|UNUSUAL_ACTIVITY/i.test(combinedLogs);
      return sendJson(res, 200, { ...r, projectId: resolvedProjectId, results, wafDetected });
    }

    // Generation
    if (pathname === '/api/generate/image' && req.method === 'POST') {
      const opts = await readJsonBody(req);
      const cfg = loadConfig();
      const mode = opts.mode === 'i2i' ? 'i2i' : 't2i';
      const outDir = path.join(opts.outputDir || cfg.outputDir, 'images');
      fs.mkdirSync(outDir, { recursive: true });
      const beforeMap = snapshotDir(outDir);

      const args = ['image', mode];
      if (mode === 'i2i' && Array.isArray(opts.refs)) {
        for (const ref of opts.refs) if (ref && ref.trim()) args.push('--ref', ref.trim());
      }
      if (opts.model) args.push('--model', opts.model);
      if (opts.aspect) args.push('--aspect', opts.aspect);
      if (opts.count && Number(opts.count) >= 1) args.push('-n', String(opts.count));
      args.push('--out', outDir);
      const profile = opts.profile !== undefined ? opts.profile : cfg.activeProfile;
      if (profile) args.push('--profile', profile);
      const projectId = (opts.projectId || '').trim();
      const prevPid = projectId ? '' : await fetchLatestProjectId(profile);
      if (projectId) args.push('--project', projectId);
      else if (opts.projectTitle && opts.projectTitle.trim()) args.push('--project-title', opts.projectTitle.trim());
      const vis = opts.browserVisibility || cfg.browserVisibility || 'auto';
      if (vis) args.push('--browser-visibility', vis);
      args.push('--json', '--', opts.prompt);

      const r = await runGflow(args, { trackActive: true, windowsHide: vis === 'headless' });
      let resolvedProjectId = projectId || r.json?.project_id || extractProjectIdFromLogs(r.stdout, r.stderr) || '';
      if (!resolvedProjectId) {
        const afterPid = await fetchLatestProjectId(profile);
        if (afterPid && afterPid !== prevPid) resolvedProjectId = afterPid;
      }
      if (r.ok) {
        const savedFiles = renameGeneratedOutputs(outDir, beforeMap, r.json, opts.filePrefix);
        if (savedFiles.length && opts.filePrefix) {
          broadcastLog(`Đã lưu theo STT/Scene: ${savedFiles.map((f) => path.basename(f)).join(', ')}`, 'success');
        }
        return sendJson(res, 200, { ...r, projectId: resolvedProjectId, savedFiles });
      }
      return sendJson(res, 200, { ...r, projectId: resolvedProjectId });
    }

    if (pathname === '/api/generate/video' && req.method === 'POST') {
      const opts = await readJsonBody(req);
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
        for (const ref of opts.refs) if (ref && ref.trim()) args.push('--ref', ref.trim());
      }
      if (opts.model) args.push('--model', opts.model);
      if (opts.aspect) args.push('--aspect', opts.aspect);
      if (opts.duration) args.push('--duration', String(opts.duration));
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
      if (projectId) args.push('--project', projectId);
      else if (opts.projectTitle && opts.projectTitle.trim()) args.push('--project-title', opts.projectTitle.trim());
      const vis = opts.browserVisibility || cfg.browserVisibility || 'auto';
      if (vis) args.push('--browser-visibility', vis);
      args.push('--json', '--', opts.prompt);

      const r = await runGflow(args, { trackActive: true, windowsHide: vis === 'headless' });
      let resolvedProjectId = projectId || r.json?.project_id || extractProjectIdFromLogs(r.stdout, r.stderr) || '';
      if (!resolvedProjectId) {
        const afterPid = await fetchLatestProjectId(profile);
        if (afterPid && afterPid !== prevPid) resolvedProjectId = afterPid;
      }
      if (r.ok) {
        const savedFiles = renameGeneratedOutputs(outDir, beforeMap, r.json, opts.filePrefix);
        if (savedFiles.length && opts.filePrefix) {
          broadcastLog(`Đã lưu theo STT/Scene: ${savedFiles.map((f) => path.basename(f)).join(', ')}`, 'success');
        }
        return sendJson(res, 200, { ...r, projectId: resolvedProjectId, savedFiles });
      }
      return sendJson(res, 200, { ...r, projectId: resolvedProjectId });
    }

    if (pathname === '/api/cancel' && req.method === 'POST') {
      if (!activeChild || !activeChild.pid) return sendJson(res, 200, { ok: false });
      const pid = activeChild.pid;
      if (process.platform === 'win32') execFile('taskkill', ['/pid', String(pid), '/T', '/F']);
      else activeChild.kill('SIGTERM');
      broadcastLog(`Đã hủy tác vụ (PID ${pid})`, 'error');
      activeChild = null;
      return sendJson(res, 200, { ok: true });
    }

    // Upload files from browser (base64 JSON) -> saved in .local-data/uploads/<batchTs>/<origName>
    if (pathname === '/api/upload' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const files = Array.isArray(body.files) ? body.files : [];
      const batchDir = path.join(UPLOADS_DIR, String(Date.now()));
      fs.mkdirSync(batchDir, { recursive: true });
      const savedPaths = [];
      for (const f of files) {
        const safeName = path.basename(f.name || 'file.bin').replace(/[<>:"/\\|?*]+/g, '_');
        const dest = path.join(batchDir, safeName);
        const buf = Buffer.from(f.base64 || '', 'base64');
        fs.writeFileSync(dest, buf);
        savedPaths.push(dest);
      }
      return sendJson(res, 200, { ok: true, paths: savedPaths });
    }

    // Open folder/file in Windows Explorer
    if (pathname === '/api/open-path' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const target = body.path;
      if (target && fs.existsSync(target) && process.platform === 'win32') {
        const st = fs.statSync(target);
        if (st.isDirectory()) execFile('explorer', [target]);
        else execFile('explorer', ['/select,', target]);
      }
      return sendJson(res, 200, { ok: true });
    }

    // Gallery scan, bulk delete, bulk zip download & media streaming
    if (pathname === '/api/gallery' && req.method === 'GET') {
      const dir = urlObj.searchParams.get('dir') || loadConfig().outputDir;
      return sendJson(res, 200, scanGalleryDir(dir));
    }

    if (pathname === '/api/delete-files' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const root = path.resolve(loadConfig().outputDir);
      let deleted = 0;
      for (const p of Array.isArray(body.paths) ? body.paths : []) {
        try {
          const resolved = path.resolve(p);
          if (resolved.startsWith(root) && fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
            fs.unlinkSync(resolved);
            deleted++;
          }
        } catch (_err) {}
      }
      return sendJson(res, 200, { ok: true, deleted });
    }

    if (pathname === '/api/export-zip' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const list = (Array.isArray(body.paths) ? body.paths : []).filter((p) => p && fs.existsSync(p));
      if (!list.length) return sendJson(res, 400, { ok: false, message: 'Chưa chọn tệp nào.' });

      const exportsDir = path.join(DATA_DIR, 'exports');
      fs.mkdirSync(exportsDir, { recursive: true });
      const zipName = `flow_${(body.label || 'media').replace(/[^a-z0-9_-]/gi, '')}_${Date.now()}.zip`;
      const zipPath = path.join(exportsDir, zipName);
      const listFile = path.join(exportsDir, `list_${Date.now()}.txt`);
      fs.writeFileSync(listFile, list.join('\n'), 'utf-8');

      await new Promise((resolve, reject) => {
        const ps = `
          $files = Get-Content -LiteralPath '${listFile.replace(/'/g, "''")}' -Encoding UTF8 | Where-Object { Test-Path -LiteralPath $_ };
          if ($files.Count -gt 0) {
            Compress-Archive -LiteralPath $files -DestinationPath '${zipPath.replace(/'/g, "''")}' -Force
          }
        `;
        execFile('powershell.exe', ['-NoProfile', '-Command', ps], (err) => {
          try { fs.unlinkSync(listFile); } catch (_e) {}
          if (err) reject(err);
          else resolve();
        });
      });

      return sendJson(res, 200, { ok: true, downloadUrl: `/api/download-zip?file=${encodeURIComponent(zipName)}`, count: list.length });
    }

    if (pathname === '/api/download-zip' && req.method === 'GET') {
      const file = path.basename(urlObj.searchParams.get('file') || '');
      const full = path.join(DATA_DIR, 'exports', file);
      if (!file || !fs.existsSync(full)) {
        res.writeHead(404);
        return res.end('Not found');
      }
      const st = fs.statSync(full);
      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${file}"`,
        'Content-Length': st.size,
      });
      fs.createReadStream(full).pipe(res);
      return;
    }

    if (pathname === '/api/media' && req.method === 'GET') {
      const filePath = urlObj.searchParams.get('path');
      if (!filePath || !fs.existsSync(filePath)) {
        res.writeHead(404);
        return res.end('Not found');
      }
      const ext = path.extname(filePath).toLowerCase();
      const mime = MIME[ext] || 'application/octet-stream';
      const st = fs.statSync(filePath);
      const range = req.headers.range;
      if (range) {
        const parts = range.replace(/bytes=/, '').split('-');
        const start = parseInt(parts[0], 10);
        const end = parts[1] ? parseInt(parts[1], 10) : st.size - 1;
        res.writeHead(206, {
          'Content-Range': `bytes ${start}-${end}/${st.size}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': end - start + 1,
          'Content-Type': mime,
        });
        fs.createReadStream(filePath, { start, end }).pipe(res);
      } else {
        res.writeHead(200, { 'Content-Length': st.size, 'Content-Type': mime });
        fs.createReadStream(filePath).pipe(res);
      }
      return;
    }

    // Static files from renderer/
    let staticFile = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const fullStatic = path.join(RENDERER_DIR, staticFile);
    if (fullStatic.startsWith(RENDERER_DIR) && fs.existsSync(fullStatic) && fs.statSync(fullStatic).isFile()) {
      const ext = path.extname(fullStatic).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      fs.createReadStream(fullStatic).pipe(res);
      return;
    }

    res.writeHead(404);
    res.end('Not found');
  } catch (err) {
    sendJson(res, 500, { ok: false, error: err.message });
  }
});

server.listen(PORT, HOST, () => {
  const cfg = loadConfig();
  fs.mkdirSync(cfg.outputDir, { recursive: true });
  console.log(`Flow Veo Studio (Local Web) running at http://${HOST}:${PORT}`);
});
