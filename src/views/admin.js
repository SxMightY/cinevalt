'use strict';
// Admin dashboard views (served under /admin, separate login from members).
const { html, json } = require('../lib/html');
const { asset } = require('../lib/http');
const { getSettings } = require('../services/settings');
const { fmtBytes, fmtDate, timeAgo, fmtRuntime, fmtClock, QUALITIES, qualityLabel } = require('../lib/util');
const { can } = require('../services/auth');
const { icon } = require('./icons');
const L = require('./layout');

const RATINGS = ['', 'G', 'PG', 'PG-13', 'R', 'NC-17', 'TV-Y', 'TV-G', 'TV-PG', 'TV-14', 'TV-MA', '13+', '16+', '18+', 'NR'];
const RULES = { manual: 'Hand-picked only', trending: 'Most watched this week', popular: 'Most watched overall', latest: 'Newest release date', recent: 'Recently added', top_rated: 'Highest rated' };

function shell(req, { title, body, actions = '', active = '', data = null, bare = false, scripts = [] }) {
  const s = getSettings();
  const a = req.admin;
  const nav = [
    ['dashboard', '/admin', 'Dashboard', 'chart', null],
    ['movies', '/admin/movies', 'Titles', 'film', 'content'],
    ['categories', '/admin/categories', 'Categories and genres', 'tag', 'content'],
    ['users', '/admin/users', 'Members', 'users', 'users'],
    ['reviews', '/admin/reviews', 'Reviews', 'star', 'moderation'],
    ['messages', '/admin/messages', 'Messages', 'mail', 'messages'],
    ['admins', '/admin/admins', 'Admin accounts', 'shield', 'admins'],
    ['settings', '/admin/settings', 'Settings', 'settings', 'settings'],
  ];
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} | ${s.site_name} admin</title>
<meta name="robots" content="noindex, nofollow">
<meta name="csrf-token" content="${req.csrfToken}">
<meta name="theme-color" content="#000000">
<link rel="icon" href="${asset('img/favicon.svg')}" type="image/svg+xml">
<link rel="stylesheet" href="${asset('css/app.css')}">
<link rel="stylesheet" href="${asset('css/admin.css')}">
</head>
<body class="admin">
${bare ? html`<main id="main" class="adm-bare">${body}</main>` : html`<div class="adm">
  <aside class="adm__side" data-adm-side>
    <a class="brand" href="/admin">${icon('logo', 'brand__mark')}<span class="brand__name">${s.site_name}</span></a>
    <nav class="adm__nav" aria-label="Admin">
      ${nav.filter(([, , , , perm]) => !perm || can(a, perm)).map(([key, href, label, ic]) => html`<a href="${href}" ${active === key ? html`aria-current="page"` : ''}>${icon(ic)}<span>${label}</span>${key === 'messages' && req.newMessages ? html`<span class="count">${req.newMessages}</span>` : ''}</a>`)}
    </nav>
    <div class="adm__me">
      <p><strong>${a.name}</strong><span class="muted small">${a.role_label}</span></p>
      <a href="/admin/account">${icon('lock')}<span>Password</span></a>
      <a href="/" target="_blank" rel="noopener">${icon('external')}<span>View site</span></a>
      <button type="button" data-admin-logout>${icon('logout')}<span>Log out</span></button>
    </div>
  </aside>
  <div class="adm__main">
    <header class="adm__top">
      <button class="adm__burger" type="button" data-adm-burger aria-label="Open menu">${icon('menu')}</button>
      <h1>${title}</h1>
      <div class="adm__actions">${actions}</div>
    </header>
    <main id="main" class="adm__content">${body}</main>
  </div>
</div>`}
<div class="toasts" role="status" aria-live="polite" data-toasts></div>
${data ? html`<script type="application/json" id="page-data">${json(data)}</script>` : ''}
<script src="${asset('js/app.js')}" defer></script>
<script src="${asset('js/admin.js')}" defer></script>
${scripts.map((sc) => html`<script src="${asset(`js/${sc}.js`)}" defer></script>`)}
</body>
</html>`;
}

const pill = (status, label = status) => html`<span class="pill pill--${status}">${label}</span>`;
const toggle = (attrs, on, label) => html`<label class="switch"><input type="checkbox" ${attrs} ${on ? 'checked' : ''}><span class="switch__ui" aria-hidden="true"></span><span class="visually-hidden">${label}</span></label>`;
const thumb = (m) => (m.poster_key ? html`<img class="thumb" src="${L.img(m.poster_key)}" alt="" loading="lazy">` : html`<span class="thumb thumb--empty">${icon('image')}</span>`);
const field = (label, input, hint = '', name = '') => html`<label class="field"><span class="field__label">${label}</span>${input}${hint ? html`<span class="field__hint">${hint}</span>` : ''}${name ? html`<span class="field__error" data-error-for="${name}"></span>` : ''}</label>`;

function login(req, { next, notice }) {
  const s = getSettings();
  return shell(req, {
    title: 'Admin log in', bare: true,
    body: html`<div class="adm-auth">
  <form class="panel form" data-api="/admin/api/login" data-method="POST" data-success="redirect" data-redirect="${next}">
    <a class="brand" href="/">${icon('logo', 'brand__mark')}<span class="brand__name">${s.site_name}</span></a>
    <h1>Admin log in</h1>
    <p class="muted small">This area is only for site administrators. Member accounts can’t log in here.</p>
    ${notice ? html`<p class="notice">${notice}</p>` : ''}
    ${field('Email', html`<input type="email" name="email" required autocomplete="username" autofocus maxlength="200">`)}
    ${field('Password', html`<input type="password" name="password" required autocomplete="current-password" maxlength="200">`)}
    <p class="form-error" data-form-error hidden></p>
    <button class="btn btn--red btn--block">Log in</button>
  </form>
</div>`,
  });
}

function setup(req, { token }) {
  return shell(req, {
    title: 'Create the first admin', bare: true,
    body: html`<div class="adm-auth">
  <form class="panel form" data-api="/admin/api/setup" data-method="POST" data-success="redirect" data-redirect="/admin">
    <h1>Create the first admin account</h1>
    <p class="muted small">This page works once, using the setup link printed in the server log. The account you create here is a super admin.</p>
    <input type="hidden" name="token" value="${token}">
    ${field('Your name', html`<input name="name" required maxlength="80" autocomplete="name">`, '', 'name')}
    ${field('Email', html`<input type="email" name="email" required maxlength="200" autocomplete="username">`, '', 'email')}
    ${field('Password', html`<input type="password" name="password" required minlength="10" maxlength="200" autocomplete="new-password">`, 'At least 10 characters. Use a password manager.', 'password')}
    <p class="form-error" data-form-error hidden></p>
    <button class="btn btn--red btn--block">Create admin account</button>
  </form>
