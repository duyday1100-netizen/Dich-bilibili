importScripts('shared/presets.js');

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const BATCH = HVLS_BATCH_SIZE || 150;
const VERSION = chrome.runtime.getManifest().version;

const getCfg = () => chrome.storage.local.get(HVLS_DEFAULTS);

// Keep API keys out of untrusted page renderers and OCR logs
Promise.resolve()
  .then(() => chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }))
  .catch(() => {});

let installId = '';
const ready = getCfg().then(async (c) => {
  installId = c.installId || crypto.randomUUID();
  if (!c.installId) {
    await chrome.storage.local.set({ installId });
  }
});

function maskCfg(cfg) {
  const out = {};
  for (const key of Object.keys(HVLS_DEFAULTS)) {
    if (key === 'installId') continue;
    out[key] = key.endsWith('Key') ? (cfg[key] ? 'set' : '') : cfg[key];
  }
  return out;
}

const gwHeaders = (key) => ({
  ...(key && { authorization: 'Bearer ' + key }),
  'x-install': installId,
  'x-version': VERSION
});

const httpErr = (message, code) => Object.assign(new Error(message), { code });

// Per-tab OCR state: { tabId, active, seqDisplayed, history: [{zh, vi}], sceneSummary, title, meta }
const liveTabs = new Map();
let offscreenCreating = null;

async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument().catch(() => false)) return;
  if (!offscreenCreating) {
    offscreenCreating = chrome.offscreen
      .createDocument({
        url: 'offscreen.html',
        reasons: ['USER_MEDIA'],
        justification: 'Bắt luồng video tab để đọc chữ Hardsub (OCR) bên trong khung hình'
      })
      .finally(() => {
        offscreenCreating = null;
      });
  }
  await offscreenCreating;
}

async function sendOffscreen(msg) {
  await ensureOffscreen();
  return chrome.runtime.sendMessage({ ...msg, target: 'offscreen' });
}

async function ensureContentInjected(tabId) {
  try {
    const ping = await chrome.tabs.sendMessage(tabId, { type: 'hvlsPing' });
    if (ping?.ok) return;
  } catch {}
  await chrome.scripting.insertCSS({ target: { tabId }, files: ['content.css'] });
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ['shared/presets.js', 'shared/segments.js', 'content.js']
  });
}

function sendTab(tabId, msg) {
  chrome.tabs.sendMessage(tabId, msg).catch(() => {});
}

// --- Optional Local Sidecar Pinyin (non-blocking) ---

async function fetchSidecarPinyin(sidecarUrl, zh) {
  if (!zh) return '';
  try {
    const base = (sidecarUrl || 'http://127.0.0.1:8765').replace(/\/+$/, '');
    const res = await fetch(`${base}/pinyin?text=${encodeURIComponent(zh)}`, { signal: AbortSignal.timeout(700) });
    if (!res.ok) return '';
    const j = await res.json();
    return j?.pinyin || '';
  } catch {
    return '';
  }
}

async function fetchSidecarPinyinBatch(sidecarUrl, lines) {
  if (!Array.isArray(lines) || !lines.length) return [];
  const base = (sidecarUrl || 'http://127.0.0.1:8765').replace(/\/+$/, '');
  const out = new Array(lines.length).fill('');
  // Sub-chunk by 25 lines to keep URL well within safe length
  const CHUNK = 25;
  for (let i = 0; i < lines.length; i += CHUNK) {
    const slice = lines.slice(i, i + CHUNK);
    try {
      const res = await fetch(`${base}/pinyin-batch?q=${encodeURIComponent(JSON.stringify(slice))}`, {
        signal: AbortSignal.timeout(900)
      });
      if (!res.ok) break;
      const j = await res.json().catch(() => null);
      if (Array.isArray(j?.pinyins)) {
        j.pinyins.forEach((p, k) => { out[i + k] = p || ''; });
      }
    } catch {
      break;
    }
  }
  return out;
}

async function fetchGooglePinyinChunk(lines) {
  if (!lines.length) return [];
  const joined = lines.map((s) => String(s || '').replace(/\r?\n+/g, ' ').trim()).join('\n');
  try {
    const res = await fetch(
      'https://translate.googleapis.com/translate_a/single?client=gtx&sl=zh-CN&tl=vi&dt=rm',
      {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ q: joined }),
        signal: AbortSignal.timeout(4000)
      }
    );
    if (!res.ok) return lines.map(() => '');
    const data = await res.json();
    const rmRow = (data?.[0] || []).find((row) => typeof row?.[3] === 'string' && row[3].trim());
    if (!rmRow) return lines.map(() => '');
    const parts = rmRow[3].split(/\r?\n/);
    if (parts.length === lines.length) {
      return parts.map((s) => s.trim());
    }
  } catch {}
  return lines.map(() => '');
}

