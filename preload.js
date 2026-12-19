const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('flowApi', {
  getPathForFile: (file) => (webUtils && typeof webUtils.getPathForFile === 'function' ? webUtils.getPathForFile(file) : file?.path || ''),
  getConfig: () => ipcRenderer.invoke('get-config'),
  saveConfig: (cfg) => ipcRenderer.invoke('save-config', cfg),
  checkEnv: () => ipcRenderer.invoke('check-env'),
  installEngine: () => ipcRenderer.invoke('install-engine'),

  // Profiles & Auth
  listProfiles: () => ipcRenderer.invoke('auth-list'),
  loginProfile: (opts) => ipcRenderer.invoke('auth-login', opts),
  checkAuthStatus: (profile) => ipcRenderer.invoke('auth-status', profile),
  useProfile: (profile) => ipcRenderer.invoke('auth-use', profile),
  openProfileBrowser: (profile) => ipcRenderer.invoke('auth-open', profile),
  deleteProfile: (profile) => ipcRenderer.invoke('auth-logout', profile),
  checkCredits: (profile) => ipcRenderer.invoke('credits-user', profile),
  runDoctor: () => ipcRenderer.invoke('run-doctor'),
  updateGflow: () => ipcRenderer.invoke('update-gflow'),
  checkAppUpdate: () => ipcRenderer.invoke('check-app-update'),
  downloadAppUpdate: (opts) => ipcRenderer.invoke('download-app-update', opts),

  // Projects (gom chung vào 1 dự án Flow)
  listProjects: (profile) => ipcRenderer.invoke('project-list', profile),
  createProject: (opts) => ipcRenderer.invoke('project-create', opts),

  // Generation
  generateImage: (opts) => ipcRenderer.invoke('generate-image', opts),
  generateVideo: (opts) => ipcRenderer.invoke('generate-video', opts),
  runImageBatch: (opts) => ipcRenderer.invoke('run-image-batch', opts),
  cancelActive: () => ipcRenderer.invoke('cancel-active'),

  // Files & Gallery
  selectFiles: (opts) => ipcRenderer.invoke('select-files', opts),
  selectFolder: () => ipcRenderer.invoke('select-folder'),
  openPath: (targetPath) => ipcRenderer.invoke('open-path', targetPath),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  scanGallery: (dirPath) => ipcRenderer.invoke('scan-gallery', dirPath),
  deleteFiles: (paths) => ipcRenderer.invoke('delete-files', paths),
  exportBulk: (paths, label) => ipcRenderer.invoke('export-bulk', { paths, label }),
  readTextFile: (filePath) => ipcRenderer.invoke('read-text-file', filePath),

  // Live events
  onLog: (cb) => {
    const listener = (_e, data) => cb(data);
    ipcRenderer.on('gflow-log', listener);
    return () => ipcRenderer.removeListener('gflow-log', listener);
  },
  onUpdateProgress: (cb) => {
    const listener = (_e, data) => cb(data);
    ipcRenderer.on('update-progress', listener);
    return () => ipcRenderer.removeListener('update-progress', listener);
  },
});
