// CJK-aware caption parsers and sentence segmentation for YouTube (json3), Bilibili, and HTML5 tracks.

const CJK_CHAR_RE = /[\u4e00-\u9fff\u3400-\u4dbf]/;
const ZH_HARD_END = /[。？！?!…]["'”’）\]]?$/;
const ZH_SOFT_END = /[，,、；;：:]["'”’）\]]?$/;

const SEG_MAX_CJK = 26;
const SEG_MAX_GEN = 64;

function isMostlyCJK(text) {
  let cjk = 0;
  for (const ch of text) if (CJK_CHAR_RE.test(ch)) cjk++;
  return cjk >= Math.max(2, Math.floor(text.length * 0.25));
}

// Parse YouTube json3 into timed tokens [{t, evEnd, w, cjk}]
function parseYoutubeJson3(text) {
  const data = JSON.parse(text);
  const tokens = [];
  for (const ev of data.events || []) {
    if (!ev.segs) continue;
    const evEnd = (ev.tStartMs || 0) + (ev.dDurationMs || 0);
    ev.segs.forEach((s, i) => {
      const raw = (s.utf8 || '').replace(/\s+/g, ' ').trim();
      if (!raw || /^\[.*\]$/.test(raw)) return;
      const t = (ev.tStartMs || 0) + (s.tOffsetMs || 0);
      const next = ev.segs[i + 1];
      const end = Math.max(t, next ? (ev.tStartMs || 0) + (next.tOffsetMs || 0) : evEnd);

      if (isMostlyCJK(raw) && !raw.includes(' ')) {
        // Split continuous Chinese caption blocks cleanly into timed characters/clauses
        const chars = Array.from(raw);
        const step = chars.length ? (end - t) / chars.length : 0;
        chars.forEach((ch, idx) => {
          tokens.push({
            t: Math.round(t + idx * step),
            evEnd: Math.max(evEnd, Math.round(t + (idx + 1) * step)),
            w: ch,
            cjk: true,
            est: idx > 0
          });
        });
      } else {
        let off = 0;
        for (const part of raw.split(' ')) {
          if (!part) continue;
          tokens.push({
            t: off ? Math.round(t + ((end - t) * off) / raw.length) : t,
            evEnd,
            w: part,
            cjk: isMostlyCJK(part),
            est: off > 0
          });
          off += part.length + 1;
        }
      }
    });
  }
  return tokens;
}

// Parse Bilibili subtitle JSON ({ body: [{ from, to, content }] }) -> segments [{ start, end, zh }]
function parseBilibiliSubtitle(jsonText) {
  const data = typeof jsonText === 'string' ? JSON.parse(jsonText) : jsonText;
  const body = data?.body || [];
  const segs = [];
  for (const item of body) {
    const zh = (item.content || '').replace(/\s+/g, ' ').trim();
    if (!zh) continue;
    segs.push({
      start: Math.round((item.from || 0) * 1000),
      end: Math.round((item.to || 0) * 1000),
      zh
    });
  }
  return segs;
}

// Merge timed tokens into natural subtitle segments [{ start, end, zh }]
function toCjkSentences(tokens) {
  const maxMs = 8000;
  const gapMs = 1300;
  const softMs = 3500;
  const pauseMs = 900;
  const out = [];
  let cur = null;

  for (let k = 0; k < tokens.length; k++) {
    const x = tokens[k];
    const next = tokens[k + 1];
    if (!cur) cur = { start: x.t, zh: '', n: 0, cjk: x.cjk };

    const joiner = cur.zh && (!x.cjk || !CJK_CHAR_RE.test(cur.zh.slice(-1))) && !/^[，。？！、；：”’）\]]$/.test(x.w)
      ? (x.cjk && CJK_CHAR_RE.test(x.w[0]) ? '' : ' ')
      : '';
    cur.zh += joiner + x.w;
    cur.n++;
    if (x.cjk) cur.cjk = true;

    const maxChars = cur.cjk ? SEG_MAX_CJK : SEG_MAX_GEN;
    const stop =
      !next ||
      ZH_HARD_END.test(cur.zh) ||
      (ZH_SOFT_END.test(cur.zh) && cur.zh.length >= Math.floor(maxChars * 0.55)) ||
      cur.zh.length + 1 >= maxChars ||
      next.t - x.evEnd > gapMs ||
      next.t - cur.start > maxMs ||
      (!next.est && next.t - cur.start > softMs && next.t - x.t >= pauseMs);

    if (stop) {
      const end = Math.max(next ? Math.min(x.evEnd, next.t) : x.evEnd, cur.start + 400);
      const prev = out[out.length - 1];
      if (
        prev &&
        cur.zh.length <= 3 &&
        !ZH_HARD_END.test(prev.zh) &&
        cur.start - prev.end < 450 &&
        prev.zh.length + cur.zh.length <= maxChars + 4
      ) {
        prev.zh += cur.zh;
        prev.end = Math.max(prev.end, end);
      } else {
        out.push({ start: cur.start, end, zh: cur.zh.trim() });
      }
      cur = null;
    }
  }
  return out;
}

// Pair YouTube's own translated track segments with original source words in the same window.
function withOriginal(segs, words) {
  let k = 0;
  return segs.map((s, i) => {
    const until = i + 1 < segs.length ? segs[i + 1].start : s.end;
    let text = '';
    for (; k < words.length && words[k].t < until; k++) {
      if (words[k].t < s.start) continue;
      const tok = words[k];
      const needSpace =
        text &&
        (!tok.cjk || !CJK_CHAR_RE.test(text.slice(-1))) &&
        !/^[，。？！、；：”’）\].,?!]$/.test(tok.w);
      text += (needSpace && !(tok.cjk && CJK_CHAR_RE.test(tok.w[0])) ? ' ' : '') + tok.w;
    }
    return { start: s.start, end: s.end, vi: s.zh, zh: text.trim() };
  });
}

// Binary search: last segment whose start <= tMs (within active window)
function findSegIdx(segs, tMs) {
  let lo = 0;
  let hi = segs.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (segs[mid].start <= tMs) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (ans >= 0 && tMs > segs[ans].end + 600) return -1;
  return ans;
}

if (typeof module !== 'undefined') {
  module.exports = {
    isMostlyCJK,
    parseYoutubeJson3,
    parseBilibiliSubtitle,
    toCjkSentences,
    withOriginal,
    findSegIdx
  };
}
