// Browser fallback shim for window.flowApi when running via local HTTP server (server.js)
// Inside Electron Desktop App, preload.js already defines window.flowApi so this does nothing.
if (!window.flowApi) {
  const postJson = async (url, body = {}) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return res.json();
  };

  const getJson = async (url) => {
    const res = await fetch(url);
    return res.json();
  };

  const readFileAsBase64 = (file) =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result || '');
        resolve(result.includes(',') ? result.split(',')[1] : result);
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });

  const uploadFilesChunked = async (fileList) => {
    const saved = [];
    let batch = [];
    let batchBytes = 0;
    const MAX_BATCH_BYTES = 12 * 1024 * 1024;
    const flush = async () => {
      if (!batch.length) return;
      const up = await postJson('/api/upload', { files: batch });
      if (up && Array.isArray(up.paths)) saved.push(...up.paths);
      batch = [];
      batchBytes = 0;
    };
    for (const f of fileList) {
      const b64 = await readFileAsBase64(f);
      if (batch.length && batchBytes + b64.length > MAX_BATCH_BYTES) {
        await flush();
      }
      batch.push({ name: f.name, base64: b64 });
      batchBytes += b64.length;
    }
    await flush();
    return saved;
  };

  const pickBrowserFiles = (opts = {}) =>
    new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.multiple = Boolean(opts.multi);
      if (opts.filters && opts.filters[0] && opts.filters[0].extensions) {
        const exts = opts.filters[0].extensions;
        if (!exts.includes('*')) {
          input.accept = exts.map((e) => '.' + e).join(',');
        }
      }
      input.onchange = async () => {
        const fileList = Array.from(input.files || []);
        if (!fileList.length) return resolve([]);

        // If it's a text/csv file for batch import, keep reference in memory
        const isText = fileList.length === 1 && /\.(txt|csv)$/i.test(fileList[0].name);
        if (isText) {
          const text = await fileList[0].text();
          window.__lastPickedText = text;
          return resolve(['__browser_text__']);
        }

        const paths = await uploadFilesChunked(fileList);
        resolve(paths);
      };
      input.click();
    });

  let eventSource = null;
  const logListeners = new Set();

  function ensureSSE() {
    if (eventSource) return;
    eventSource = new EventSource('/api/logs');
    eventSource.onmessage = (ev) => {
      try {
        const data = JSON.parse(ev.data);
        logListeners.forEach((cb) => cb(data));
      } catch (_e) {}
    };
  }

  window.flowApi = {
    getConfig: () => getJson('/api/config'),
    saveConfig: (cfg) => postJson('/api/config', cfg),
    checkEnv: async () => ({ hasGflow: true, hasChrome: true }),
    installEngine: async () => ({ ok: true }),

    listProfiles: () => getJson('/api/auth/list'),
    loginProfile: (opts) => postJson('/api/auth/login', opts),
    checkAuthStatus: (profile) => postJson('/api/auth/status', { profile }),
    useProfile: (profile) => postJson('/api/auth/use', { profile }),
    openProfileBrowser: (profile) => postJson('/api/auth/open', { profile }),
    deleteProfile: (profile) => postJson('/api/auth/logout', { profile }),
    checkCredits: (profile) => postJson('/api/credits', { profile }),
    runDoctor: () => postJson('/api/doctor'),
    updateGflow: () => postJson('/api/update'),
    checkAppUpdate: async () => ({ ok: false, configured: false }),
    downloadAppUpdate: async () => ({ ok: false }),

    listProjects: (profile) => getJson('/api/projects' + (profile ? `?profile=${encodeURIComponent(profile)}` : '')),
    createProject: (opts) => postJson('/api/projects/create', opts),

    generateImage: (opts) => postJson('/api/generate/image', opts),
    generateVideo: (opts) => postJson('/api/generate/video', opts),
    runImageBatch: (opts) => postJson('/api/batch/images', opts),
    cancelActive: () => postJson('/api/cancel'),

    selectFiles: (opts) => pickBrowserFiles(opts),
    uploadDroppedFiles: async (fileList) => {
      const files = Array.from(fileList || []).filter((f) => /\.(png|jpe?g|webp|gif)$/i.test(f.name || ''));
      if (!files.length) return [];
      return uploadFilesChunked(files);
    },
    selectFolder: async () => {
      const cur = (await getJson('/api/config')).outputDir || '';
      const next = window.prompt('Nhập đường dẫn thư mục lưu kết quả trên máy:', cur);
      return next && next.trim() ? next.trim() : null;
    },
    openPath: (targetPath) => postJson('/api/open-path', { path: targetPath }),
    openExternal: (url) => window.open(url, '_blank', 'noopener'),
    scanGallery: (dirPath) => getJson('/api/gallery' + (dirPath ? `?dir=${encodeURIComponent(dirPath)}` : '')),
    deleteFiles: (paths) => postJson('/api/delete-files', { paths }),
    exportBulk: async (paths, label) => {
      const res = await postJson('/api/export-zip', { paths, label });
      if (res.ok && res.downloadUrl) {
        const a = document.createElement('a');
        a.href = res.downloadUrl;
        a.download = '';
        document.body.appendChild(a);
        a.click();
        a.remove();
      }
      return res;
    },
    readTextFile: async (filePath) => {
      if (filePath === '__browser_text__') return window.__lastPickedText || '';
      return '';
    },

    onLog: (cb) => {
      ensureSSE();
      logListeners.add(cb);
      return () => logListeners.delete(cb);
    },
    onUpdateProgress: () => () => {},
  };
}
