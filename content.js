// Content script: manages 3-line subtitle overlay (anti-occlusion in OCR mode),
// YouTube & Bilibili CC translation ported from 1.1.8_0 (subtitle-only, zero TTS),
// and exact <video> rect measurement for Hardsub OCR.
(() => {
  if (window.__hvlsLoaded) return;
  window.__hvlsLoaded = true;

  let cfg = { ...HVLS_DEFAULTS };
  const BATCH = HVLS_BATCH_SIZE || 150;
  const CPS = 16;

  const state = {
    ccTracks: {},     // videoKey -> { lang, words, segs, url }
    ytTracks: {},     // videoKey -> { lang, words } (YouTube auto-translate track)
    biliSubList: [],
    ccActive: false,
    ccKey: null,
    waitingKey: null,
    segs: null,       // [{ start, end, zh }]
    vi: null,         // [string | null]
    pinyin: null,     // [string] | null
    aiFail: false,
    ytFail: false,
    keyDead: false,
    ad: false,
    hold: null,
    ocrActive: false,
    lastRenderedIdx: -2,
    runId: 0,
    ccByUs: false,
    notice: null,
    lastUrl: location.href
  };

  const sendBg = async (msg) => {
    try {
      return await chrome.runtime.sendMessage(msg);
    } catch (err) {
      return {
        error: chrome.runtime?.id
          ? err?.message || 'Lỗi kết nối background'
          : 'Extension vừa được cập nhật, hãy tải lại trang (F5).'
      };
    }
  };

  async function loadCfg() {
    const res = await sendBg({ type: 'getCfg' });
    if (res && !res.error) {
      cfg = { ...HVLS_DEFAULTS, ...res };
      refreshOverlayStyle();
    }
  }
  loadCfg();

  // --- Video & Player Helpers ---

  const isYouTube = () => location.hostname.includes('youtube.com');
  const isBilibili = () => location.hostname.includes('bilibili.com');
  const inAd = () => isYouTube() && !!document.querySelector('#movie_player.ad-showing');

  function currentVideoKey() {
    if (isYouTube()) {
      const v = new URLSearchParams(location.search).get('v');
      return v ? `yt:${v}` : null;
    }
    if (isBilibili()) {
      const m = location.pathname.match(/\/video\/(BV[\w]+|av\d+)/i);
      const p = new URLSearchParams(location.search).get('p') || '1';
      return m ? `bili:${m[1]}:p${p}` : `bili:${location.pathname}`;
    }
    return `web:${location.origin}${location.pathname}`;
  }

  function getVideoEl() {
    if (isYouTube()) return document.querySelector('#movie_player video');
    if (isBilibili()) {
      const bv = document.querySelector('.bpx-player-video-wrap video, .bilibili-player-video video');
      if (bv) return bv;
    }
    const videos = Array.from(document.querySelectorAll('video')).filter(
      (v) => v.readyState > 0 || v.src || v.currentSrc
    );
    if (!videos.length) return document.querySelector('video');
    return videos.sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0];
  }

  function getOverlayHost() {
    if (document.fullscreenElement) return { host: document.fullscreenElement, fixed: false };
    if (isYouTube()) {
      const p = document.querySelector('#movie_player');
      if (p) return { host: p, fixed: false };
    }
    if (isBilibili()) {
      const p = document.querySelector('.bpx-player-video-area, .bilibili-player-video-wrap');
      if (p) return { host: p, fixed: false };
    }
    const v = getVideoEl();
    if (v?.parentElement && getComputedStyle(v.parentElement).position !== 'static') {
      return { host: v.parentElement, fixed: false };
    }
    return { host: document.body, fixed: true };
  }

  // --- Exact Video Bounding Rect & Anti-Occlusion Overlay ---

  let rectEpoch = 0;
  let rectResizeObs = null;
  let observedVideo = null;
  let rectSyncTimer = null;

  function measureVideoRect() {
    const v = getVideoEl();
    if (!v || !window.innerWidth || !window.innerHeight) {
      return { valid: false, epoch: ++rectEpoch };
    }
    const r = v.getBoundingClientRect();
    const visLeft = Math.max(0, r.left);
    const visTop = Math.max(0, r.top);
    const visRight = Math.min(window.innerWidth, r.right);
    const visBottom = Math.min(window.innerHeight, r.bottom);
    const visW = visRight - visLeft;
    const visH = visBottom - visTop;

    if (visW < 120 || visH < 80) {
      return { valid: false, epoch: ++rectEpoch };
    }
    const bottomPct = Math.max(12, Math.min(30, Number(cfg.ocrBottomPct) || 18));
    return {
      valid: true,
      xNorm: visLeft / window.innerWidth,
      yNorm: visTop / window.innerHeight,
      wNorm: visW / window.innerWidth,
      hNorm: visH / window.innerHeight,
      vpW: window.innerWidth,
      vpH: window.innerHeight,
      cssLeft: visLeft,
      cssTop: visTop,
      cssW: visW,
      cssH: visH,
      bottomPct,
      epoch: ++rectEpoch
    };
  }

  function ensureVideoObserved() {
    const v = getVideoEl();
    if (v === observedVideo) return;
    if (rectResizeObs) {
      try { rectResizeObs.disconnect(); } catch {}
    }
    observedVideo = v;
    if (v && typeof ResizeObserver !== 'undefined') {
      rectResizeObs = new ResizeObserver(() => scheduleRectSync());
      rectResizeObs.observe(v);
    }
  }

  function sendVideoRectNow() {
    ensureVideoObserved();
    const rect = measureVideoRect();
    if (state.ocrActive) {
      sendBg({ type: 'videoRect', rect });
      positionOverlaySafely(rect);
    }
    return rect;
  }

  function scheduleRectSync(delayMs = 90) {
    if (!state.ocrActive) return;
    clearTimeout(rectSyncTimer);
    rectSyncTimer = setTimeout(() => sendVideoRectNow(), delayMs);
  }

  window.addEventListener('resize', () => scheduleRectSync(120), { passive: true });
  window.addEventListener('scroll', () => scheduleRectSync(100), { passive: true });
  document.addEventListener('fullscreenchange', () => {
    if (boxEl) ensureOverlay();
    scheduleRectSync(120);
  });

  // --- 3-Line Subtitle Overlay + Loader + Drag ---

  let boxEl = null;
  let badgeEl = null;
  let viEl = null;
  let pyEl = null;
  let zhEl = null;
  let loaderEl = null;
  let hideTimer = null;
  let noticeTimer = null;

  function ensureOverlay() {
    const { host, fixed } = getOverlayHost();
    if (!host) return null;
    if (boxEl) {
      if (boxEl.parentElement !== host) {
        boxEl.classList.toggle('hvls-fixed', fixed);
        host.appendChild(boxEl);
      }
      return boxEl;
    }

    boxEl = document.createElement('div');
    boxEl.className = `hvls-overlay${fixed ? ' hvls-fixed' : ''}`;
    boxEl.hidden = true;

    badgeEl = document.createElement('div');
    badgeEl.className = 'hvls-badge';

    zhEl = document.createElement('div');
    zhEl.className = 'hvls-zh';

    pyEl = document.createElement('div');
    pyEl.className = 'hvls-py';

    viEl = document.createElement('div');
    viEl.className = 'hvls-vi';

    boxEl.append(badgeEl, zhEl, pyEl, viEl);
    host.appendChild(boxEl);
    initOverlayDrag(boxEl);
    refreshOverlayStyle();
    return boxEl;
  }

  function initOverlayDrag(el) {
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let baseDx = 0;
    let baseDy = 0;

    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
      baseDx = Number(cfg.overlayOffsetX) || 0;
      baseDy = Number(cfg.overlayOffsetY) || 0;
      el.classList.add('hvls-dragging');
      el.setPointerCapture(e.pointerId);
    });

    el.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      cfg.overlayOffsetX = Math.round(baseDx + (e.clientX - startX));
      cfg.overlayOffsetY = Math.round(baseDy + (e.clientY - startY));
      applyOverlayTransform();
    });

    const finish = (e) => {
      if (!dragging) return;
      dragging = false;
      el.classList.remove('hvls-dragging');
      try { el.releasePointerCapture(e.pointerId); } catch {}
      if (state.ocrActive) positionOverlaySafely();
      chrome.storage.local?.set?.({
        overlayOffsetX: cfg.overlayOffsetX || 0,
        overlayOffsetY: cfg.overlayOffsetY || 0
      });
    };
    el.addEventListener('pointerup', finish);
    el.addEventListener('pointercancel', finish);
  }

  function applyOverlayTransform() {
    if (!boxEl) return;
    const dx = state.ocrActive ? 0 : (Number(cfg.overlayOffsetX) || 0);
    const dy = state.ocrActive ? 0 : (Number(cfg.overlayOffsetY) || 0);
    boxEl.style.transform = `translate(calc(-50% + ${dx}px), ${dy}px)`;
  }

  function positionOverlaySafely(preRect = null) {
    if (!boxEl || boxEl.hidden) return;
    if (!state.ocrActive) {
      boxEl.style.top = '';
      boxEl.style.bottom = `${Math.max(4, Math.min(45, Number(cfg.subBottomPct) || 12))}%`;
      boxEl.style.visibility = '';
      applyOverlayTransform();
      return;
    }

    const vRect = preRect || measureVideoRect();
    const bottomPct = Math.max(12, Math.min(30, Number(cfg.ocrBottomPct) || 18));
    boxEl.style.visibility = '';
    applyOverlayTransform();

    if (cfg.ocrOverlayPos === 'top') {
      boxEl.style.bottom = '';
      boxEl.style.top = '5%';
    } else {
      // Place directly above the bottom hardsub strip
      boxEl.style.top = '';
      boxEl.style.bottom = `${bottomPct + 4}%`;
    }

    if (!vRect?.valid) return;
    // Verify no geometric overlap with bottom OCR strip
    const ocrTop = vRect.cssTop + vRect.cssH * (1 - bottomPct / 100) - 6;
    const ocrBottom = vRect.cssTop + vRect.cssH + 6;
    const bRect = boxEl.getBoundingClientRect();
    const overlapsY = bRect.bottom > ocrTop && bRect.top < ocrBottom;
    const overlapsX = bRect.right > vRect.cssLeft && bRect.left < vRect.cssLeft + vRect.cssW;

    if (overlapsX && overlapsY) {
      boxEl.style.bottom = '';
      boxEl.style.top = '4%';
      const bRectTop = boxEl.getBoundingClientRect();
      const stillOverlaps =
        bRectTop.bottom > ocrTop &&
        bRectTop.top < ocrBottom &&
        bRectTop.right > vRect.cssLeft &&
        bRectTop.left < vRect.cssLeft + vRect.cssW;
      if (stillOverlaps) {
        // Too little vertical height to avoid covering the hardsub strip cleanly: hide overlay so OCR stays unoccluded
        boxEl.style.visibility = 'hidden';
      }
    }
  }

  function refreshOverlayStyle() {
    if (!boxEl) return;
    boxEl.dataset.style = hvlsSubStyle(cfg);
    if (zhEl) zhEl.hidden = !cfg.showZh;
    if (pyEl) pyEl.hidden = !cfg.showPinyin;
    if (viEl) viEl.hidden = !cfg.showVi;
    positionOverlaySafely();
  }

  function renderSub({ zh = '', pinyin = '', vi = '', badge = '', livePulse = false, autoHideMs = 0 }) {
    const box = ensureOverlay();
    if (!box) return;
    if (hideTimer) {
      clearTimeout(hideTimer);
      hideTimer = null;
    }

    const hasContent = Boolean(zh || pinyin || vi || badge);
    box.hidden = !hasContent;
    if (!hasContent) return;

    badgeEl.replaceChildren();
    if (badge) {
      if (livePulse) {
        const dot = document.createElement('span');
        dot.className = 'hvls-dot';
        badgeEl.appendChild(dot);
      }
      badgeEl.appendChild(document.createTextNode(badge));
    }

    zhEl.textContent = zh;
    pyEl.textContent = pinyin;
    viEl.textContent = vi;
    refreshOverlayStyle();

    if (autoHideMs > 0) {
      hideTimer = setTimeout(() => {
        if (!state.ccActive && !state.ocrActive && boxEl) boxEl.hidden = true;
      }, autoHideMs);
    }
  }

  function setLoader(msg) {
    const { host } = getOverlayHost();
    if (!host) return;
    if (!loaderEl || loaderEl.parentElement !== host) {
      loaderEl?.remove();
      loaderEl = document.createElement('div');
      loaderEl.className = 'hvls-load';
      loaderEl.setAttribute('role', 'status');
      const spin = document.createElement('div');
      spin.className = 'hvls-spin';
      const txt = document.createElement('div');
      txt.className = 'hvls-load-txt';
      loaderEl.append(spin, txt);
      host.appendChild(loaderEl);
    }
    loaderEl.hidden = !msg;
    loaderEl.querySelector('.hvls-load-txt').textContent = msg || '';
  }

  function showNotice(msg, ms = 4000) {
    clearTimeout(noticeTimer);
    if (!msg) return;
    renderSub({ badge: msg, autoHideMs: ms });
    noticeTimer = setTimeout(() => {
      if (state.ccActive) {
        state.lastRenderedIdx = -2;
        syncCCToVideo();
      }
    }, ms);
  }

  // --- YouTube & Bilibili CC Interception ---

  const isChineseLang = (lang) => /^(zh|cmn|yue)/i.test(lang || '');

  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data?.hvls) return;
    const vKey = currentVideoKey();
    if (!vKey) return;

    if (e.data.hvls === 'yt-timedtext') {
      let u;
      try {
        u = new URL(e.data.url, location.href);
      } catch {
        return;
      }
      const lang = u.searchParams.get('lang') || '';
      const tlang = u.searchParams.get('tlang');
      if (tlang && tlang !== 'vi') return;

      let tokens;
      try {
        tokens = parseYoutubeJson3(e.data.text);
      } catch {
        return;
      }

      if (tlang === 'vi') {
        state.ytTracks[vKey] = { lang, tokens };
        if (!state.ccTracks[vKey]) {
          window.postMessage({ hvls: 'yt-fetch-plain', url: e.data.url }, location.origin);
        }
      } else {
        if (!tokens.length) return;
        const old = state.ccTracks[vKey];
        if (old && isChineseLang(old.lang) && !isChineseLang(lang)) return;
        state.ccTracks[vKey] = {
          lang,
          url: e.data.url,
          words: tokens,
          segs: toCjkSentences(tokens)
        };
      }

      if (state.ccActive && !state.segs && (state.waitingKey === vKey || state.ccKey === vKey)) {
        startCCMode();
      }
    } else if (e.data.hvls === 'bili-player') {
      try {
        const j = JSON.parse(e.data.text);
        const list = j?.data?.subtitle?.subtitles || [];
        if (list.length) {
          state.biliSubList = list;
          const zhTrack = list.find((x) => isChineseLang(x.lan)) || list[0];
          if (zhTrack?.subtitle_url && !state.ccTracks[vKey]) {
            window.postMessage({ hvls: 'bili-fetch-sub', url: zhTrack.subtitle_url }, location.origin);
          }
        }
      } catch {}
    } else if (e.data.hvls === 'bili-sub') {
      try {
        const segs = parseBilibiliSubtitle(e.data.text);
        if (!segs.length) return;
        state.ccTracks[vKey] = {
          lang: 'zh-CN',
          url: e.data.url,
          words: null,
          segs
        };
        if (state.ccActive && !state.segs && (state.waitingKey === vKey || state.ccKey === vKey)) {
          startCCMode();
        }
      } catch {}
    }
  });

  function triggerYouTubeCC() {
    const btn = document.querySelector('#movie_player .ytp-subtitles-button');
    if (!btn) return;
    if (btn.getAttribute('aria-pressed') === 'true') {
      btn.click();
      btn.click();
    } else {
      btn.click();
      state.ccByUs = true;
    }
  }

  function getPageMetadata() {
    const rect = measureVideoRect();
    if (isYouTube()) {
      const txt = (sel, n) =>
        (document.querySelector(sel)?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, n);
      return {
        vid: currentVideoKey(),
        title: txt('ytd-watch-metadata h1, #title h1', 200) || document.title.replace(/ - YouTube$/, '').slice(0, 200),
        channel: txt('ytd-watch-metadata ytd-channel-name a', 100),
        desc: txt('ytd-watch-metadata #description-inline-expander', 300),
        videoRect: rect
      };
    }
    if (isBilibili()) {
      const title =
        document.querySelector('h1.video-title, .video-info-title-inner h1')?.textContent?.trim() ||
        document.title;
      const channel =
        document.querySelector('.up-name, .up-info-container .name')?.textContent?.trim() || '';
      const desc =
        document.querySelector('.desc-info-text')?.textContent?.trim()?.slice(0, 260) || '';
      return { vid: currentVideoKey(), title, channel, desc, videoRect: rect };
    }
    return { vid: currentVideoKey(), title: document.title, channel: '', desc: '', videoRect: rect };
  }

  // --- 1.1.8_0 HoldOn / HoldOff + Batch Sync ---

  function holdOn(msg) {
    if (inAd()) return;
    const vd = getVideoEl();
    if (!state.hold) state.hold = { resume: !!vd && !vd.paused };
    vd?.pause();
    setLoader(msg);
  }

  function holdOff() {
    setLoader(null);
    if (!state.hold) return;
    const resume = state.hold.resume;
    state.hold = null;
    if (resume) getVideoEl()?.play().catch(() => {});
  }

  document.addEventListener(
    'play',
    (e) => {
      if (e.target instanceof HTMLVideoElement && state.hold) {
        state.hold.resume = true;
        e.target.pause();
      }
    },
    true
  );

  function batchFrom(vi, segs) {
    const vd = inAd() ? null : getVideoEl();
    const n = Math.ceil(vi.length / BATCH);
    const cur = Math.floor(Math.max(vd ? findSegIdx(segs, vd.currentTime * 1000) : 0, 0) / BATCH);
    for (let k = 0; k < n; k++) {
      const b = (cur + k) % n;
      if (vi.slice(b * BATCH, (b + 1) * BATCH).includes(null)) return b;
    }
    return -1;
  }

  async function sendBatch(runId, msg, b) {
    for (let tries = 0; ; tries++) {
      const r = await sendBg({ ...msg, batch: b });
      const again = r?.code
        ? r.code === 408 || r.code === 429 || r.code >= 500
        : !/^Chưa (nhập|chọn)/.test(r?.error || '');
      if (runId !== state.runId || r?.vi || hvlsKeyDead(r?.code) || !again || tries === 3) {
        return r;
      }
      await new Promise((res) => setTimeout(res, 2000 * 2 ** tries));
    }
  }

  async function translateRest(runId, msg) {
    for (let b; runId === state.runId && state.ccActive && (b = batchFrom(state.vi, state.segs)) >= 0; ) {
      const r = await sendBatch(runId, msg, b);
      if (runId !== state.runId || !state.ccActive) return;
      if (r?.vi) {
        state.vi = state.vi.map((x, i) => x ?? r.vi[i]);
        if (r.pinyin) state.pinyin = r.pinyin;
        state.lastRenderedIdx = -2;
        syncCCToVideo();
        continue;
      }
      if (msg.free) {
        showNotice('Lỗi dịch: ' + (r?.error || 'không rõ'), 5000);
        return;
      }
      if (hvlsKeyDead(r?.code) && hvlsProvider(cfg) === 'vietdub') {
        state.keyDead = true;
      } else {
        state.aiFail = true;
      }
      showNotice('AI tạm lỗi, phần còn lại tự chuyển sang Google Dịch', 4000);
      msg = { ...msg, free: true };
    }
  }

  async function startCCMode() {
    const vKey = currentVideoKey();
    if (!vKey) return { error: 'Không tìm thấy video' };

    const runId = ++state.runId;
    state.ccActive = true;
    state.ccKey = vKey;
    state.waitingKey = null;
    state.segs = null;
    state.vi = null;
    state.pinyin = null;
    state.lastRenderedIdx = -2;
    document.documentElement.classList.add('hvls-on');
    updateYtButton();

    if (inAd()) {
      renderSub({ badge: 'Đang chờ hết quảng cáo...', autoHideMs: 1500 });
      setTimeout(() => runId === state.runId && state.ccActive && startCCMode(), 1000);
      return { ok: true };
    }

    let track = state.ccTracks[vKey];
    if (!track) {
      state.waitingKey = vKey;
      if (isYouTube()) triggerYouTubeCC();
      else if (isBilibili() && state.biliSubList.length) {
        const zhTrack = state.biliSubList.find((x) => isChineseLang(x.lan)) || state.biliSubList[0];
        if (zhTrack?.subtitle_url) {
          window.postMessage({ hvls: 'bili-fetch-sub', url: zhTrack.subtitle_url }, location.origin);
        }
      }
      holdOn('Đang tìm phụ đề CC...');
      await new Promise((r) => setTimeout(r, isYouTube() ? 3500 : 1800));
      if (runId !== state.runId || !state.ccActive) return { ok: false };
      track = state.ccTracks[vKey];
    }

    if (!track || !track.segs?.length) {
      holdOff();
      stopCCMode();
      renderSub({
        badge: 'Video không có phụ đề CC — hãy bấm "Bật Đọc Hardsub (OCR)"',
        autoHideMs: 5000
      });
      return { noCC: true };
    }

    if (track.lang?.startsWith('vi') && track.words) {
      const segs = toCjkSentences(track.words);
      state.vi = segs.map((s) => s.zh);
      state.segs = segs.map((s) => ({ ...s, zh: '' }));
    } else if (isYouTube() && hvlsProvider(cfg, state.keyDead) === 'youtube' && !state.ytFail && track.url) {
      const yt = state.ytTracks[vKey];
      if (!yt || yt.lang !== track.lang) {
        holdOn('Đang lấy bản dịch YouTube...');
        state.waitingKey = vKey;
        window.postMessage({ hvls: 'yt-fetch-tlang', url: track.url }, location.origin);
        setTimeout(() => {
          if (runId === state.runId && state.ccActive && !state.segs) {
            state.ytFail = true;
            startCCMode();
          }
        }, 7000);
        return { ok: true };
      }
      if (!yt.tokens.length) {
        state.ytFail = true;
        return startCCMode();
      }
      state.segs = withOriginal(toCjkSentences(yt.tokens), track.words || []);
      state.vi = state.segs.map((s) => s.vi);
    } else {
      holdOn('Đang dịch phụ đề theo ngữ cảnh...');
      const ctx = getPageMetadata();
      const msg = {
        type: 'translate',
        key: `${vKey}:${track.lang}`,
        vid: vKey,
        ctx,
        free: state.aiFail || state.ytFail || hvlsProvider(cfg, state.keyDead) === 'google' || hvlsProvider(cfg, state.keyDead) === 'youtube',
        items: track.segs.map((s) => {
          const d = Math.round((s.end - s.start) / 100) / 10;
          return { en: s.zh, d, n: Math.max(12, Math.round(d * CPS)) };
        })
      };

      let r = await sendBg(msg);
      if (r?.vi?.includes(null) && runId === state.runId && state.ccActive) {
        r = await sendBatch(runId, msg, batchFrom(r.vi, track.segs));
      }
      if (runId !== state.runId || !state.ccActive) return { ok: false };

      if (r?.vi) {
        state.segs = track.segs;
        state.vi = r.vi;
        state.pinyin = r.pinyin || null;
        translateRest(runId, msg);
      } else {
        if (hvlsKeyDead(r?.code) && hvlsProvider(cfg) === 'vietdub') {
          state.keyDead = true;
          state.notice = (r?.error || 'Key VietDub không hợp lệ') + '. Tạm dùng bản dịch dự phòng';
          holdOff();
          return startCCMode();
        }
        if (!msg.free) {
          state.aiFail = true;
          state.notice = 'Lỗi AI: ' + (r?.error || 'không rõ') + '. Tạm dùng Google Dịch';
          holdOff();
          return startCCMode();
        }
        holdOff();
        stopCCMode();
        renderSub({ badge: 'Lỗi dịch: ' + (r?.error || 'không rõ'), autoHideMs: 5000 });
        return { error: r?.error || 'Lỗi dịch' };
      }
    }

    holdOff();
    if (state.notice) {
      showNotice(state.notice, 4500);
      state.notice = null;
    }
    state.lastRenderedIdx = -2;
    syncCCToVideo();
    return { ok: true };
  }

  function stopCCMode() {
    state.runId++;
    state.ccActive = false;
    state.waitingKey = null;
    state.segs = null;
    state.vi = null;
    state.pinyin = null;
    state.lastRenderedIdx = -2;
    holdOff();
    document.documentElement.classList.remove('hvls-on');
    if (state.ccByUs) {
      document.querySelector('#movie_player .ytp-subtitles-button')?.click();
      state.ccByUs = false;
    }
    updateYtButton();
    if (!state.ocrActive) renderSub({});
  }

  function syncCCToVideo() {
    if (!state.ccActive || !state.segs?.length) return;
    const video = getVideoEl();
    if (!video) return;
    if (inAd()) {
      if (!state.ad) {
        state.ad = true;
        renderSub({});
      }
      return;
    }
    if (state.ad) {
      state.ad = false;
      state.lastRenderedIdx = -2;
    }

    const tMs = video.currentTime * 1000;
    const idx = findSegIdx(state.segs, tMs);
    if (idx === state.lastRenderedIdx) return;
    state.lastRenderedIdx = idx;

    if (idx < 0) {
      renderSub({});
      return;
    }
    const seg = state.segs[idx];
    const vi = state.vi?.[idx];
    const py = state.pinyin?.[idx] || '';
    renderSub({
      zh: seg.zh,
      pinyin: cfg.showPinyin ? py : '',
      vi: vi ?? seg.zh
    });
  }

  setInterval(syncCCToVideo, 140);

  // --- Navigation / Video Switch Cleanup (YouTube & Bilibili SPA) ---

  function onVideoSwitch() {
    const curKey = currentVideoKey();
    if (state.ccActive && curKey !== state.ccKey) {
      stopCCMode();
    }
    if (state.ocrActive) {
      scheduleRectSync(300);
    }
  }

  window.addEventListener('yt-navigate-finish', onVideoSwitch);
  window.addEventListener('popstate', onVideoSwitch);
  setInterval(() => {
    if (location.href !== state.lastUrl) {
      state.lastUrl = location.href;
      onVideoSwitch();
    }
  }, 500);

  // YouTube player button integration
  function updateYtButton() {
    const btn = document.querySelector('.hvls-yt-btn');
    if (btn) btn.classList.toggle('hvls-active', state.ccActive || state.ocrActive);
  }

  function mountYtButton() {
    if (!isYouTube()) return;
    const controls = document.querySelector('#movie_player .ytp-right-controls');
    if (!controls || controls.querySelector('.hvls-yt-btn')) return;
    const btn = document.createElement('button');
    btn.className = 'ytp-button hvls-yt-btn';
    btn.title = 'HanViet LiveSub (Dịch CC chuẩn 1.1.8)';
    btn.textContent = '中越';
    btn.addEventListener('click', () => {
      if (state.ccActive) stopCCMode();
      else startCCMode();
    });
    controls.prepend(btn);
    updateYtButton();
  }

  if (isYouTube()) {
    setInterval(mountYtButton, 1200);
  }

  // --- Messages from Background & Popup ---

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (!msg?.type) return false;

    if (msg.type === 'hvlsPing') {
      reply({ ok: true, hasVideo: !!getVideoEl(), hasCC: !!state.ccTracks[currentVideoKey()] });
      return false;
    }

    if (msg.type === 'getPageMetadata') {
      reply(getPageMetadata());
      return false;
    }

    if (msg.type === 'getTabStatus') {
      const vKey = currentVideoKey();
      reply({
        ccActive: state.ccActive,
        audioActive: state.ocrActive,
        hasCC: !!(vKey && state.ccTracks[vKey]?.segs?.length),
        hasVideo: !!getVideoEl(),
        canCC: isYouTube() || isBilibili()
      });
      return false;
    }

    if (msg.type === 'toggleCC') {
      if (state.ccActive) {
        stopCCMode();
        reply({ ccActive: false });
      } else {
        startCCMode().then((r) => reply({ ccActive: state.ccActive, ...r }));
      }
      return true;
    }

    if (msg.type === 'cfgChanged') {
      const oldRestart =
        cfg.provider !== msg.cfg?.provider ||
        cfg.model !== msg.cfg?.model ||
        cfg.claudeModel !== msg.cfg?.claudeModel ||
        cfg.vietdubModel !== msg.cfg?.vietdubModel ||
        cfg.genre !== msg.cfg?.genre ||
        cfg.customGlossary !== msg.cfg?.customGlossary;
      cfg = { ...HVLS_DEFAULTS, ...msg.cfg };
      refreshOverlayStyle();
      state.lastRenderedIdx = -2;
      if (state.ccActive && oldRestart) {
        state.aiFail = state.ytFail = false;
        startCCMode();
      } else {
        syncCCToVideo();
      }
      if (state.ocrActive) scheduleRectSync(60);
      return false;
    }

    if (msg.type === 'audioModeStatus') {
      state.ocrActive = !!msg.active;
      if (state.ocrActive && state.ccActive) stopCCMode();
      updateYtButton();

      if (msg.error) {
        renderSub({ badge: `Lỗi OCR: ${msg.error}`, autoHideMs: 6000 });
      } else if (!state.ocrActive) {
        renderSub({});
      } else if (msg.state === 'connecting') {
        sendVideoRectNow();
        renderSub({ badge: `Đang kết nối ${msg.detail || 'OCR Sidecar'}...`, livePulse: true });
      } else if (msg.state === 'listening') {
        sendVideoRectNow();
        const gLabel = HVLS_GENRES[cfg.genre]?.shortLabel || 'Tự động';
        const srcTag = msg.detail ? `${msg.detail} · ` : '';
        renderSub({ badge: `${srcTag}Quét trong video (${gLabel})...`, livePulse: true });
      } else if (msg.state === 'reconnecting') {
        renderSub({ badge: 'Đang nối lại Sidecar...', livePulse: true });
      }
      return false;
    }

    if (msg.type === 'subEarly') {
      if (!state.ocrActive) return false;
      renderSub({
        badge: 'Đang dịch...',
        livePulse: true,
        zh: msg.zh,
        pinyin: cfg.showPinyin ? msg.pinyin || '' : '',
        vi: viEl?.textContent || '...'
      });
      return false;
    }

    if (msg.type === 'subFinal') {
      if (!state.ocrActive) return false;
      renderSub({
        zh: msg.zh,
        pinyin: cfg.showPinyin ? msg.pinyin || '' : '',
        vi: msg.vi
      });
      return false;
    }
    return false;
  });
})();
