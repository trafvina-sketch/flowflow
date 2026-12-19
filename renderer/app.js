// State
const state = {
  config: null,
  profiles: [],
  projects: [],
  imgMode: 't2i',
  imgRefs: [],
  vidMode: 't2v',
  startFrame: '',
  endFrame: '',
  vidRefs: [],
  latestImagePath: '',
  latestVideoPath: '',
  gallerySection: 'image',
  gallerySort: 'newest',
  galleryItems: [],
  selectedMedia: new Set(),
  batchImages: [],
  batchRefs: [],
  queue: [],
  batchRunning: false,
  batchStopRequested: false,
  busy: false,
  timerInterval: null,
};

function defaultSessionProjectTitle() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `FlowStudio_${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}h${pad(d.getMinutes())}`;
}

function buildSceneFilePrefix(stt, prefix, prompt, sourceImagePath, repeatIdx = 0, repeatTotal = 1) {
  const pad3 = (n) => String(Math.max(1, Number(n) || 1)).padStart(3, '0');
  const cleanPfx = String(prefix || 'Scene')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'Scene';

  let base = '';
  if (sourceImagePath) {
    const rawStem = basename(sourceImagePath).replace(/\.[^.]+$/, '');
    const cleanStem = rawStem
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/Đ/g, 'D')
      .replace(/[^a-zA-Z0-9._-]+/g, '_')
      .replace(/^_+|_+$/g, '');
    if (/^(\d{1,4}|scene|canh|shot)/i.test(cleanStem)) {
      base = cleanStem;
    } else {
      base = `${pad3(stt)}_${cleanPfx}_${cleanStem || 'img'}`;
    }
  } else {
    const p = String(prompt || '').trim();
    const mScene =
      p.match(/^(?:scene|cảnh|canh|shot|phan\s*canh|s)\s*[-_:#]?\s*(\d{1,4})\b/i) ||
      p.match(/sceneid[-_]?(\d{1,4})/i) ||
      p.match(/^(\d{1,4})\s*[-_.:)\]]/);
    if (mScene) {
      base = `${cleanPfx}_${pad3(mScene[1])}`;
    } else {
      base = `${cleanPfx}_${pad3(stt)}`;
    }
  }

  if (repeatTotal > 1) {
    base = `${base}_r${repeatIdx + 1}`;
  }
  return base;
}

function extractErrorDetail(res) {
  if (res?.json?.error?.detail) return res.json.error.detail;
  if (res?.json?.error?.title) return res.json.error.title;
  const combined = `${res?.stderr || ''}\n${res?.stdout || ''}`;
  const m = combined.match(/"detail":\s*"([^"]+)"/);
  if (m) return m[1];
  const errLine = combined
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('{') && /error|timeout|exception|failed|refused|no such option/i.test(l))
    .pop();
  if (errLine) return errLine.slice(0, 180);
  return `Mã lỗi ${res?.code ?? '?'}`;
}

const $ = (id) => document.getElementById(id);

function toFileUrl(winPath) {
  if (window.location.protocol.startsWith('http')) {
    return '/api/media?path=' + encodeURIComponent(winPath);
  }
  return 'file:///' + encodeURI(winPath.replace(/\\/g, '/')).replace(/#/g, '%23');
}

function basename(p) {
  return p.split(/[\\/]/).pop();
}

function showToast(message, type = 'info') {
  const stack = $('toastStack');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  stack.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s';
    setTimeout(() => el.remove(), 260);
  }, 3600);
}

function setStatus(text, isBusy = null) {
  $('statusSummary').textContent = text;
  if (isBusy !== null) setBusy(isBusy);
}

function appendLog(entry) {
  const container = $('logContainer');
  const div = document.createElement('div');
  div.className = `log-line log-${entry.level || 'stdout'}`;
  div.textContent = `[${entry.ts}] ${entry.text}`;
  container.appendChild(div);
  container.scrollTop = container.scrollHeight;
}

function setBusy(flag) {
  state.busy = flag;
  $('statusDot').className = `dot ${flag ? 'busy' : 'idle'}`;
  $('btnCancelJob').classList.toggle('hidden', !flag);
  $('btnGenImage').disabled = flag;
  $('btnGenVideo').disabled = flag;
  $('btnLoginNewProfile').disabled = flag;
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function mergeUniquePaths(existing, incoming) {
  const seen = new Set(existing.map((p) => p.toLowerCase()));
  const out = [...existing];
  for (const p of incoming) {
    if (!p) continue;
    const key = p.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(p);
    }
  }
  out.sort((a, b) => basename(a).localeCompare(basename(b), undefined, { numeric: true, sensitivity: 'base' }));
  return out;
}

function getMaxRefsForBatchModel(batchType, model) {
  if (batchType === 'video-r2v') return model.startsWith('omni') ? 7 : 3;
  if (batchType === 'image-i2i') return model === 'nano3' ? 14 : model === 'nano2-lite' ? 3 : 10;
  return 10;
}

function renderChips(containerId, paths, onRemove = null) {
  const el = $(containerId);
  el.innerHTML = '';
  paths.forEach((p, idx) => {
    const span = document.createElement('span');
    span.className = 'chip';
    span.title = p;
    const txt = document.createElement('span');
    txt.textContent = basename(p);
    span.appendChild(txt);
    if (onRemove) {
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'chip-rm';
      rm.title = `Xóa ${basename(p)} khỏi danh sách`;
      rm.textContent = '×';
      rm.addEventListener('click', (e) => {
        e.stopPropagation();
        onRemove(idx, p);
      });
      span.appendChild(rm);
    }
    el.appendChild(span);
  });
}

function switchTab(tabName) {
  document.querySelectorAll('.nav-item').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === tabName);
  });
  document.querySelectorAll('.tab-panel').forEach((p) => {
    p.classList.toggle('active', p.id === `tab-${tabName}`);
  });
  if (tabName === 'gallery') refreshGallery();
  if (tabName === 'accounts') refreshProfiles();
}

document.querySelectorAll('.nav-item').forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

// ================= SEGMENTED & PILL GROUPS =================
function bindSegmented(groupId, onChange) {
  const group = $(groupId);
  group.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      group.querySelectorAll('.seg-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      onChange(btn.dataset.value);
    });
  });
}

function bindPills(groupId, hiddenInputId) {
  const group = $(groupId);
  group.querySelectorAll('.pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      group.querySelectorAll('.pill').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      $(hiddenInputId).value = btn.dataset.value;
    });
  });
}

bindSegmented('imgModeGroup', (val) => {
  state.imgMode = val;
  $('imgRefSection').classList.toggle('hidden', val !== 'i2i');
});

bindSegmented('vidModeGroup', (val) => {
  state.vidMode = val;
  $('vidI2vSection').classList.toggle('hidden', val !== 'i2v');
  $('vidR2vSection').classList.toggle('hidden', val !== 'r2v');
});

bindSegmented('gallerySectionGroup', (val) => {
  state.gallerySection = val;
  state.selectedMedia.clear();
  renderGallery();
});

bindPills('imgAspectPills', 'imgAspect');
bindPills('imgCountPills', 'imgCount');
bindPills('vidAspectPills', 'vidAspect');

// ================= LOADING STAGE WITH TIMER =================
function startStageLoading(stageId, label) {
  stopStageLoading();
  const stage = $(stageId);
  stage.classList.remove('has-media');
  const startMs = Date.now();
  const render = () => {
    const sec = Math.floor((Date.now() - startMs) / 1000);
    const mm = String(Math.floor(sec / 60)).padStart(2, '0');
    const ss = String(sec % 60).padStart(2, '0');
    stage.innerHTML = `
      <div class="stage-empty">
        <div class="spinner"></div>
        <p>${label}</p>
        <span>Đã chạy ${mm}:${ss} — vui lòng chờ trong giây lát</span>
      </div>
    `;
  };
  render();
  state.timerInterval = setInterval(render, 1000);
}

function stopStageLoading() {
  if (state.timerInterval) {
    clearInterval(state.timerInterval);
    state.timerInterval = null;
  }
}

// ================= SEND IMAGE TO I2V =================
function sendImageToVideoI2V(imagePath) {
  if (!imagePath) return;
  state.startFrame = imagePath;
  renderChips('startFrameChip', [imagePath]);
  // Switch video mode to i2v
  const group = $('vidModeGroup');
  group.querySelectorAll('.seg-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.value === 'i2v');
  });
  state.vidMode = 'i2v';
  $('vidI2vSection').classList.remove('hidden');
  $('vidR2vSection').classList.add('hidden');
  switchTab('video');
  showToast('Đã chọn ảnh làm Start Frame cho Video I2V', 'success');
}

// ================= FILE PICKERS =================
$('btnPickImgRefs').addEventListener('click', async () => {
  const files = await window.flowApi.selectFiles({ title: 'Chọn ảnh tham chiếu (I2I)', multi: true });
  if (files.length) {
    state.imgRefs = files;
    renderChips('imgRefList', state.imgRefs);
  }
});
$('btnClearImgRefs').addEventListener('click', () => {
  state.imgRefs = [];
  renderChips('imgRefList', []);
});

$('btnPickStartFrame').addEventListener('click', async () => {
  const files = await window.flowApi.selectFiles({ title: 'Chọn Start Frame', multi: false });
  if (files[0]) {
    state.startFrame = files[0];
    renderChips('startFrameChip', [state.startFrame]);
  }
});
$('btnClearStartFrame').addEventListener('click', () => {
  state.startFrame = '';
  renderChips('startFrameChip', []);
});