async function fetchPinyinBatchAny(sidecarUrl, lines) {
  const local = await fetchSidecarPinyinBatch(sidecarUrl, lines);
  if (local.some(Boolean)) return local;

  const out = new Array(lines.length).fill('');
  const CHUNK = 20;
  for (let i = 0; i < lines.length; i += CHUNK) {
    const part = await fetchGooglePinyinChunk(lines.slice(i, i + CHUNK));
    part.forEach((p, k) => { out[i + k] = p || ''; });
  }
  return out;
}

// --- Google Translate (ported from 1.1.8_0: used only when chosen, missing lines, or AI fails) ---

async function gt(text, sl = 'auto') {
  const srcLang = !sl || sl === 'auto' ? 'auto' : sl;
  const r = await fetch(
    `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(srcLang)}&tl=vi&dt=t`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ q: text }),
      signal: AbortSignal.timeout(10000)
    }
  );
  if (!r.ok) throw httpErr('Google Translate HTTP ' + r.status, r.status);
  return (await r.json())[0].map((c) => c[0]).join('');
}

async function translateGoogle(lines, sl = 'auto') {
  const out = [];
  let batch = [];
  let len = 0;
  const flush = async () => {
    if (!batch.length) return;
    const res = (await gt(batch.join('\n'), sl)).split('\n');
    if (res.length === batch.length) {
      out.push(...res.map((s) => s.trim()));
    } else {
      for (const l of batch) {
        out.push((await gt(l, sl)).trim());
      }
    }
    batch = [];
    len = 0;
  };
  for (const l of lines) {
    const line = String(l || '');
    if (len + line.length > 3000) await flush();
    batch.push(line);
    len += line.length + 1;
  }
  await flush();
  return out;
}

// --- Prompts & 1.1.8_0 Context Helpers ---

function ctxText(ctx, prev) {
  const t = [
    ctx?.title && 'Title: ' + ctx.title,
    ctx?.channel && 'Channel: ' + ctx.channel,
    ctx?.desc && 'Description: ' + ctx.desc
  ];
  if (prev?.length) t.push('Earlier lines, already translated: ' + JSON.stringify(prev));
  return t.filter(Boolean).join('\n').slice(0, 3000);
}

function buildSystemPrompt(cfg, batchMode) {
  const genre = HVLS_GENRES[cfg.genre] || HVLS_GENRES.auto;
  const glossaryMap = hvlsBuildGlossaryMap(cfg.genre, cfg.customGlossary);
  const glossaryEntries = Object.entries(glossaryMap);
  const glossaryRule = glossaryEntries.length
    ? 'Thuật ngữ & tên riêng BẮT BUỘC (giữ chuẩn theo bảng):\n' +
      glossaryEntries.slice(0, 70).map(([k, v]) => `- ${k} -> ${v}`).join('\n')
    : '';

  if (batchMode) {
    return [
      'You translate video subtitles into concise, natural Vietnamese: faithful to the original line, nothing fabricated or added.',
      'Input: JSON array of {i, d, en, n} where d is line duration in seconds and n (when present) is target max character length for vi. A second context text may give title, channel, description, and earlier translated lines: use it ONLY for context, never output it.',
      'Output ONLY a JSON array of {i, vi}, one per input line, matching the same i values, no other text.',
      'Translate meaning naturally rather than word-by-word: keep names, terms, and pronouns (ta/ngươi, sư huynh/đệ, anh/em, tôi/bạn...) strictly consistent with surrounding and earlier lines.',
      'Keep each line concise and readable on screen, preserving punctuation, tone (questions, humor, exclamations, emphasis), and fixing minor caption/ASR errors from context.',
      `HƯỚNG DẪN THỂ LOẠI (${genre.label}):\n${genre.styleGuide}`,
      glossaryRule
    ].filter(Boolean).join('\n\n');
  }

  return [
    'Bạn là chuyên gia dịch phụ đề video song ngữ sang tiếng Việt cực kỳ tự nhiên, mượt mà, đúng bối cảnh và ngắn gọn để đọc kịp khi xem phim.',
    'LUẬT DỊCH:',
    '1. Dịch chuẩn ngữ cảnh và đại từ xưng hô nhất quán với tiêu đề, bối cảnh hiện tại và các câu thoại trước đó.',
    '2. Văn phong gọn, súc tích, đúng sắc thái câu nói (hỏi, cảm thán, tấu hài, nghiêm túc). Không giải thích thừa.',
    '3. Nếu đầu vào OCR có sai chữ đồng âm hoặc nhầm vài nét rõ rệt so với mạch phim, tự nắn nhẹ `zh` cho đúng rồi dịch `vi` sát nghĩa.',
    `HƯỚNG DẪN THỂ LOẠI (${genre.label}):\n${genre.styleGuide}`,
    glossaryRule
  ].filter(Boolean).join('\n\n');
}