</div>`,
  });
}

function dashboard(req, d) {
  const stat = (label, value, sub = '', href = '') => html`<a class="stat" ${href ? html`href="${href}"` : ''}><span class="stat__label">${label}</span><span class="stat__value">${value}</span>${sub ? html`<span class="stat__sub">${sub}</span>` : ''}</a>`;
  return shell(req, {
    title: 'Dashboard', active: 'dashboard',
    actions: can(req.admin, 'content') ? html`<a class="btn btn--red btn--sm" href="/admin/movies/new">${icon('plus')}<span>Add title</span></a>` : '',
    data: { chart: d.chart },
    body: html`<div class="stats">
    ${stat('Titles', d.totals.movies.toLocaleString('en'), `${d.totals.published} published, ${d.totals.drafts} drafts`, '/admin/movies')}
    ${stat('Members', d.totals.users.toLocaleString('en'), `${d.totals.newUsers} joined in the last 7 days`, '/admin/users')}
    ${stat('Views', d.totals.views.toLocaleString('en'), `${d.totals.views30.toLocaleString('en')} in the last 30 days`)}
    ${stat('Downloads', d.totals.downloads.toLocaleString('en'), `${d.totals.downloads30.toLocaleString('en')} in the last 30 days`)}
    ${stat('Storage used', fmtBytes(d.totals.storage), `${d.totals.videoFiles} video files`)}
  </div>
  <section class="panel">
    <div class="panel__head"><h2>Last 30 days</h2></div>
    <div class="charts">
      <figure class="chart-fig">
        <figcaption><span>Views per day</span><span class="muted small">${d.totals.views30.toLocaleString('en')} in total</span></figcaption>
        <div class="chart" data-chart="views" data-color="#338ced" data-unit="view" role="img" aria-label="Column chart of views per day for the last 30 days, ${d.totals.views30} in total. The data is also in the table below."></div>
      </figure>
      <figure class="chart-fig">
        <figcaption><span>Completed downloads per day</span><span class="muted small">${d.totals.downloads30.toLocaleString('en')} in total</span></figcaption>
        <div class="chart" data-chart="downloads" data-color="#e76624" data-unit="download" role="img" aria-label="Column chart of completed downloads per day for the last 30 days, ${d.totals.downloads30} in total. The data is also in the table below."></div>
      </figure>
    </div>
    <details class="chart-table">
      <summary>Show the numbers as a table</summary>
      <table class="table"><thead><tr><th>Day</th><th class="num">Views</th><th class="num">Downloads</th></tr></thead>
        <tbody>${d.chart.slice().reverse().map((r) => html`<tr><td>${fmtDate(`${r.day} 00:00:00`)}</td><td class="num">${r.views}</td><td class="num">${r.downloads}</td></tr>`)}</tbody></table>
    </details>
  </section>
  ${d.jobs.length ? html`<section class="panel"><div class="panel__head"><h2>Video processing</h2></div>${jobsTable(d.jobs, true)}</section>` : ''}
  <div class="cols">
    <section class="panel">
      <div class="panel__head"><h2>Most watched</h2><a class="small" href="/admin/movies?sort=views">All titles</a></div>
      ${d.top.length ? html`<table class="table"><thead><tr><th>Title</th><th class="num">Views</th><th class="num">Downloads</th><th class="num">Rating</th></tr></thead><tbody>
        ${d.top.map((m) => html`<tr><td><a class="cell-title" href="/admin/movies/${m.id}">${thumb(m)}<span>${m.title}</span></a></td><td class="num">${m.view_count.toLocaleString('en')}</td><td class="num">${m.download_count.toLocaleString('en')}</td><td class="num">${m.rating_count ? Number(m.rating_avg).toFixed(1) : '–'}</td></tr>`)}
      </tbody></table>` : html`<p class="muted">Views appear once members start watching.</p>`}
    </section>
    <section class="panel">
      <div class="panel__head"><h2>New members</h2>${can(req.admin, 'users') ? html`<a class="small" href="/admin/users">All members</a>` : ''}</div>
      ${d.recentUsers.length ? html`<ul class="people">${d.recentUsers.map((u) => html`<li>${L.avatar(u, 'sm')}<span><strong>${u.display_name}</strong><span class="muted small">${u.email}</span></span><span class="muted small">${timeAgo(u.created_at)}</span></li>`)}</ul>` : html`<p class="muted">No members yet.</p>`}
    </section>
  </div>
  ${d.audit.length ? html`<section class="panel">
    <div class="panel__head"><h2>Recent admin activity</h2></div>
    <ul class="activity">${d.audit.map((a) => html`<li><span><strong>${a.admin_name || 'System'}</strong> ${a.action}${a.details ? html` <span class="muted">${a.details}</span>` : ''}</span><span class="muted small">${timeAgo(a.created_at)}</span></li>`)}</ul>
  </section>` : ''}`,
  });
}

function jobsTable(jobs, withTitle = false) {
  const label = (j) => (j.mode === 'derive' ? `Create ${j.target_height}p version` : j.mode === 'convert' ? 'Convert for all browsers' : 'Optimise for fast start');
  return html`<table class="table" data-jobs><tbody>${jobs.map((j) => html`<tr data-job="${j.id}" data-job-status="${j.status}">
    <td>${withTitle ? html`<a href="/admin/movies/${j.movie_id}">${j.title}</a><br>` : ''}<span class="small">${label(j)}</span></td>
    <td class="job-progress">${j.status === 'running' ? html`<span class="meter meter--live"><span style="width:${Math.round(j.progress * 100)}%"></span></span><span class="small muted">${Math.round(j.progress * 100)}%</span>` : pill(j.status, { queued: 'Waiting', done: 'Done', failed: 'Failed', cancelled: 'Cancelled', running: 'Running' }[j.status])}
      ${j.error && j.status === 'failed' ? html`<span class="small muted">${j.error}</span>` : ''}</td>
    <td class="num">${['queued', 'running'].includes(j.status) ? html`<button class="link-btn small" type="button" data-cancel-job="${j.id}">Cancel</button>` : ''}</td>
  </tr>`)}</tbody></table>`;
}

function moviesList(req, { items, total, q, status, type, sort, page, perPage }) {
  return shell(req, {
    title: 'Titles', active: 'movies',
    actions: html`<a class="btn btn--red btn--sm" href="/admin/movies/new">${icon('plus')}<span>Add title</span></a>`,
    body: html`<form class="toolbar" method="get" action="/admin/movies">
    <input type="search" name="q" value="${q}" placeholder="Search titles" aria-label="Search titles">
    <select name="status" data-autosubmit aria-label="Status"><option value="">All statuses</option><option value="published" ${status === 'published' ? 'selected' : ''}>Published</option><option value="draft" ${status === 'draft' ? 'selected' : ''}>Drafts</option></select>
    <select name="type" data-autosubmit aria-label="Type"><option value="">Movies and series</option><option value="movie" ${type === 'movie' ? 'selected' : ''}>Movies</option><option value="series" ${type === 'series' ? 'selected' : ''}>Series</option></select>
    <select name="sort" data-autosubmit aria-label="Sort"><option value="">Recently updated</option><option value="views" ${sort === 'views' ? 'selected' : ''}>Most viewed</option><option value="title" ${sort === 'title' ? 'selected' : ''}>A to Z</option></select>
    <button class="btn btn--ghost btn--sm">Search</button>
  </form>
  ${items.length ? html`<div class="table-wrap"><table class="table table--rows">
    <thead><tr><th>Title</th><th>Status</th><th>Downloads</th><th class="num">Views</th><th class="num">Files</th><th>Updated</th><th class="num"><span class="visually-hidden">Actions</span></th></tr></thead>
    <tbody>${items.map((m) => html`<tr>
      <td><a class="cell-title" href="/admin/movies/${m.id}">${thumb(m)}<span><strong>${m.title}</strong><span class="muted small">${m.type === 'series' ? `Series, ${m.episode_count} episodes` : 'Movie'}${m.release_year ? `, ${m.release_year}` : ''}</span></span></a></td>
      <td>${pill(m.status, m.status === 'published' ? 'Published' : 'Draft')}${m.is_demo ? html` ${pill('demo', 'Demo')}` : ''}</td>
      <td>${toggle(html`data-toggle-downloads="${m.id}"`, m.download_enabled, `Allow downloads for ${m.title}`)}</td>
      <td class="num">${m.view_count.toLocaleString('en')}</td>
      <td class="num">${m.file_count}</td>
      <td class="small muted">${timeAgo(m.updated_at)}</td>
      <td class="num actions">
        <button class="btn btn--ghost btn--xs" type="button" data-set-status="${m.id}" data-to="${m.status === 'published' ? 'draft' : 'published'}">${m.status === 'published' ? 'Unpublish' : 'Publish'}</button>
        <a class="icon-btn icon-btn--sm" href="/admin/movies/${m.id}" aria-label="Edit ${m.title}">${icon('edit')}</a>
        <button class="icon-btn icon-btn--sm" type="button" data-delete-movie="${m.id}" data-title="${m.title}" aria-label="Delete ${m.title}">${icon('trash')}</button>
      </td>
    </tr>`)}</tbody></table></div>
    ${L.pagination({ page, perPage, total, base: '/admin/movies', query: { q, status, type, sort } })}`
    : html`<div class="empty">${icon('film', 'empty__icon')}<h2>${q || status || type ? 'No titles match' : 'No titles yet'}</h2><p class="muted">${q || status || type ? 'Try a different search or filter.' : 'Add your first movie or series, upload its video and publish it.'}</p><a class="btn btn--red" href="/admin/movies/new">${icon('plus')}<span>Add title</span></a></div>`}`,
  });
}

function movieForm(req, { movie, genres, categories, selectedGenres, selectedCats, credits }) {
  const m = movie || { type: 'movie', title: '', tagline: '', description: '', release_date: '', duration_minutes: '', content_rating: '', language: '', country: '', trailer_url: '', slug: '' };
  const isNew = !movie;
  const castText = credits ? credits.cast.map((c) => (c.character_name ? `${c.name} as ${c.character_name}` : c.name)).join('\n') : '';
  const dirText = credits ? credits.directors.map((c) => c.name).join(', ') : '';
  return html`<form class="form movie-form" data-api="${isNew ? '/admin/api/movies' : `/admin/api/movies/${m.id}`}" data-method="${isNew ? 'POST' : 'PUT'}" data-success="${isNew ? 'redirect' : 'toast'}" data-toast="Changes saved">
  <div class="movie-form__main">
    <section class="panel">
      <h2>Details</h2>
      ${field('Title', html`<input name="title" required maxlength="200" value="${m.title}">`, '', 'title')}
      <fieldset class="field"><legend class="field__label">Type</legend>
        <div class="seg">
          <label><input type="radio" name="type" value="movie" ${m.type === 'movie' ? 'checked' : ''} ${!isNew && movie.locked_type ? 'disabled' : ''}><span>${icon('film')}Movie</span></label>
          <label><input type="radio" name="type" value="series" ${m.type === 'series' ? 'checked' : ''} ${!isNew && movie.locked_type ? 'disabled' : ''}><span>${icon('tv')}Series</span></label>
        </div>
        ${!isNew && movie.locked_type ? html`<span class="field__hint">The type can’t change once videos or episodes are added.</span>` : ''}
      </fieldset>
      ${field('Tagline', html`<input name="tagline" maxlength="200" value="${m.tagline}">`, 'One short line shown on the homepage banner.', 'tagline')}
      ${field('Description', html`<textarea name="description" rows="5" maxlength="5000" required>${m.description}</textarea>`, '', 'description')}
      <div class="grid-3">
        ${field('Release date', html`<input type="date" name="release_date" value="${m.release_date || ''}">`, '', 'release_date')}
        ${field('Runtime (minutes)', html`<input type="number" name="duration_minutes" min="1" max="1000" value="${m.duration_minutes || ''}" data-duration-input>`, 'Filled in from the video if left empty.', 'duration_minutes')}
        ${field('Content rating', html`<select name="content_rating">${RATINGS.map((r) => html`<option value="${r}" ${m.content_rating === r ? 'selected' : ''}>${r || 'Not rated'}</option>`)}</select>`)}
      </div>
      <div class="grid-2">
        ${field('Language', html`<input name="language" maxlength="60" value="${m.language}" placeholder="English">`)}
        ${field('Country', html`<input name="country" maxlength="60" value="${m.country}" placeholder="Nigeria">`)}
      </div>
    </section>
    <section class="panel">
      <h2>Cast and crew</h2>
      ${field('Directors', html`<input name="directors" maxlength="1000" value="${dirText}" placeholder="Separate names with commas">`)}
      ${field('Cast', html`<textarea name="cast" rows="5" maxlength="6000" placeholder="One per line, for example:\nAda Okafor as Nneka\nTunde Bello as Inspector Ade">${castText}</textarea>`, 'One person per line. Add “as Character” to show the role.')}
    </section>
    <section class="panel">
      <h2>Trailer link</h2>
      ${field('YouTube or Vimeo URL', html`<input type="url" name="trailer_url" maxlength="300" value="${m.trailer_url}" placeholder="https://www.youtube.com/watch?v=…">`, isNew ? 'You can also upload a trailer file after creating the title.' : 'Or upload a trailer file below. An uploaded file is used first.', 'trailer_url')}
    </section>
  </div>
  <aside class="movie-form__side">
    <section class="panel">
      <h2>Genres</h2>
      <div class="checks">${genres.map((g) => html`<label class="check"><input type="checkbox" name="genres" value="${g.id}" ${selectedGenres.has(g.id) ? 'checked' : ''}><span>${g.name}</span></label>`)}</div>
      <a class="small" href="/admin/categories#genres">Manage genres</a>
    </section>
    <section class="panel">
      <h2>Homepage sections</h2>
      <p class="field__hint">Pin this title to a section. Pinned titles show first; automatic sections fill the rest.</p>
      <div class="checks">${categories.map((c) => html`<label class="check"><input type="checkbox" name="categories" value="${c.id}" ${selectedCats.has(c.id) ? 'checked' : ''}><span>${c.name}</span></label>`)}</div>
      <a class="small" href="/admin/categories">Manage sections</a>
    </section>
    ${!isNew ? field('Web address', html`<span class="prefix-input"><span>/title/</span><input name="slug" maxlength="80" value="${m.slug}" pattern="[a-z0-9-]+"></span>`, 'Lowercase letters, numbers and hyphens.', 'slug') : ''}
    <div class="sticky-save">
      <p class="form-error" data-form-error hidden></p>
      <button class="btn btn--red btn--block">${isNew ? 'Create draft' : 'Save changes'}</button>
      ${isNew ? html`<p class="field__hint">Next you’ll add artwork and video, then publish.</p>` : ''}
    </div>
  </aside>