$('btnPickEndFrame').addEventListener('click', async () => {
  const files = await window.flowApi.selectFiles({ title: 'Chọn End Frame', multi: false });
  if (files[0]) {
    state.endFrame = files[0];
    renderChips('endFrameChip', [state.endFrame]);
  }
});
$('btnClearEndFrame').addEventListener('click', () => {
  state.endFrame = '';
  renderChips('endFrameChip', []);
});

$('btnPickVidRefs').addEventListener('click', async () => {
  const files = await window.flowApi.selectFiles({ title: 'Chọn ảnh tham chiếu R2V', multi: true });
  if (files.length) {
    state.vidRefs = files;
    renderChips('vidRefList', state.vidRefs);
  }
});
$('btnClearVidRefs').addEventListener('click', () => {
  state.vidRefs = [];
  renderChips('vidRefList', []);
});

// ================= CONFIG & PROFILES =================
async function loadInit() {
  state.config = await window.flowApi.getConfig();
  if (state.config.appVersion && $('appVersionBadge')) {
    $('appVersionBadge').textContent = `by Đường Thọ • v${state.config.appVersion}`;
  }
  $('settingsOutputDir').value = state.config.outputDir || '';
  $('settingsProxy').value = state.config.proxy || '';
  $('settingsBrowserVis').value = state.config.browserVisibility || 'auto';
  $('galleryPathHint').textContent = `Thư mục lưu: ${state.config.outputDir}`;

  if (window.flowApi.checkEnv) {
    const env = await window.flowApi.checkEnv();
    if (!env.hasGflow) {
      $('setupBanner').classList.remove('hidden');
      if (!env.hasChrome) {
        $('setupBannerText').textContent = 'Máy cần cài Google Chrome và lõi gflow-cli. Bấm nút bên phải để tự động cài lõi.';
      }
    } else if (env.needsCoreUpgrade) {
      $('setupBanner').classList.remove('hidden');
      if ($('setupBannerTitle')) {
        $('setupBannerTitle').textContent = `⚠️ Cần nâng cấp lõi Google Flow (hiện tại v${env.gflowVersion} → v${env.minGflowVersion}+)`;
      }
      $('setupBannerText').textContent = 'Lõi mới (v0.119.0+) bổ sung Nano Banana 3, ảnh full-size gốc, 14 tỷ lệ khung hình & sửa lỗi tạo dự án Flow mới. Bấm để nâng cấp trong ~1–2 phút.';
      $('btnInstallEngine').textContent = '⚡ Nâng cấp lõi ngay';
    }
  }
  await refreshProfiles();
  await refreshProjects();

  // Silently check GitHub Releases for newer app version
  checkForAppUpdate(true);
}

async function refreshProjects(selectId = null) {
  if (!window.flowApi.listProjects) return;
  const profile = $('globalProfileSelect').value || '';
  const res = await window.flowApi.listProjects(profile);
  state.projects = res.projects || [];

  const sel = $('globalProjectSelect');
  if (!sel) return;
  const prev = selectId !== null ? selectId : sel.value || state.config?.activeProjectId || '';
  sel.innerHTML = '<option value="">✨ Tự gom chung 1 dự án</option>';
  for (const p of state.projects) {
    const opt = document.createElement('option');
    opt.value = p.project_id;
    const label = (p.title || p.project_id.slice(0, 8)).slice(0, 28);
    opt.textContent = `${label} (${p.video_count || 0}v · ${p.image_count || 0}a)`;
    opt.title = `${p.title || ''} — ID: ${p.project_id}`;
    sel.appendChild(opt);
  }
  if (prev && state.projects.some((p) => p.project_id === prev)) {
    sel.value = prev;
  } else {
    sel.value = '';
  }
}

$('globalProjectSelect')?.addEventListener('change', async (e) => {
  const pid = e.target.value || '';
  state.config = await window.flowApi.saveConfig({ activeProjectId: pid });
  if (pid) {
    const found = state.projects.find((p) => p.project_id === pid);
    showToast(`Mọi ảnh/video sẽ gom vào dự án: ${found?.title || pid.slice(0, 8)}`, 'success');
  } else {
    showToast('Chế độ tự động gom chung vào 1 dự án mới cho đợt chạy tiếp theo', 'info');
  }
});

$('btnRefreshProjects')?.addEventListener('click', async () => {
  await refreshProjects();
  showToast(`Đã tải ${state.projects.length} dự án Flow`, 'info');
});

$('btnNewProject')?.addEventListener('click', async () => {
  const title = window.prompt('Nhập tên dự án Flow mới (mọi ảnh/video sau đó sẽ gom vào đây):', defaultSessionProjectTitle());
  if (!title || !title.trim()) return;
  const profile = $('globalProfileSelect').value || '';
  setStatus(`Đang tạo dự án "${title.trim()}" trên Google Flow...`, true);
  const res = await window.flowApi.createProject({ title: title.trim(), profile });
  setBusy(false);
  if (res.ok && res.projectId) {
    state.config = await window.flowApi.saveConfig({ activeProjectId: res.projectId });
    await refreshProjects(res.projectId);
    setStatus(`Đã tạo và chọn dự án "${title.trim()}"`);
    showToast(`Đã tạo dự án "${title.trim()}" — mọi cảnh mới sẽ vào chung đây!`, 'success');
  } else {
    setStatus('Tạo dự án không thành công');
    showToast(`Lỗi tạo dự án: ${extractErrorDetail(res)}`, 'error');
  }
});

let pendingUpdateInfo = null;

