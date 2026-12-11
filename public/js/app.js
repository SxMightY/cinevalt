/* Site-wide behaviour: forms, toasts, dialogs, navigation, hero reel, rows, search,
   My List and favourites, downloads with live progress, notifications. No dependencies. */
(() => {
  'use strict';

  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
  const csrf = () => ($('meta[name="csrf-token"]') || {}).content || '';
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const PATHS = {
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    alert: '<path d="M12 3.5l9.5 16.5h-19z"/><path d="M12 10v4.5M12 17.2v.01"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    download: '<path d="M12 4v11M7 10.5l5 5 5-5M5 20h14"/>',
  };
  const icon = (n) => `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PATHS[n] || ''}</svg>`;
  const pageData = (() => { try { return JSON.parse(($('#page-data') || {}).textContent || 'null'); } catch { return null; } })();

  function fmtBytes(n) {
    let v = Number(n) || 0;
    if (v < 1024) return `${v} B`;
    const u = ['KB', 'MB', 'GB', 'TB'];
    let i = -1;
    do { v /= 1024; i++; } while (v >= 1024 && i < u.length - 1);
    return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${u[i]}`;
  }
  function fmtTime(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = String(s % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
  }

  async function api(method, url, body, opts = {}) {
    const headers = { Accept: 'application/json', 'X-CSRF-Token': csrf() };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    let res;
    try {
      res = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), credentials: 'same-origin', ...opts });
    } catch {
      const e = new Error('You appear to be offline. Check your connection and try again.');
      e.status = 0;
      throw e;
    }
    let data = null;
    try { data = await res.json(); } catch { /* no body */ }
    if (!res.ok) {
      const e = new Error((data && data.error) || `Request failed (${res.status}).`);
      e.status = res.status;
      e.data = data || {};
      throw e;
    }
    return data || {};
  }
  const toLogin = () => { location.href = `/login?next=${encodeURIComponent(location.pathname + location.search)}`; };

  // ---------- Toasts ----------
  function toast(message, type = 'ok', ms = 4200) {
    const box = $('[data-toasts]');
    if (!box) return;
    const t = document.createElement('div');
    t.className = `toast toast--${type}`;
    t.innerHTML = `${icon(type === 'error' ? 'alert' : 'check')}<span>${esc(message)}</span>`;
    box.appendChild(t);
    setTimeout(() => { t.classList.add('is-leaving'); setTimeout(() => t.remove(), 250); }, ms);
  }

  // ---------- Modal dialogs ----------
  let lastFocus = null;
  function modal({ title = '', html = '', wide = false, onClose = null, label = '' }) {
    lastFocus = document.activeElement;
    const wrap = document.createElement('div');
    wrap.className = 'modal';
    wrap.innerHTML = `<div class="modal__box${wide ? ' modal__box--wide' : ''}" role="dialog" aria-modal="true" aria-label="${esc(title || label)}" tabindex="-1">
      <button class="icon-btn icon-btn--sm modal__close" type="button" aria-label="Close">${icon('x')}</button>
      ${title ? `<h2>${esc(title)}</h2>` : ''}<div class="modal__body">${html}</div></div>`;
    document.body.appendChild(wrap);
    const box = $('.modal__box', wrap);
    const close = () => {
      if (!wrap.isConnected) return;
      wrap.remove();
      document.removeEventListener('keydown', onKey);
      if (onClose) onClose();
      if (lastFocus && lastFocus.focus) lastFocus.focus();
    };
    const onKey = (e) => {
      if (e.key === 'Escape') close();
      if (e.key === 'Tab') {
        const f = $$('button, a[href], input, select, textarea, iframe, video, [tabindex]:not([tabindex="-1"])', box).filter((x) => !x.disabled && x.offsetParent !== null);
        if (!f.length) return;
        if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
        else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
      }
    };
    document.addEventListener('keydown', onKey);
    wrap.addEventListener('mousedown', (e) => { if (e.target === wrap) close(); });
    $('.modal__close', wrap).addEventListener('click', close);
    setTimeout(() => box.focus(), 10);
    return { el: wrap, body: $('.modal__body', wrap), close };
  }

  function confirmDialog({ title = 'Are you sure?', message = '', action = 'Confirm', danger = true }) {
    return new Promise((resolve) => {
      let answered = false;
      const m = modal({
        title,
        html: `<p class="muted">${esc(message)}</p><div class="modal__actions"><button class="btn btn--ghost" type="button" data-no>Cancel</button><button class="btn ${danger ? 'btn--red' : 'btn--light'}" type="button" data-yes>${esc(action)}</button></div>`,
        onClose: () => { if (!answered) resolve(false); },
      });
      $('[data-no]', m.el).addEventListener('click', () => m.close());
      $('[data-yes]', m.el).addEventListener('click', () => { answered = true; resolve(true); m.close(); });
      setTimeout(() => $('[data-yes]', m.el).focus(), 30);
    });
  }

  window.CV = { api, toast, modal, confirmDialog, fmtBytes, fmtTime, esc, $, $$, pageData, csrf, icon };

  // ---------- Forms posting to the JSON API ----------
  function serialize(form) {
    const out = {};
    for (const el of form.elements) {
      if (!el.name || el.disabled || ['file', 'submit', 'button'].includes(el.type)) continue;
      if (el.type === 'checkbox') {
        if (el.hasAttribute('value')) { (out[el.name] = out[el.name] || []); if (el.checked) out[el.name].push(el.value); }
        else out[el.name] = el.checked;
      } else if (el.type === 'radio') { if (el.checked) out[el.name] = el.value; }
      else out[el.name] = el.value;
    }
    return out;
  }
  function clearErrors(form) {
    $$('[data-error-for]', form).forEach((e) => { e.textContent = ''; });
    $$('[aria-invalid]', form).forEach((e) => e.removeAttribute('aria-invalid'));
    const fe = $('[data-form-error]', form);
    if (fe) { fe.hidden = true; fe.textContent = ''; }
  }
  function showErrors(form, err) {
    const fields = err.data && err.data.fields;
    let shown = false;
    if (fields) {
      for (const [name, msg] of Object.entries(fields)) {
        const slot = $(`[data-error-for="${CSS.escape(name)}"]`, form);
        const input = form.elements[name];
        if (input && input.setAttribute) { input.setAttribute('aria-invalid', 'true'); if (!shown) input.focus(); }
        if (slot) { slot.textContent = msg; shown = true; }
      }
    }
    if (!shown) {
      const fe = $('[data-form-error]', form);
      if (fe) { fe.textContent = err.message; fe.hidden = false; } else toast(err.message, 'error');
    }
  }

  document.addEventListener('submit', async (e) => {
    const form = e.target.closest('form[data-api]');
    if (!form) return;
    e.preventDefault();
    if (form.dataset.busy) return;
    if (form.dataset.confirm && !(await confirmDialog({ title: form.dataset.confirmTitle || 'Are you sure?', message: form.dataset.confirm, action: form.dataset.confirmAction || 'Confirm' }))) return;
    const btn = e.submitter || $('button:not([type="button"])', form);
    clearErrors(form);
    form.dataset.busy = '1';
    if (btn) { btn.classList.add('is-loading'); btn.disabled = true; }
    try {
      const res = await api(form.dataset.method || 'POST', form.dataset.api, serialize(form));
      const mode = form.dataset.success || (res.redirect ? 'redirect' : 'toast');
      if (mode === 'redirect') { location.href = res.redirect || form.dataset.redirect || '/'; return; }
      if (mode === 'reload') { location.reload(); return; }
      if (mode === 'replace') {
        const b = $('[data-form-body]', form); const d = $('[data-form-done]', form);
        if (b) b.hidden = true; if (d) d.hidden = false;
      } else {
        toast(form.dataset.toast || 'Saved');
        if (form.hasAttribute('data-reset')) form.reset();
      }
      form.dispatchEvent(new CustomEvent('cv:saved', { detail: res, bubbles: true }));
    } catch (err) {
      if (err.status === 401 && !form.dataset.api.includes('/auth/') && !form.dataset.api.startsWith('/admin/')) return toLogin();
      showErrors(form, err);
    } finally {
      delete form.dataset.busy;
      if (btn) { btn.classList.remove('is-loading'); btn.disabled = false; }
    }
  });

  document.addEventListener('change', (e) => {
    const el = e.target.closest('[data-autosubmit]');
    if (el && el.form) el.form.requestSubmit ? el.form.requestSubmit() : el.form.submit();
  });

  document.addEventListener('click', (e) => {
    const t = e.target.closest('[data-pw-toggle]');
    if (!t) return;
    const input = t.parentElement.querySelector('input');
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    t.setAttribute('aria-pressed', String(show));
    t.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
  });

  // ---------- Navigation ----------
  const nav = $('[data-nav]');
  if (nav) {
    const onScroll = () => nav.classList.toggle('is-solid', window.scrollY > 24);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    const burger = $('[data-nav-toggle]', nav);
    const drawer = $('[data-nav-drawer]', nav);
    if (burger && drawer) {
      burger.addEventListener('click', () => {
        const open = drawer.hidden;
        drawer.hidden = !open;
        burger.setAttribute('aria-expanded', String(open));
        nav.classList.toggle('is-solid', open || window.scrollY > 24);
      });
    }
  }

  function closeMenus(except) {
    $$('[data-menu]').forEach((m) => {
      if (m === except) return;
      const p = $('[data-menu-panel]', m);
      const b = $('[data-menu-toggle]', m);
      if (p) p.hidden = true;
      if (b) b.setAttribute('aria-expanded', 'false');
    });
  }
  document.addEventListener('click', (e) => {
    const toggle = e.target.closest('[data-menu-toggle]');
    if (toggle) {
      const menu = toggle.closest('[data-menu]');
      const panel = $('[data-menu-panel]', menu);
      const open = panel.hidden;
      closeMenus(menu);
      panel.hidden = !open;
      toggle.setAttribute('aria-expanded', String(open));
      if (open && menu.dataset.menu === 'bell') loadNotifications(true);
      return;
    }
    if (!e.target.closest('[data-menu-panel]')) closeMenus();
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenus(); });

  document.addEventListener('click', async (e) => {
    if (!e.target.closest('[data-logout]')) return;
    try { await api('POST', '/api/auth/logout'); } catch { /* ignore */ }
    location.href = '/';
  });

  // ---------- Notifications ----------
  const bell = $('[data-bell]');
  async function loadNotifications(markSeen) {
    if (!bell) return;
    try {
      const res = await api('GET', '/api/notifications');
      const count = $('[data-bell-count]');
      count.textContent = res.unread > 9 ? '9+' : String(res.unread);
      count.hidden = !res.unread || markSeen;
      const list = $('[data-bell-list]');
      if (list) {
        list.innerHTML = res.items.length ? res.items.map((n) => `<a class="notif${n.unread ? ' is-unread' : ''}" href="${esc(n.link)}">
          ${n.poster ? `<img src="${esc(n.poster)}" alt="" loading="lazy">` : '<span class="notif__ph"></span>'}
          <span><span class="notif__title">${esc(n.title)}</span><span class="muted small" style="display:block">${esc(n.body || '')}</span></span></a>`).join('')
          : '<p class="muted small" style="padding:8px">No new releases yet. New titles show up here when they are added.</p>';
      }
      if (markSeen && res.unread) api('POST', '/api/notifications/seen').catch(() => {});
    } catch { /* ignore */ }
  }
  if (bell) loadNotifications(false);

  // ---------- Search suggestions ----------
  const searchForm = $('[data-search]');
  if (searchForm) {
    const input = $('[data-search-input]', searchForm);
    const box = $('[data-search-suggest]', searchForm);
    let timer = null;
    let active = -1;
    let seq = 0;
    const hide = () => { box.hidden = true; active = -1; };
    const items = () => $$('.suggest__item', box);
    input.addEventListener('input', () => {
      clearTimeout(timer);
      const q = input.value.trim();
      if (q.length < 2) return hide();
      timer = setTimeout(async () => {
        const my = ++seq;
        try {
          const res = await api('GET', `/api/search/suggest?q=${encodeURIComponent(q)}`);
          if (my !== seq) return;
          box.innerHTML = (res.items.length ? res.items.map((m) => `<a class="suggest__item" href="${esc(m.url)}">
              ${m.poster ? `<img src="${esc(m.poster)}" alt="" loading="lazy">` : '<span class="suggest__ph"></span>'}
              <span><span class="suggest__title">${esc(m.title)}</span><span class="muted small" style="display:block">${m.year || ''} ${m.type === 'series' ? 'Series' : 'Movie'}</span></span></a>`).join('')
            : '<p class="muted small" style="padding:10px 8px;margin:0">No titles match yet.</p>')
            + `<a class="suggest__all" href="/search?q=${encodeURIComponent(q)}">See all results for “${esc(q)}”</a>`;
          box.hidden = false;
          active = -1;
        } catch { hide(); }
      }, 180);
    });
    input.addEventListener('keydown', (e) => {
      const list = items();
      if (e.key === 'ArrowDown' && list.length) { e.preventDefault(); active = (active + 1) % list.length; }
      else if (e.key === 'ArrowUp' && list.length) { e.preventDefault(); active = (active - 1 + list.length) % list.length; }
      else if (e.key === 'Enter' && active >= 0 && list[active]) { e.preventDefault(); location.href = list[active].href; return; }
      else if (e.key === 'Escape') { hide(); return; }
      else return;
      list.forEach((el, i) => el.classList.toggle('is-active', i === active));
    });
    document.addEventListener('click', (e) => { if (!searchForm.contains(e.target)) hide(); });
    searchForm.addEventListener('submit', (e) => { if (!input.value.trim()) { e.preventDefault(); input.focus(); } });
  }

  // ---------- Hero reel ----------
  const hero = $('[data-hero]');
  if (hero) {
    const slides = $$('.hero__slide', hero);
    const tabs = $$('.reel__item', hero);
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let i = 0;
    if (reduce || slides.length < 2) hero.classList.add('is-static');
    const go = (n) => {
      if (n === i) return;
      const prev = i;
      i = (n + slides.length) % slides.length;
      [prev, i].forEach((k) => {
        const on = k === i;
        slides[k].classList.toggle('is-active', on);
        slides[k].toggleAttribute('inert', !on);
        slides[k].setAttribute('aria-hidden', String(!on));
        if (tabs[k]) { tabs[k].classList.toggle('is-active', on); tabs[k].setAttribute('aria-selected', String(on)); }
      });
    };
    tabs.forEach((t, n) => t.addEventListener('click', () => go(n)));
    hero.addEventListener('animationend', (e) => {
      if (e.animationName === 'reel' && !hero.classList.contains('is-static')) go(i + 1);
    });
    const pause = (on) => hero.classList.toggle('is-paused', on);
    hero.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') pause(true); });
    hero.addEventListener('pointerleave', () => pause(false));
    hero.addEventListener('focusin', () => pause(true));
    hero.addEventListener('focusout', () => pause(false));
    document.addEventListener('visibilitychange', () => pause(document.hidden));
  }

  // ---------- Horizontal rows ----------
  $$('[data-row]').forEach((row) => {
    const track = $('[data-row-track]', row);
    const prev = $('[data-row-prev]', row);
    const next = $('[data-row-next]', row);
    if (!track) return;
    const update = () => {
      const max = track.scrollWidth - track.clientWidth - 4;
      if (prev) prev.hidden = track.scrollLeft <= 4;
      if (next) next.hidden = track.scrollLeft >= max;
    };
    const step = () => Math.max(200, track.clientWidth * 0.85);
    if (prev) prev.addEventListener('click', () => track.scrollBy({ left: -step(), behavior: 'smooth' }));
    if (next) next.addEventListener('click', () => track.scrollBy({ left: step(), behavior: 'smooth' }));
    track.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    update();
  });

  // ---------- My List and favourites ----------
  async function togglePressed(btn, url, key, labels) {
    const id = btn.dataset.watchlist || btn.dataset.favorite;
    const attr = btn.hasAttribute('data-watchlist') ? 'data-watchlist' : 'data-favorite';
    const all = $$(`[${attr}="${CSS.escape(id)}"]`);
    const was = btn.getAttribute('aria-pressed') === 'true';
    const set = (on) => all.forEach((b) => {
      b.setAttribute('aria-pressed', String(on));
      if (b.classList.contains('icon-btn')) b.setAttribute('aria-label', on ? labels[1] : labels[0]);
    });
    set(!was);
    try {
      const res = await api('POST', url);
      set(res[key]);
      toast(res[key] ? labels[2] : labels[3]);
    } catch (err) {
      set(was);
      if (err.status === 401) return toLogin();
      toast(err.message, 'error');
    }
  }
  document.addEventListener('click', (e) => {
    const w = e.target.closest('[data-watchlist]');
    if (w) { e.preventDefault(); togglePressed(w, `/api/watchlist/${w.dataset.watchlist}`, 'inList', ['Add to My List', 'Remove from My List', 'Added to My List', 'Removed from My List']); return; }
    const f = e.target.closest('[data-favorite]');
    if (f) { e.preventDefault(); togglePressed(f, `/api/favorites/${f.dataset.favorite}`, 'favorite', ['Add to favourites', 'Remove from favourites', 'Added to favourites', 'Removed from favourites']); }
  });

  // ---------- Downloads ----------
  function triggerDownload(url) {
    const a = document.createElement('a');
    a.href = url;
    a.setAttribute('download', '');
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
  function trackDownload(id, ui) {
    let stopped = false;
    let lastBytes = -1;
    let idle = 0;
    const tick = async () => {
      if (stopped) return;
      try {
        const d = await api('GET', `/api/downloads/${id}`);
        const pct = d.size ? Math.min(100, Math.round((d.bytes / d.size) * 100)) : 0;
        ui(d, pct);
        if (d.status === 'completed' || d.status === 'interrupted') return;
        idle = d.bytes === lastBytes ? idle + 1 : 0;
        lastBytes = d.bytes;
      } catch { /* keep polling */ }
      if (idle < 240) setTimeout(tick, 1000);
    };
    tick();
    return () => { stopped = true; };
  }
  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-download]');
    if (!b) return;
    e.preventDefault();
    let stop = null;
    const m = modal({ title: `Download ${b.dataset.title || ''}`.trim(), html: '<p class="muted">Loading download options…</p>', onClose: () => stop && stop() });
    try {
      const res = await api('GET', `/api/titles/${b.dataset.download}/downloads${b.dataset.episode ? `?episode=${b.dataset.episode}` : ''}`);
      if (!res.files.length) { m.body.innerHTML = '<p class="muted">No downloadable versions are available yet.</p>'; return; }
      m.body.innerHTML = `<p class="muted small">Choose a quality. Smaller files download faster and use less storage.</p>
        <div class="dl-options">${res.files.map((f) => `<button class="dl-option" type="button" data-file="${f.id}"><strong>${esc(f.label)}</strong><span class="muted">${fmtBytes(f.size)}</span></button>`).join('')}</div>
        <div class="dl-progress" hidden><span class="meter meter--live"><span style="width:0%"></span></span><p class="small" data-dl-text>Starting download…</p></div>`;
      m.body.addEventListener('click', async (ev) => {
        const opt = ev.target.closest('[data-file]');
        if (!opt) return;
        $$('[data-file]', m.body).forEach((x) => { x.disabled = true; });
        opt.classList.add('is-loading');
        try {
          const d = await api('POST', '/api/downloads', { fileId: Number(opt.dataset.file) });
          triggerDownload(d.url);
          const box = $('.dl-progress', m.body);
          const bar = $('.meter span', box);
          const txt = $('[data-dl-text]', box);
          box.hidden = false;
          $('.dl-options', m.body).hidden = true;
          stop = trackDownload(d.id, (s, pct) => {
            bar.style.width = `${s.status === 'completed' ? 100 : pct}%`;
            if (s.status === 'completed') {
              box.querySelector('.meter').classList.remove('meter--live');
              txt.innerHTML = `Download complete. It’s in your device’s Downloads folder. <a href="/account/downloads">See all downloads</a>`;
            } else if (s.status === 'interrupted') {
              box.querySelector('.meter').classList.remove('meter--live');
              txt.innerHTML = `The download stopped at ${pct}%. Your browser may resume it, or <a href="/account/downloads">start it again</a>.`;
            } else if (s.status === 'in_progress') {
              txt.textContent = `${pct}% of ${fmtBytes(s.size)} downloaded`;
            } else {
              txt.textContent = 'Waiting for your browser to start the download…';
            }
          });
        } catch (err) {
          if (err.status === 401) return toLogin();
          toast(err.message, 'error');
          $$('[data-file]', m.body).forEach((x) => { x.disabled = false; });
          opt.classList.remove('is-loading');
        }
      });
    } catch (err) {
      if (err.status === 401) return toLogin();
      m.body.innerHTML = `<p class="form-error">${esc(err.message)}</p>`;
    }
  });

  $$('[data-download-row]').forEach((row) => {
    if (!['pending', 'in_progress'].includes(row.dataset.status)) return;
    const labels = { pending: 'Starting', in_progress: 'Downloading', completed: 'Completed', interrupted: 'Interrupted' };
    trackDownload(row.dataset.downloadRow, (s, pct) => {
      $('[data-dl-bar]', row).style.width = `${s.status === 'completed' ? 100 : pct}%`;
      $('[data-dl-pct]', row).textContent = s.status === 'completed' ? '' : `${pct}%`;
      const st = $('[data-dl-status]', row);
      st.textContent = labels[s.status] || s.status;
      st.className = `pill pill--${s.status}`;
      if (s.status === 'completed' || s.status === 'interrupted') $('.meter', row).classList.remove('meter--live');
    });
  });
  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-redownload]');
    if (!b) return;
    b.classList.add('is-loading');
    try {
      const d = await api('POST', '/api/downloads', { fileId: Number(b.dataset.redownload) });
      triggerDownload(d.url);
      toast('Download started');
      setTimeout(() => location.reload(), 1500);
    } catch (err) { toast(err.message, 'error'); b.classList.remove('is-loading'); }
  });

  // ---------- Title page ----------
  const trailerBtn = $('[data-trailer]');
  if (trailerBtn && pageData && pageData.trailer) {
    trailerBtn.addEventListener('click', () => {
      const t = pageData.trailer;
      const media = t.kind === 'embed'
        ? `<iframe class="modal__video" src="${esc(t.src)}" title="Trailer" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen></iframe>`
        : `<video class="modal__video" src="${esc(t.src)}" controls autoplay playsinline></video>`;
      modal({ html: media, wide: true, label: 'Trailer' });
    });
  }
  const seasonSelect = $('[data-season-select]');
  if (seasonSelect) {
    seasonSelect.addEventListener('change', () => {
      $$('ol[data-season]').forEach((ol) => { ol.hidden = ol.dataset.season !== seasonSelect.value; });
    });
  }
  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-delete-review]');
    if (!b) return;
    if (!(await confirmDialog({ title: 'Delete this review?', message: 'The rating and text will be removed.', action: 'Delete review' }))) return;
    try { await api('DELETE', `/api/reviews/${b.dataset.deleteReview}`); location.hash = 'reviews'; location.reload(); } catch (err) { toast(err.message, 'error'); }
  });

  // ---------- Account ----------
  const avatarInput = $('[data-avatar-input]');
  if (avatarInput) {
    avatarInput.addEventListener('change', async () => {
      const file = avatarInput.files[0];
      if (!file) return;
      if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return toast('Use a JPG, PNG or WebP image.', 'error');
      if (file.size > 5 * 1024 * 1024) return toast('That image is larger than 5 MB.', 'error');
      const label = avatarInput.closest('label');
      label.classList.add('is-loading');
      try {
        const res = await fetch('/api/account/avatar', { method: 'POST', headers: { 'Content-Type': file.type, 'X-CSRF-Token': csrf(), Accept: 'application/json' }, body: file, credentials: 'same-origin' });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Upload failed.');
        location.reload();
      } catch (err) { toast(err.message, 'error'); label.classList.remove('is-loading'); }
    });
  }
  const avatarRemove = $('[data-avatar-remove]');
  if (avatarRemove) avatarRemove.addEventListener('click', async () => { await api('DELETE', '/api/account/avatar').catch((e) => toast(e.message, 'error')); location.reload(); });

  document.addEventListener('click', async (e) => {
    const r = e.target.closest('[data-remove-history]');
    if (r) {
      try {
        await api('DELETE', `/api/history/${r.dataset.removeHistory}`);
        const row = r.closest('[data-history-row]');
        row.style.transition = 'opacity .2s'; row.style.opacity = '0';
        setTimeout(() => row.remove(), 200);
      } catch (err) { toast(err.message, 'error'); }
      return;
    }
    if (e.target.closest('[data-clear-history]')) {
      if (!(await confirmDialog({ title: 'Clear your watch history?', message: 'Your progress on every title will be reset. This can’t be undone.', action: 'Clear history' }))) return;
      try { await api('DELETE', '/api/history'); location.reload(); } catch (err) { toast(err.message, 'error'); }
    }
  });
})();