</form>`;
}

function uploader({ kind, movieId, episodeId = '', purpose = 'main', target = '', ffmpeg = false, maxVideo = '' }) {
  if (kind === 'image') {
    return html`<div class="uploader uploader--compact" data-uploader data-kind="image" data-movie="${movieId}" data-target="${target}">
      <label class="btn btn--ghost btn--sm file-btn">${icon('upload')}<span>Upload ${target}</span><input type="file" accept="image/jpeg,image/png,image/webp" data-file hidden></label>
      <ul class="upload-list" data-upload-list></ul></div>`;
  }
  if (kind === 'subtitle') {
    return html`<div class="uploader" data-uploader data-kind="subtitle" data-movie="${movieId}" data-episode="${episodeId}">
      <div class="grid-3 grid-3--tight">
        <label class="field"><span class="field__label">Label</span><input data-sub-label maxlength="40" placeholder="English"></label>
        <label class="field"><span class="field__label">Language code</span><input data-sub-lang maxlength="12" placeholder="en"></label>
        <label class="field"><span class="field__label">File (.vtt or .srt)</span><input type="file" accept=".vtt,.srt,text/vtt" data-file></label>
      </div>
      <ul class="upload-list" data-upload-list></ul></div>`;
  }
  const accept = 'video/mp4,video/webm,video/quicktime,video/x-matroska,.mp4,.m4v,.webm,.mov,.mkv';
  return html`<div class="uploader" data-uploader data-kind="video" data-movie="${movieId}" data-episode="${episodeId}" data-purpose="${purpose}">
    <label class="dropzone" data-drop>
      ${icon('upload', 'dropzone__icon')}
      <span><strong>${purpose === 'trailer' ? 'Drop a trailer file' : 'Drop a video file'}</strong> or click to choose</span>
      <span class="muted small">MP4 with H.264 plays on every device. ${ffmpeg ? 'MKV, MOV and WebM are converted automatically.' : 'WebM, MOV and MKV are accepted but may not play on every device.'} Up to ${maxVideo}.</span>
      <input type="file" accept="${accept}" data-file hidden ${purpose === 'main' ? 'multiple' : ''}>
    </label>
    ${purpose === 'main' ? html`<label class="field field--inline"><span class="field__label">Quality</span><select data-quality><option value="">Detect from the file</option>${QUALITIES.map((q) => html`<option value="${q}">${qualityLabel(q)}</option>`)}</select></label>` : ''}
    <ul class="upload-list" data-upload-list></ul>
  </div>`;
}

function filesTable(files, { ffmpeg, allowDownloads }) {
  if (!files.length) return html`<p class="muted">No video yet. Upload a file to make this playable.</p>`;
  const isMain = files[0].purpose === 'main';
  return html`${isMain && !allowDownloads ? html`<p class="field__hint files-note">Downloads are off for this title. Turn on “Allow members to download” at the top of the page to offer the files marked downloadable.</p>` : ''}<div class="table-wrap"><table class="table">
    <thead><tr><th>Quality</th><th>Resolution</th><th>Format</th><th class="num">Size</th><th class="num">Length</th><th>Downloadable</th><th class="num"><span class="visually-hidden">Actions</span></th></tr></thead>
    <tbody>${files.map((f) => html`<tr>
      <td><select class="select-sm" data-file-quality="${f.id}" aria-label="Quality">${QUALITIES.map((q) => html`<option value="${q}" ${f.quality === q ? 'selected' : ''}>${q}</option>`)}</select>
        ${f.source === 'generated' ? html`<span class="pill pill--muted">Auto</span>` : ''}</td>
      <td class="small">${f.width && f.height ? `${f.width}×${f.height}` : '–'}</td>
      <td class="small">${[f.mime.replace('video/', '').toUpperCase(), f.video_codec].filter(Boolean).join(', ')}${f.web_ok ? '' : html` <span class="pill pill--warn" title="May not play in every browser">Check</span>`}</td>
      <td class="num small">${fmtBytes(f.size_bytes)}</td>
      <td class="num small">${f.duration_seconds ? fmtClock(f.duration_seconds) : '–'}</td>
      <td>${f.purpose === 'main' ? toggle(html`data-file-downloadable="${f.id}"`, f.downloadable, 'Downloadable') : html`<span class="muted small">Trailer</span>`}</td>
      <td class="num actions">
        <button class="icon-btn icon-btn--sm" type="button" data-preview-file="${f.id}" aria-label="Preview">${icon('play')}</button>
        ${ffmpeg && f.purpose === 'main' && f.can_derive ? html`<button class="btn btn--ghost btn--xs" type="button" data-derive="${f.id}" title="Create lower quality versions for slower connections">Make smaller versions</button>` : ''}
        <button class="icon-btn icon-btn--sm" type="button" data-delete-file="${f.id}" aria-label="Delete file">${icon('trash')}</button>
      </td>
    </tr>`)}</tbody></table></div>`;
}

function subsTable(subs) {
  if (!subs.length) return html`<p class="muted small">No subtitles yet.</p>`;
  return html`<table class="table"><tbody>${subs.map((s) => html`<tr>
    <td><strong>${s.label}</strong> <span class="muted small">${s.language}</span></td>
    <td>${s.is_default ? pill('published', 'Default') : html`<button class="link-btn small" type="button" data-sub-default="${s.id}">Make default</button>`}</td>
    <td class="num"><button class="icon-btn icon-btn--sm" type="button" data-delete-sub="${s.id}" aria-label="Delete subtitles">${icon('trash')}</button></td>
  </tr>`)}</tbody></table>`;
}

function mediaSections({ movie, episode = null, files, trailers = [], subs, jobs, ffmpeg, maxVideo }) {
  const eid = episode ? episode.id : '';
  return html`<section class="panel" id="video">
    <div class="panel__head"><h2>${episode ? 'Episode video' : 'Video files'}</h2><span class="muted small">Upload one file per quality. Viewers can switch between them.</span></div>
    ${filesTable(files, { ffmpeg, allowDownloads: movie.download_enabled })}
    ${jobs.length ? html`<h3 class="h-sub">Processing</h3>${jobsTable(jobs)}` : ''}
    ${uploader({ kind: 'video', movieId: movie.id, episodeId: eid, purpose: 'main', ffmpeg, maxVideo })}
  </section>
  ${!episode ? html`<section class="panel" id="trailer">
    <div class="panel__head"><h2>Trailer file</h2><span class="muted small">Optional. Plays from the Trailer button on the title page.</span></div>
    ${trailers.length ? filesTable(trailers, { ffmpeg: false, allowDownloads: false }) : ''}
    ${uploader({ kind: 'video', movieId: movie.id, purpose: 'trailer', ffmpeg, maxVideo })}
  </section>` : ''}
  <section class="panel" id="subtitles">
    <div class="panel__head"><h2>Subtitles</h2><span class="muted small">WebVTT or SubRip (.srt). SRT files are converted automatically.</span></div>
    ${subsTable(subs)}
    ${uploader({ kind: 'subtitle', movieId: movie.id, episodeId: eid })}
  </section>`;
}

function movieEdit(req, d) {
  const { movie: m } = d;
  const ready = m.type === 'series' ? d.episodes.some((e) => e.file_count > 0) : d.files.length > 0;
  return shell(req, {
    title: m.title, active: 'movies',
    data: { movieId: m.id, preview: `/admin/preview/${m.id}` },
    actions: html`${m.status === 'published' ? html`<a class="btn btn--ghost btn--sm" href="/title/${m.slug}" target="_blank" rel="noopener">${icon('external')}<span>View on site</span></a>` : ''}
      <button class="btn btn--ghost btn--sm" type="button" data-delete-movie="${m.id}" data-title="${m.title}" data-after="/admin/movies">${icon('trash')}<span>Delete</span></button>`,
    body: html`${req.query.created ? html`<p class="notice">Draft created. Add artwork and a video file, then publish it.</p>` : ''}
  <section class="panel publish-bar">
    <div class="publish-bar__state">
      ${pill(m.status, m.status === 'published' ? 'Published' : 'Draft')}
      <span class="muted small">${m.status === 'published' ? `Live since ${fmtDate(m.published_at)}` : ready ? 'Ready to publish.' : m.type === 'series' ? 'Add an episode with a video to publish.' : 'Upload a video to publish.'}</span>
    </div>
    <label class="switch-row">${toggle(html`data-toggle-downloads="${m.id}"`, m.download_enabled, 'Allow downloads')}<span>Allow members to download</span></label>
    <button class="btn ${m.status === 'published' ? 'btn--ghost' : 'btn--red'}" type="button" data-set-status="${m.id}" data-to="${m.status === 'published' ? 'draft' : 'published'}" ${m.status !== 'published' && !ready ? 'disabled' : ''}>${m.status === 'published' ? 'Unpublish' : 'Publish'}</button>
  </section>
  <div class="movie-edit">
    ${movieForm(req, d)}
  </div>
  <section class="panel" id="artwork">
    <div class="panel__head"><h2>Artwork</h2><span class="muted small">JPG, PNG or WebP up to 12 MB.</span></div>
    <div class="artwork">
      <div class="artwork__item artwork__item--poster">
        <div class="artwork__frame" data-art-preview="poster">${m.poster_key ? html`<img src="${L.img(m.poster_key)}" alt="Poster">` : html`<span class="muted small">Poster, 2:3 (e.g. 1000×1500)</span>`}</div>
        ${uploader({ kind: 'image', movieId: m.id, target: 'poster' })}
      </div>
      <div class="artwork__item artwork__item--backdrop">
        <div class="artwork__frame" data-art-preview="backdrop">${m.backdrop_key ? html`<img src="${L.img(m.backdrop_key)}" alt="Backdrop">` : html`<span class="muted small">Backdrop, 16:9 (e.g. 1920×1080)</span>`}</div>
        ${uploader({ kind: 'image', movieId: m.id, target: 'backdrop' })}
      </div>
    </div>
  </section>
  ${m.type === 'series' ? html`<section class="panel" id="episodes">
    <div class="panel__head"><h2>Episodes</h2></div>
    ${d.episodes.length ? html`<table class="table"><thead><tr><th>Episode</th><th>Title</th><th class="num">Runtime</th><th>Video</th><th class="num"><span class="visually-hidden">Actions</span></th></tr></thead><tbody>
      ${d.episodes.map((e) => html`<tr><td>S${e.season_number}:E${e.episode_number}</td><td><a href="/admin/movies/${m.id}/episodes/${e.id}">${e.title}</a></td><td class="num small">${fmtRuntime(e.duration_minutes) || '–'}</td>
        <td>${e.file_count ? pill('published', `${e.file_count} ${e.file_count === 1 ? 'file' : 'files'}`) : pill('draft', 'No video')}</td>
        <td class="num actions"><a class="btn btn--ghost btn--xs" href="/admin/movies/${m.id}/episodes/${e.id}">Manage</a><button class="icon-btn icon-btn--sm" type="button" data-delete-episode="${e.id}" aria-label="Delete episode">${icon('trash')}</button></td></tr>`)}
    </tbody></table>` : html`<p class="muted">No episodes yet.</p>`}
    <h3 class="h-sub">Add an episode</h3>
    ${episodeForm(m, null, d.nextEpisode)}
  </section>` : mediaSections({ movie: m, files: d.files, trailers: d.trailers, subs: d.subs, jobs: d.jobs, ffmpeg: d.ffmpeg, maxVideo: d.maxVideo })}
  ${m.type === 'series' ? html`<section class="panel" id="trailer">
    <div class="panel__head"><h2>Trailer file</h2><span class="muted small">Optional. Plays from the Trailer button on the title page.</span></div>
    ${d.trailers.length ? filesTable(d.trailers, { ffmpeg: false, allowDownloads: false }) : ''}
    ${uploader({ kind: 'video', movieId: m.id, purpose: 'trailer', ffmpeg: d.ffmpeg, maxVideo: d.maxVideo })}
  </section>` : ''}`,
  });
}

function episodeForm(m, e, next = { season: 1, episode: 1 }) {
  const isNew = !e;
  return html`<form class="form" data-api="${isNew ? `/admin/api/movies/${m.id}/episodes` : `/admin/api/episodes/${e.id}`}" data-method="${isNew ? 'POST' : 'PUT'}" data-success="${isNew ? 'redirect' : 'toast'}" data-toast="Episode saved">
    <div class="grid-3">
      ${field('Season', html`<input type="number" name="season" min="1" max="100" required value="${isNew ? next.season : e.season_number}">`, '', 'season')}
      ${field('Episode number', html`<input type="number" name="episode" min="1" max="999" required value="${isNew ? next.episode : e.episode_number}">`, '', 'episode')}
      ${field('Runtime (minutes)', html`<input type="number" name="duration_minutes" min="1" max="600" value="${isNew ? '' : e.duration_minutes || ''}">`)}
    </div>
    ${field('Episode title', html`<input name="title" required maxlength="200" value="${isNew ? '' : e.title}">`, '', 'title')}
    ${field('Description', html`<textarea name="description" rows="3" maxlength="2000">${isNew ? '' : e.description}</textarea>`)}
    <p class="form-error" data-form-error hidden></p>
    <button class="btn ${isNew ? 'btn--ghost' : 'btn--red'}">${isNew ? 'Add episode' : 'Save episode'}</button>
  </form>`;
}

function episodeEdit(req, d) {
  const { movie: m, episode: e } = d;
  return shell(req, {
    title: `${m.title}: S${e.season_number}:E${e.episode_number}`, active: 'movies',
    data: { movieId: m.id, preview: `/admin/preview/${m.id}?ep=${e.id}` },
    actions: html`<a class="btn btn--ghost btn--sm" href="/admin/movies/${m.id}#episodes">${icon('arrowLeft')}<span>All episodes</span></a>`,
    body: html`<section class="panel"><h2>Episode details</h2>${episodeForm(m, e)}</section>
    ${mediaSections({ movie: m, episode: e, files: d.files, subs: d.subs, jobs: d.jobs, ffmpeg: d.ffmpeg, maxVideo: d.maxVideo })}`,
  });
}

function categoriesPage(req, { categories, genres }) {
  return shell(req, {
    title: 'Categories and genres', active: 'categories',
    body: html`<section class="panel">
    <div class="panel__head"><h2>Homepage sections</h2><span class="muted small">Rows appear on the homepage in this order. Pinned titles show first, then the automatic rule fills the row.</span></div>
    <div class="table-wrap"><table class="table">
      <thead><tr><th>Section</th><th>Fills automatically with</th><th class="num">Pinned</th><th>On homepage</th><th class="num">Order</th><th class="num"><span class="visually-hidden">Actions</span></th></tr></thead>
      <tbody>${categories.map((c) => html`<tr>
        <td><a href="/admin/categories/${c.id}"><strong>${c.name}</strong></a>${c.slug === 'featured' ? html`<span class="field__hint">Also used for the homepage banner.</span>` : ''}</td>
        <td class="small">${RULES[c.rule]}</td>
        <td class="num">${c.pinned}</td>
        <td>${toggle(html`data-cat-home="${c.id}"`, c.show_on_home, `Show ${c.name} on homepage`)}</td>
        <td class="num"><input class="input-xs" type="number" value="${c.sort_order}" min="0" max="999" data-cat-order="${c.id}" aria-label="Order for ${c.name}"></td>
        <td class="num actions"><a class="btn btn--ghost btn--xs" href="/admin/categories/${c.id}">Edit</a>${c.is_system ? '' : html`<button class="icon-btn icon-btn--sm" type="button" data-delete-cat="${c.id}" data-name="${c.name}" aria-label="Delete ${c.name}">${icon('trash')}</button>`}</td>
      </tr>`)}</tbody>
    </table></div>
    <h3 class="h-sub">Add a section</h3>
    <form class="form form--row" data-api="/admin/api/categories" data-method="POST" data-success="reload">
      ${field('Name', html`<input name="name" required maxlength="60" placeholder="Staff picks">`, '', 'name')}
      ${field('Fill automatically with', html`<select name="rule">${Object.entries(RULES).map(([k, v]) => html`<option value="${k}">${v}</option>`)}</select>`)}
      <button class="btn btn--red">Add section</button>
    </form>
  </section>
  <section class="panel" id="genres">
    <div class="panel__head"><h2>Genres</h2></div>
    <div class="table-wrap"><table class="table">
      <thead><tr><th>Genre</th><th class="num">Titles</th><th class="num"><span class="visually-hidden">Actions</span></th></tr></thead>
      <tbody>${genres.map((g) => html`<tr>
        <td><form class="inline-edit" data-api="/admin/api/genres/${g.id}" data-method="PUT" data-success="toast" data-toast="Genre renamed"><input name="name" value="${g.name}" maxlength="40" required aria-label="Genre name"><button class="btn btn--ghost btn--xs">Rename</button></form></td>
        <td class="num">${g.count}</td>
        <td class="num"><button class="icon-btn icon-btn--sm" type="button" data-delete-genre="${g.id}" data-name="${g.name}" aria-label="Delete ${g.name}">${icon('trash')}</button></td>
      </tr>`)}</tbody>
    </table></div>
    <h3 class="h-sub">Add a genre</h3>
    <form class="form form--row" data-api="/admin/api/genres" data-method="POST" data-success="reload">
      ${field('Name', html`<input name="name" required maxlength="40" placeholder="Nollywood">`, '', 'name')}
      <button class="btn btn--red">Add genre</button>
    </form>
  </section>`,
  });
}

function categoryEdit(req, { category: c, pinned, candidates }) {
  return shell(req, {
    title: c.name, active: 'categories',
    actions: html`<a class="btn btn--ghost btn--sm" href="/admin/categories">${icon('arrowLeft')}<span>All sections</span></a>`,
    body: html`<div class="cols">
  <section class="panel">
    <h2>Section settings</h2>
    <form class="form" data-api="/admin/api/categories/${c.id}" data-method="PUT" data-success="toast" data-toast="Section saved">
      ${field('Name', html`<input name="name" required maxlength="60" value="${c.name}">`, '', 'name')}
      ${field('Description', html`<input name="description" maxlength="200" value="${c.description}">`)}
      ${field('Fill automatically with', html`<select name="rule">${Object.entries(RULES).map(([k, v]) => html`<option value="${k}" ${c.rule === k ? 'selected' : ''}>${v}</option>`)}</select>`)}
      <label class="check"><input type="checkbox" name="show_on_home" ${c.show_on_home ? 'checked' : ''}><span>Show on the homepage</span></label>
      ${field('Order on homepage', html`<input type="number" name="sort_order" min="0" max="999" value="${c.sort_order}">`, 'Lower numbers appear higher.')}
      <p class="form-error" data-form-error hidden></p>
      <button class="btn btn--red">Save section</button>
    </form>
  </section>
  <section class="panel">
    <div class="panel__head"><h2>Pinned titles</h2><span class="muted small">Shown first, in this order.</span></div>
    ${pinned.length ? html`<ol class="pinned">${pinned.map((m, i) => html`<li>
      <span class="cell-title">${thumb(m)}<span><strong>${m.title}</strong>${m.status !== 'published' ? html` ${pill('draft', 'Draft')}` : ''}</span></span>
      <span class="actions">
        <button class="icon-btn icon-btn--sm" type="button" data-pin-move="${m.id}" data-dir="-1" ${i === 0 ? 'disabled' : ''} aria-label="Move up">${icon('left', 'rot90')}</button>
        <button class="icon-btn icon-btn--sm" type="button" data-pin-move="${m.id}" data-dir="1" ${i === pinned.length - 1 ? 'disabled' : ''} aria-label="Move down">${icon('right', 'rot90')}</button>
        <button class="icon-btn icon-btn--sm" type="button" data-unpin="${m.id}" aria-label="Unpin">${icon('x')}</button>
      </span></li>`)}</ol>` : html`<p class="muted">Nothing pinned. ${c.rule === 'manual' ? 'This section stays hidden until you pin titles.' : 'The automatic rule fills this section.'}</p>`}
    <form class="form form--row" data-api="/admin/api/categories/${c.id}/pins" data-method="POST" data-success="reload">
      <label class="field field--grow"><span class="field__label">Pin a title</span><select name="movieId" required><option value="">Choose a title</option>${candidates.map((m) => html`<option value="${m.id}">${m.title}${m.status !== 'published' ? ' (draft)' : ''}</option>`)}</select></label>
      <button class="btn btn--ghost">Pin</button>
    </form>
  </section>
