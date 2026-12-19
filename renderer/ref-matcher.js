// Smart Reference Pool Matcher — matches images in an unlimited reference warehouse
// ("kho ảnh") to only the images referenced by each individual prompt.
// Works both in browser/Electron (<script src="ref-matcher.js">) and Node.js (require).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.RefMatcher = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : window, function () {
  function getBasename(p) {
    return String(p || '').split(/[\\/]/).pop() || '';
  }

  function stripExt(name) {
    const idx = name.lastIndexOf('.');
    return idx > 0 ? name.slice(0, idx) : name;
  }

  function normalizeText(s) {
    return String(s || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/Đ/g, 'D')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
      .replace(/\s+/g, ' ');
  }

  function compactToken(s) {
    return normalizeText(s).replace(/\s+/g, '');
  }

  function buildAliasesForPath(filePath) {
    const name = getBasename(filePath);
    const stem = stripExt(name);
    const fullNorm = normalizeText(stem);
    const fullNameNorm = normalizeText(name);
    const aliases = [];

    const add = (text, priority) => {
      const norm = normalizeText(text);
      if (!norm) return;
      // Avoid ultra-short generic tokens causing false positives (except priority 1 @tags handled separately)
      if (priority === 3 && norm.length < 4) return;
      if (priority === 2 && norm.length < 3) return;
      if (priority === 2 && !/[a-z]/.test(norm)) return;
      if (priority === 3 && !/[a-z]/.test(norm)) return;
      aliases.push({ norm, compact: norm.replace(/\s+/g, ''), priority });
    };

    // Priority 1: exact stem & exact filename
    if (fullNorm) add(fullNorm, 1);
    if (fullNameNorm && fullNameNorm !== fullNorm) add(fullNameNorm, 1);

    // Priority 2: strip leading numeric STT prefix (e.g. "001_CHAR_BA_HANH" -> "CHAR_BA_HANH", "02-bg-nha" -> "bg nha")
    const noNumStem = stem.replace(/^(?:scene|canh|shot|stt)?[-_\s]*\d{1,5}[-_\s]+/i, '');
    if (noNumStem && noNumStem !== stem) {
      add(noNumStem, 2);
    }

    // Priority 3: strip role prefix from stem or no-num stem (e.g. "CHAR_BA_HANH" -> "ba hanh")
    const baseForRole = noNumStem || stem;
    const noRoleStem = baseForRole.replace(
      /^(?:char|character|nv|nhan[-_\s]*vat|bg|background|boi[-_\s]*canh|env|prop|dao[-_\s]*cu|ref|img|anh)[-_\s]+/i,
      ''
    );
    if (noRoleStem && noRoleStem !== baseForRole) {
      add(noRoleStem, 3);
    }

    // Deduplicate keeping best (lowest) priority per normalized string
    const byNorm = new Map();
    for (const a of aliases) {
      const prev = byNorm.get(a.norm);
      if (!prev || a.priority < prev.priority) {
        byNorm.set(a.norm, a);
      }
    }
    return {
      path: filePath,
      name,
      stem,
      exactStemCompact: compactToken(stem),
      exactNameCompact: compactToken(name),
      noNumCompact: noNumStem && noNumStem !== stem ? compactToken(noNumStem) : '',
      aliases: Array.from(byNorm.values()),
    };
  }

  function findWordBoundaryMatch(haystack, needle) {
    if (!haystack || !needle) return -1;
    let from = 0;
    while (from <= haystack.length - needle.length) {
      const idx = haystack.indexOf(needle, from);
      if (idx === -1) return -1;
      const beforeOk = idx === 0 || haystack[idx - 1] === ' ';
      const end = idx + needle.length;
      const afterOk = end === haystack.length || haystack[end] === ' ';
      if (beforeOk && afterOk) return idx;
      from = idx + 1;
    }
    return -1;
  }

  function matchRefsForPrompt(prompt, poolPaths) {
    const list = Array.isArray(poolPaths) ? poolPaths.filter(Boolean) : [];
    const promptStr = String(prompt || '');
    if (!promptStr.trim() || list.length === 0) return [];

    const entries = list.map((p, idx) => ({ ...buildAliasesForPath(p), poolIdx: idx }));

    // Count how many distinct files share each Priority 3 alias so ambiguous names (CHAR_LAN vs BG_LAN) don't misfire
    const p3OwnerCount = new Map();
    for (const e of entries) {
      for (const a of e.aliases) {
        if (a.priority === 3) {
          p3OwnerCount.set(a.norm, (p3OwnerCount.get(a.norm) || 0) + 1);
        }
      }
    }

    const matchedByPath = new Map(); // path -> firstPos

    // Pass 1: Explicit @tag mentions (e.g. @CHAR_BA_HANH, @ba_hanh, @BàHạnh)
    const atRe = /@([\p{L}\p{N}_.-]+)/gu;
    let m;
    while ((m = atRe.exec(promptStr)) !== null) {
      const rawTag = m[1].replace(/[.,;:!?)\]]+$/, '');
      const tagCompact = compactToken(rawTag);
      if (!tagCompact) continue;

      let best = entries.find(
        (e) => e.exactStemCompact === tagCompact || e.exactNameCompact === tagCompact
      );
      if (!best) {
        best = entries.find((e) => e.noNumCompact && e.noNumCompact === tagCompact);
      }
      if (!best) {
        best = entries.find((e) =>
          e.aliases.some(
            (a) => a.compact === tagCompact && (a.priority < 3 || p3OwnerCount.get(a.norm) === 1)
          )
        );
      }
      if (best && !matchedByPath.has(best.path)) {
        matchedByPath.set(best.path, m.index);
      }
    }

    // Pass 2: Word-boundary matches across normalized prompt with longest-span reservation
    // (so CHAR_AN_BINH won't also falsely trigger CHAR_AN)
    const normPrompt = normalizeText(promptStr);
    const candidates = [];
    for (const e of entries) {
      for (const a of e.aliases) {
        if (a.priority === 3 && p3OwnerCount.get(a.norm) > 1) continue;
        // Skip single-character / 2-character pure numbers
        if (a.norm.length < 2) continue;
        const pos = findWordBoundaryMatch(normPrompt, a.norm);
        if (pos !== -1) {
          candidates.push({
            path: e.path,
            priority: a.priority,
            pos,
            len: a.norm.length,
            end: pos + a.norm.length,
          });
        }
      }
    }

    // Sort: longest match first, then higher priority (smaller number), then earliest position
    candidates.sort((a, b) => {
      if (b.len !== a.len) return b.len - a.len;
      if (a.priority !== b.priority) return a.priority - b.priority;
      return a.pos - b.pos;
    });

    const occupied = []; // [{ start, end }]
    const overlaps = (start, end) => occupied.some((r) => start < r.end && end > r.start);

    for (const c of candidates) {
      if (overlaps(c.pos, c.end)) continue;
      occupied.push({ start: c.pos, end: c.end });
      if (matchedByPath.has(c.path)) continue;
      matchedByPath.set(c.path, 100000 + c.pos);
    }

    return Array.from(matchedByPath.entries())
      .sort((a, b) => a[1] - b[1])
      .map(([p]) => p);
  }

  return {
    normalizeText,
    matchRefsForPrompt,
  };
});