async function checkForAppUpdate(silent = false) {
  if (!window.flowApi.checkAppUpdate) return;
  const info = await window.flowApi.checkAppUpdate();
  if (!info.configured) {
    if (!silent) showToast('Chưa cấu hình GitHub repo cho cập nhật online', 'info');
    return;
  }
  if (!info.ok) {
    if (!silent) showToast(`Không kiểm tra được cập nhật (${info.error || 'mất mạng'})`, 'error');
    return;
  }
  if (info.hasUpdate) {
    pendingUpdateInfo = info;
    $('updateBannerTitle').textContent = `🚀 Đã có bản cập nhật mới v${info.latestVersion} (hiện tại v${info.currentVersion})`;
    if (info.notes && info.notes.trim()) {
      const shortNotes = info.notes.replace(/[#*`]/g, '').split(/\r?\n/).filter(Boolean).slice(0, 2).join(' • ');
      if (shortNotes) $('updateBannerText').textContent = shortNotes.slice(0, 180);
    }
    $('updateBanner').classList.remove('hidden');
    if (!silent) showToast(`Có phiên bản mới v${info.latestVersion}!`, 'success');
  } else if (!silent) {
    showToast(`Bạn đang dùng phiên bản mới nhất (v${info.currentVersion})`, 'success');
  }
}

$('btnCheckAppUpdate')?.addEventListener('click', () => checkForAppUpdate(false));
$('btnManualUpdate')?.addEventListener('click', () => {
  const url = pendingUpdateInfo?.downloadUrl || pendingUpdateInfo?.releaseUrl || 'https://github.com/trafvina-sketch/flowflow/releases/latest';
  window.flowApi.openExternal(url);
});
if (window.flowApi.onUpdateProgress) {
  window.flowApi.onUpdateProgress(({ downloaded, total, pct }) => {
    const mbDone = (downloaded / (1024 * 1024)).toFixed(1);
    const mbTotal = total > 0 ? (total / (1024 * 1024)).toFixed(1) : '?';
    const btn = $('btnDownloadUpdate');
    if (btn) btn.textContent = `⏳ Đang tải ${pct}% (${mbDone}/${mbTotal} MB)`;
    setStatus(`Đang tải bản cập nhật mới: ${pct}% (${mbDone}/${mbTotal} MB)...`, true);
  });
}
$('btnDownloadUpdate')?.addEventListener('click', async () => {
  if (!pendingUpdateInfo) return;
  const btn = $('btnDownloadUpdate');
  btn.disabled = true;
  btn.textContent = '⏳ Đang tải 0%...';
  setStatus('Đang tải bản cập nhật mới từ GitHub...', true);
  const res = await window.flowApi.downloadAppUpdate(pendingUpdateInfo);
  setBusy(false);
  if (res.ok) {
    if (res.restarting) {
      btn.textContent = '🔄 Đang cài đặt & khởi động lại...';
      setStatus('Đang thay file .exe mới và tự khởi động lại (chờ ~5 giây)...', true);
      showToast('Đã tải xong! Đang tự động thay bản mới và khởi động lại...', 'success');
    } else {
      btn.disabled = false;
      btn.textContent = '✅ Đã tải xong';
      showToast('Đã tải xong bản cập nhật mới trong thư mục Downloads!', 'success');
    }
  } else {
    btn.disabled = false;
    btn.textContent = '⬇ Thử lại';
    setStatus(`Lỗi tải cập nhật: ${res.error || ''}`, false);
    showToast(`Lỗi tải cập nhật: ${res.error || ''}`, 'error');
  }
});

$('btnInstallEngine')?.addEventListener('click', async () => {
  const btn = $('btnInstallEngine');
  btn.disabled = true;
  btn.textContent = '⏳ Đang cài đặt (~2 phút)...';
  $('consoleDrawer').classList.remove('collapsed');
  $('btnToggleLog').textContent = 'Thu gọn log ▼';
  setStatus('Đang tự động cài đặt uv + gflow-cli + Playwright Chromium...', true);
  const res = await window.flowApi.installEngine();
  setBusy(false);
  if (res.ok) {
    $('setupBanner').classList.add('hidden');
    setStatus('Cài đặt lõi hoàn tất! Bấm + Đăng nhập để bắt đầu.');
    showToast('Cài đặt lõi thành công! Bây giờ bạn có thể Đăng nhập và sử dụng.', 'success');
  } else {
    btn.disabled = false;
    btn.textContent = '⚡ Thử cài lại';
    setStatus('Cài đặt gặp lỗi — xem log kỹ thuật bên dưới');
    showToast('Cài đặt chưa hoàn tất, hãy kiểm tra kết nối mạng và thử lại', 'error');
  }
});

async function refreshProfiles() {
  const res = await window.flowApi.listProfiles();
  state.profiles = res.profiles || [];

  const sel = $('globalProfileSelect');
  sel.innerHTML = '';
  if (state.profiles.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = '(Chưa đăng nhập)';
    sel.appendChild(opt);
  } else {
    for (const p of state.profiles) {
      const opt = document.createElement('option');
      opt.value = p.name;
      opt.textContent = p.account ? `${p.name} (${p.account})` : p.name;
      sel.appendChild(opt);
    }
    if (state.config?.activeProfile && state.profiles.some((p) => p.name === state.config.activeProfile)) {
      sel.value = state.config.activeProfile;
    }
  }

  const table = $('profilesTable');
  table.innerHTML = '';
  if (state.profiles.length === 0) {
    table.innerHTML = '<div class="empty-state">Chưa có profile nào. Nhập tên profile ở trên rồi bấm "Mở Chrome Đăng Nhập".</div>';
    return;
  }

  for (const p of state.profiles) {
    const row = document.createElement('div');
    row.className = 'profile-row';
    const isActive = sel.value === p.name;
    row.innerHTML = `
      <div>
        <strong>${p.name}</strong> ${isActive ? '<span class="status-pill status-done">Đang dùng</span>' : ''}
        <div class="queue-sub">${p.account || 'Chưa xác thực email'}</div>
      </div>
      <div class="btn-group">
        <button class="btn btn-xs btn-soft" data-act="use" data-name="${p.name}">Chọn</button>
        <button class="btn btn-xs btn-soft" data-act="status" data-name="${p.name}">Kiểm tra</button>
        <button class="btn btn-xs btn-soft" data-act="credits" data-name="${p.name}">Credit</button>
        <button class="btn btn-xs btn-soft" data-act="open" data-name="${p.name}" title="Mở Chrome quản lý thủ công Flow">Mở Chrome</button>
        <button class="btn btn-xs btn-primary" data-act="relogin" data-name="${p.name}">Đăng nhập lại</button>
        <button class="btn btn-xs btn-danger" data-act="delete" data-name="${p.name}" title="Xóa tài khoản/profile cũ này">Xóa</button>
      </div>
    `;
    table.appendChild(row);
  }

  table.querySelectorAll('button').forEach((b) => {
    b.addEventListener('click', async () => {
      const name = b.dataset.name;
      const act = b.dataset.act;
      if (act === 'use') {
        await window.flowApi.useProfile(name);
        state.config.activeProfile = name;
        await refreshProfiles();
        showToast(`Đã chuyển sang profile "${name}"`, 'success');
      } else if (act === 'status') {
        setStatus(`Đang kiểm tra phiên profile "${name}"...`, true);
        const r = await window.flowApi.checkAuthStatus(name);
        setStatus(r.ok ? `Phiên "${name}" hợp lệ` : `Phiên "${name}" cần đăng nhập lại`, false);
        showToast(r.ok ? `Phiên "${name}" đang hoạt động tốt` : `Cần đăng nhập lại "${name}"`, r.ok ? 'success' : 'error');
      } else if (act === 'credits') {
        await checkCreditsFor(name);
      } else if (act === 'open') {
        showToast(`Đang mở Chrome profile "${name}" — hãy đóng cửa sổ đó trước khi tạo ảnh/video`, 'info');
        window.flowApi.openProfileBrowser?.(name);
      } else if (act === 'relogin') {
        await loginProfile(name);
      } else if (act === 'delete') {
        if (state.busy) {
          showToast('Vui lòng chờ hoặc hủy tác vụ đang chạy trước khi xóa tài khoản', 'error');
          return;
        }
        const target = state.profiles.find((x) => x.name === name);
        const label = target?.account ? `${name} (${target.account})` : name;
        if (!confirm(`Xóa tài khoản đã lưu "${label}"?\n\nToàn bộ cookie/phiên đăng nhập của profile này trên máy sẽ bị xóa (không ảnh hưởng ảnh/video đã tải về và tài khoản Google gốc).`)) {
          return;
        }
        const wasActive = $('globalProfileSelect').value === name || state.config?.activeProfile === name;
        setStatus(`Đang xóa profile "${name}"...`, true);
        const r = await window.flowApi.deleteProfile(name);
        setBusy(false);
        if (r.ok) {
          if (wasActive) {
            state.config.activeProfile = '';
            state.config.activeProjectId = '';
            $('creditNumber').textContent = '—';
          }
          await refreshProfiles();
          if (wasActive) {
            const nextProfile = $('globalProfileSelect').value || '';
            if (nextProfile) {
              await window.flowApi.useProfile(nextProfile);
              state.config.activeProfile = nextProfile;
            }
            await refreshProjects('');
          }
          setStatus(`Đã xóa profile "${name}"`, false);
          showToast(`Đã xóa tài khoản cũ "${label}"`, 'success');
        } else {
          const detail = extractErrorDetail(r);
          setStatus(`Không xóa được profile "${name}": ${detail}`, false);
          showToast(`Xóa thất bại (${detail}). Hãy đóng cửa sổ Chrome của profile này rồi thử lại.`, 'error');
        }
      }
    });
  });
}

$('globalProfileSelect').addEventListener('change', async (e) => {
  const name = e.target.value;
  await window.flowApi.useProfile(name);
  state.config.activeProfile = name;
  $('creditNumber').textContent = '—';
  await refreshProjects('');
});

async function loginProfile(profileName) {
  setStatus(`Đang mở Chrome đăng nhập profile "${profileName || 'default'}"...`, true);
  const proxy = $('settingsProxy').value.trim();
  const res = await window.flowApi.loginProfile({ profile: profileName || 'default', proxy });
  setStatus(res.ok ? 'Đăng nhập thành công!' : 'Đăng nhập chưa hoàn tất', false);
  await refreshProfiles();
  if (res.ok) {
    showToast('Đăng nhập Google Flow thành công!', 'success');
    await checkCreditsFor(profileName || 'default');
  } else {
    showToast('Đăng nhập không thành công — mở log kỹ thuật để xem chi tiết', 'error');
  }
}

async function checkCreditsFor(profileName) {
  setStatus('Đang kiểm tra số dư Flow credits...', true);
  const res = await window.flowApi.checkCredits(profileName);
  setStatus('Sẵn sàng', false);
  const out = res.stdout || '';
  const m = out.match(/Credits:\s*([\d,]+)/i);
  if (m) {
    const num = Number(m[1].replace(/,/g, ''));
    $('creditNumber').textContent = isNaN(num) ? m[1] : num.toLocaleString('en-US');
    showToast(`Số dư hiện tại: ${$('creditNumber').textContent} credits`, 'success');
  } else if (res.ok) {
    $('creditNumber').textContent = out.trim().slice(0, 24) || 'OK';
  } else {
    showToast('Không đọc được credit — hãy kiểm tra đăng nhập', 'error');
  }
}

$('btnQuickLogin').addEventListener('click', () => {
  const current = $('globalProfileSelect').value || 'default';
  loginProfile(current);
});
$('btnQuickCredits').addEventListener('click', () => {
  checkCreditsFor($('globalProfileSelect').value || '');
});
$('btnLoginNewProfile').addEventListener('click', () => {
  const name = $('newProfileName').value.trim() || 'default';
  loginProfile(name);
});
$('btnRefreshProfiles').addEventListener('click', refreshProfiles);

$('btnPickOutputDir').addEventListener('click', async () => {
  const folder = await window.flowApi.selectFolder();
  if (folder) $('settingsOutputDir').value = folder;
});
$('btnSaveSettings').addEventListener('click', async () => {
  state.config = await window.flowApi.saveConfig({
    outputDir: $('settingsOutputDir').value.trim(),
    proxy: $('settingsProxy').value.trim(),
    browserVisibility: $('settingsBrowserVis').value,
  });
  $('galleryPathHint').textContent = `Thư mục lưu: ${state.config.outputDir}`;
  showToast('Đã lưu cài đặt thành công', 'success');
});

$('btnRunDoctor').addEventListener('click', async () => {
  setStatus('Đang kiểm tra hệ thống (gflow doctor)...', true);
  await window.flowApi.runDoctor();
  setStatus('Đã chạy xong gflow doctor (mở log để xem)', false);
  $('consoleDrawer').classList.remove('collapsed');
  $('btnToggleLog').textContent = 'Thu gọn log ▼';
});
$('btnUpdateGflow').addEventListener('click', async () => {
  setStatus('Đang cập nhật gflow-cli...', true);
  const r = await window.flowApi.updateGflow();
  setStatus(r.ok ? 'Cập nhật hoàn tất' : 'Cập nhật gặp lỗi', false);
  showToast(r.ok ? 'Đã cập nhật gflow-cli' : 'Cập nhật thất bại', r.ok ? 'success' : 'error');
});

$('btnOpenOutput').addEventListener('click', () => window.flowApi.openPath(state.config?.outputDir));
$('btnGalleryOpenDir').addEventListener('click', () => window.flowApi.openPath(state.config?.outputDir));

// Contact card external links & copy phone
document.querySelectorAll('[data-url]').forEach((el) => {
  el.addEventListener('click', () => window.flowApi.openExternal(el.dataset.url));
});
$('btnCopyPhone')?.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText('0934415387');
    showToast('Đã sao chép SĐT: 0934415387', 'success');
  } catch (_e) {
    showToast('SĐT Đường Thọ: 0934 415 387', 'info');
  }
});