</div>`,
    data: { categoryId: c.id, pinned: pinned.map((m) => m.id) },
  });
}

function usersPage(req, { items, total, q, status, role, page, perPage }) {
  return shell(req, {
    title: 'Members', active: 'users',
    body: html`<form class="toolbar" method="get" action="/admin/users">
    <input type="search" name="q" value="${q}" placeholder="Search by name or email" aria-label="Search members">
    <select name="status" data-autosubmit aria-label="Status"><option value="">All statuses</option>${['active', 'blocked', 'deactivated'].map((s) => html`<option value="${s}" ${status === s ? 'selected' : ''}>${s[0].toUpperCase() + s.slice(1)}</option>`)}</select>
    <select name="role" data-autosubmit aria-label="Role"><option value="">All roles</option><option value="member" ${role === 'member' ? 'selected' : ''}>Members</option><option value="moderator" ${role === 'moderator' ? 'selected' : ''}>Moderators</option></select>
    <button class="btn btn--ghost btn--sm">Search</button>
  </form>
  <p class="muted small">${total.toLocaleString('en')} ${total === 1 ? 'member' : 'members'}. Moderators can remove any review on the site.</p>
  ${items.length ? html`<div class="table-wrap"><table class="table table--rows">
    <thead><tr><th>Member</th><th>Role</th><th>Status</th><th>Joined</th><th>Last seen</th><th class="num">Views</th><th class="num"><span class="visually-hidden">Actions</span></th></tr></thead>
    <tbody>${items.map((u) => html`<tr>
      <td><a class="cell-title" href="/admin/users/${u.id}">${L.avatar(u, 'sm')}<span><strong>${u.display_name}</strong><span class="muted small">${u.email}</span></span></a></td>
      <td><select class="select-sm" data-user-role="${u.id}" aria-label="Role for ${u.display_name}"><option value="member" ${u.role === 'member' ? 'selected' : ''}>Member</option><option value="moderator" ${u.role === 'moderator' ? 'selected' : ''}>Moderator</option></select></td>
      <td>${pill(u.status, u.status[0].toUpperCase() + u.status.slice(1))}</td>
      <td class="small">${fmtDate(u.created_at)}</td>
      <td class="small muted">${u.last_seen_at ? timeAgo(u.last_seen_at) : 'Never'}</td>
      <td class="num">${u.views}</td>
      <td class="num actions">${userActions(u)}</td>
    </tr>`)}</tbody></table></div>
    ${L.pagination({ page, perPage, total, base: '/admin/users', query: { q, status, role } })}`
    : html`<div class="empty">${icon('users', 'empty__icon')}<h2>${q || status || role ? 'No members match' : 'No members yet'}</h2><p class="muted">${q || status || role ? 'Try a different search.' : 'Members appear here when they create an account.'}</p></div>`}`,
  });
}

function userActions(u) {
  return html`${u.status === 'active' ? html`<button class="btn btn--ghost btn--xs" type="button" data-user-status="${u.id}" data-to="blocked" data-confirm="Block ${u.display_name}? They will be logged out and can’t log in again until unblocked.">Block</button>
      <button class="btn btn--ghost btn--xs" type="button" data-user-status="${u.id}" data-to="deactivated" data-confirm="Deactivate ${u.display_name}’s account? They will be logged out.">Deactivate</button>`
    : html`<button class="btn btn--ghost btn--xs" type="button" data-user-status="${u.id}" data-to="active">${u.status === 'blocked' ? 'Unblock' : 'Reactivate'}</button>`}
    <button class="icon-btn icon-btn--sm" type="button" data-delete-user="${u.id}" data-name="${u.display_name}" aria-label="Delete ${u.display_name}">${icon('trash')}</button>`;
}

function userDetail(req, { u, stats, history, downloads, reviews }) {
  return shell(req, {
    title: u.display_name, active: 'users',
    actions: html`<a class="btn btn--ghost btn--sm" href="/admin/users">${icon('arrowLeft')}<span>All members</span></a>`,
    body: html`<section class="panel member-card">
    ${L.avatar(u, 'lg')}
    <div><h2>${u.display_name}</h2><p class="muted">${u.email}</p><p class="small">${pill(u.status, u.status)} ${pill('muted', u.role)} <span class="muted">Joined ${fmtDate(u.created_at)}, last seen ${u.last_seen_at ? timeAgo(u.last_seen_at) : 'never'}</span></p>
    ${u.bio ? html`<p>${u.bio}</p>` : ''}</div>
    <div class="actions">${userActions(u)}</div>
  </section>
  <div class="stats">
    <div class="stat"><span class="stat__label">Titles watched</span><span class="stat__value">${stats.watched}</span></div>
    <div class="stat"><span class="stat__label">Downloads</span><span class="stat__value">${stats.downloads}</span></div>
    <div class="stat"><span class="stat__label">Reviews</span><span class="stat__value">${stats.reviews}</span></div>
    <div class="stat"><span class="stat__label">On their list</span><span class="stat__value">${stats.list}</span></div>
  </div>
  <div class="cols">
    <section class="panel"><h2>Recently watched</h2>${history.length ? html`<ul class="activity">${history.map((h) => html`<li><span>${h.title}${h.episode_title ? html` <span class="muted">${h.episode_title}</span>` : ''}</span><span class="muted small">${timeAgo(h.updated_at)}</span></li>`)}</ul>` : html`<p class="muted">Nothing watched yet.</p>`}</section>
    <section class="panel"><h2>Downloads</h2>${downloads.length ? html`<ul class="activity">${downloads.map((d) => html`<li><span>${d.title} <span class="muted">${d.quality}</span></span><span class="small">${pill(d.status, d.status.replace('_', ' '))}</span></li>`)}</ul>` : html`<p class="muted">No downloads.</p>`}</section>
  </div>
  <section class="panel"><h2>Reviews</h2>${reviews.length ? html`<ul class="activity">${reviews.map((r) => html`<li><span><strong>${r.title}</strong> ${L.starsDisplay(r.rating)} ${r.body ? html`<span class="muted">${r.body}</span>` : ''}</span><span class="muted small">${timeAgo(r.updated_at)}</span></li>`)}</ul>` : html`<p class="muted">No reviews.</p>`}</section>`,
  });
}

function reviewsPage(req, { items, status, total, page, perPage }) {
  return shell(req, {
    title: 'Reviews', active: 'reviews',
    body: html`<nav class="tabs" aria-label="Review filters"><a href="/admin/reviews" ${!status ? html`aria-current="page"` : ''}>All</a><a href="/admin/reviews?status=hidden" ${status === 'hidden' ? html`aria-current="page"` : ''}>Hidden</a></nav>
  ${items.length ? html`<div class="table-wrap"><table class="table table--rows">
    <thead><tr><th>Title</th><th>Member</th><th>Rating</th><th>Review</th><th>Posted</th><th class="num"><span class="visually-hidden">Actions</span></th></tr></thead>
    <tbody>${items.map((r) => html`<tr>
      <td><a href="/admin/movies/${r.movie_id}">${r.title}</a></td>
      <td class="small">${r.display_name}<br><span class="muted">${r.email}</span></td>
      <td>${L.starsDisplay(r.rating)}</td>
      <td class="small review-cell">${r.body || html`<span class="muted">No text</span>`}</td>
      <td class="small muted">${timeAgo(r.updated_at)}</td>
      <td class="num actions">
        <button class="btn btn--ghost btn--xs" type="button" data-review-status="${r.id}" data-to="${r.status === 'visible' ? 'hidden' : 'visible'}">${r.status === 'visible' ? 'Hide' : 'Show'}</button>
        <button class="icon-btn icon-btn--sm" type="button" data-delete-review-admin="${r.id}" aria-label="Delete review">${icon('trash')}</button>
      </td></tr>`)}</tbody></table></div>
    ${L.pagination({ page, perPage, total, base: '/admin/reviews', query: { status } })}`
    : html`<div class="empty">${icon('star', 'empty__icon')}<h2>No reviews ${status === 'hidden' ? 'hidden' : 'yet'}</h2><p class="muted">Member reviews show up here for moderation.</p></div>`}`,
  });
}

function messagesPage(req, { items }) {
  return shell(req, {
    title: 'Messages', active: 'messages',
    body: items.length ? html`<ul class="messages">${items.map((m) => html`<li class="message${m.status === 'new' ? ' is-new' : ''}">
      <details data-message="${m.id}" ${m.status === 'new' ? html`data-unread` : ''}>
        <summary><span class="message__from"><strong>${m.name}</strong> <span class="muted small">${m.email}</span></span><span class="message__subject">${m.subject}</span><span class="muted small">${timeAgo(m.created_at)}</span></summary>
        <div class="message__body"><p>${m.message}</p>
          <p class="actions"><a class="btn btn--red btn--sm" href="mailto:${m.email}?subject=${encodeURIComponent(`Re: ${m.subject}`)}">${icon('mail')}<span>Reply by email</span></a>
          <button class="btn btn--ghost btn--sm" type="button" data-delete-message="${m.id}">${icon('trash')}<span>Delete</span></button></p></div>
      </details></li>`)}</ul>`
      : html`<div class="empty">${icon('mail', 'empty__icon')}<h2>No messages</h2><p class="muted">Messages sent from the contact page arrive here.</p></div>`,
  });
}

function adminsPage(req, { admins, roles }) {
  return shell(req, {
    title: 'Admin accounts', active: 'admins',
    body: html`<section class="panel">
    <div class="table-wrap"><table class="table">
      <thead><tr><th>Admin</th><th>Role</th><th>Status</th><th>Last log in</th><th class="num"><span class="visually-hidden">Actions</span></th></tr></thead>
      <tbody>${admins.map((a) => html`<tr>
        <td><strong>${a.name}</strong><br><span class="muted small">${a.email}</span>${a.id === req.admin.id ? html` ${pill('muted', 'You')}` : ''}</td>
        <td>${a.id === req.admin.id ? roles.find((r) => r.name === a.role).label : html`<select class="select-sm" data-admin-role="${a.id}" aria-label="Role">${roles.map((r) => html`<option value="${r.name}" ${a.role === r.name ? 'selected' : ''}>${r.label}</option>`)}</select>`}</td>
        <td>${pill(a.status === 'active' ? 'active' : 'blocked', a.status === 'active' ? 'Active' : 'Disabled')}</td>
        <td class="small muted">${a.last_login_at ? timeAgo(a.last_login_at) : 'Never'}</td>
        <td class="num actions">${a.id === req.admin.id ? '' : html`<button class="btn btn--ghost btn--xs" type="button" data-admin-status="${a.id}" data-to="${a.status === 'active' ? 'disabled' : 'active'}">${a.status === 'active' ? 'Disable' : 'Enable'}</button>
          <button class="icon-btn icon-btn--sm" type="button" data-delete-admin="${a.id}" data-name="${a.name}" aria-label="Delete ${a.name}">${icon('trash')}</button>`}</td>
      </tr>`)}</tbody>
    </table></div>
  </section>
  <div class="cols">
    <section class="panel">
      <h2>Add an admin</h2>
      <form class="form" data-api="/admin/api/admins" data-method="POST" data-success="reload">
        ${field('Name', html`<input name="name" required maxlength="80">`, '', 'name')}
        ${field('Email', html`<input type="email" name="email" required maxlength="200">`, '', 'email')}
        ${field('Role', html`<select name="role">${roles.map((r) => html`<option value="${r.name}" ${r.name === 'editor' ? 'selected' : ''}>${r.label}</option>`)}</select>`)}
        ${field('Temporary password', html`<input type="text" name="password" required minlength="10" maxlength="200" autocomplete="off" data-gen-password>`, 'They must change it the first time they log in. Share it privately.', 'password')}
        <p class="form-error" data-form-error hidden></p>
        <button class="btn btn--red">Add admin</button>
      </form>
    </section>
    <section class="panel">
      <h2>What each role can do</h2>
      <dl class="roles">${roles.map((r) => html`<div><dt>${r.label}</dt><dd class="muted">${r.description}</dd></div>`)}</dl>
    </section>
  </div>`,
  });
}

function settingsPage(req, { s, ffmpeg, smtp, demoCount, publicUrl }) {
  const chk = (name, label, hint = '') => html`<label class="check"><input type="checkbox" name="${name}" ${s[name] === '1' ? 'checked' : ''}><span>${label}${hint ? html`<span class="field__hint">${hint}</span>` : ''}</span></label>`;
  return shell(req, {
    title: 'Settings', active: 'settings',
    body: html`<form class="form settings" data-api="/admin/api/settings" data-method="PUT" data-success="toast" data-toast="Settings saved">
  <section class="panel">
    <h2>Site</h2>
    <div class="grid-2">
      ${field('Site name', html`<input name="site_name" required maxlength="40" value="${s.site_name}">`, '', 'site_name')}
      ${field('Contact email', html`<input type="email" name="contact_email" maxlength="200" value="${s.contact_email}" placeholder="hello@example.com">`, 'Shown on the contact page. Contact form messages are also emailed here.', 'contact_email')}
    </div>
    ${field('Tagline', html`<input name="site_tagline" maxlength="140" value="${s.site_tagline}">`, 'Used in the footer and search engine descriptions.')}
  </section>
  <section class="panel">
    <h2>Access</h2>
    ${chk('require_login_to_watch', 'Members must log in to watch', 'When off, anyone can stream published titles. Downloads always need an account.')}
    ${chk('allow_registration', 'Allow new members to sign up')}
  </section>
  <section class="panel">
    <h2>Video processing</h2>
    <p class="small">${ffmpeg ? html`${pill('published', 'ffmpeg found')} Uploads are checked, and files that won’t play everywhere are converted to MP4.` : html`${pill('warn', 'ffmpeg not installed')} Install ffmpeg on the server to convert uploads and create smaller quality versions automatically.`}</p>
    ${chk('auto_generate_qualities', 'Create 1080p, 720p and 480p versions after each upload', 'Viewers on slow connections get a smaller file. Needs ffmpeg, and uses CPU while running.')}
  </section>
  <section class="panel">
    <h2>Pages</h2>
    <p class="field__hint">Plain text. Leave a blank line between paragraphs, start a line with “## ” for a heading and “- ” for a list item. {site} and {email} are replaced with your site name and contact email.</p>
    ${field('About page', html`<textarea name="page_about" rows="8" maxlength="20000">${s.page_about}</textarea>`)}
    ${field('Privacy policy', html`<textarea name="page_privacy" rows="10" maxlength="40000">${s.page_privacy}</textarea>`)}
    ${field('Terms and conditions', html`<textarea name="page_terms" rows="10" maxlength="40000">${s.page_terms}</textarea>`)}
  </section>
  <div class="sticky-save sticky-save--bar"><p class="form-error" data-form-error hidden></p><button class="btn btn--red">Save settings</button></div>
