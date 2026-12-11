/* Video player: quality selection (with automatic step-down when the connection struggles),
   subtitles, speed, resume, keyboard shortcuts, double-tap seeking, progress saving. */
(() => {
  'use strict';
  const root = document.querySelector('[data-player]');
  if (!root || !window.CV) return;
  const { api, fmtTime, csrf } = window.CV;
  const data = window.CV.pageData || {};
  const video = root.querySelector('video');
  const $ = (s) => root.querySelector(s);
  const $$ = (s) => Array.from(root.querySelectorAll(s));
  const sources = (data.sources || []).slice().sort((a, b) => b.height - a.height);
  const subs = data.subtitles || [];
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
  };

  let current = null;
  let auto = true;
  let stalls = [];
  let lastSaved = 0;
  let watched = 0;
  let lastTime = 0;
  let viewCounted = false;
  let dragging = false;
  let failedIds = new Set();
  let nextTimer = null;

  const setState = (s) => { root.dataset.state = s; };
  const notice = (htmlText, ms = 3500) => {
    const n = $('[data-notice]');
    n.innerHTML = htmlText;
    n.hidden = false;
    clearTimeout(notice.t);
    if (ms) notice.t = setTimeout(() => { n.hidden = true; }, ms);
    return n;
  };

  // ---- Choosing a quality ----
  // Auto quality: start from what the screen can show, capped only by strong signals (data saver,
  // 2G/3G). Browsers' bandwidth estimates are unreliable before anything has downloaded, so playback
  // itself decides afterwards: step up when the buffer stays healthy, step down when it stalls.
  const screenCap = () => Math.min(screen.width, screen.height) * (window.devicePixelRatio || 1) * 1.12;
  function pickAuto() {
    const conn = navigator.connection || {};
    let maxH = screenCap();
    if (conn.saveData) maxH = Math.min(maxH, 480);
    if (conn.effectiveType === 'slow-2g' || conn.effectiveType === '2g') maxH = Math.min(maxH, 360);
    else if (conn.effectiveType === '3g') maxH = Math.min(maxH, 480);
    const usable = sources.filter((s) => !failedIds.has(s.id));
    return usable.find((s) => s.height <= maxH) || usable[usable.length - 1] || sources[sources.length - 1];
  }
  function bufferAhead() {
    const b = video.buffered;
    for (let i = 0; i < b.length; i++) if (b.start(i) <= video.currentTime + 0.5 && b.end(i) >= video.currentTime) return b.end(i) - video.currentTime;
    return 0;
  }
  let stableSince = Date.now();
  setInterval(() => {
    if (!auto || video.paused || video.seeking || !current) return;
    if (stalls.some((s) => Date.now() - s < 30_000)) { stableSince = Date.now(); return; }
    const remaining = (video.duration || 0) - video.currentTime;
    const higher = sources.filter((s) => s.height > current.height && s.height <= screenCap() && !failedIds.has(s.id) && !(navigator.connection || {}).saveData).pop();
    if (higher && Date.now() - stableSince > 12_000 && bufferAhead() >= Math.min(20, remaining - 1) && remaining > 15) {
      stableSince = Date.now();
      switchTo(higher, `Switched to ${higher.label}`);
    }
  }, 4000);
  const savedQ = store.get('cv:quality');
  if (savedQ && savedQ !== 'auto' && sources.some((s) => s.quality === savedQ)) {
    auto = false;
    current = sources.find((s) => s.quality === savedQ);
  } else current = pickAuto();

  // ---- Subtitles ----
  // Lift cues a few lines up so they never sit under the control bar.
  const liftCues = (track) => { Array.from(track.cues || []).forEach((c) => { if ('line' in c) { c.snapToLines = true; c.line = -3; } }); };
  subs.forEach((s) => {
    const t = document.createElement('track');
    t.kind = 'subtitles';
    t.label = s.label;
    t.srclang = s.lang;
    t.src = s.url;
    t.addEventListener('load', () => liftCues(t.track));
    video.appendChild(t);
  });
  let subsLang = store.get('cv:subs') || 'off';
  if (subsLang !== 'off' && !subs.some((s) => s.lang === subsLang)) subsLang = 'off';
  function applySubs() {
    Array.from(video.textTracks).forEach((tt) => { tt.mode = tt.language === subsLang ? 'showing' : 'disabled'; if (tt.mode === 'showing') liftCues(tt); });
  }
  function setSubs(lang) {
    subsLang = lang;
    store.set('cv:subs', lang);
    applySubs();
    renderMenus();
    notice(lang === 'off' ? 'Subtitles off' : `Subtitles: ${window.CV.esc(subs.find((s) => s.lang === lang).label)}`);
  }

  // ---- Loading sources ----
  const badge = $('[data-quality-badge]');
  function load(src, { time = 0, play = false } = {}) {
    current = src;
    const onMeta = () => {
      video.removeEventListener('loadedmetadata', onMeta);
      if (time > 0 && Number.isFinite(video.duration)) video.currentTime = Math.min(time, Math.max(0, video.duration - 1));
      applySubs();
      if (play) video.play().catch(() => setState('paused'));
      else if (root.dataset.state === 'loading') setState('paused');
    };
    video.addEventListener('loadedmetadata', onMeta);
    video.src = src.url;
    video.load();
    if (badge) badge.textContent = src.height >= 2000 ? '4K' : src.height >= 1000 ? 'HD' : '';
  }
  function switchTo(src, message) {
    if (!src || src === current) return;
    const t = video.currentTime;
    const playing = !video.paused && !video.ended;
    load(src, { time: t, play: playing });
    if (message) notice(message);
    renderMenus();
  }
  function setQuality(q) {
    if (q === 'auto') {
      auto = true;
      store.set('cv:quality', 'auto');
      switchTo(pickAuto(), 'Quality: Auto');
    } else {
      auto = false;
      store.set('cv:quality', q);
      const s = sources.find((x) => x.quality === q);
      switchTo(s, `Quality: ${s.label}`);
    }
    renderMenus();
  }

  // ---- Menus ----
  const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];
  function opt(label, checked, attrs) {
    return `<button class="player__opt" type="button" role="menuitemradio" aria-checked="${checked}" ${attrs}>${window.CV.esc(label)}</button>`;
  }
  function renderMenus() {
    const ql = $('[data-quality-list]');
    if (ql) {
      ql.innerHTML = opt(`Auto${auto && current ? ` (${current.quality})` : ''}`, auto, 'data-q="auto"')
        + sources.map((s) => opt(s.label, !auto && current === s, `data-q="${s.quality}"`)).join('');
    }
    const sl = $('[data-speed-list]');
    if (sl) sl.innerHTML = SPEEDS.map((r) => opt(r === 1 ? 'Normal' : `${r}×`, video.playbackRate === r, `data-rate="${r}"`)).join('');
    const subl = $('[data-subs-list]');
    if (subl) subl.innerHTML = opt('Off', subsLang === 'off', 'data-sub="off"') + subs.map((s) => opt(s.label, subsLang === s.lang, `data-sub="${window.CV.esc(s.lang)}"`)).join('');
  }
  const menus = () => $$('.player__menu');
  const menuOpen = () => menus().some((m) => !m.hidden);
  function closeMenus() { menus().forEach((m) => { m.hidden = true; }); }
  root.addEventListener('click', (e) => {
    const mb = e.target.closest('[data-menu-btn]');
    if (mb) {
      const m = $(`.player__menu[data-menu="${mb.dataset.menuBtn}"]`);
      const open = m.hidden;
      closeMenus();
      m.hidden = !open;
      renderMenus();
      e.stopPropagation();
      return;
    }
    const q = e.target.closest('[data-q]');
    if (q) { setQuality(q.dataset.q); closeMenus(); return; }
    const r = e.target.closest('[data-rate]');
    if (r) { video.playbackRate = Number(r.dataset.rate); store.set('cv:rate', r.dataset.rate); renderMenus(); closeMenus(); return; }
    const sb = e.target.closest('[data-sub]');
    if (sb) { setSubs(sb.dataset.sub); closeMenus(); return; }
    if (!e.target.closest('.player__menu')) closeMenus();
  });

  // ---- Playback controls ----
  const toggle = () => { if (video.paused || video.ended) video.play().catch(() => {}); else video.pause(); };
  const seekBy = (d) => { if (Number.isFinite(video.duration)) video.currentTime = Math.max(0, Math.min(video.duration - 0.2, video.currentTime + d)); };
  function setVolume(v) {
    video.volume = Math.max(0, Math.min(1, v));
    video.muted = video.volume === 0;
    store.set('cv:volume', String(video.volume));
  }
  const vol = $('[data-volume]');
  const savedVol = parseFloat(store.get('cv:volume'));
  if (Number.isFinite(savedVol)) video.volume = savedVol;
  if (vol) {
    vol.value = String(video.volume);
    vol.addEventListener('input', () => setVolume(Number(vol.value)));
  }
  video.addEventListener('volumechange', () => {
    root.classList.toggle('is-muted', video.muted || video.volume === 0);
    if (vol) vol.value = String(video.muted ? 0 : video.volume);
  });
  const savedRate = parseFloat(store.get('cv:rate'));
  if (SPEEDS.includes(savedRate)) video.playbackRate = savedRate;

  const fsElement = () => document.fullscreenElement || document.webkitFullscreenElement;
  async function toggleFullscreen() {
    if (fsElement()) { (document.exitFullscreen || document.webkitExitFullscreen).call(document); return; }
    if (root.requestFullscreen) {
      try { await root.requestFullscreen({ navigationUI: 'hide' }); if (screen.orientation && screen.orientation.lock) screen.orientation.lock('landscape').catch(() => {}); } catch { /* denied */ }
    } else if (root.webkitRequestFullscreen) root.webkitRequestFullscreen();
    else if (video.webkitEnterFullscreen) video.webkitEnterFullscreen();
  }
  ['fullscreenchange', 'webkitfullscreenchange'].forEach((ev) => document.addEventListener(ev, () => root.classList.toggle('is-fullscreen', Boolean(fsElement()))));

  root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    if (act === 'toggle') toggle();
    else if (act === 'back') seekBy(-10);
    else if (act === 'fwd') seekBy(10);
    else if (act === 'mute') { video.muted = !video.muted; if (!video.muted && video.volume === 0) setVolume(0.6); }
    else if (act === 'fullscreen') toggleFullscreen();
    else if (act === 'replay') { $('[data-endcard]').hidden = true; video.currentTime = 0; video.play(); }
    else if (act === 'cancel-next') { clearInterval(nextTimer); const c = $('[data-next-countdown]'); if (c) c.textContent = ''; }
  });

  // Tap and click on the picture: mouse toggles playback, touch shows controls; double tap seeks.
  let lastTap = 0;
  root.addEventListener('pointerup', (e) => {
    if (e.target !== video && !e.target.classList.contains('player__shade')) return;
    if (menuOpen()) { closeMenus(); return; }
    if (e.pointerType === 'mouse') { toggle(); return; }
    const nowT = Date.now();
    const rect = root.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width;
    if (nowT - lastTap < 300 && (x < 0.35 || x > 0.65)) {
      seekBy(x < 0.35 ? -10 : 10);
      notice(x < 0.35 ? '−10 seconds' : '+10 seconds', 900);
      lastTap = 0;
      return;
    }
    lastTap = nowT;
    if (root.classList.contains('is-idle')) wake(); else if (!video.paused) root.classList.add('is-idle');
  });
  video.addEventListener('dblclick', () => toggleFullscreen());

  // ---- Seek bar ----
  const scrub = $('[data-scrub]');
  const played = $('[data-played]');
  const buffer = $('[data-buffer]');
  const thumb = $('[data-thumb]');
  const tip = $('[data-tip]');
  const curEl = $('[data-current]');
  const durEl = $('[data-duration]');
  const ratioAt = (clientX) => { const r = scrub.getBoundingClientRect(); return Math.max(0, Math.min(1, (clientX - r.left) / r.width)); };
  function paint(ratio) {
    played.style.width = `${ratio * 100}%`;
    thumb.style.left = `${ratio * 100}%`;
  }
  function showTip(ratio) {
    if (!Number.isFinite(video.duration)) return;
    tip.hidden = false;
    tip.textContent = fmtTime(ratio * video.duration);
    tip.style.left = `${Math.max(3, Math.min(97, ratio * 100))}%`;
  }
  scrub.addEventListener('pointerdown', (e) => {
    if (!Number.isFinite(video.duration)) return;
    dragging = true;
    scrub.classList.add('is-dragging');
    scrub.setPointerCapture(e.pointerId);
    const r = ratioAt(e.clientX);
    paint(r);
    showTip(r);
  });
  scrub.addEventListener('pointermove', (e) => {
    const r = ratioAt(e.clientX);
    showTip(r);
    if (dragging) paint(r);
  });
  const endDrag = (e) => {
    if (!dragging) return;
    dragging = false;
    scrub.classList.remove('is-dragging');
    video.currentTime = ratioAt(e.clientX) * video.duration;
    tip.hidden = true;
  };
  scrub.addEventListener('pointerup', endDrag);
  scrub.addEventListener('pointercancel', () => { dragging = false; scrub.classList.remove('is-dragging'); tip.hidden = true; });
  scrub.addEventListener('pointerleave', () => { if (!dragging) tip.hidden = true; });
  scrub.addEventListener('keydown', (e) => {
    const map = { ArrowLeft: -5, ArrowRight: 5, PageDown: -60, PageUp: 60 };
    if (map[e.key]) { e.preventDefault(); e.stopPropagation(); seekBy(map[e.key]); }
    if (e.key === 'Home') { e.preventDefault(); video.currentTime = 0; }
    if (e.key === 'End') { e.preventDefault(); video.currentTime = Math.max(0, video.duration - 1); }
  });

  function updateTime() {
    const d = video.duration;
    if (!Number.isFinite(d) || d <= 0) return;
    if (!dragging) paint(video.currentTime / d);
    curEl.textContent = fmtTime(video.currentTime);
    durEl.textContent = fmtTime(d);
    scrub.setAttribute('aria-valuemax', String(Math.floor(d)));
    scrub.setAttribute('aria-valuenow', String(Math.floor(video.currentTime)));
    scrub.setAttribute('aria-valuetext', `${fmtTime(video.currentTime)} of ${fmtTime(d)}`);
  }
  function updateBuffer() {
    const d = video.duration;
    if (!Number.isFinite(d) || d <= 0) return;
    const b = video.buffered;
    for (let i = 0; i < b.length; i++) {
      if (b.start(i) <= video.currentTime + 0.5 && b.end(i) >= video.currentTime) { buffer.style.width = `${(b.end(i) / d) * 100}%`; return; }
    }
  }

  // ---- Idle controls ----
  let idleTimer = null;
  function wake() {
    root.classList.remove('is-idle');
    clearTimeout(idleTimer);
    if (!video.paused && !menuOpen()) idleTimer = setTimeout(() => { if (!menuOpen() && !dragging) root.classList.add('is-idle'); }, 3000);
  }
  ['pointermove', 'keydown', 'focusin'].forEach((ev) => root.addEventListener(ev, wake));

  // ---- Keyboard shortcuts ----
  document.addEventListener('keydown', (e) => {
    if (e.target.closest('input, select, textarea') || e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key;
    if (k === ' ' || k === 'k') { if (e.target.closest('button, a') && k === ' ') return; e.preventDefault(); toggle(); }
    else if (k === 'ArrowLeft' || k === 'j') { e.preventDefault(); seekBy(-10); }
    else if (k === 'ArrowRight' || k === 'l') { e.preventDefault(); seekBy(10); }
    else if (k === 'ArrowUp') { e.preventDefault(); setVolume(video.volume + 0.1); notice(`Volume ${Math.round(video.volume * 100)}%`, 900); }
    else if (k === 'ArrowDown') { e.preventDefault(); setVolume(video.volume - 0.1); notice(`Volume ${Math.round(video.volume * 100)}%`, 900); }
    else if (k === 'm') video.muted = !video.muted;
    else if (k === 'f') toggleFullscreen();
    else if (k === 'c' && subs.length) setSubs(subsLang === 'off' ? subs[0].lang : 'off');
    else if (k === 'Escape') closeMenus();
    else if (/^[0-9]$/.test(k) && Number.isFinite(video.duration)) video.currentTime = (Number(k) / 10) * video.duration;
  });

  // ---- Saving progress and counting views ----
  function save(force) {
    if (data.preview || !data.signedIn) return;
    const d = video.duration;
    if (!Number.isFinite(d) || d <= 0) return;
    const now = Date.now();
    if (!force && now - lastSaved < 10_000) return;
    lastSaved = now;
    fetch('/api/progress', {
      method: 'POST', keepalive: true, credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf() },
      body: JSON.stringify({ movieId: data.movieId, episodeId: data.episodeId, position: video.currentTime, duration: d }),
    }).catch(() => {});
  }
  function countView() {
    const d = video.duration;
    const delta = video.currentTime - lastTime;
    lastTime = video.currentTime;
    if (delta > 0 && delta < 2 && !video.paused) watched += delta;
    if (!viewCounted && Number.isFinite(d) && watched >= Math.min(30, d * 0.25)) {
      viewCounted = true;
      if (!data.preview) api('POST', '/api/views', { movieId: data.movieId, episodeId: data.episodeId }).catch(() => {});
    }
  }

  // ---- Video events ----
  video.addEventListener('play', () => { setState('playing'); $('[data-endcard]').hidden = true; wake(); });
  video.addEventListener('pause', () => { if (!video.ended) setState('paused'); root.classList.remove('is-idle'); save(true); });
  video.addEventListener('waiting', () => {
    root.classList.add('is-waiting');
    if (video.seeking || video.paused) return;
    const t = Date.now();
    stalls = stalls.filter((s) => t - s < 30_000).concat(t);
    if (auto && stalls.length >= 3) {
      const lower = sources.find((s) => s.height < current.height && !failedIds.has(s.id));
      if (lower) { stalls = []; switchTo(lower, `Switched to ${lower.label} for smoother playback`); }
    }
  });
  ['playing', 'canplay', 'seeked'].forEach((ev) => video.addEventListener(ev, () => root.classList.remove('is-waiting')));
  video.addEventListener('timeupdate', () => { updateTime(); countView(); save(false); });
  video.addEventListener('progress', updateBuffer);
  video.addEventListener('loadedmetadata', () => { updateTime(); updateBuffer(); });
  video.addEventListener('seeked', () => { lastTime = video.currentTime; updateTime(); save(true); });
  video.addEventListener('ended', () => {
    setState('ended');
    save(true);
    root.classList.remove('is-idle');
    const card = $('[data-endcard]');
    card.hidden = false;
    const link = $('[data-next-link]');
    const countdown = $('[data-next-countdown]');
    if (link && countdown) {
      let n = 8;
      countdown.textContent = `Starting in ${n} seconds`;
      nextTimer = setInterval(() => {
        n -= 1;
        if (n <= 0) { clearInterval(nextTimer); location.href = link.href; return; }
        countdown.textContent = `Starting in ${n} seconds`;
      }, 1000);
    }
  });
  video.addEventListener('error', () => {
    if (!current) return;
    failedIds.add(current.id);
    const fallback = sources.find((s) => !failedIds.has(s.id));
    if (fallback) {
      switchTo(fallback, `That version wouldn’t play, so we switched to ${fallback.label}`);
    } else {
      setState('paused');
      notice('This video can’t be played right now. Check your connection, then <button type="button" data-retry>try again</button>', 0);
    }
  });
  root.addEventListener('click', (e) => {
    if (!e.target.closest('[data-retry]')) return;
    failedIds = new Set();
    $('[data-notice]').hidden = true;
    load(pickAuto(), { time: video.currentTime, play: true });
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) save(true); });
  window.addEventListener('pagehide', () => save(true));

  // ---- Start ----
  setState('loading');
  renderMenus();
  const resume = Number(data.resume) || 0;
  const startAt = resume > 3 && (!data.duration || data.duration - resume > Math.min(20, data.duration * 0.1)) ? resume : 0;
  load(current, { time: startAt, play: true });
  if (startAt) {
    const n = notice(`Resuming at ${fmtTime(startAt)} <button type="button" data-start-over>Start over</button>`, 6000);
    n.querySelector('[data-start-over]').addEventListener('click', () => { video.currentTime = 0; n.hidden = true; });
  }
  root.focus({ preventScroll: true });
})();