const BATCH_SCHEMA = {
  type: 'ARRAY',
  items: {
    type: 'OBJECT',
    properties: {
      i: { type: 'INTEGER' },
      vi: { type: 'STRING' }
    },
    required: ['i', 'vi']
  }
};

const ZH_VI_SCHEMA = {
  type: 'OBJECT',
  properties: {
    zh: { type: 'STRING' },
    vi: { type: 'STRING' }
  },
  required: ['zh', 'vi']
};

const SINGLE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    vi: { type: 'STRING' }
  },
  required: ['vi']
};

const SUMMARY_SCHEMA = {
  type: 'OBJECT',
  properties: {
    summary: { type: 'STRING' }
  },
  required: ['summary']
};

const slowModels = new Set(); // models that reject thinkingConfig/effort minimal with HTTP 400
const partsWrap = (user, ctx, wrap) => [user, ctx].filter(Boolean).map(wrap);

function modelCandidates(model) {
  return [model, ...HVLS_MODELS.map((m) => m.id).filter((id) => id !== model)];
}

function isGeminiRetryable(status, msg) {
  return (
    status === 503 ||
    status === 429 ||
    status === 404 ||
    /high demand|overloaded|try again later|unavailable|not found/i.test(msg || '')
  );
}

const PROVIDERS = {
  gemini: {
    name: 'Gemini',
    req: (key, model, sys, user, fast, _vid, ctx, schema) => [
      `${GEMINI_BASE}/${encodeURIComponent(model)}:generateContent`,
      { 'x-goog-api-key': key },
      {
        systemInstruction: { parts: [{ text: sys }] },
        contents: [{ role: 'user', parts: partsWrap(user, ctx, (text) => ({ text })) }],
        generationConfig: {
          responseMimeType: 'application/json',
          ...(schema ? { responseSchema: schema } : {}),
          ...(fast && !slowModels.has(model) ? { thinkingConfig: { thinkingLevel: 'minimal' } } : {})
        }
      }
    ],
    text: (j) => (j.candidates?.[0]?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || '').join('')
  },
  claude: {
    name: 'Claude',
    req: (key, model, sys, user, fast, _vid, ctx) => [
      'https://api.anthropic.com/v1/messages',
      {
        'x-api-key': key,
        'anthropic-version': '2026-10-21',
        'anthropic-dangerous-direct-browser-access': 'true'
      },
      {
        model,
        max_tokens: 16000,
        system: sys,
        messages: [{ role: 'user', content: partsWrap(user, ctx, (text) => ({ type: 'text', text })) }],
        ...(fast && !slowModels.has(model) ? { output_config: { effort: 'low' } } : {})
      }
    ],
    text: (j) => (j.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('')
  },
  vietdub: {
    name: 'VietDub',
    noFast: true,
    req: (key, model, _sys, user, _fast, vid, ctx) => [
      `${HVLS_GATEWAY}/translate/${encodeURIComponent(model)}`,
      { ...gwHeaders(key), ...(vid && { 'x-video': vid }) },
      { input: user, ...(ctx && { ctx }) }
    ],
    text: (j) => j.text
  }
};

async function callProviderRaw(prov, key, model, sys, user, vid, ctx, schema, timeoutMs, fast = !slowModels.has(model)) {
  const P = PROVIDERS[prov];
  if (!P) throw new Error('Nhà cung cấp AI không hợp lệ: ' + prov);
  const [url, headers, body] = P.req(key, model, sys, user, fast, vid, ctx, schema);

  let r;
  try {
    r = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (err) {
    throw httpErr(`${P.name}: ${err?.name === 'TimeoutError' ? 'Quá thời gian chờ' : err?.message || 'Lỗi mạng'}`, 504);
  }

  const j = await r.json().catch(() => ({}));
  if (fast && !P.noFast && r.status === 400 && /thinking|effort|json|mime|schema/i.test(j?.error?.message || '')) {
    slowModels.add(model);
    return callProviderRaw(prov, key, model, sys, user, vid, ctx, schema, timeoutMs, false);
  }
  if (!r.ok || j.error) {
    throw httpErr(`${P.name}: ${j.error?.message || 'HTTP ' + r.status}`, r.status);
  }
  return P.text(j) || '';
}

async function askBatchAI(prov, key, model, batch, vid, ctx, sys, depth = 0, timeoutMs = 60000) {
  const payload = JSON.stringify(batch);
  let txt = '';
  if (prov === 'gemini') {
    let lastErr = null;
    for (const m of modelCandidates(model)) {
      try {
        txt = await callProviderRaw(prov, key, m, sys, payload, vid, ctx, BATCH_SCHEMA, timeoutMs);
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
        if (!isGeminiRetryable(err.status, err.message)) throw err;
      }
    }
    if (lastErr) throw lastErr;
  } else {
    txt = await callProviderRaw(prov, key, model, sys, payload, vid, ctx, null, timeoutMs);
  }

  try {
    const startIdx = txt.indexOf('[');
    const endIdx = txt.lastIndexOf(']');
    if (startIdx >= 0 && endIdx > startIdx) {
      const arr = JSON.parse(txt.slice(startIdx, endIdx + 1));
      if (Array.isArray(arr)) return arr;
    }
  } catch {}

  if (depth >= 3 || batch.length < 2) return [];
  const h = batch.length >> 1;
  return [
    ...(await askBatchAI(prov, key, model, batch.slice(0, h), vid, ctx, sys, depth + 1, timeoutMs)),
    ...(await askBatchAI(prov, key, model, batch.slice(h), vid, ctx, sys, depth + 1, timeoutMs))
  ];
}

async function translateBatchAI(items, cfg, prov, vid, base = 0, ctx = '', timeoutMs = 60000) {
  const keyField = prov === 'vietdub' ? 'vietdubKey' : prov === 'claude' ? 'claudeKey' : 'geminiKey';
  const modelField = prov === 'vietdub' ? 'vietdubModel' : prov === 'claude' ? 'claudeModel' : 'model';
  const key = cfg[keyField];
  const model = cfg[modelField];
  if (!key) throw new Error(prov === 'vietdub' ? 'Chưa nhập key VietDub' : `Chưa nhập ${PROVIDERS[prov].name} API Key`);
  if (!model) throw new Error(`Chưa chọn model ${PROVIDERS[prov].name}`);

  const sys = buildSystemPrompt(cfg, true);
  const out = items.map((x) => x.en);
  const ok = items.map(() => false);
  let got = 0;

  for (let b = 0; b < items.length; b += BATCH) {
    const chunk = items.slice(b, b + BATCH).map((x, k) => ({
      i: base + b + k,
      d: x.d,
      en: x.en,
      n: x.n
    }));
    const rows = await askBatchAI(prov, key, model, chunk, vid, ctx, sys, 0, timeoutMs);
    for (const x of rows) {
      if (!x?.vi || !(x.i - base in out)) continue;
      out[x.i - base] = String(x.vi).trim();
      ok[x.i - base] = true;
      got++;
    }
  }

  if (!got) throw new Error(`${PROVIDERS[prov].name} trả về sai định dạng, thử model khác`);

  // Exact 1.1.8_0 rule: only use Google Translate to patch skipped or way-too-long lines
  const miss = out.flatMap((_s, i) => (ok[i] ? [] : [i]));
  const long = out.flatMap((s, i) => (ok[i] && hvlsTooLong(s, items[i].n) ? [i] : []));
  if (miss.length || long.length) {
    try {
      const alt = [];
      const redo = [...miss, ...long];
      const gtLines = await translateGoogle(redo.map((i) => items[i].en), 'auto');
      redo.forEach((i, k) => { alt[i] = gtLines[k]; });
      miss.forEach((i) => { if (alt[i]) out[i] = alt[i]; });
      hvlsFitLines(out, alt, items.map((x) => x.n)).forEach((s, i) => { out[i] = s; });
    } catch {}
  }
  return out;
}

// --- LRU Translation Cache ---

async function cacheGet(ck, len) {
  const hit = (await chrome.storage.local.get(ck))[ck];
  if (!hit || !Array.isArray(hit.vi) || hit.vi.length !== len) return null;
  return { vi: hit.vi, pinyin: Array.isArray(hit.pinyin) && hit.pinyin.length === len ? hit.pinyin : null };
}

async function cacheSet(ck, vi, pinyin) {
  const st = chrome.storage.local;
  try {
    const used = await st.getBytesInUse(null);
    if (used > 8e6) {
      const all = await st.get(null);
      const ents = Object.entries(all)
        .filter(([k]) => k.startsWith('cache:'))
        .map(([k, v]) => ({ k, t: v?.t || 0, size: new TextEncoder().encode(k + JSON.stringify(v)).length }));
      const toRemove = hvlsPickEvict(ents, used - 6e6);
      if (toRemove.length) await st.remove(toRemove);
    }
    await st.set({ [ck]: { t: Date.now(), vi, pinyin } });
  } catch {}
}

function glossaryHash(text) {
  const s = String(text || '').trim();
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

async function handleTranslate({ key, vid, items, batch, ctx, free }) {
  const cfg = await getCfg();
  let prov = free ? 'google' : hvlsProvider(cfg);
  if (prov === 'youtube') prov = 'google';
  const modelId = prov === 'vietdub' ? cfg.vietdubModel : prov === 'claude' ? cfg.claudeModel : prov === 'gemini' ? cfg.model : 'gt';
  const ck = `cache:${key}:${prov}:${modelId}:${cfg.genre}:${glossaryHash(cfg.customGlossary)}:v2`;

  if (batch == null) {
    const c = await cacheGet(ck, items.length);
    if (c) {
      if (cfg.showPinyin && !c.pinyin) {
        const filled = await fetchPinyinBatchAny(cfg.sidecarUrl, items.map((x) => x.en));
        if (filled.some(Boolean)) c.pinyin = filled;
      }
      cacheSet(ck, c.vi, c.pinyin);
    }
    return {
      vi: c?.vi || items.map(() => null),
      pinyin: c?.pinyin || null
    };
  }

  const b0 = batch * BATCH;
  const p0 = Math.max(0, b0 - 10);
  let c = (await cacheGet(ck, items.length)) || { vi: items.map(() => null), pinyin: null };
  const prev = items
    .slice(p0, b0)
    .map((x, k) => ({ en: x.en, vi: c.vi[p0 + k] }))
    .filter((x) => x.vi);

  const sliceItems = items.slice(b0, b0 + BATCH);
  const viPart = prov === 'google'
    ? await translateGoogle(sliceItems.map((x) => x.en), 'auto')
    : await translateBatchAI(sliceItems, cfg, prov, vid, b0, ctxText(ctx, prev));

  // Optional Pinyin computed via Sidecar (~5ms) or Google dt=rm fallback (never blocks AI translation)
  let pyPart = null;
  if (cfg.showPinyin) {
    pyPart = await fetchPinyinBatchAny(cfg.sidecarUrl, sliceItems.map((x) => x.en));
  }

  c = (await cacheGet(ck, items.length)) || { vi: items.map(() => null), pinyin: null };
  viPart.forEach((v, k) => { c.vi[b0 + k] = v; });
  if (pyPart && pyPart.some(Boolean)) {
    if (!c.pinyin) c.pinyin = items.map(() => '');
    pyPart.forEach((p, k) => { if (p) c.pinyin[b0 + k] = p; });
  }
  await cacheSet(ck, c.vi, c.pinyin);
  return { vi: c.vi, pinyin: c.pinyin };
}

// --- Hardsub OCR Contextual Translation (8s AI timeout, no premature Google panic) ---

const CJK_COUNT_RE = /[\u4e00-\u9fff\u3400-\u4dbf]/g;
const NOISE_ONLY_RE = /^(?:up|kk|hhh+|666+|233+|空降[\d:：]*|\d+[:：]\d+|[\W\d_]+)$/i;

function isValidOcrSubtitle(text) {
  const s = String(text || '').trim();
  if (!s || NOISE_ONLY_RE.test(s)) return false;
  const matches = s.match(CJK_COUNT_RE);
  return !!matches && matches.length >= 2;
}

function isValidViTranslation(vi) {
  const s = String(vi || '').trim();
  return !!s && !s.startsWith('[Lỗi') && !s.startsWith('(Chưa nhập');
}

async function maybeUpdateSceneSummary(tabId) {
  const st = liveTabs.get(tabId);
  if (!st || !st.active || st.summarizing) return;
  const count = st.history.length;
  if (count < 8 || count - (st.lastSummaryCount || 0) < 10) return;

  const cfg = await getCfg();
  const prov = hvlsProvider(cfg);
  if (prov !== 'gemini' && prov !== 'claude') return;
  const key = prov === 'gemini' ? cfg.geminiKey : cfg.claudeKey;
  if (!key) return;

  st.summarizing = true;
  st.lastSummaryCount = count;
  try {
    const meta = st.meta || {};
    const prompt = [
      'Tóm tắt ngắn gọn (tối đa 3 câu tiếng Việt) bối cảnh hiện tại của video để giữ mạch dịch phụ đề chính xác:',
      '- Nêu rõ: nhân vật/tên riêng vừa xuất hiện, mối quan hệ/cách xưng hô đang dùng, và tình huống hiện tại.',
      st.sceneSummary ? `Tóm tắt trước đó: ${st.sceneSummary}` : '',
      meta.title ? `Tiêu đề: ${meta.title}` : '',
      `Các câu thoại gần nhất: ${JSON.stringify(st.history.slice(-14))}`
    ].filter(Boolean).join('\n');

    const txt = await callProviderRaw(
      prov,
      key,
      prov === 'gemini' ? cfg.model : cfg.claudeModel,
      'Chỉ trả JSON {"summary": "..."}.',
      prompt,
      null,
      null,
      prov === 'gemini' ? SUMMARY_SCHEMA : null,
      8000
    );
    const parsed = JSON.parse(txt.slice(txt.indexOf('{'), txt.lastIndexOf('}') + 1));
    const cur = liveTabs.get(tabId);
    if (cur && parsed?.summary) cur.sceneSummary = String(parsed.summary).trim();
  } catch {} finally {
    const cur = liveTabs.get(tabId);
    if (cur) cur.summarizing = false;
  }
}

async function handleSidecarText({ tabId, zh, pinyin, seq }) {
  const tabState = liveTabs.get(tabId);
  if (!tabState || !tabState.active) return;
  if (!isValidOcrSubtitle(zh)) return;

  const cfg = await getCfg();
  // Show Chinese (and optional Pinyin) immediately before translation arrives
  sendTab(tabId, { type: 'subEarly', seq, zh, pinyin: cfg.showPinyin ? pinyin : '' });
  await enqueueTranslate(tabId, zh, seq, pinyin);
}

async function enqueueTranslate(tabId, text, seq, prePinyin) {
  const tabState = liveTabs.get(tabId);
  if (!tabState || !tabState.active) return;

  tabState.latestSeq = Math.max(tabState.latestSeq || 0, seq);
  if ((tabState.inFlight || 0) >= 1) {
    tabState.queued = { tabId, text, seq, prePinyin };
    return;
  }
  await runTranslateTurn(tabId, text, seq, prePinyin);
}

async function translateSingleOcrWithAI(cfg, tabState, text) {
  let prov = hvlsProvider(cfg);
  if (prov === 'youtube') prov = cfg.geminiKey ? 'gemini' : 'google';

  if (prov === 'google') {
    return { zh: text, vi: await gt(text, 'zh-CN'), usedGoogle: true };
  }

  const prevHistory = tabState.history.slice(-12);
  const meta = tabState.meta || {};
  const contextParts = [
    meta.title || tabState.title ? `Title: ${meta.title || tabState.title}` : '',
    meta.channel ? `Channel: ${meta.channel}` : '',
    meta.desc ? `Description: ${meta.desc}` : '',
    tabState.sceneSummary ? `Current scene summary: ${tabState.sceneSummary}` : '',
    prevHistory.length ? `Previous translated lines (keep pronouns/terms consistent): ${JSON.stringify(prevHistory)}` : ''
  ].filter(Boolean).join('\n');

  if (prov === 'vietdub') {
    const viList = await translateBatchAI([{ en: text, d: 2, n: Math.max(24, text.length * 4) }], cfg, 'vietdub', meta.vid || 'ocr', 0, contextParts, 8000);
    return { zh: text, vi: viList[0] || '' };
  }

  const key = prov === 'gemini' ? cfg.geminiKey : cfg.claudeKey;
  if (!key) {
    // Only fall back to Google when user truly has no API key
    return { zh: text, vi: await gt(text, 'zh-CN'), usedGoogle: true };
  }

  const sys = buildSystemPrompt(cfg, false) + '\nTrả về JSON đúng định dạng {"zh": "...", "vi": "..."}.';
  const userPayload = `Câu OCR cần dịch: ${text}`;

  let txt = '';
  if (prov === 'gemini') {
    let lastErr = null;
    for (const m of modelCandidates(cfg.model)) {
      try {
        txt = await callProviderRaw('gemini', key, m, sys, userPayload, null, contextParts, ZH_VI_SCHEMA, 8000);
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
        if (!isGeminiRetryable(err.status, err.message)) throw err;
      }
    }
    if (lastErr) throw lastErr;
  } else {
    txt = await callProviderRaw('claude', key, cfg.claudeModel, sys, userPayload, null, contextParts, null, 8000);
  }

  const s = txt.indexOf('{');
  const e = txt.lastIndexOf('}');
  if (s >= 0 && e > s) {
    const parsed = JSON.parse(txt.slice(s, e + 1));
    return {
      zh: String(parsed.zh || text).trim(),
      vi: String(parsed.vi || '').trim()
    };
  }
  throw new Error('AI không trả JSON hợp lệ');
}

async function runTranslateTurn(tabId, text, seq, prePinyin = '') {
  const tabState = liveTabs.get(tabId);
  if (!tabState || !tabState.active) return;

  tabState.inFlight = (tabState.inFlight || 0) + 1;
  try {
    const cfg = await getCfg();
    let finalZh = text;
    let pinyin = cfg.showPinyin ? (prePinyin || '') : '';
    let vi = '';

    try {
      const res = await translateSingleOcrWithAI(cfg, tabState, text);
      finalZh = res.zh || text;
      vi = res.vi || '';
      if (cfg.showPinyin && finalZh !== text) {
        const fixedPy = await fetchSidecarPinyin(cfg.sidecarUrl, finalZh);
        if (fixedPy) pinyin = fixedPy;
      }
    } catch (aiErr) {
      // Only fallback to Google AFTER AI retries fail
      try {
        vi = await gt(text, 'zh-CN');
      } catch {
        throw aiErr;
      }
    }

    const current = liveTabs.get(tabId);
    if (!current || !current.active || seq < current.seqDisplayed) return;
    current.seqDisplayed = seq;

    if (isValidViTranslation(vi) && isValidOcrSubtitle(finalZh)) {
      current.history.push({ zh: finalZh, vi });
      if (current.history.length > 24) current.history.shift();
      maybeUpdateSceneSummary(tabId);
    }

    sendTab(tabId, {
      type: 'subFinal',
      seq,
      zh: finalZh,
      pinyin,
      vi
    });
  } catch (err) {
    sendTab(tabId, {
      type: 'subFinal',
      seq,
      zh: text,
      pinyin: prePinyin || '',
      vi: `[Lỗi dịch: ${err.message}]`
    });
  } finally {
    const current = liveTabs.get(tabId);
    if (current) {
      current.inFlight = Math.max(0, (current.inFlight || 1) - 1);
      if (current.queued && current.active) {
        const next = current.queued;
        current.queued = null;
        runTranslateTurn(next.tabId, next.text, next.seq, next.prePinyin);
      }
    }
  }
}

async function startOcrMode(tabId) {
  const cfg = await getCfg();

  await stopOcrMode();
  await ensureContentInjected(tabId);

  const tab = await chrome.tabs.get(tabId).catch(() => null);
  const meta = await chrome.tabs.sendMessage(tabId, { type: 'getPageMetadata' }).catch(() => null);
  const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });

  liveTabs.set(tabId, {
    tabId,
    active: true,
    seqDisplayed: 0,
    history: [],
    sceneSummary: '',
    lastSummaryCount: 0,
    summarizing: false,
    title: meta?.title || tab?.title || '',
    meta: meta || { title: tab?.title || '' }
  });

  sendTab(tabId, { type: 'audioModeStatus', active: true, state: 'connecting' });
  const res = await sendOffscreen({
    type: 'startCapture',
    tabId,
    streamId,
    cfg: {
      sidecarUrl: cfg.sidecarUrl,
      ocrBottomPct: cfg.ocrBottomPct,
      customGlossary: cfg.customGlossary,
      initialVideoRect: meta?.videoRect || null
    }
  });
  if (res?.error) {
    liveTabs.delete(tabId);
    sendTab(tabId, { type: 'audioModeStatus', active: false, error: res.error });
    throw new Error(res.error);
  }
  return { ok: true, tabId, backend: res?.backend };
}

async function stopOcrMode(tabId = null) {
  for (const [id, st] of liveTabs.entries()) {
    if (tabId == null || id === tabId) {
      st.active = false;
      liveTabs.delete(id);
      sendTab(id, { type: 'audioModeStatus', active: false, state: 'stopped' });
    }
  }
  if (await chrome.offscreen.hasDocument().catch(() => false)) {
    await chrome.runtime.sendMessage({ type: 'stopCapture', target: 'offscreen' }).catch(() => {});
    await chrome.offscreen.closeDocument().catch(() => {});
  }
  return { ok: true };
}

// Broadcast setting updates to tabs and offscreen session (never forward keys to offscreen)
chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'local') return;
  const full = await getCfg();
  const masked = maskCfg(full);
  const tabs = await chrome.tabs.query({});
  for (const t of tabs) {
    if (t.id) sendTab(t.id, { type: 'cfgChanged', cfg: masked });
  }
  if (await chrome.offscreen.hasDocument().catch(() => false)) {
    chrome.runtime.sendMessage({
      type: 'updateCfg',
      target: 'offscreen',
      cfg: {
        sidecarUrl: full.sidecarUrl,
        ocrBottomPct: full.ocrBottomPct,
        customGlossary: full.customGlossary
      }
    }).catch(() => {});
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  if (liveTabs.has(tabId)) stopOcrMode(tabId);
});

