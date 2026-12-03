const fs = require('fs');
const path = require('path');

function snapshotDir(dir) {
  const map = new Map();
  if (!dir || !fs.existsSync(dir)) return map;
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isFile()) {
        const full = path.join(dir, entry.name);
        try {
          map.set(full, fs.statSync(full).mtimeMs);
        } catch (_e) {}
      }
    }
  } catch (_e) {}
  return map;
}

function sanitizeFileStem(raw) {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .replace(/[<>:"/\\|?*\s]+/g, '_')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[_.-]+|[_.-]+$/g, '')
    .slice(0, 80);
}

function pickUniquePath(dir, baseStem, ext) {
  let candidate = path.join(dir, `${baseStem}${ext}`);
  if (!fs.existsSync(candidate)) return candidate;
  for (let v = 2; v < 1000; v++) {
    candidate = path.join(dir, `${baseStem}_v${v}${ext}`);
    if (!fs.existsSync(candidate)) return candidate;
  }
  return path.join(dir, `${baseStem}_${Date.now()}${ext}`);
}

function collectProducedFiles(outDir, beforeMap, resJson) {
  const found = [];
  const seen = new Set();

  const addIfExists = (p) => {
    if (!p || typeof p !== 'string') return;
    const resolved = path.resolve(p);
    if (!seen.has(resolved) && fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
      seen.add(resolved);
      found.push(resolved);
    }
  };

  if (resJson && Array.isArray(resJson.images)) {
    for (const img of resJson.images) {
      addIfExists(img && img.local_path);
    }
  }
  if (resJson && resJson.local_path) {
    addIfExists(resJson.local_path);
  }

  // Also detect any new/updated media files in outDir (e.g. count > 1 on video)
  if (outDir && fs.existsSync(outDir)) {
    const mediaExts = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.mp4', '.webm', '.mov']);
    try {
      const entries = fs.readdirSync(outDir, { withFileTypes: true });
      const fresh = [];
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const ext = path.extname(entry.name).toLowerCase();
        if (!mediaExts.has(ext)) continue;
        const full = path.resolve(path.join(outDir, entry.name));
        if (seen.has(full)) continue;
        try {
          const st = fs.statSync(full);
          const prevMtime = beforeMap.get(full);
          if (prevMtime === undefined || st.mtimeMs > prevMtime + 1) {
            fresh.push({ full, mtimeMs: st.mtimeMs });
          }
        } catch (_e) {}
      }
      fresh.sort((a, b) => a.mtimeMs - b.mtimeMs);
      for (const f of fresh) {
        seen.add(f.full);
        found.push(f.full);
      }
    } catch (_e) {}
  }

  return found;
}

function renameGeneratedOutputs(outDir, beforeMap, resJson, filePrefix) {
  const produced = collectProducedFiles(outDir, beforeMap, resJson);
  const cleanPrefix = sanitizeFileStem(filePrefix);
  if (!cleanPrefix || produced.length === 0) {
    return produced;
  }

  const finalPaths = [];
  for (let i = 0; i < produced.length; i++) {
    const src = produced[i];
    const dir = path.dirname(src);
    const ext = path.extname(src);
    const stem = produced.length === 1 ? cleanPrefix : `${cleanPrefix}_${i + 1}`;
    const target = pickUniquePath(dir, stem, ext);
    if (path.resolve(src) === path.resolve(target)) {
      finalPaths.push(src);
      continue;
    }
    try {
      fs.renameSync(src, target);
      finalPaths.push(target);
    } catch (_e) {
      finalPaths.push(src);
    }
  }
  return finalPaths;
}

module.exports = {
  snapshotDir,
  sanitizeFileStem,
  renameGeneratedOutputs,
};
