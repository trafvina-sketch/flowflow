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

function extractProjectIdFromLogs(stdout, stderr) {
  const combined = `${stdout || ''}\n${stderr || ''}`;
  // Look for structlog JSON: "project_id": "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
  const m1 = combined.match(/"project_id"\s*:\s*"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"/i);
  if (m1) return m1[1];
  // Fallback: Project: <uuid> or project_id=<uuid>
  const m2 = combined.match(/project_id[=:]\s*([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
  if (m2) return m2[1];
  return '';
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

/**
 * After `gflow run` finishes, it writes `<stem>_0.<ext>`, `<stem>_1.<ext>`, ...
 * Normalize them to `<stem>.<ext>` (when 1 file) or `<stem>_1.<ext>`, `<stem>_2.<ext>` (when >1),
 * and return per-item status { id, ok, savedFiles }.
 */
function normalizeBatchRunOutputs(outDir, beforeMap, items) {
  const results = [];
  const mediaExts = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
  let entries = [];
  try {
    entries = fs.readdirSync(outDir, { withFileTypes: true }).filter((e) => e.isFile());
  } catch (_e) {}

  // Build map of newly created files in outDir
  const freshFiles = [];
  for (const e of entries) {
    const ext = path.extname(e.name).toLowerCase();
    if (!mediaExts.has(ext)) continue;
    const full = path.resolve(path.join(outDir, e.name));
    try {
      const st = fs.statSync(full);
      const prev = beforeMap.get(full);
      if (prev === undefined || st.mtimeMs > prev + 1) {
        freshFiles.push({ name: e.name, full, ext });
      }
    } catch (_err) {}
  }

  for (const item of items) {
    const cleanStem = sanitizeFileStem(item.runStem);
    const targetPrefix = sanitizeFileStem(item.filePrefix || item.runStem);
    const matched = freshFiles
      .filter((f) => {
        const noExt = f.name.slice(0, -f.ext.length);
        return noExt === cleanStem || new RegExp(`^${cleanStem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}_\\d+$`).test(noExt);
      })
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

    const savedFiles = [];
    for (let i = 0; i < matched.length; i++) {
      const src = matched[i].full;
      if (!fs.existsSync(src)) continue;
      const ext = matched[i].ext;
      const desiredStem = matched.length === 1 ? targetPrefix : `${targetPrefix}_${i + 1}`;
      const dest = pickUniquePath(outDir, desiredStem, ext);
      if (path.resolve(src) === path.resolve(dest)) {
        savedFiles.push(src);
      } else {
        try {
          fs.renameSync(src, dest);
          savedFiles.push(dest);
        } catch (_e) {
          savedFiles.push(src);
        }
      }
    }
    results.push({ id: item.id, ok: savedFiles.length > 0, savedFiles });
  }
  return results;
}

module.exports = {
  snapshotDir,
  sanitizeFileStem,
  extractProjectIdFromLogs,
  renameGeneratedOutputs,
  normalizeBatchRunOutputs,
};