// ================= IMAGE GENERATION =================
function getImagePayload() {
  const prompt = $('imgPrompt').value.trim();
  if (!prompt) {
    showToast('Vui lòng nhập mô tả ảnh (Prompt)', 'error');
    return null;
  }
  if (state.imgMode === 'i2i' && state.imgRefs.length === 0) {
    showToast('Chế độ I2I cần chọn ít nhất 1 ảnh tham chiếu', 'error');
    return null;
  }
  const projectId = $('globalProjectSelect')?.value || '';
  return {
    kind: 'image',
    mode: state.imgMode,
    prompt,
    refs: [...state.imgRefs],
    model: $('imgModel').value,
    aspect: $('imgAspect').value,
    count: Number($('imgCount').value),
    profile: $('globalProfileSelect').value || '',
    projectId,
    projectTitle: projectId ? '' : defaultSessionProjectTitle(),
  };
}

$('btnGenImage').addEventListener('click', async () => {
  const payload = getImagePayload();
  if (!payload) return;
  setStatus('Đang tạo ảnh trên Google Flow...', true);
  startStageLoading('imgPreviewStage', 'Đang tạo ảnh AI...');
  let res = await window.flowApi.generateImage(payload);

  // Nếu chạy ẩn (auto) mà bị Google chặn Unusual Activity -> tự chờ 5s rồi thử lại bằng Chrome hiện cửa sổ (headed)
  const errRaw = `${res.stderr || ''}\n${extractErrorDetail(res)}`;
  if (!res.ok && /PUBLIC_ERROR_UNUSUAL_ACTIVITY|UNUSUAL_ACTIVITY/i.test(errRaw)) {
    setStatus('Bị Unusual Activity khi chạy ẩn — đang tự thử lại bằng Chrome hiện cửa sổ...', true);
    startStageLoading('imgPreviewStage', 'Đang thử lại bằng Chrome thật...');
    await new Promise((r) => setTimeout(r, 5000));
    const retryPayload = {
      ...payload,
      projectId: payload.projectId || res.projectId || '',
      projectTitle: payload.projectId || res.projectId ? '' : payload.projectTitle,
      browserVisibility: 'headed',
    };
    res = await window.flowApi.generateImage(retryPayload);
  }

  stopStageLoading();
  setBusy(false);

  if (!payload.projectId && res.projectId) {
    state.config = await window.flowApi.saveConfig({ activeProjectId: res.projectId });
    await refreshProjects(res.projectId);
  }

  if (res.ok) {
    setStatus('Tạo ảnh thành công!');
    showToast('Tạo ảnh thành công!', 'success');
    await showLatestPreview('image', res.savedFiles?.[0]);
  } else {
    const detail = extractErrorDetail(res);
    const isSelectorOrTimeout = res.code === 23 || /TimeoutError|aspect-ratio|picker/i.test(`${res.stderr || ''}\n${detail}`);
    setStatus(`Tạo ảnh gặp lỗi: ${detail}`);
    $('imgPreviewStage').innerHTML = `
      <div class="stage-empty">
        <div class="stage-icon" style="color:var(--danger);">!</div>
        <p>Tạo ảnh không thành công</p>
        <span style="max-width:90%;color:#ff9b9e;">${detail}</span>
        ${
          isSelectorOrTimeout
            ? '<span style="max-width:90%;color:#a9beff;margin-top:6px;">💡 Mẹo: Vào tab <b>Tài Khoản & Cài Đặt</b> → bấm <b>⬆ Cập nhật gflow-cli</b> để đồng bộ giao diện Google Flow mới nhất.</span>'
            : ''
        }
      </div>
    `;
    showToast(`Lỗi tạo ảnh: ${detail}`, 'error');
  }
});

$('btnAddImgToBatch').addEventListener('click', () => {
  const payload = getImagePayload();
  if (!payload) return;
  const stt = state.queue.length + (Number($('batchStartNum')?.value) || 1);
  payload.filePrefix = buildSceneFilePrefix(stt, $('batchFilePrefix')?.value || 'Scene', payload.prompt, '');
  enqueueJob(payload);
  showToast(`Đã thêm ảnh (${payload.filePrefix}) vào Hàng Loạt`, 'success');
});

$('btnUseImgForVideo').addEventListener('click', () => sendImageToVideoI2V(state.latestImagePath));
$('btnOpenLatestImg').addEventListener('click', () => window.flowApi.openPath(state.latestImagePath));

// ================= VIDEO GENERATION =================
function getVideoPayload() {
  const prompt = $('vidPrompt').value.trim();
  if (!prompt) {
    showToast('Vui lòng nhập mô tả chuyển động (Prompt)', 'error');
    return null;
  }
  if (state.vidMode === 'i2v' && !state.startFrame) {
    showToast('Chế độ I2V cần chọn Ảnh bắt đầu (Start Frame)', 'error');
    return null;
  }
  if (state.vidMode === 'r2v' && state.vidRefs.length === 0) {
    showToast('Chế độ R2V cần chọn ít nhất 1 ảnh tham chiếu', 'error');
    return null;
  }
  const vidModel = $('vidModel').value;
  const vidDuration = $('vidDuration').value;
  if (vidModel.startsWith('veo') && vidDuration && !['4', '6', '8'].includes(vidDuration)) {
    showToast('Veo 3.1 Lite chỉ hỗ trợ 4, 6 hoặc 8 giây (chọn Omni 1.2 Flash cho 3–15s)', 'error');
    return null;
  }
  const projectId = $('globalProjectSelect')?.value || '';
  return {
    kind: 'video',
    mode: state.vidMode,
    prompt,
    initialFrame: state.startFrame,
    endFrame: state.endFrame,
    refs: [...state.vidRefs],
    model: vidModel,
    aspect: $('vidAspect').value,
    duration: vidDuration,
    resolution: $('vidResolution').value,
    count: Number($('vidCount').value),
    maxCredits: $('vidMaxCredits').value.trim(),
    browserVisibility: $('vidBrowserVis').value,
    profile: $('globalProfileSelect').value || '',
    projectId,
    projectTitle: projectId ? '' : defaultSessionProjectTitle(),
  };
}

$('btnGenVideo').addEventListener('click', async () => {
  const payload = getVideoPayload();
  if (!payload) return;
  setStatus('Đang tạo video trên Google Flow (Veo/Omni)...', true);
  startStageLoading('vidPreviewStage', 'Đang dựng video AI...');
  const res = await window.flowApi.generateVideo(payload);
  stopStageLoading();
  setBusy(false);

  if (!payload.projectId && res.projectId) {
    state.config = await window.flowApi.saveConfig({ activeProjectId: res.projectId });
    await refreshProjects(res.projectId);
  }

  if (res.ok) {
    setStatus('Tạo video thành công!');
    showToast('Tạo video thành công!', 'success');
    await showLatestPreview('video', res.savedFiles?.[0]);
  } else {
    const detail = extractErrorDetail(res);
    setStatus(`Tạo video gặp lỗi: ${detail}`);
    $('vidPreviewStage').innerHTML = `
      <div class="stage-empty">
        <div class="stage-icon" style="color:var(--danger);">!</div>
        <p>Tạo video không thành công</p>
        <span style="max-width:90%;color:#ff9b9e;">${detail}</span>
      </div>
    `;
    showToast(`Lỗi tạo video: ${detail}`, 'error');
  }
});

$('btnAddVidToBatch').addEventListener('click', () => {
  const payload = getVideoPayload();
  if (!payload) return;
  const stt = state.queue.length + (Number($('batchStartNum')?.value) || 1);
  payload.filePrefix = buildSceneFilePrefix(
    stt,
    $('batchFilePrefix')?.value || 'Scene',
    payload.prompt,
    payload.mode === 'i2v' ? payload.initialFrame : ''
  );
  enqueueJob(payload);
  showToast(`Đã thêm video (${payload.filePrefix}) vào Hàng Loạt`, 'success');
});

$('btnOpenLatestVid').addEventListener('click', () => window.flowApi.openPath(state.latestVideoPath));