</form>
<section class="panel">
  <h2>Email</h2>
  <p class="small">${smtp ? html`${pill('published', 'SMTP configured')} Password resets and new release alerts are sent by email.` : html`${pill('warn', 'Not configured')} Emails are written to the server log instead of being sent. Set SMTP_HOST, SMTP_USER, SMTP_PASS and SMTP_FROM to send real email.`}</p>
  <form class="form form--row" data-api="/admin/api/settings/test-email" data-method="POST" data-success="toast" data-toast="Test email queued">
    ${field('Send a test email to', html`<input type="email" name="to" required value="${req.admin.email}">`)}
    <button class="btn btn--ghost">Send test</button>
  </form>
  <p class="field__hint">Links in emails point to ${publicUrl}. Set PUBLIC_URL to your real domain before launch.</p>
</section>
${demoCount ? html`<section class="panel panel--danger">
  <h2>Demo content</h2>
  <p class="muted">${demoCount} demo titles and their sample members are installed. Remove them before you launch.</p>
  <button class="btn btn--danger" type="button" data-purge-demo>${icon('trash')}<span>Remove demo content</span></button>
</section>` : ''}`,
  });
}

function accountPage(req) {
  return shell(req, {
    title: 'Your admin password', active: '',
    body: html`<section class="panel narrow-panel">
    ${req.admin.must_change_password ? html`<p class="notice">Set a new password to continue. Your account was created with a temporary one.</p>` : ''}
    <p class="muted">Logged in as <strong>${req.admin.email}</strong>, ${req.admin.role_label}.</p>
    <form class="form" data-api="/admin/api/account/password" data-method="PUT" data-success="redirect" data-redirect="/admin">
      ${field('Current password', html`<input type="password" name="current" required autocomplete="current-password">`, '', 'current')}
      ${field('New password', html`<input type="password" name="next" required minlength="10" autocomplete="new-password">`, 'At least 10 characters.', 'next')}
      <p class="form-error" data-form-error hidden></p>
      <button class="btn btn--red">Change password</button>
    </form>
  </section>`,
  });
}

function notFound(req) {
  return shell(req, { title: 'Not found', body: html`<div class="empty">${icon('alert', 'empty__icon')}<h2>That page doesn’t exist</h2><p><a class="btn btn--ghost" href="/admin">Back to the dashboard</a></p></div>` });
}
function errorPage(req, status, message) {
  return shell(req, { title: status === 403 ? 'Not allowed' : 'Error', body: html`<div class="empty">${icon('alert', 'empty__icon')}<h2>${status === 403 ? 'Your role can’t open this page' : 'Something went wrong'}</h2><p class="muted">${message || 'Try again in a moment.'}</p><p><a class="btn btn--ghost" href="/admin">Back to the dashboard</a></p></div>` });
}

module.exports = {
  login, setup, dashboard, moviesList, movieForm, movieEdit, episodeEdit, categoriesPage, categoryEdit, usersPage, userDetail,
  reviewsPage, messagesPage, adminsPage, settingsPage, accountPage, notFound, errorPage, shell,
};
