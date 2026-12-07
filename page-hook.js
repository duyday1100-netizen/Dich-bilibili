// Runs in the page (MAIN world) on YouTube and Bilibili to intercept caption responses.
(() => {
  const isYtTT = (url) => typeof url === 'string' && url.includes('/api/timedtext');
  const isBiliPlayer = (url) =>
    typeof url === 'string' &&
    (url.includes('/x/player/v2') || url.includes('/x/player/wbi/v2'));
  const isBiliSub = (url) =>
    typeof url === 'string' && url.includes('aisubtitle.hdslb.com');

  const emit = (kind, url, text) => {
    window.postMessage({ hvls: kind, url, text }, location.origin);
  };

  function handleUrlText(url, text) {
    if (!text) return;
    if (isYtTT(url)) emit('yt-timedtext', url, text);
    else if (isBiliPlayer(url)) emit('bili-player', url, text);
    else if (isBiliSub(url)) emit('bili-sub', url, text);
  }

  const origFetch = window.fetch;
  window.fetch = async function (input) {
    const res = await origFetch.apply(this, arguments);
    const url = typeof input === 'string' ? input : input?.url;
    if (isYtTT(url) || isBiliPlayer(url) || isBiliSub(url)) {
      res.clone().text().then((t) => handleUrlText(url, t)).catch(() => {});
    }
    return res;
  };

  const origOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (_method, url) {
    this._hvlsUrl = String(url);
    if (
      (isYtTT(this._hvlsUrl) || isBiliPlayer(this._hvlsUrl) || isBiliSub(this._hvlsUrl)) &&
      !this._hvlsHooked
    ) {
      this._hvlsHooked = true;
      this.addEventListener('load', () => {
        const u = this._hvlsUrl;
        if (!isYtTT(u) && !isBiliPlayer(u) && !isBiliSub(u)) return;
        const t =
          this.responseType === 'json'
            ? JSON.stringify(this.response)
            : !this.responseType || this.responseType === 'text'
              ? this.responseText
              : null;
        if (t) handleUrlText(u, t);
      });
    }
    return origOpen.apply(this, arguments);
  };

  // Allow content script to request YouTube plain or tlang=vi track using the player's pot token URL,
  // or fetch Bilibili subtitle URLs cleanly.
  window.addEventListener('message', (e) => {
    if (e.source !== window) return;
    if ((e.data?.hvls === 'yt-fetch-plain' || e.data?.hvls === 'yt-fetch-tlang') && isYtTT(e.data.url)) {
      let u;
      try {
        u = new URL(e.data.url, location.href);
      } catch {
        return;
      }
      if (u.origin !== location.origin || u.pathname !== '/api/timedtext') return;
      if (e.data.hvls === 'yt-fetch-plain') u.searchParams.delete('tlang');
      else u.searchParams.set('tlang', 'vi');
      origFetch(u.href)
        .then((r) => (r.ok ? r.text() : Promise.reject()))
        .then((t) => emit('yt-timedtext', u.href, t))
        .catch(() => {});
    } else if (e.data?.hvls === 'bili-fetch-sub' && typeof e.data.url === 'string') {
      let u;
      try {
        u = new URL(e.data.url.startsWith('//') ? 'https:' + e.data.url : e.data.url);
      } catch {
        return;
      }
      if (!u.hostname.endsWith('hdslb.com')) return;
      origFetch(u.href)
        .then((r) => (r.ok ? r.text() : Promise.reject()))
        .then((t) => emit('bili-sub', u.href, t))
        .catch(() => {});
    }
  });
})();