async function showLatestPreview(mediaType, explicitPath = '') {
  let targetPath = explicitPath;
  let targetName = explicitPath ? basename(explicitPath) : '';
  if (!targetPath) {
    const items = await window.flowApi.scanGallery(state.config?.outputDir);
    const latest = items.find((i) => i.type === mediaType);
    if (!latest) return;
    targetPath = latest.path;
    targetName = latest.name;
  }

  if (mediaType === 'image') {
    state.latestImagePath = targetPath;
    const stage = $('imgPreviewStage');
    stage.classList.add('has-media');
    stage.innerHTML = `<img src="${toFileUrl(targetPath)}" alt="${targetName}" />`;
    $('imgPreviewActions').classList.remove('hidden');
  } else {
    state.latestVideoPath = targetPath;
    const stage = $('vidPreviewStage');
    stage.classList.add('has-media');
    stage.innerHTML = `<video src="${toFileUrl(targetPath)}" controls autoplay loop></video>`;
    $('vidPreviewActions').classList.remove('hidden');
  }
}

// ================= BATCH QUEUE =================
function enqueueJob(payload) {
  state.queue.push({
    id: Date.now() + Math.random(),
    payload,
    status: 'pending',
    note: '',
  });
  renderQueue();
}

function renderQueue() {
  const list = $('batchQueueList');
  const doneCount = state.queue.filter((q) => q.status === 'done').length;
  $('batchCountBadge').textContent = state.queue.length;
  $('queueProgressText').textContent = `${doneCount} / ${state.queue.length} hoàn tất`;

  if (state.queue.length === 0) {
    list.innerHTML = '<div class="empty-state">Chưa có tác vụ nào trong hàng đợi.</div>';
    return;
  }

  const labelMap = {
    pending: ['Chờ chạy', 'status-pending'],
    running: ['Đang chạy...', 'status-running'],
    done: ['Hoàn tất', 'status-done'],
    error: ['Lỗi', 'status-error'],
  };

  list.innerHTML = '';
  state.queue.forEach((item, idx) => {
    const [lbl, cls] = labelMap[item.status] || labelMap.pending;
    const row = document.createElement('div');
    row.className = 'queue-item';
    const tag = item.payload.filePrefix ? `<span class="scene-tag">${escapeHtml(item.payload.filePrefix)}</span>` : '';
    const refNames = (item.payload.refs || []).map(basename);
    const refPreview =
      refNames.length > 0
        ? ` • ${refNames.length} ảnh ref: ${escapeHtml(refNames.slice(0, 4).join(', '))}${refNames.length > 4 ? ` (+${refNames.length - 4})` : ''}`
        : '';
    const extraInfo =
      item.payload.mode === 'i2v' && item.payload.initialFrame
        ? ` • Ảnh: ${escapeHtml(basename(item.payload.initialFrame))}`
        : (item.payload.mode === 'r2v' || item.payload.mode === 'i2i') && refNames.length
          ? refPreview
          : '';
    const fullRefTitle = refNames.length ? ` title="Ảnh ref: ${escapeHtml(refNames.join(', '))}"` : '';
    row.innerHTML = `
      <div class="queue-meta"${fullRefTitle}>
        <div class="queue-prompt">${tag}#${idx + 1} [${item.payload.kind === 'image' ? 'ẢNH' : 'VIDEO'}:${item.payload.mode.toUpperCase()}] ${escapeHtml(item.payload.prompt)}</div>
        <div class="queue-sub">Model: ${escapeHtml(item.payload.model)} • Tỷ lệ: ${escapeHtml(item.payload.aspect)}${extraInfo}${item.note ? ' • ' + escapeHtml(item.note) : ''}</div>
      </div>
      <span class="status-pill ${cls}">${lbl}</span>
      <button class="btn btn-xs btn-ghost" data-rm="${item.id}" ${item.status === 'running' ? 'disabled' : ''}>✕</button>
    `;
    list.appendChild(row);
  });

  list.querySelectorAll('button[data-rm]').forEach((b) => {
    b.addEventListener('click', () => {
      const id = Number(b.dataset.rm);
      state.queue = state.queue.filter((q) => q.id !== id);
      renderQueue();
    });
  });
}

$('btnImportTxt').addEventListener('click', async () => {
  const files = await window.flowApi.selectFiles({
    title: 'Chọn file TXT hoặc CSV chứa danh sách prompt',
    multi: false,
    filters: [{ name: 'Text / CSV', extensions: ['txt', 'csv'] }],
  });
  if (!files[0]) return;
  const content = await window.flowApi.readTextFile(files[0]);
  $('batchPromptsInput').value = content;
  showToast('Đã nạp nội dung từ file', 'success');
});

function updateBatchRefHint() {
  const countEl = $('batchRefCount');
  if (countEl) countEl.textContent = state.batchRefs.length;
  const hintEl = $('batchRefHint');
  if (!hintEl) return;
  const batchType = $('batchType').value;
  const model = $('batchModel').value;
  const mode = $('batchRefMatchMode')?.value || 'auto-match';
  const maxRefs = getMaxRefsForBatchModel(batchType, model);
  if (mode === 'auto-match') {
    hintEl.textContent = `Kho chứa không giới hạn (đã nạp ${state.batchRefs.length} ảnh). Khi thêm hàng đợi, mỗi prompt tự khớp tối đa ${maxRefs} ảnh theo tên file hoặc @Tag (VD: CHAR_BA_HANH, @BG_NHA_GO).`;
  } else {
    hintEl.textContent = `Đang bật chế độ gắn toàn bộ kho vào MỌI prompt — model ${model} giới hạn tối đa ${maxRefs} ảnh/prompt (hiện đang có ${state.batchRefs.length} ảnh).`;
  }
}

function renderBatchRefChips() {
  renderChips('batchRefChips', state.batchRefs, (idx) => {
    state.batchRefs.splice(idx, 1);
    renderBatchRefChips();
  });
  updateBatchRefHint();
}

function updateBatchTypeUI() {
  const val = $('batchType').value;
  const isI2v = val === 'video-i2v';
  const isRefMode = val === 'video-r2v' || val === 'image-i2i';
  const isVideo = val.startsWith('video');

  $('batchI2vPicker').classList.toggle('hidden', !isI2v);
  $('batchRefPicker').classList.toggle('hidden', !isRefMode);
  $('batchVideoOpts').classList.toggle('hidden', !isVideo);

  if (val === 'video-r2v') {
    $('batchPromptLabel').textContent = 'Danh sách Prompt cho từng cảnh R2V (mỗi dòng 1 cảnh — tự đánh STT / Scene & tự khớp ảnh ref)';
    $('batchModel').value = 'omni-1.2-flash';
  } else if (val === 'image-i2i') {
    $('batchPromptLabel').textContent = 'Danh sách Prompt cho từng cảnh I2I (mỗi dòng 1 cảnh — tự đánh STT / Scene & tự khớp ảnh ref)';
    $('batchModel').value = 'nano2';
  } else if (isI2v) {
    $('batchPromptLabel').textContent = 'Prompt chuyển động (nhập 1 dòng dùng chung cho mọi ảnh, hoặc nhiều dòng tương ứng từng ảnh)';
    $('batchModel').value = 'veo-lite';
  } else if (val === 'video-t2v') {
    $('batchPromptLabel').textContent = 'Danh sách Prompt Video theo từng cảnh (mỗi dòng 1 cảnh — tự đánh STT / Scene)';
    $('batchModel').value = 'veo-lite';
  } else {
    $('batchPromptLabel').textContent = 'Danh sách Prompt Ảnh theo từng cảnh (mỗi dòng 1 cảnh — tự đánh STT / Scene)';
    $('batchModel').value = 'nano2';
  }
  updateBatchRefHint();
}

$('batchType').addEventListener('change', updateBatchTypeUI);
$('batchModel').addEventListener('change', updateBatchRefHint);
$('batchRefMatchMode')?.addEventListener('change', updateBatchRefHint);

$('btnPickBatchImages').addEventListener('click', async () => {
  const files = await window.flowApi.selectFiles({ title: 'Chọn nhiều ảnh để tạo Video I2V hàng loạt', multi: true });
  if (files.length) {
    // Natural numeric sort so Scene_1, Scene_2, ..., Scene_10 stay in exact order
    files.sort((a, b) => basename(a).localeCompare(basename(b), undefined, { numeric: true, sensitivity: 'base' }));
    state.batchImages = files;
    renderChips('batchImageChips', state.batchImages);
    showToast(`Đã chọn ${files.length} ảnh (đã sắp xếp theo thứ tự STT)`, 'success');
  }
});
$('btnClearBatchImages').addEventListener('click', () => {
  state.batchImages = [];
  renderChips('batchImageChips', []);
});

function addPathsToBatchRefs(newPaths) {
  if (!newPaths || !newPaths.length) return;
  const before = state.batchRefs.length;
  state.batchRefs = mergeUniquePaths(state.batchRefs, newPaths);
  const addedCount = state.batchRefs.length - before;
  renderBatchRefChips();
  showToast(
    addedCount > 0
      ? `Đã thêm ${addedCount} ảnh vào kho tham chiếu (tổng: ${state.batchRefs.length} ảnh)`
      : `Các ảnh này đã có sẵn trong kho (${state.batchRefs.length} ảnh)`,
    'success'
  );
}

