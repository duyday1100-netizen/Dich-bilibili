// Offscreen document: captures tab video (leaving audio unmuted) and crops
// strictly the bottom strip INSIDE the normalized <video> rect reported by content.js.
// Never falls back to whole-tab cropping when videoRect is invalid or stale.

let session = null;

function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let bin = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  }
  return btoa(bin);
}

function sendBg(msg) {
  chrome.runtime.sendMessage(msg).catch(() => {});
}

async function stopSession() {
  if (!session) return;
  const s = session;
  session = null;
  if (s.ocrTimer) clearInterval(s.ocrTimer);
  if (s.reconnectTimer) clearTimeout(s.reconnectTimer);
  if (s.ws) {
    try {
      s.ws.onopen = s.ws.onmessage = s.ws.onerror = s.ws.onclose = null;
      s.ws.close();
    } catch {}
  }
  if (s.videoEl) {
    try {
      s.videoEl.pause();
      s.videoEl.srcObject = null;
      s.videoEl.remove();
    } catch {}
  }
  if (s.stream) {
    for (const track of s.stream.getTracks()) {
      try { track.stop(); } catch {}
    }
  }
}

async function handshakeSidecar(sidecarUrl) {
  const base = (sidecarUrl || 'http://127.0.0.1:8765').replace(/\/+$/, '');
  const res = await fetch(`${base}/handshake`, {
    method: 'POST',
    signal: AbortSignal.timeout(2500)
  });
  if (!res.ok) {
    const j = await res.json().catch(() => ({}));
    throw new Error(j.error || `Sidecar HTTP ${res.status}`);
  }
  return { base, ...(await res.json()) };
}

function computeVideoRoiPixels(s, vw, vh) {
  const vr = s.videoRect;
  if (!vr || !vr.valid) return null;
  if (Date.now() - (s.rectUpdatedAt || 0) < 200) return null; // wait briefly after resize/scroll settle

  const vpW = vr.vpW || vw;
  const vpH = vr.vpH || vh;
  const scale = Math.min(vw / vpW, vh / vpH);
  const offX = (vw - vpW * scale) / 2;
  const offY = (vh - vpH * scale) / 2;

  const vx = Math.max(0, Math.round(offX + vr.xNorm * vpW * scale));
  const vy = Math.max(0, Math.round(offY + vr.yNorm * vpH * scale));
  const vWidth = Math.min(vw - vx, Math.round(vr.wNorm * vpW * scale));
  const vHeight = Math.min(vh - vy, Math.round(vr.hNorm * vpH * scale));
  if (vWidth < 100 || vHeight < 60) return null;

  const pct = Math.max(12, Math.min(30, Number(s.cfg.ocrBottomPct) || vr.bottomPct || 18)) / 100;
  // Crop strictly inside bottom strip of <video>, trimming 3% side padding against corner logos
  const padX = Math.floor(vWidth * 0.03);
  const roiX = vx + padX;
  const roiW = Math.max(40, vWidth - padX * 2);
  const roiH = Math.max(24, Math.floor(vHeight * pct));
  const roiY = Math.max(vy, vy + vHeight - roiH);

  return { roiX, roiY, roiW, roiH, epoch: vr.epoch || 0 };
}

function startOcrLoop(s) {
  if (s.ocrTimer) clearInterval(s.ocrTimer);
  if (!s.stream.getVideoTracks().length) return;

  const videoEl = document.createElement('video');
  videoEl.muted = true;
  videoEl.playsInline = true;
  videoEl.autoplay = true;
  videoEl.style.display = 'none';
  videoEl.srcObject = s.stream;
  document.body.appendChild(videoEl);
  videoEl.play().catch(() => {});
  s.videoEl = videoEl;

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: false });

  s.ocrTimer = setInterval(() => {
    if (session !== s || !s.wsReady || s.ws?.readyState !== WebSocket.OPEN) return;
    const vw = videoEl.videoWidth;
    const vh = videoEl.videoHeight;
    if (!vw || !vh) return;

    const roi = computeVideoRoiPixels(s, vw, vh);
    if (!roi) return; // Never crop whole tab if <video> rect is missing or resizing

    const targetW = Math.min(960, roi.roiW);
    const targetH = Math.max(24, Math.round((roi.roiH * targetW) / roi.roiW));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    ctx.drawImage(videoEl, roi.roiX, roi.roiY, roi.roiW, roi.roiH, 0, 0, targetW, targetH);
    const frameEpoch = roi.epoch;
    canvas.toBlob(
      async (blob) => {
        if (!blob || session !== s || !s.wsReady || s.ws?.readyState !== WebSocket.OPEN) return;
        if ((s.videoRect?.epoch || 0) !== frameEpoch) return; // drop frame if video moved mid-encode
        const buf = await blob.arrayBuffer();
        s.ws.send(JSON.stringify({ type: 'frame', jpeg: toBase64(buf) }));
      },
      'image/jpeg',
      0.82
    );
  }, 400);
}

