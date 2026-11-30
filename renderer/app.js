// State
const state = {
  config: null,
  profiles: [],
  imgMode: 't2i',
  imgRefs: [],
  vidMode: 't2v',
  startFrame: '',
  endFrame: '',
  vidRefs: [],
  latestImagePath: '',
  latestVideoPath: '',
  gallerySection: 'image',
  galleryItems: [],
  selectedMedia: new Set(),
  batchImages: [],
  queue: [],
  batchRunning: false,
  batchStopRequested: false,
  busy: false,
  timerInterval: null,
};

function extractErrorDetail(res) {
  if (res?.json?.error?.detail) return res.json.error.detail;
  if (res?.json?.error?.title) return res.json.error.title;
  if (res?.stderr) {
    const m = res.stderr.match(/"detail":\s*"([^"]+)"/);
    if (m) return m[1];
  }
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

function renderChips(containerId, paths) {
  const el = $(containerId);
  el.innerHTML = '';
  for (const p of paths) {
    const span = document.createElement('span');
    span.className = 'chip';
    span.title = p;
    span.textContent = basename(p);
    el.appendChild(span);
  }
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
    }
  }
  await refreshProfiles();

  // Silently check GitHub Releases for newer app version
  checkForAppUpdate(true);
}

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
    $('updateBanner').classList.remove('hidden');
    if (!silent) showToast(`Có phiên bản mới v${info.latestVersion}!`, 'success');
  } else if (!silent) {
    showToast(`Bạn đang dùng phiên bản mới nhất (v${info.currentVersion})`, 'success');
  }
}

$('btnCheckAppUpdate')?.addEventListener('click', () => checkForAppUpdate(false));
$('btnDownloadUpdate')?.addEventListener('click', async () => {
  if (!pendingUpdateInfo) return;
  const btn = $('btnDownloadUpdate');
  btn.disabled = true;
  btn.textContent = '⏳ Đang tải bản mới...';
  setStatus('Đang tải bản cập nhật mới từ GitHub...', true);
  const res = await window.flowApi.downloadAppUpdate(pendingUpdateInfo);
  setBusy(false);
  if (res.ok) {
    showToast(res.restarting ? 'Đang tự động cập nhật và khởi động lại...' : 'Đã tải xong bản cập nhật mới!', 'success');
  } else {
    btn.disabled = false;
    btn.textContent = '⬇ Thử lại';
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
        <button class="btn btn-xs btn-primary" data-act="relogin" data-name="${p.name}">Đăng nhập lại</button>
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
      } else if (act === 'relogin') {
        await loginProfile(name);
      }
    });
  });
}

