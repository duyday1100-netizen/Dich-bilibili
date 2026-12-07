const $ = (id) => document.getElementById(id);

let activeTab = null;
let cfg = { ...HVLS_DEFAULTS };
let liveState = { ocrActive: false, ccActive: false, canCC: false };
let sidecarOk = false;

const GENRE_PREVIEWS = {
  auto: {
    zh: '师兄小心，前面有妖兽埋伏！',
    py: 'Shīxiōng xiǎoxīn, qiánmiàn yǒu yāoshòu máifú!',
    vi: 'Sư huynh cẩn thận, phía trước có yêu thú mai phục!'
  },
  xianxia: {
    zh: '道友请留步，此地灵气浓郁。',
    py: 'Dàoyǒu qǐng liúbù, cǐdì língqì nóngyù.',
    vi: 'Đạo hữu xin dừng bước, nơi này linh khí nồng đậm.'
  },
  bear_cartoon: {
    zh: '省流：可就由不得他了！',
    py: 'Shěngliú: kě jiù yóu bùdé tā le!',
    vi: 'Tóm lại là: giờ không tới lượt hắn quyết nữa đâu!'
  },
  review: {
    zh: '这一段反转确实精彩，男主直接逆袭。',
    py: 'Zhè yī duàn fǎnzhuǎn quèshí jīngcǎi, nánzhǔ zhíjiē nìxí.',
    vi: 'Đoạn bẻ lái này cuốn thật sự, anh main lật kèo luôn.'
  },
  ai_tech: {
    zh: '微调大模型时，显存和上下文窗口最关键。',
    py: 'Wēitiáo dà móxíng shí, xiǎncún hé shàngxiàwén chuāngkǒu zuì guānjiàn.',
    vi: 'Khi fine-tune LLM, VRAM và context window là quan trọng nhất.'
  },
  daily: {
    zh: '好家伙，这也太离谱了吧！',
    py: 'Hǎojiāhuo, zhè yě tài lípǔ le ba!',
    vi: 'Trời đất ơi, thế này cũng vô lý quá đi mất!'
  }
};

const COLOR_HEX = {
  yellow: '#ffe14d',
  white: '#ffffff',
  green: '#7ee2a8',
  blue: '#7cc8f8'
};

function showError(msg) {
  const el = $('errBox');
  if (!msg) {
    el.style.display = 'none';
    el.textContent = '';
    return;
  }
  el.style.display = 'block';
  el.textContent = msg;
}

async function saveCfg(patch) {
  cfg = { ...cfg, ...patch };
  await chrome.storage.local.set(patch);
  renderPreview();
  renderProviderBoxes();
}

function renderProviderBoxes() {
  const p = cfg.provider || 'gemini';
  $('boxGemini').style.display = p === 'gemini' ? 'block' : 'none';
  $('boxVietdub').style.display = p === 'vietdub' ? 'block' : 'none';
  $('boxClaude').style.display = p === 'claude' ? 'block' : 'none';
}

function renderGenres() {
  const grid = $('genreGrid');
  grid.replaceChildren();
  for (const g of Object.values(HVLS_GENRES)) {
    const btn = document.createElement('button');
    btn.className = `genre-btn${cfg.genre === g.id ? ' active' : ''}`;
    btn.textContent = g.label;
    btn.addEventListener('click', async () => {
      await saveCfg({ genre: g.id });
      renderGenres();
    });
    grid.appendChild(btn);
  }
}

function renderPreview() {
  const p = GENRE_PREVIEWS[cfg.genre] || GENRE_PREVIEWS.xianxia;
  $('prevZh').style.display = cfg.showZh ? 'block' : 'none';
  $('prevPy').style.display = cfg.showPinyin ? 'block' : 'none';
  $('prevVi').style.display = cfg.showVi ? 'block' : 'none';
  $('prevVi').style.color = COLOR_HEX[cfg.subColor || 'yellow'] || '#ffe14d';
  $('prevZh').textContent = p.zh;
  $('prevPy').textContent = p.py;
  $('prevVi').textContent = p.vi;
}

function renderButtons() {
  const btnOcr = $('btnOcr');
  const btnCC = $('btnCC');
  const pill = $('statusPill');

  if (liveState.ccActive) {
    btnCC.textContent = 'Tắt Phụ Đề CC Đang Chạy';
    btnCC.classList.add('stop');
  } else {
    btnCC.textContent = 'Dịch Phụ Đề Có Sẵn (YouTube / Bilibili CC)';
    btnCC.classList.remove('stop');
  }
  btnCC.disabled = !liveState.canCC;

  if (liveState.ocrActive) {
    btnOcr.textContent = 'Dừng Đọc Hardsub (OCR)';
    btnOcr.classList.add('stop');
    pill.textContent = 'Đang quét Hardsub';
    pill.classList.add('live');
  } else {
    btnOcr.textContent = 'Bật Đọc Hardsub (OCR Trong Video)';
    btnOcr.classList.remove('stop');
    if (liveState.ccActive) {
      pill.textContent = 'Đang dịch CC';
      pill.classList.add('live');
    } else {
      pill.textContent = 'Chờ kích hoạt';
      pill.classList.remove('live');
    }
  }
}