const batchRefDropzone = $('btnPickBatchRefs');
batchRefDropzone.addEventListener('click', async () => {
  const files = await window.flowApi.selectFiles({ title: 'Thêm ảnh vào kho tham chiếu (R2V / I2I — không giới hạn số lượng)', multi: true });
  addPathsToBatchRefs(files);
});
batchRefDropzone.addEventListener('dragover', (e) => {
  e.preventDefault();
  batchRefDropzone.classList.add('drag-over');
});
batchRefDropzone.addEventListener('dragleave', () => {
  batchRefDropzone.classList.remove('drag-over');
});
batchRefDropzone.addEventListener('drop', async (e) => {
  e.preventDefault();
  batchRefDropzone.classList.remove('drag-over');
  const fileList = Array.from(e.dataTransfer?.files || []).filter((f) =>
    /\.(png|jpe?g|webp|gif)$/i.test(f.name || '')
  );
  if (!fileList.length) {
    showToast('Vui lòng kéo thả tệp ảnh (.png, .jpg, .webp, .gif)', 'error');
    return;
  }
  if (typeof window.flowApi.getPathForFile === 'function') {
    const paths = fileList.map((f) => window.flowApi.getPathForFile(f)).filter(Boolean);
    addPathsToBatchRefs(paths);
  } else if (typeof window.flowApi.uploadDroppedFiles === 'function') {
    try {
      showToast(`Đang nạp ${fileList.length} ảnh vào kho...`, 'info');
      const paths = await window.flowApi.uploadDroppedFiles(fileList);
      addPathsToBatchRefs(paths);
    } catch (err) {
      showToast(`Lỗi nạp ảnh vào kho: ${err.message || err}`, 'error');
    }
  }
});
$('btnClearBatchRefs').addEventListener('click', () => {
  state.batchRefs = [];
  renderBatchRefChips();
});

$('btnEnqueuePrompts').addEventListener('click', () => {
  const raw = $('batchPromptsInput').value;
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));

  const batchType = $('batchType').value;
  const model = $('batchModel').value;
  const aspect = $('batchAspect').value;
  const count = Number($('batchCountPerJob').value) || 1;
  const repeat = Number($('batchRepeat').value) || 1;
  const duration = $('batchDuration')?.value || '';
  const resolution = $('batchResolution')?.value || '';
  const filePfx = $('batchFilePrefix')?.value.trim() || 'Scene';
  const startNum = Math.max(1, Number($('batchStartNum')?.value) || 1);
  const maxCredits = $('batchMaxCredits')?.value.trim() || '';
  const profile = $('globalProfileSelect').value || '';

  const isVideoBatch = batchType.startsWith('video');
  const isVideoModel = model.startsWith('veo') || model.startsWith('omni');
  if (isVideoBatch && !isVideoModel) {
    showToast('Vui lòng chọn model Video (veo-lite hoặc omni-1.2-flash)', 'error');
    return;
  }
  if (!isVideoBatch && isVideoModel) {
    showToast('Vui lòng chọn model Ảnh (nano2, nano3, nano2-lite hoặc nano-pro)', 'error');
    return;
  }
  if (isVideoBatch && aspect !== '9:16' && aspect !== '16:9') {
    showToast('Video chỉ hỗ trợ tỷ lệ 9:16 hoặc 16:9 — vui lòng chọn lại tỷ lệ', 'error');
    return;
  }
  if (isVideoBatch && model.startsWith('veo') && duration && !['4', '6', '8'].includes(duration)) {
    showToast('Veo 3.1 Lite chỉ hỗ trợ 4, 6 hoặc 8 giây (chọn Omni 1.2 Flash cho 3–15s)', 'error');
    return;
  }

  if (batchType === 'video-i2v') {
    if (!state.batchImages.length) {
      showToast('Vui lòng chọn ít nhất 1 ảnh đầu vào cho Video I2V hàng loạt', 'error');
      return;
    }
    if (!lines.length) {
      showToast('Vui lòng nhập ít nhất 1 prompt chuyển động', 'error');
      return;
    }
    let added = 0;
    state.batchImages.forEach((imgPath, idx) => {
      const prompt = lines[idx] || lines[0];
      const stt = startNum + idx;
      for (let r = 0; r < repeat; r++) {
        const filePrefix = buildSceneFilePrefix(stt, filePfx, prompt, imgPath, r, repeat);
        enqueueJob({
          kind: 'video',
          mode: 'i2v',
          initialFrame: imgPath,
          prompt,
          model,
          aspect,
          duration,
          resolution,
          count,
          maxCredits,
          profile,
          filePrefix,
        });
        added++;
      }
    });
    showToast(`Đã thêm ${added} tác vụ Video I2V (tự đặt tên theo STT/Scene)`, 'success');
    return;
  }

  if (batchType === 'video-r2v' || batchType === 'image-i2i') {
    const isVideoR2v = batchType === 'video-r2v';
    const refMatchMode = $('batchRefMatchMode')?.value || 'auto-match';
    const maxRefs = getMaxRefsForBatchModel(batchType, model);

    if (!state.batchRefs.length) {
      showToast(`Vui lòng thêm ít nhất 1 ảnh vào kho tham chiếu cho ${isVideoR2v ? 'Video R2V' : 'Ảnh I2I'}`, 'error');
      return;
    }
    if (!lines.length) {
      showToast('Vui lòng nhập danh sách prompt cho từng cảnh', 'error');
      return;
    }

    // Chỉ kiểm tra giới hạn theo TỔNG KHO khi người dùng chọn chế độ gắn tất cả ảnh vào MỌI prompt
    if (refMatchMode === 'shared-all' && state.batchRefs.length > maxRefs) {
      showToast(
        `Chế độ "Gắn tất cả" chỉ hỗ trợ tối đa ${maxRefs} ảnh/prompt cho model ${model} (kho đang có ${state.batchRefs.length} ảnh). Hãy chuyển sang "Tự khớp ảnh theo tên / @Tag" để dùng kho không giới hạn!`,
        'error'
      );
      return;
    }

    let added = 0;
    let refSceneCount = 0;
    let fallbackSceneCount = 0;
    const overLimitScenes = [];

    lines.forEach((prompt, idx) => {
      const stt = startNum + idx;
      const matchedRefs =
        refMatchMode === 'auto-match'
          ? (window.RefMatcher ? window.RefMatcher.matchRefsForPrompt(prompt, state.batchRefs) : [...state.batchRefs])
          : [...state.batchRefs];

      if (matchedRefs.length > maxRefs) {
        const previewLabel = buildSceneFilePrefix(stt, filePfx, prompt, '', 0, 1);
        overLimitScenes.push(`${previewLabel} (${matchedRefs.length}/${maxRefs} ảnh)`);
        return;
      }

      const useRefMode = matchedRefs.length > 0;
      if (useRefMode) refSceneCount++;
      else fallbackSceneCount++;

      for (let r = 0; r < repeat; r++) {
        const filePrefix = buildSceneFilePrefix(stt, filePfx, prompt, '', r, repeat);
        enqueueJob({
          kind: isVideoR2v ? 'video' : 'image',
          mode: isVideoR2v ? (useRefMode ? 'r2v' : 't2v') : (useRefMode ? 'i2i' : 't2i'),
          refs: matchedRefs,
          prompt,
          model,
          aspect,
          duration: isVideoR2v ? duration : '',
          resolution: isVideoR2v ? resolution : '',
          maxCredits: isVideoR2v ? maxCredits : '',
          count,
          profile,
          filePrefix,
        });
        added++;
      }
    });

    if (added > 0 && overLimitScenes.length === 0) {
      $('batchPromptsInput').value = '';
    }
    if (overLimitScenes.length > 0) {
      showToast(
        `Đã thêm ${added} cảnh hợp lệ. Bỏ qua ${overLimitScenes.length} cảnh vượt giới hạn ${maxRefs} ảnh ref/prompt: ${overLimitScenes.slice(0, 3).join(', ')}`,
        'error'
      );
    } else {
      const modeLbl = isVideoR2v ? 'R2V' : 'I2I';
      const fallbackLbl = isVideoR2v ? 'T2V' : 'T2I';
      const detail =
        fallbackSceneCount > 0
          ? ` (${refSceneCount} cảnh ${modeLbl} khớp ảnh ref, ${fallbackSceneCount} cảnh không khớp → chạy ${fallbackLbl})`
          : ` (tự khớp đúng ảnh ref từ kho ${state.batchRefs.length} ảnh)`;
      showToast(`Đã thêm ${added} tác vụ ${isVideoR2v ? 'Video' : 'Ảnh'}${detail}`, 'success');
    }
    return;
  }

  if (!lines.length) {
    showToast('Chưa có dòng prompt nào để thêm', 'error');
    return;
  }

  const isImg = batchType.startsWith('image');
  let added = 0;
  lines.forEach((prompt, idx) => {
    const stt = startNum + idx;
    for (let r = 0; r < repeat; r++) {
      const filePrefix = buildSceneFilePrefix(stt, filePfx, prompt, '', r, repeat);
      enqueueJob({
        kind: isImg ? 'image' : 'video',
        mode: isImg ? 't2i' : 't2v',
        prompt,
        model,
        aspect,
        duration: isImg ? '' : duration,
        resolution: isImg ? '' : resolution,
        maxCredits: isImg ? '' : maxCredits,
        count,
        profile,
        filePrefix,
      });
      added++;
    }
  });
  $('batchPromptsInput').value = '';
  showToast(`Đã thêm ${added} tác vụ (tự đặt tên theo STT/Scene) vào hàng đợi`, 'success');
});