$('globalProfileSelect').addEventListener('change', async (e) => {
  const name = e.target.value;
  await window.flowApi.useProfile(name);
  state.config.activeProfile = name;
  $('creditNumber').textContent = '—';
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
  return {
    kind: 'image',
    mode: state.imgMode,
    prompt,
    refs: [...state.imgRefs],
    model: $('imgModel').value,
    aspect: $('imgAspect').value,
    count: Number($('imgCount').value),
    profile: $('globalProfileSelect').value || '',
  };
}

$('btnGenImage').addEventListener('click', async () => {
  const payload = getImagePayload();
  if (!payload) return;
  setStatus('Đang tạo ảnh trên Google Flow...', true);
  startStageLoading('imgPreviewStage', 'Đang tạo ảnh AI...');
  const res = await window.flowApi.generateImage(payload);
  stopStageLoading();
  setBusy(false);

  if (res.ok) {
    setStatus('Tạo ảnh thành công!');
    showToast('Tạo ảnh thành công!', 'success');
    await showLatestPreview('image');
  } else {
    const detail = extractErrorDetail(res);
    setStatus(`Tạo ảnh gặp lỗi: ${detail}`);
    $('imgPreviewStage').innerHTML = `
      <div class="stage-empty">
        <div class="stage-icon" style="color:var(--danger);">!</div>
        <p>Tạo ảnh không thành công</p>
        <span style="max-width:90%;color:#ff9b9e;">${detail}</span>
      </div>
    `;
    showToast(`Lỗi tạo ảnh: ${detail}`, 'error');
  }
});

$('btnAddImgToBatch').addEventListener('click', () => {
  const payload = getImagePayload();
  if (!payload) return;
  enqueueJob(payload);
  showToast('Đã thêm ảnh vào Hàng Loạt', 'success');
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
  return {
    kind: 'video',
    mode: state.vidMode,
    prompt,
    initialFrame: state.startFrame,
    endFrame: state.endFrame,
    refs: [...state.vidRefs],
    model: $('vidModel').value,
    aspect: $('vidAspect').value,
    duration: $('vidDuration').value,
    resolution: $('vidResolution').value,
    count: Number($('vidCount').value),
    maxCredits: $('vidMaxCredits').value.trim(),
    browserVisibility: $('vidBrowserVis').value,
    profile: $('globalProfileSelect').value || '',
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

  if (res.ok) {
    setStatus('Tạo video thành công!');
    showToast('Tạo video thành công!', 'success');
    await showLatestPreview('video');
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
  enqueueJob(payload);
  showToast('Đã thêm video vào Hàng Loạt', 'success');
});

$('btnOpenLatestVid').addEventListener('click', () => window.flowApi.openPath(state.latestVideoPath));

async function showLatestPreview(mediaType) {
  const items = await window.flowApi.scanGallery(state.config?.outputDir);
  const latest = items.find((i) => i.type === mediaType);
  if (!latest) return;

  if (mediaType === 'image') {
    state.latestImagePath = latest.path;
    const stage = $('imgPreviewStage');
    stage.classList.add('has-media');
    stage.innerHTML = `<img src="${toFileUrl(latest.path)}" alt="${latest.name}" />`;
    $('imgPreviewActions').classList.remove('hidden');
  } else {
    state.latestVideoPath = latest.path;
    const stage = $('vidPreviewStage');
    stage.classList.add('has-media');
    stage.innerHTML = `<video src="${toFileUrl(latest.path)}" controls autoplay loop></video>`;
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
    row.innerHTML = `
      <div class="queue-meta">
        <div class="queue-prompt">#${idx + 1} [${item.payload.kind === 'image' ? 'ẢNH' : 'VIDEO'}:${item.payload.mode.toUpperCase()}] ${item.payload.prompt}</div>
        <div class="queue-sub">Model: ${item.payload.model} • Tỷ lệ: ${item.payload.aspect}${item.note ? ' • ' + item.note : ''}</div>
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

$('batchType').addEventListener('change', (e) => {
  const val = e.target.value;
  const isI2v = val === 'video-i2v';
  $('batchI2vPicker').classList.toggle('hidden', !isI2v);
  $('batchPromptLabel').textContent = isI2v
    ? 'Prompt chuyển động (nhập 1 dòng dùng chung cho mọi ảnh, hoặc nhiều dòng tương ứng từng ảnh)'
    : 'Danh sách Prompt (mỗi dòng 1 prompt)';
  if (val.startsWith('image')) {
    $('batchModel').value = 'nano2';
  } else {
    $('batchModel').value = 'veo-lite';
  }
});

$('btnPickBatchImages').addEventListener('click', async () => {
  const files = await window.flowApi.selectFiles({ title: 'Chọn nhiều ảnh để tạo Video I2V hàng loạt', multi: true });
  if (files.length) {
    state.batchImages = files;
    renderChips('batchImageChips', state.batchImages);
  }
});
$('btnClearBatchImages').addEventListener('click', () => {
  state.batchImages = [];
  renderChips('batchImageChips', []);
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
  const profile = $('globalProfileSelect').value || '';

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
      for (let r = 0; r < repeat; r++) {
        enqueueJob({
          kind: 'video',
          mode: 'i2v',
          initialFrame: imgPath,
          prompt,
          model,
          aspect,
          count,
          profile,
        });
        added++;
      }
    });
    showToast(`Đã thêm ${added} tác vụ Video I2V vào hàng đợi`, 'success');
    return;
  }

  if (!lines.length) {
    showToast('Chưa có dòng prompt nào để thêm', 'error');
    return;
  }

  const isImg = batchType.startsWith('image');
  let added = 0;
  for (const prompt of lines) {
    for (let r = 0; r < repeat; r++) {
      enqueueJob({
        kind: isImg ? 'image' : 'video',
        mode: isImg ? 't2i' : 't2v',
        prompt,
        model,
        aspect,
        count,
        profile,
      });
      added++;
    }
  }
  $('batchPromptsInput').value = '';
  showToast(`Đã thêm ${added} tác vụ vào hàng đợi`, 'success');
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

  const delaySec = Math.max(0, Number($('batchDelay').value) || 0);

  for (let i = 0; i < state.queue.length; i++) {
    const item = state.queue[i];
    if (state.batchStopRequested) break;
    if (item.status === 'done') continue;

    item.status = 'running';
    item.note = '';
    renderQueue();

    setStatus(`Đang chạy hàng loạt #${i + 1}/${state.queue.length}...`, true);
    const res =
      item.payload.kind === 'image'
        ? await window.flowApi.generateImage(item.payload)
        : await window.flowApi.generateVideo(item.payload);
    setBusy(false);

    if (res.ok) {
      item.status = 'done';
      item.note = 'Thành công';
    } else {
      item.status = 'error';
      item.note = `Exit ${res.code}`;
    }
    renderQueue();

    if (!state.batchStopRequested && delaySec > 0 && i < state.queue.length - 1) {
      await new Promise((r) => setTimeout(r, delaySec * 1000));
    }
  }

  state.batchRunning = false;
  $('btnStartBatch').classList.remove('hidden');
  $('btnStopBatch').classList.add('hidden');
  setStatus('Đã chạy xong hàng đợi', false);
  showToast('Hoàn tất chạy Hàng Loạt!', 'success');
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

  const items = state.gallerySection === 'image' ? imgItems : vidItems;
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