async function refreshTabStatus() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  activeTab = tab || null;

  const liveRes = await chrome.runtime.sendMessage({ type: 'getLiveStatus', tabId: tab?.id }).catch(() => ({}));
  liveState.ocrActive = !!liveRes?.active;

  if (tab?.id) {
    const tabRes = await chrome.tabs.sendMessage(tab.id, { type: 'getTabStatus' }).catch(() => null);
    liveState.ccActive = !!tabRes?.ccActive;
    liveState.canCC = !!tabRes?.canCC;
  }
  renderButtons();
}

async function refreshSidecarStatus() {
  const pill = $('sidecarPill');
  const res = await chrome.runtime.sendMessage({
    type: 'checkSidecarHealth',
    sidecarUrl: cfg.sidecarUrl
  }).catch((e) => ({ error: e.message }));

  if (res?.ok) {
    sidecarOk = true;
    const parts = [];
    if (res.ocrReady) parts.push('OCR');
    if (res.pinyinReady) parts.push('Pinyin');
    pill.textContent = `Local Sidecar: Sẵn sàng (${parts.join(' + ') || 'Ready'})`;
    pill.classList.add('live');
  } else {
    sidecarOk = false;
    pill.textContent = 'Sidecar OCR chưa bật (YouTube/Bilibili CC vẫn dịch bình thường)';
    pill.classList.remove('live');
  }
}

function populateSelect(sel, items, getVal, getLabel) {
  sel.replaceChildren();
  for (const item of items) {
    const opt = document.createElement('option');
    opt.value = getVal(item);
    opt.textContent = getLabel(item);
    sel.appendChild(opt);
  }
}