function openSidecarWebSocket(s, baseUrl, token) {
  if (session !== s) return;
  s.wsReady = false;
  const wsUrl = baseUrl.replace(/^http/i, 'ws') + '/ws';
  const ws = new WebSocket(wsUrl);
  s.ws = ws;

  ws.onopen = () => {
    if (session !== s) return;
    ws.send(JSON.stringify({
      type: 'init',
      token,
      enableOcr: true,
      customGlossary: s.cfg.customGlossary || ''
    }));
  };

  ws.onmessage = async (event) => {
    if (session !== s) return;
    let raw = event.data;
    if (raw instanceof Blob) raw = await raw.text();
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    if (msg.type === 'ready') {
      s.wsReady = true;
      s.retries = 0;
      if (!msg.ocrReady) {
        sendBg({
          type: 'asrError',
          tabId: s.tabId,
          error: msg.ocrError || 'RapidOCR chưa sẵn sàng trong Local Sidecar.'
        });
        stopSession();
        return;
      }
      sendBg({
        type: 'asrState',
        tabId: s.tabId,
        state: 'listening',
        detail: 'Local OCR'
      });
      startOcrLoop(s);
      return;
    }

    if (msg.type === 'ocrFinal') {
      s.seq += 1;
      sendBg({
        type: 'sidecarText',
        tabId: s.tabId,
        source: 'ocr',
        zh: msg.zh,
        pinyin: msg.pinyin || '',
        seq: s.seq
      });
      return;
    }

    if (msg.type === 'error') {
      sendBg({ type: 'asrError', tabId: s.tabId, error: msg.error || 'Lỗi Local Sidecar' });
    }
  };

  ws.onclose = (ev) => {
    if (session !== s) return;
    s.wsReady = false;
    if (ev.code === 1008 || ev.code === 1009) {
      sendBg({ type: 'asrError', tabId: s.tabId, error: ev.reason || `Sidecar từ chối (${ev.code})` });
      stopSession();
      return;
    }
    s.retries = (s.retries || 0) + 1;
    if (s.retries > 4) {
      sendBg({ type: 'asrError', tabId: s.tabId, error: 'Mất kết nối Local Sidecar (127.0.0.1:8765).' });
      stopSession();
      return;
    }
    sendBg({ type: 'asrState', tabId: s.tabId, state: 'reconnecting' });
    s.reconnectTimer = setTimeout(async () => {
      try {
        const hs = await handshakeSidecar(s.cfg.sidecarUrl);
        openSidecarWebSocket(s, hs.base, hs.token);
      } catch {
        ws.onclose({ code: 1006 });
      }
    }, 800);
  };
}

async function startCapture({ tabId, streamId, cfg }) {
  await stopSession();

  let handshake;
  try {
    handshake = await handshakeSidecar(cfg.sidecarUrl);
  } catch (err) {
    const msg = `Không kết nối được Local Sidecar (${cfg.sidecarUrl}): ${err.message}. Hãy chạy sidecar\\run.ps1 trước.`;
    sendBg({ type: 'asrError', tabId, error: msg });
    return { error: msg };
  }

  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        mandatory: {
          chromeMediaSource: 'tab',
          chromeMediaSourceId: streamId,
          maxWidth: 1920,
          maxHeight: 1080,
          maxFrameRate: 5
        }
      }
    });
  } catch (err) {
    const msg = err?.message || 'Không thể bắt hình ảnh tab này để quét Hardsub OCR';
    sendBg({ type: 'asrError', tabId, error: msg });
    return { error: msg };
  }

  const s = {
    tabId,
    cfg,
    stream,
    videoRect: cfg.initialVideoRect || null,
    rectUpdatedAt: 0,
    videoEl: null,
    ws: null,
    wsReady: false,
    seq: 0,
    retries: 0,
    ocrTimer: null,
    reconnectTimer: null
  };
  session = s;

  stream.getVideoTracks()[0]?.addEventListener('ended', () => {
    if (session === s) {
      sendBg({ type: 'asrState', tabId, state: 'stopped' });
      stopSession();
    }
  });

  sendBg({ type: 'asrState', tabId, state: 'connecting', detail: 'OCR Sidecar' });
  openSidecarWebSocket(s, handshake.base, handshake.token);
  return { ok: true, backend: 'sidecar' };
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.target !== 'offscreen' || sender.id !== chrome.runtime.id) return false;

  if (msg.type === 'startCapture') {
    startCapture(msg).then(reply);
    return true;
  }
  if (msg.type === 'stopCapture') {
    stopSession().then(() => reply({ ok: true }));
    return true;
  }
  if (msg.type === 'videoRect' && session && msg.tabId === session.tabId) {
    session.videoRect = msg.rect;
    session.rectUpdatedAt = Date.now();
    reply({ ok: true });
    return false;
  }
  if (msg.type === 'updateCfg' && session) {
    session.cfg = { ...session.cfg, ...msg.cfg };
    if (session.wsReady && session.ws?.readyState === WebSocket.OPEN) {
      session.ws.send(JSON.stringify({
        type: 'config',
        enableOcr: true,
        customGlossary: session.cfg.customGlossary || ''
      }));
    }
    reply({ ok: true });
    return false;
  }
  return false;
});