$('btnRetryFailedBatch').addEventListener('click', () => {
  let reset = 0;
  for (const item of state.queue) {
    if (item.status === 'error') {
      item.status = 'pending';
      item.note = '';
      reset++;
    }
  }
  renderQueue();
  if (reset > 0) {
    showToast(`Đã đặt lại ${reset} mục lỗi — bấm "Bắt đầu chạy SLL" để chạy lại`, 'success');
  } else {
    showToast('Không có mục nào bị lỗi trong hàng đợi', 'info');
  }
});

$('btnStartBatch').addEventListener('click', async () => {
  if (state.batchRunning) return;
  const pending = state.queue.filter((q) => q.status === 'pending' || q.status === 'error');
  if (!pending.length) {
    showToast('Không có tác vụ nào đang chờ chạy', 'error');
    return;
  }

  state.batchRunning = true;
  state.batchStopRequested = false;
  $('btnStartBatch').classList.add('hidden');
  $('btnStopBatch').classList.remove('hidden');

  const delaySec = Math.max(0, Number($('batchDelay').value) || 8);
  const batchVis = $('batchBrowserVis')?.value || 'headed';
  const batchStrategy = $('batchRunStrategy')?.value || 'single-session';
  const profile = $('globalProfileSelect').value || '';

  // =========================================================================
  // BƯỚC 1: KHÓA CỨNG 1 DỰ ÁN DUY NHẤT TRƯỚC KHI CHẠY (KHÔNG BAO GIỜ TẠO RÁC)
  // =========================================================================
  await refreshProjects();
  const customBatchTitle = $('batchProjectTitle')?.value.trim() || '';
  let sharedProjectId = '';
  let sharedTitle = '';

  if (customBatchTitle) {
    // Nếu tên dự án này ĐÃ TỒN TẠI trên Flow -> DÙNG LẠI LUÔN (tránh tạo trùng t0, t0, t0!)
    const matchByTitle = state.projects.find(
      (p) => (p.title || '').trim().toLowerCase() === customBatchTitle.toLowerCase()
    );
    if (matchByTitle) {
      sharedProjectId = matchByTitle.project_id;
      sharedTitle = matchByTitle.title || customBatchTitle;
      state.config = await window.flowApi.saveConfig({ activeProjectId: sharedProjectId });
      await refreshProjects(sharedProjectId);
      if ($('batchProjectTitle')) $('batchProjectTitle').value = '';
    } else {
      sharedTitle = customBatchTitle;
    }
  } else {
    sharedProjectId = $('globalProjectSelect')?.value || '';
    if (sharedProjectId) {
      const found = state.projects.find((p) => p.project_id === sharedProjectId);
      sharedTitle = found?.title || sharedProjectId.slice(0, 8);
    } else {
      sharedTitle = defaultSessionProjectTitle();
    }
  }

  const tagEl = $('batchActiveProjectTag');
  if (!sharedProjectId) {
    // Tạo ĐÚNG 1 DỰ ÁN DUY NHẤT trước khi chạy cảnh đầu tiên -> 100% không tạo thêm dự án rác kể cả khi lỗi/retry!
    setStatus(`Đang tạo 1 dự án chung "${sharedTitle}" trên Google Flow...`, true);
    if (tagEl) {
      tagEl.classList.remove('hidden');
      tagEl.textContent = `📁 Đang tạo 1 dự án chung: ${sharedTitle}...`;
    }
    const created = await window.flowApi.createProject({ title: sharedTitle, profile });
    setBusy(false);
    if (created.projectId) {
      sharedProjectId = created.projectId;
      state.config = await window.flowApi.saveConfig({ activeProjectId: sharedProjectId });
      await refreshProjects(sharedProjectId);
      if ($('batchProjectTitle')) $('batchProjectTitle').value = '';
    } else {
      state.batchRunning = false;
      $('btnStartBatch').classList.remove('hidden');
      $('btnStopBatch').classList.add('hidden');
      const errMsg = extractErrorDetail(created);
      setStatus(`Không tạo được dự án chung: ${errMsg}`, false);
      showToast(`Chưa tạo được dự án chung (${errMsg}). Hãy kiểm tra đăng nhập hoặc chọn 1 dự án có sẵn ở thanh bên.`, 'error');
      return;
    }
  }

  if (tagEl) {
    tagEl.classList.remove('hidden');
    tagEl.textContent = `📁 Khóa cứng 1 dự án: ${sharedTitle}`;
  }

  // =========================================================================
  // BƯỚC 2: CHẠY ẢNH SLL CHUNG 1 PHIÊN CHROME (gflow run) — NHANH & CHỐNG WAF
  // =========================================================================
  const allSingleSessionImageEligible =
    batchStrategy === 'single-session' &&
    window.flowApi.runImageBatch &&
    pending.length >= 2 &&
    pending.every(
      (q) =>
        q.payload.kind === 'image' &&
        (q.payload.mode === 't2i' || (q.payload.mode === 'i2i' && (q.payload.refs?.length || 0) === 1))
    );

  if (allSingleSessionImageEligible) {
    const CHUNK_SIZE = 50;
    let totalOk = 0;
    let totalFail = 0;
    let anyWaf = false;

    for (let start = 0; start < pending.length; start += CHUNK_SIZE) {
      if (state.batchStopRequested) break;
      const chunk = pending.slice(start, start + CHUNK_SIZE);
      chunk.forEach((it) => {
        it.status = 'running';
        it.note = 'Đang chạy chung 1 phiên Chrome...';
      });
      renderQueue();
      setStatus(`Đang chạy ${chunk.length} ảnh trong 1 phiên Chrome (dự án: ${sharedTitle})...`, true);

      const batchItems = chunk.map((it) => ({
        id: it.id,
        prompt: it.payload.prompt,
        model: it.payload.model,
        aspect: it.payload.aspect,
        count: it.payload.count || 1,
        ref: it.payload.mode === 'i2i' && it.payload.refs?.[0] ? it.payload.refs[0] : '',
        filePrefix: it.payload.filePrefix,
      }));

      const res = await window.flowApi.runImageBatch({
        items: batchItems,
        projectId: sharedProjectId,
        profile,
        browserVisibility: batchVis,
        delaySec,
      });
      setBusy(false);

      if (res.wafDetected) anyWaf = true;
      const resultMap = new Map((res.results || []).map((r) => [r.id, r]));
      for (const it of chunk) {
        const r = resultMap.get(it.id);
        if (r && r.ok) {
          it.status = 'done';
          it.note = `Lưu: ${r.savedFiles.map(basename).join(', ')}`;
          totalOk++;
        } else {
          it.status = 'error';
          it.note = res.wafDetected
            ? 'Google tạm chặn Unusual Activity — hãy thử lại sau hoặc bật Chrome hiện cửa sổ'
            : extractErrorDetail(res).slice(0, 80);
          totalFail++;
        }
      }
      renderQueue();
      if (res.wafDetected && totalOk === 0) break;
    }

    state.batchRunning = false;
    $('btnStartBatch').classList.remove('hidden');
    $('btnStopBatch').classList.add('hidden');
    await refreshProjects(sharedProjectId);
    setStatus(`Xong Ảnh SLL: ${totalOk} thành công, ${totalFail} lỗi (chung 1 dự án: ${sharedTitle})`, false);
    if (anyWaf && totalFail > 0) {
      showToast(`Hoàn tất ${totalOk} ảnh, ${totalFail} ảnh bị Google báo Unusual Activity. Hãy chờ 10–30 phút rồi bấm "Chạy lại mục lỗi".`, 'error');
    } else {
      showToast(`Hoàn tất ${totalOk}/${pending.length} ảnh trong chung 1 dự án "${sharedTitle}"!`, 'success');
    }
    return;
  }

  // =========================================================================
  // BƯỚC 3: CHẠY TUẦN TỰ (VIDEO T2V/I2V/R2V, ẢNH I2I NHIỀU REF, HOẶC CHẾ ĐỘ LẺ)
  // =========================================================================
  let consecutiveWaf = 0;

  for (let i = 0; i < state.queue.length; i++) {
    const item = state.queue[i];
    if (state.batchStopRequested) break;
    if (item.status === 'done') continue;

    item.status = 'running';
    item.note = '';
    renderQueue();

    const runPayload = {
      ...item.payload,
      projectId: sharedProjectId,
      projectTitle: '',
      browserVisibility: batchVis,
    };

    setStatus(`Đang chạy #${i + 1}/${state.queue.length} (${runPayload.filePrefix || 'Scene'}) — dự án: ${sharedTitle}...`, true);
    let res =
      runPayload.kind === 'image'
        ? await window.flowApi.generateImage(runPayload)
        : await window.flowApi.generateVideo(runPayload);

    // Nếu chạy ẩn (auto) mà bị Unusual Activity -> tự động chờ 8s và thử lại 1 lần bằng Chrome thật (headed)
    const errText1 = `${res.stderr || ''}\n${extractErrorDetail(res)}`;
    if (!res.ok && !state.batchStopRequested && batchVis !== 'headed' && /PUBLIC_ERROR_UNUSUAL_ACTIVITY|UNUSUAL_ACTIVITY/i.test(errText1)) {
      item.note = 'Bị chặn chạy ẩn — đang tự thử lại bằng Chrome hiện cửa sổ...';
      renderQueue();
      setStatus(`Bị Unusual Activity, tự chuyển Chrome hiện cửa sổ sau 8s (#${i + 1})...`, true);
      await new Promise((r) => setTimeout(r, 8000));
      if (!state.batchStopRequested) {
        const headedPayload = { ...runPayload, browserVisibility: 'headed' };
        res =
          headedPayload.kind === 'image'
            ? await window.flowApi.generateImage(headedPayload)
            : await window.flowApi.generateVideo(headedPayload);
      }
    }

    setBusy(false);

    if (res.ok) {
      consecutiveWaf = 0;
      item.status = 'done';
      if (res.savedFiles && res.savedFiles.length) {
        item.note = `Lưu: ${res.savedFiles.map(basename).join(', ')}`;
      } else {
        item.note = 'Thành công';
      }
    } else {
      item.status = 'error';
      const detail = extractErrorDetail(res);
      item.note = detail.slice(0, 90);
      if (/PUBLIC_ERROR_UNUSUAL_ACTIVITY|UNUSUAL_ACTIVITY/i.test(`${res.stderr || ''}\n${detail}`)) {
        consecutiveWaf++;
      } else {
        consecutiveWaf = 0;
      }
    }
    renderQueue();

    // Circuit Breaker: nếu bị Unusual Activity 2 lần liên tiếp -> TỰ DỪNG để tránh spam & giữ nguyên các mục còn lại ở "Chờ chạy"
    if (consecutiveWaf >= 2) {
      setStatus('Đã tự dừng hàng đợi vì Google báo Unusual Activity 2 lần liên tiếp', false);
      showToast(
        'Google Flow đang tạm chặn Unusual Activity! Hàng đợi đã tự dừng (không spam thêm). Hãy chờ 15–30 phút hoặc đổi tài khoản khác rồi chạy tiếp.',
        'error'
      );
      break;
    }

    if (!state.batchStopRequested && i < state.queue.length - 1) {
      const waitMs = (delaySec + Math.random() * 4) * 1000;
      if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
    }
  }

  state.batchRunning = false;
  $('btnStartBatch').classList.remove('hidden');
  $('btnStopBatch').classList.add('hidden');
  await refreshProjects(sharedProjectId);
  if (consecutiveWaf < 2) {
    setStatus('Đã chạy xong hàng đợi', false);
    showToast(`Hoàn tất chạy Hàng Loạt (chung 1 dự án: ${sharedTitle})!`, 'success');
  }
});