async function init() {
  document.querySelectorAll('.tab').forEach((tabEl) => {
    tabEl.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
      document.querySelectorAll('.panel').forEach((p) => p.classList.remove('active'));
      tabEl.classList.add('active');
      $(`tab-${tabEl.dataset.tab}`).classList.add('active');
    });
  });

  populateSelect($('provider'), HVLS_PROVIDERS, (x) => x.id, (x) => x.label);
  populateSelect($('model'), HVLS_MODELS, (x) => x.id, (x) => x.label);
  populateSelect($('vietdubModel'), HVLS_VIETDUB_MODELS, (x) => x.id, (x) => x.label);
  populateSelect($('claudeModel'), HVLS_CLAUDE_MODELS, (x) => x.id, (x) => x.label);

  const stored = await chrome.storage.local.get(HVLS_DEFAULTS);
  cfg = { ...HVLS_DEFAULTS, ...stored };
  if (!HVLS_PROVIDERS.some((p) => p.id === cfg.provider)) cfg.provider = 'gemini';

  $('provider').value = cfg.provider;
  $('geminiKey').value = cfg.geminiKey || '';
  $('model').value = HVLS_MODELS.some((m) => m.id === cfg.model) ? cfg.model : HVLS_DEFAULTS.model;
  $('vietdubKey').value = cfg.vietdubKey || '';
  $('vietdubModel').value = HVLS_VIETDUB_MODELS.some((m) => m.id === cfg.vietdubModel) ? cfg.vietdubModel : 'fast';
  $('claudeKey').value = cfg.claudeKey || '';
  $('claudeModel').value = HVLS_CLAUDE_MODELS.some((m) => m.id === cfg.claudeModel) ? cfg.claudeModel : HVLS_DEFAULTS.claudeModel;

  $('showZh').checked = !!cfg.showZh;
  $('showPinyin').checked = !!cfg.showPinyin;
  $('showVi').checked = !!cfg.showVi;
  $('subSize').value = cfg.subSize || 'medium';
  $('subColor').value = cfg.subColor || 'yellow';
  $('subBg').value = cfg.subBg || 'translucent';
  $('ocrBottomPct').value = cfg.ocrBottomPct || 18;
  $('ocrPctVal').textContent = cfg.ocrBottomPct || 18;
  $('ocrOverlayPos').value = cfg.ocrOverlayPos || 'above_ocr';
  $('customGlossary').value = cfg.customGlossary || '';

  renderProviderBoxes();
  renderGenres();
  renderPreview();
  await Promise.all([refreshTabStatus(), refreshSidecarStatus()]);

  $('provider').addEventListener('change', (e) => saveCfg({ provider: e.target.value }));
  $('geminiKey').addEventListener('input', (e) => saveCfg({ geminiKey: e.target.value.trim() }));
  $('model').addEventListener('change', (e) => saveCfg({ model: e.target.value }));
  $('vietdubKey').addEventListener('input', (e) => saveCfg({ vietdubKey: e.target.value.trim() }));
  $('vietdubModel').addEventListener('change', (e) => saveCfg({ vietdubModel: e.target.value }));
  $('claudeKey').addEventListener('input', (e) => saveCfg({ claudeKey: e.target.value.trim() }));
  $('claudeModel').addEventListener('change', (e) => saveCfg({ claudeModel: e.target.value }));

  $('showZh').addEventListener('change', (e) => saveCfg({ showZh: e.target.checked }));
  $('showPinyin').addEventListener('change', (e) => saveCfg({ showPinyin: e.target.checked }));
  $('showVi').addEventListener('change', (e) => saveCfg({ showVi: e.target.checked }));
  $('subSize').addEventListener('change', (e) => saveCfg({ subSize: e.target.value }));
  $('subColor').addEventListener('change', (e) => saveCfg({ subColor: e.target.value }));
  $('subBg').addEventListener('change', (e) => saveCfg({ subBg: e.target.value }));
  $('ocrBottomPct').addEventListener('input', (e) => {
    $('ocrPctVal').textContent = e.target.value;
    saveCfg({ ocrBottomPct: Number(e.target.value) });
  });
  $('ocrOverlayPos').addEventListener('change', (e) => saveCfg({ ocrOverlayPos: e.target.value }));
  $('customGlossary').addEventListener('input', (e) => saveCfg({ customGlossary: e.target.value }));

  $('btnCC').addEventListener('click', async () => {
    showError('');
    if (!activeTab?.id) return;
    const res = await chrome.tabs.sendMessage(activeTab.id, { type: 'toggleCC' }).catch((e) => ({ error: e.message }));
    if (res?.error) return showError(res.error);
    if (res?.noCC) {
      return showError('Video này không có phụ đề CC. Hãy bật Sidecar rồi bấm "Bật Đọc Hardsub (OCR Trong Video)" ở dưới!');
    }
    liveState.ccActive = !!res?.ccActive;
    renderButtons();
  });

  $('btnOcr').addEventListener('click', async () => {
    showError('');
    if (!activeTab?.id) return showError('Không tìm thấy tab đang mở.');
    if (liveState.ocrActive) {
      await chrome.runtime.sendMessage({ type: 'stopAudio', tabId: activeTab.id });
      liveState.ocrActive = false;
      renderButtons();
      return;
    }
    if (!sidecarOk) {
      return showError('Cần bật Local Sidecar (chạy hanviet-live-sub\\sidecar\\run.ps1) để đọc chữ Hardsub trong video.');
    }
    $('btnOcr').disabled = true;
    const res = await chrome.runtime.sendMessage({ type: 'startAudio', tabId: activeTab.id }).catch((e) => ({ error: e.message }));
    $('btnOcr').disabled = false;
    if (res?.error) return showError(res.error);
    liveState.ocrActive = true;
    liveState.ccActive = false;
    renderButtons();
  });

  $('btnTest').addEventListener('click', async () => {
    const out = $('testOut');
    out.style.display = 'block';
    out.textContent = 'Đang kiểm tra dịch thử...';
    const prov = $('provider').value;
    const key =
      prov === 'gemini' ? $('geminiKey').value.trim()
        : prov === 'vietdub' ? $('vietdubKey').value.trim()
          : prov === 'claude' ? $('claudeKey').value.trim()
            : '';
    const model =
      prov === 'gemini' ? $('model').value
        : prov === 'vietdub' ? $('vietdubModel').value
          : prov === 'claude' ? $('claudeModel').value
            : prov;

    const res = await chrome.runtime.sendMessage({
      type: 'testAI',
      provider: prov,
      key,
      model,
      genre: cfg.genre,
      customGlossary: $('customGlossary').value
    }).catch((e) => ({ error: e.message }));

    if (res?.error) {
      out.textContent = `Lỗi: ${res.error}`;
      return;
    }
    out.replaceChildren();
    const lines = [
      `OK (${prov} / ${model} · ${res.ms} ms)`,
      `Hán: ${res.zh}`,
      ...(res.pinyin ? [`Pinyin: ${res.pinyin}`] : []),
      `Việt: ${res.vi}`
    ];
    for (const line of lines) {
      const d = document.createElement('div');
      d.textContent = line;
      out.appendChild(d);
    }
  });
}

init();