const handlers = {
  getCfg: async () => maskCfg(await getCfg()),
  translate: handleTranslate,
  checkKey: async ({ key }, sender) => {
    const cfg = await getCfg();
    const k = ((!sender?.tab && key) || cfg.vietdubKey || '').trim();
    const r = await fetch(`${HVLS_GATEWAY}/key`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...gwHeaders(k) },
      body: JSON.stringify({})
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw httpErr(j.error?.message || 'HTTP ' + r.status, r.status);
    return j;
  },
  startAudio: async ({ tabId }, sender) => {
    const targetId = tabId || sender?.tab?.id;
    if (!targetId) throw new Error('Không xác định được tab đang phát video');
    return startOcrMode(targetId);
  },
  stopAudio: async ({ tabId }, sender) => stopOcrMode(tabId ?? sender?.tab?.id ?? null),
  getLiveStatus: async ({ tabId }) => {
    const st = tabId ? liveTabs.get(tabId) : Array.from(liveTabs.values())[0];
    return { active: !!st?.active, tabId: st?.tabId || null };
  },
  videoRect: async ({ rect }, sender) => {
    const tabId = sender?.tab?.id;
    if (!tabId || !liveTabs.get(tabId)?.active) return { ok: false };
    if (await chrome.offscreen.hasDocument().catch(() => false)) {
      chrome.runtime.sendMessage({ type: 'videoRect', target: 'offscreen', tabId, rect }).catch(() => {});
    }
    return { ok: true };
  },
  testAI: async ({ provider, key, model, genre, customGlossary }) => {
    const t0 = Date.now();
    const stored = await getCfg();
    const cfg = {
      ...stored,
      provider,
      genre: genre || stored.genre,
      customGlossary: customGlossary ?? stored.customGlossary,
      ...(provider === 'gemini' ? { geminiKey: key, model } : {}),
      ...(provider === 'claude' ? { claudeKey: key, claudeModel: model } : {}),
      ...(provider === 'vietdub' ? { vietdubKey: key, vietdubModel: model } : {})
    };
    const zh = '道友请留步，此地灵气浓郁，莫非有秘境即将开启？';
    let vi = '';
    if (provider === 'google' || provider === 'youtube') {
      vi = await gt(zh, 'zh-CN');
    } else {
      const arr = await translateBatchAI([{ en: zh, d: 3, n: 60 }], cfg, provider, 'test', 0, '');
      vi = arr[0] || '';
    }
    const pinyin = cfg.showPinyin ? await fetchSidecarPinyin(cfg.sidecarUrl, zh) : '';
    return { zh, pinyin, vi, ms: Date.now() - t0 };
  },
  checkSidecarHealth: async ({ sidecarUrl }) => {
    const base = (sidecarUrl || 'http://127.0.0.1:8765').replace(/\/+$/, '');
    const res = await fetch(`${base}/health`, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  },
  asrState: async ({ tabId, state, detail }) => {
    sendTab(tabId, { type: 'audioModeStatus', active: true, state, detail });
    return { ok: true };
  },
  asrError: async ({ tabId, error }) => {
    const st = liveTabs.get(tabId);
    if (st) st.active = false;
    liveTabs.delete(tabId);
    sendTab(tabId, { type: 'audioModeStatus', active: false, error });
    return { ok: true };
  },
  sidecarText: async (msg) => {
    handleSidecarText(msg);
    return { ok: true };
  }
};

const TAB_TYPES = new Set([
  'getCfg',
  'translate',
  'checkKey',
  'getLiveStatus',
  'videoRect',
  'asrState',
  'asrError',
  'sidecarText'
]);

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return false;
  if (msg?.target === 'offscreen') return false;
  const h = Object.hasOwn(handlers, msg?.type) && handlers[msg.type];
  if (!h || (sender.tab && !TAB_TYPES.has(msg.type))) return false;
  if (sender.tab && msg.items?.length > 10000) return false;
  ready
    .then(() => h(msg, sender))
    .then((res) => reply(res ?? { ok: true }))
    .catch((err) => reply({ error: String(err?.message || err), code: err?.code }));
  return true;
});