$('btnStopBatch').addEventListener('click', async () => {
  state.batchStopRequested = true;
  await window.flowApi.cancelActive();
  setStatus('Đã dừng hàng đợi', false);
});

$('btnClearBatch').addEventListener('click', () => {
  if (state.batchRunning) return;
  state.queue = [];
  renderQueue();
});

// ================= GALLERY (SEPARATE IMAGE & VIDEO VAULTS) =================
function updateSelectedBadge() {
  $('selectedMediaCount').textContent = state.selectedMedia.size;
}

async function refreshGallery() {
  state.galleryItems = await window.flowApi.scanGallery(state.config?.outputDir);
  // Keep only selections that still exist
  const existing = new Set(state.galleryItems.map((i) => i.path));
  for (const p of Array.from(state.selectedMedia)) {
    if (!existing.has(p)) state.selectedMedia.delete(p);
  }
  renderGallery();
}

function getCurrentVaultItems() {
  return state.galleryItems.filter((i) => i.type === state.gallerySection);
}

function renderGallery() {
  const imgItems = state.galleryItems.filter((i) => i.type === 'image');
  const vidItems = state.galleryItems.filter((i) => i.type === 'video');
  $('imgVaultCount').textContent = imgItems.length;
  $('vidVaultCount').textContent = vidItems.length;
  updateSelectedBadge();

  const rawItems = state.gallerySection === 'image' ? imgItems : vidItems;
  const items = [...rawItems];
  if (state.gallerySort === 'name') {
    items.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  } else {
    items.sort((a, b) => b.mtimeMs - a.mtimeMs);
  }
  const grid = $('galleryGrid');
  grid.innerHTML = '';

  if (items.length === 0) {
    grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;">Chưa có ${state.gallerySection === 'image' ? 'ảnh' : 'video'} nào trong kho này.</div>`;
    return;
  }

  for (const item of items) {
    const isSel = state.selectedMedia.has(item.path);
    const card = document.createElement('div');
    card.className = `media-card${isSel ? ' selected' : ''}`;
    card.innerHTML = `
      <input type="checkbox" class="media-check" ${isSel ? 'checked' : ''} />
      <div class="media-thumb">
        ${
          item.type === 'video'
            ? `<video src="${toFileUrl(item.path)}" controls preload="metadata"></video>`
            : `<img src="${toFileUrl(item.path)}" loading="lazy" />`
        }
      </div>
      <div class="media-info">
        <div class="media-name" title="${item.path}">${item.name}</div>
        <div class="media-actions">
          ${item.type === 'image' ? '<button class="btn btn-xs btn-primary" data-act="i2v">▶ Làm Video</button>' : ''}
          <button class="btn btn-xs btn-soft" data-act="open">📂 Mở</button>
          <button class="btn btn-xs btn-ghost" data-act="del" title="Xóa tệp này">🗑️</button>
        </div>
      </div>
    `;

    const chk = card.querySelector('.media-check');
    chk.addEventListener('change', () => {
      if (chk.checked) state.selectedMedia.add(item.path);
      else state.selectedMedia.delete(item.path);
      card.classList.toggle('selected', chk.checked);
      updateSelectedBadge();
    });

    const i2vBtn = card.querySelector('[data-act="i2v"]');
    if (i2vBtn) i2vBtn.addEventListener('click', () => sendImageToVideoI2V(item.path));
    card.querySelector('[data-act="open"]').addEventListener('click', () => window.flowApi.openPath(item.path));
    card.querySelector('[data-act="del"]').addEventListener('click', async () => {
      if (!confirm(`Xóa tệp "${item.name}" khỏi máy?`)) return;
      await window.flowApi.deleteFiles([item.path]);
      state.selectedMedia.delete(item.path);
      await refreshGallery();
      showToast('Đã xóa 1 tệp', 'success');
    });

    grid.appendChild(card);
  }
}

$('btnRefreshGallery').addEventListener('click', refreshGallery);
$('gallerySort')?.addEventListener('change', (e) => {
  state.gallerySort = e.target.value;
  renderGallery();
});

$('btnSelectAllMedia').addEventListener('click', () => {
  const items = getCurrentVaultItems();
  const allSelected = items.length > 0 && items.every((i) => state.selectedMedia.has(i.path));
  if (allSelected) {
    items.forEach((i) => state.selectedMedia.delete(i.path));
  } else {
    items.forEach((i) => state.selectedMedia.add(i.path));
  }
  renderGallery();
});

$('btnBulkDownload').addEventListener('click', async () => {
  const items = getCurrentVaultItems();
  const targets =
    state.selectedMedia.size > 0
      ? items.filter((i) => state.selectedMedia.has(i.path)).map((i) => i.path)
      : items.map((i) => i.path);

  if (!targets.length) {
    showToast('Kho hiện đang trống, chưa có tệp để tải', 'error');
    return;
  }

  setStatus(`Đang xuất ${targets.length} tệp...`, true);
  const res = await window.flowApi.exportBulk(targets, state.gallerySection);
  setStatus('Sẵn sàng', false);
  if (res.ok) {
    showToast(`Đã tải/xuất thành công ${targets.length} tệp!`, 'success');
  } else if (!res.canceled) {
    showToast(res.message || 'Xuất tệp thất bại', 'error');
  }
});

$('btnDeleteSelected').addEventListener('click', async () => {
  const targets = Array.from(state.selectedMedia);
  if (!targets.length) {
    showToast('Hãy tích chọn ít nhất 1 tệp cần xóa', 'error');
    return;
  }
  if (!confirm(`Bạn có chắc muốn xóa vĩnh viễn ${targets.length} tệp đã chọn?`)) return;
  const res = await window.flowApi.deleteFiles(targets);
  state.selectedMedia.clear();
  await refreshGallery();
  showToast(`Đã xóa ${res.deleted || 0} tệp`, 'success');
});

$('btnClearVault').addEventListener('click', async () => {
  const items = getCurrentVaultItems();
  if (!items.length) {
    showToast('Kho này đã trống sẵn rồi', 'info');
    return;
  }
  const label = state.gallerySection === 'image' ? 'Ảnh' : 'Video';
  if (!confirm(`Xóa TOÀN BỘ ${items.length} tệp trong Kho ${label}? Hành động này không thể hoàn tác.`)) return;
  const res = await window.flowApi.deleteFiles(items.map((i) => i.path));
  state.selectedMedia.clear();
  await refreshGallery();
  showToast(`Đã xóa toàn bộ ${res.deleted || 0} tệp trong Kho ${label}`, 'success');
});

// ================= CONSOLE DRAWER =================
window.flowApi.onLog(appendLog);

$('btnToggleLog').addEventListener('click', () => {
  const drawer = $('consoleDrawer');
  const isCollapsed = drawer.classList.toggle('collapsed');
  $('btnToggleLog').textContent = isCollapsed ? 'Xem log kỹ thuật ▲' : 'Thu gọn log ▼';
});

$('btnClearLog').addEventListener('click', () => {
  $('logContainer').innerHTML = '';
});

$('btnCancelJob').addEventListener('click', async () => {
  stopStageLoading();
  await window.flowApi.cancelActive();
  setStatus('Đã hủy tác vụ', false);
  showToast('Đã hủy tác vụ đang chạy', 'info');
});

// Boot
loadInit();
