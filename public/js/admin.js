/* Admin dashboard behaviour: resumable chunked uploads, inline toggles, confirmations,
   processing-job progress, and the dashboard charts. Uses helpers from app.js (window.CV). */
(() => {
  'use strict';
  if (!window.CV) return;
  const { api, toast, modal, confirmDialog, fmtBytes, esc, $, $$, pageData, csrf } = window.CV;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // ---------- Shell ----------
  const shell = $('.adm');
  const burger = $('[data-adm-burger]');
  if (burger && shell) {
    burger.addEventListener('click', () => shell.classList.toggle('is-open'));
    shell.addEventListener('click', (e) => { if (shell.classList.contains('is-open') && e.target === shell) shell.classList.remove('is-open'); });
  }
  document.addEventListener('click', async (e) => {
    if (!e.target.closest('[data-admin-logout]')) return;
    try { await api('POST', '/admin/api/logout'); } catch { /* ignore */ }
    location.href = '/admin/login';
  });

  // Small helper: run an API call from a button with a loading state and optional confirmation.
  async function act(btn, { confirm, title, action, method, url, body, done = 'reload', message }) {
    if (confirm && !(await confirmDialog({ title: title || 'Are you sure?', message: confirm, action: action || 'Confirm' }))) return null;
    btn.classList.add('is-loading');
    btn.disabled = true;
    try {
      const res = await api(method, url, body);
      if (message) toast(message);
      if (done === 'reload') setTimeout(() => location.reload(), message ? 500 : 0);
      else if (typeof done === 'string') location.href = done;
      return res;
    } catch (err) {
      toast(err.message, 'error');
      return null;
    } finally {
      btn.classList.remove('is-loading');
      btn.disabled = false;
    }
  }

  // ---------- Click actions ----------
  document.addEventListener('click', (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    const d = t.dataset;
    if (d.setStatus) {
      act(t, { method: 'POST', url: `/admin/api/movies/${d.setStatus}/status`, body: { status: d.to }, message: d.to === 'published' ? 'Published. It’s live on the site now.' : 'Unpublished. It’s hidden from the site.' });
    } else if (d.deleteMovie) {
      act(t, { title: `Delete “${d.title}”?`, confirm: 'The title, its videos, artwork, subtitles and viewing history will be removed permanently.', action: 'Delete title', method: 'DELETE', url: `/admin/api/movies/${d.deleteMovie}`, done: d.after || 'reload', message: 'Title deleted' });
    } else if (d.deleteFile) {
      act(t, { title: 'Delete this video file?', confirm: 'The file is removed from storage. Members can no longer stream or download this quality.', action: 'Delete file', method: 'DELETE', url: `/admin/api/video-files/${d.deleteFile}`, message: 'File deleted' });
    } else if (d.derive) {
      act(t, { method: 'POST', url: `/admin/api/video-files/${d.derive}/derive`, message: 'Smaller versions are being created. This page updates as they finish.' });
    } else if (d.previewFile) {
      modal({ wide: true, label: 'Preview', html: `<video class="modal__video" src="/admin/media/stream/${encodeURIComponent(d.previewFile)}" controls autoplay playsinline></video>` });
    } else if (d.cancelJob) {
      act(t, { method: 'POST', url: `/admin/api/jobs/${d.cancelJob}/cancel`, message: 'Processing cancelled' });
    } else if (d.deleteSub) {
      act(t, { title: 'Delete these subtitles?', confirm: 'Viewers will no longer be able to turn them on.', action: 'Delete subtitles', method: 'DELETE', url: `/admin/api/subtitles/${d.deleteSub}`, message: 'Subtitles deleted' });
    } else if (d.subDefault) {
      act(t, { method: 'POST', url: `/admin/api/subtitles/${d.subDefault}/default`, message: 'Default subtitles updated' });
    } else if (d.deleteEpisode) {
      act(t, { title: 'Delete this episode?', confirm: 'Its video files and subtitles are removed permanently.', action: 'Delete episode', method: 'DELETE', url: `/admin/api/episodes/${d.deleteEpisode}`, message: 'Episode deleted' });
    } else if (d.deleteCat) {
      act(t, { title: `Delete “${d.name}”?`, confirm: 'The section disappears from the homepage. Titles in it are not deleted.', action: 'Delete section', method: 'DELETE', url: `/admin/api/categories/${d.deleteCat}`, message: 'Section deleted' });
    } else if (d.deleteGenre) {
      act(t, { title: `Delete the ${d.name} genre?`, confirm: 'Titles keep their other genres. This genre is removed from all of them.', action: 'Delete genre', method: 'DELETE', url: `/admin/api/genres/${d.deleteGenre}`, message: 'Genre deleted' });
    } else if (d.unpin) {
      act(t, { method: 'DELETE', url: `/admin/api/categories/${pageData.categoryId}/pins/${d.unpin}`, message: 'Unpinned' });
    } else if (d.pinMove) {
      const order = pageData.pinned.slice();
      const i = order.indexOf(Number(d.pinMove));
      const j = i + Number(d.dir);
      if (i < 0 || j < 0 || j >= order.length) return;
      [order[i], order[j]] = [order[j], order[i]];
      act(t, { method: 'PUT', url: `/admin/api/categories/${pageData.categoryId}/pins`, body: { order } });
    } else if (d.userStatus) {
      act(t, { confirm: d.confirm, title: 'Change this member’s access?', action: t.textContent.trim(), method: 'PATCH', url: `/admin/api/users/${d.userStatus}`, body: { status: d.to }, message: 'Member updated' });
    } else if (d.deleteUser) {
      act(t, { title: `Delete ${d.name}?`, confirm: 'Their profile, history, list, reviews and downloads are deleted permanently.', action: 'Delete member', method: 'DELETE', url: `/admin/api/users/${d.deleteUser}`, done: location.pathname.match(/\/admin\/users\/\d+/) ? '/admin/users' : 'reload', message: 'Member deleted' });
    } else if (d.adminStatus) {
      act(t, { method: 'PATCH', url: `/admin/api/admins/${d.adminStatus}`, body: { status: d.to }, message: 'Admin updated' });
    } else if (d.deleteAdmin) {
      act(t, { title: `Delete ${d.name}?`, confirm: 'They will lose access to the admin dashboard immediately.', action: 'Delete admin', method: 'DELETE', url: `/admin/api/admins/${d.deleteAdmin}`, message: 'Admin deleted' });
    } else if (d.reviewStatus) {
      act(t, { method: 'PATCH', url: `/admin/api/reviews/${d.reviewStatus}`, body: { status: d.to }, message: d.to === 'hidden' ? 'Review hidden' : 'Review shown' });
    } else if (d.deleteReviewAdmin) {
      act(t, { title: 'Delete this review?', confirm: 'The rating and text are removed permanently.', action: 'Delete review', method: 'DELETE', url: `/admin/api/reviews/${d.deleteReviewAdmin}`, message: 'Review deleted' });
    } else if (d.deleteMessage) {
      act(t, { title: 'Delete this message?', confirm: 'It can’t be recovered.', action: 'Delete message', method: 'DELETE', url: `/admin/api/messages/${d.deleteMessage}`, message: 'Message deleted' });
    } else if (t.hasAttribute('data-purge-demo')) {
      act(t, { title: 'Remove all demo content?', confirm: 'Demo titles, their files and the sample members are deleted. Your own titles are not touched.', action: 'Remove demo content', method: 'POST', url: '/admin/api/demo/purge', message: 'Demo content removed' });
    }
  });

  // ---------- Inline changes (toggles, selects, order inputs) ----------
  async function quiet(el, method, url, body, ok, revert) {
    el.disabled = true;
    try { await api(method, url, body); if (ok) toast(ok); }
    catch (err) { toast(err.message, 'error'); if (revert) revert(); }
    finally { el.disabled = false; }
  }
  document.addEventListener('change', (e) => {
    const el = e.target;
    const d = el.dataset;
    if (d.toggleDownloads) {
      const on = el.checked;
      quiet(el, 'POST', `/admin/api/movies/${d.toggleDownloads}/downloads`, { enabled: on }, on ? 'Downloads turned on' : 'Downloads turned off', () => { el.checked = !on; });
      $$(`[data-toggle-downloads="${CSS.escape(d.toggleDownloads)}"]`).forEach((x) => { x.checked = on; });
      $$('.files-note').forEach((n) => { n.hidden = on; });
    } else if (d.fileQuality) {
      quiet(el, 'PATCH', `/admin/api/video-files/${d.fileQuality}`, { quality: el.value }, `Marked as ${el.value}`);
    } else if (d.fileDownloadable) {
      const on = el.checked;
      quiet(el, 'PATCH', `/admin/api/video-files/${d.fileDownloadable}`, { downloadable: on }, on ? 'This quality can be downloaded' : 'This quality is stream-only', () => { el.checked = !on; });
    } else if (d.catHome) {
      const on = el.checked;
      quiet(el, 'PUT', `/admin/api/categories/${d.catHome}`, { show_on_home: on }, on ? 'Shown on the homepage' : 'Hidden from the homepage', () => { el.checked = !on; });
    } else if (d.catOrder) {
      quiet(el, 'PUT', `/admin/api/categories/${d.catOrder}`, { sort_order: el.value }, 'Order saved');
    } else if (d.userRole) {
      quiet(el, 'PATCH', `/admin/api/users/${d.userRole}`, { role: el.value }, el.value === 'moderator' ? 'Now a moderator' : 'Now a member');
    } else if (d.adminRole) {
      quiet(el, 'PATCH', `/admin/api/admins/${d.adminRole}`, { role: el.value }, 'Role updated');
    }
  });

  $$('details[data-message]').forEach((det) => {
    det.addEventListener('toggle', () => {
      if (!det.open || !det.hasAttribute('data-unread')) return;
      det.removeAttribute('data-unread');
      det.closest('.message').classList.remove('is-new');
      api('POST', `/admin/api/messages/${det.dataset.message}/read`).catch(() => {});
    });
  });

  const gen = $('[data-gen-password]');
  if (gen) {
    gen.addEventListener('focus', () => {
      if (gen.value) return;
      const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#%*-_';
      const buf = new Uint32Array(16);
      crypto.getRandomValues(buf);
      gen.value = Array.from(buf, (n) => chars[n % chars.length]).join('');
      gen.select();
    });
  }

  // ---------- Uploads (chunked, resumable, with retries) ----------
  let activeUploads = 0;
  let reloadAfter = false;
  window.addEventListener('beforeunload', (e) => { if (activeUploads > 0) { e.preventDefault(); e.returnValue = ''; } });

  function readVideoMeta(file) {
    return new Promise((resolve) => {
      const v = document.createElement('video');
      const url = URL.createObjectURL(file);
      const finish = (meta) => { clearTimeout(timer); URL.revokeObjectURL(url); v.removeAttribute('src'); resolve(meta); };
      const timer = setTimeout(() => finish({}), 5000);
      v.preload = 'metadata';
      v.muted = true;
      v.onloadedmetadata = () => finish({ clientDuration: Number.isFinite(v.duration) ? v.duration : null, clientWidth: v.videoWidth || null, clientHeight: v.videoHeight || null });
      v.onerror = () => finish({});
      v.src = url;
    });
  }
  function qualityOf(w, h) {
    const eff = Math.max(h || 0, Math.round(((w || 0) * 9) / 16));
    return eff >= 2000 ? '2160p' : eff >= 1400 ? '1440p' : eff >= 1000 ? '1080p' : eff >= 700 ? '720p' : eff >= 460 ? '480p' : '360p';
  }

  function putChunk(id, offset, blob, item, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      item.xhr = xhr;
      xhr.open('PUT', `/admin/api/uploads/${id}`);
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.setRequestHeader('Upload-Offset', String(offset));
      xhr.setRequestHeader('X-CSRF-Token', csrf());
      xhr.setRequestHeader('Accept', 'application/json');
      xhr.upload.onprogress = (e) => onProgress(e.loaded);
      xhr.onload = () => {
        let body = {};
        try { body = JSON.parse(xhr.responseText); } catch { /* not JSON */ }
        if (xhr.status >= 200 && xhr.status < 300) resolve(body.received);
        else { const err = new Error(body.error || `Upload failed (${xhr.status}).`); err.status = xhr.status; err.data = body; reject(err); }
      };
      xhr.onerror = () => { const err = new Error('The connection dropped.'); err.status = 0; reject(err); };
      xhr.onabort = () => { const err = new Error('Upload cancelled.'); err.status = -1; reject(err); };
      xhr.send(blob);
    });
  }

  async function sendChunks(id, file, chunkSize, item) {
    let offset = 0;
    let failures = 0;
    const started = performance.now();
    while (offset < file.size) {
      if (item.cancelled) throw new Error('Upload cancelled.');
      const blob = file.slice(offset, Math.min(file.size, offset + chunkSize));
      try {
        const base = offset;
        offset = await putChunk(id, offset, blob, item, (loaded) => item.progress(base + loaded, file.size, started));
        failures = 0;
      } catch (err) {
        if (item.cancelled || err.status === -1) throw new Error('Upload cancelled.');
        if (err.data && typeof err.data.received === 'number') { offset = err.data.received; continue; }
        if ([401, 403, 404, 413, 415, 422].includes(err.status) || ++failures > 6) throw err;
        const wait = 2 ** failures;
        item.status(`Connection problem. Retrying in ${wait} s…`);
        await sleep(wait * 1000);
        try { offset = (await api('GET', `/admin/api/uploads/${id}`)).received; } catch { /* retry with current offset */ }
      }
    }
  }

  function uploadItem(list, file) {
    const li = document.createElement('li');
    li.className = 'upload';
    li.innerHTML = `<div class="upload__row"><span class="upload__name">${esc(file.name)}</span><span class="muted small">${fmtBytes(file.size)}</span>
      <button class="link-btn small" type="button" data-cancel>Cancel</button></div>
      <span class="meter meter--live"><span style="width:0%"></span></span><p class="small muted upload__status">Preparing…</p>`;
    list.appendChild(li);
    const bar = $('.meter span', li);
    const status = $('.upload__status', li);
    const item = {
      cancelled: false, xhr: null,
      status: (t) => { status.textContent = t; },
      progress(sent, total, started) {
        const pct = Math.min(100, (sent / total) * 100);
        bar.style.width = `${pct.toFixed(1)}%`;
        const secs = (performance.now() - started) / 1000;
        const rate = sent / Math.max(secs, 0.5);
        const left = rate > 0 ? (total - sent) / rate : 0;
        status.textContent = `${Math.floor(pct)}%  ${fmtBytes(sent)} of ${fmtBytes(total)}, ${fmtBytes(rate)}/s${left > 2 ? `, about ${left > 90 ? `${Math.round(left / 60)} min` : `${Math.round(left)} s`} left` : ''}`;
      },
      done(text) { li.classList.add('is-done'); $('.meter', li).classList.remove('meter--live'); bar.style.width = '100%'; status.textContent = text; $('[data-cancel]', li).remove(); },
      fail(text) { li.classList.add('is-failed'); $('.meter', li).classList.remove('meter--live'); status.textContent = text; const c = $('[data-cancel]', li); if (c) c.textContent = 'Dismiss'; },
    };
    $('[data-cancel]', li).addEventListener('click', () => {
      if (li.classList.contains('is-failed') || li.classList.contains('is-done')) { li.remove(); return; }
      item.cancelled = true;
      if (item.xhr) item.xhr.abort();
    });
    return item;
  }

  async function startUpload(el, file) {
    const kind = el.dataset.kind;
    const list = $('[data-upload-list]', el);
    const item = uploadItem(list, file);
    const meta = { kind, name: file.name, size: file.size, movieId: Number(el.dataset.movie) };
    if (el.dataset.episode) meta.episodeId = Number(el.dataset.episode);
    if (kind === 'video') {
      meta.purpose = el.dataset.purpose || 'main';
      const q = $('[data-quality]', el);
      if (q && q.value) meta.quality = q.value;
      item.status('Reading video details…');
      Object.assign(meta, await readVideoMeta(file));
      if (!meta.quality && meta.clientHeight && meta.purpose === 'main') item.status(`Detected ${qualityOf(meta.clientWidth, meta.clientHeight)}. Starting upload…`);
    } else if (kind === 'image') {
      meta.target = el.dataset.target;
    } else if (kind === 'subtitle') {
      meta.label = ($('[data-sub-label]', el) || {}).value || '';
      meta.language = ($('[data-sub-lang]', el) || {}).value || 'en';
    }
    activeUploads++;
    let sessionId = null;
    try {
      const up = await api('POST', '/admin/api/uploads', meta);
      sessionId = up.id;
      await sendChunks(up.id, file, up.chunkSize, item);
      item.status(kind === 'video' ? 'Checking the video…' : 'Checking the file…');
      const res = await api('POST', `/admin/api/uploads/${up.id}/complete`);
      sessionId = null;
      if (kind === 'image') {
        const frame = $(`[data-art-preview="${el.dataset.target}"]`);
        if (frame) frame.innerHTML = `<img src="${esc(res.url)}" alt="">`;
        item.done('Uploaded');
        toast(`${el.dataset.target === 'poster' ? 'Poster' : 'Backdrop'} updated`);
      } else {
        item.done(res.jobs ? `Uploaded. ${res.jobs} processing ${res.jobs === 1 ? 'task' : 'tasks'} started.` : 'Uploaded');
        reloadAfter = true;
      }
    } catch (err) {
      item.fail(err.message);
      if (sessionId) api('DELETE', `/admin/api/uploads/${sessionId}`).catch(() => {});
    } finally {
      activeUploads--;
      if (activeUploads === 0 && reloadAfter) { toast('Upload complete'); setTimeout(() => location.reload(), 1000); }
    }
  }

  $$('[data-uploader]').forEach((el) => {
    const input = $('[data-file]', el);
    const drop = $('[data-drop]', el);
    const take = (files) => {
      const arr = Array.from(files || []);
      if (!arr.length) return;
      if (el.dataset.kind === 'subtitle' && !($('[data-sub-label]', el).value || '').trim()) {
        $('[data-sub-label]', el).value = ($('[data-sub-lang]', el).value || 'en').toUpperCase();
      }
      arr.forEach((f) => startUpload(el, f));
    };
    if (input) input.addEventListener('change', () => { take(input.files); input.value = ''; });
    if (drop) {
      ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('is-over'); }));
      ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, () => drop.classList.remove('is-over')));
      drop.addEventListener('drop', (e) => { e.preventDefault(); take(e.dataTransfer.files); });
    }
  });

  // ---------- Processing jobs ----------
  const jobRows = $$('[data-job]');
  if (pageData && pageData.movieId && jobRows.some((r) => ['queued', 'running'].includes(r.dataset.jobStatus))) {
    const poll = async () => {
      try {
        const { jobs } = await api('GET', `/admin/api/movies/${pageData.movieId}/jobs`);
        let active = 0;
        let changed = false;
        for (const j of jobs) {
          const row = $(`[data-job="${j.id}"]`);
          if (['queued', 'running'].includes(j.status)) active++;
          if (!row) continue;
          if (row.dataset.jobStatus !== j.status) changed = true;
          if (j.status === 'running') {
            const cell = $('.job-progress', row);
            const pct = Math.round(j.progress * 100);
            cell.innerHTML = `<span class="meter meter--live"><span style="width:${pct}%"></span></span><span class="small muted">${pct}%</span>`;
          }
        }
        if (changed && !active) { toast('Video processing finished'); setTimeout(() => location.reload(), 800); return; }
        if (changed) { location.reload(); return; }
      } catch { /* keep polling */ }
      setTimeout(poll, 2500);
    };
    setTimeout(poll, 2500);
  }

  // ---------- Dashboard charts (small multiples, one series each) ----------
  function niceMax(v) {
    if (v <= 4) return 4;
    const p = 10 ** Math.floor(Math.log10(v));
    const n = v / p;
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
  }
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const dayLabel = (iso) => { const [, m, d] = iso.split('-').map(Number); return `${d} ${MONTHS[m - 1]}`; };
  const fmtN = (n) => (n >= 10000 ? `${Math.round(n / 1000)}K` : n.toLocaleString('en'));

  function drawChart(el, rows, key) {
    const color = el.dataset.color;
    const unit = el.dataset.unit;
    const W = Math.max(260, el.clientWidth);
    const H = 190;
    const pad = { l: 40, r: 8, t: 10, b: 26 };
    const pw = W - pad.l - pad.r;
    const ph = H - pad.t - pad.b;
    const vals = rows.map((r) => r[key]);
    const max = niceMax(Math.max(1, ...vals));
    const slot = pw / vals.length;
    const bw = Math.max(2, Math.min(24, slot * 0.7));
    const ticks = [0, max / 2, max];
    let svg = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" aria-hidden="true">`;
    ticks.forEach((t) => {
      const y = pad.t + ph - (t / max) * ph;
      svg += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y}" y2="${y}" class="chart__grid"/>`;
      svg += `<text x="${pad.l - 8}" y="${y + 4}" text-anchor="end" class="chart__tick">${fmtN(t)}</text>`;
    });
    vals.forEach((v, i) => {
      const x = pad.l + i * slot + (slot - bw) / 2;
      const h = (v / max) * ph;
      const y = pad.t + ph - h;
      if (h > 0) {
        const r = Math.min(4, bw / 2, h);
        svg += `<path d="M${x},${y + h} V${y + r} Q${x},${y} ${x + r},${y} H${x + bw - r} Q${x + bw},${y} ${x + bw},${y + r} V${y + h} Z" fill="${color}" class="chart__bar" data-i="${i}"/>`;
      }
      svg += `<rect x="${pad.l + i * slot}" y="${pad.t}" width="${slot}" height="${ph}" class="chart__hit" data-i="${i}"/>`;
    });
    [0, Math.floor((vals.length - 1) / 2), vals.length - 1].forEach((i, k) => {
      const x = pad.l + i * slot + slot / 2;
      svg += `<text x="${x}" y="${H - 6}" text-anchor="${k === 0 ? 'start' : k === 2 ? 'end' : 'middle'}" class="chart__tick">${dayLabel(rows[i].day)}</text>`;
    });
    svg += '</svg><div class="chart__tip" hidden></div>';
    el.innerHTML = svg;
    const tip = $('.chart__tip', el);
    const svgEl = $('svg', el);
    svgEl.addEventListener('pointermove', (e) => {
      const hit = e.target.closest('.chart__hit');
      $$('.chart__hit.is-hover', el).forEach((h) => h.classList.remove('is-hover'));
      if (!hit) { tip.hidden = true; return; }
      hit.classList.add('is-hover');
      const i = Number(hit.dataset.i);
      const v = vals[i];
      tip.innerHTML = `<strong>${fmtN(v)}</strong> ${unit}${v === 1 ? '' : 's'}<span>${dayLabel(rows[i].day)}</span>`;
      tip.hidden = false;
      const x = pad.l + i * slot + slot / 2;
      tip.style.left = `${Math.max(50, Math.min(W - 50, x))}px`;
      tip.style.top = `${pad.t + ph - (v / max) * ph - 8}px`;
    });
    svgEl.addEventListener('pointerleave', () => { tip.hidden = true; $$('.chart__hit.is-hover', el).forEach((h) => h.classList.remove('is-hover')); });
  }
  if (pageData && pageData.chart) {
    const charts = $$('[data-chart]');
    const render = () => charts.forEach((el) => drawChart(el, pageData.chart, el.dataset.chart));
    render();
    if (window.ResizeObserver) {
      let raf = 0;
      const ro = new ResizeObserver(() => { cancelAnimationFrame(raf); raf = requestAnimationFrame(render); });
      charts.forEach((c) => ro.observe(c.parentElement));
    }
  }
})();
