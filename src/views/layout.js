'use strict';
// Public site shell (head, navigation, footer) and shared components.
const { html, json } = require('../lib/html');
const { asset } = require('../lib/http');
const { getSettings } = require('../services/settings');
const { fmtRuntime } = require('../lib/util');
const { icon } = require('./icons');

const img = (key) => (key ? `/media/img/${key}` : '');

function page(req, { title, description, body, bodyClass = '', data = null, scripts = [], bare = false, noindex = false, active = '', ogImage = '' }) {
  const s = getSettings();
  const user = req.user;
  const fullTitle = title ? `${title} | ${s.site_name}` : `${s.site_name} | ${s.site_tagline}`;
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${fullTitle}</title>
<meta name="description" content="${description || s.site_tagline}">
<meta name="theme-color" content="#070605">
<meta name="color-scheme" content="dark">
<meta name="csrf-token" content="${req.csrfToken}">
${noindex ? html`<meta name="robots" content="noindex">` : ''}
<meta property="og:title" content="${title || s.site_name}">
<meta property="og:site_name" content="${s.site_name}">
<meta property="og:description" content="${description || s.site_tagline}">
${ogImage ? html`<meta property="og:image" content="${ogImage}">` : ''}
<link rel="icon" href="${asset('img/favicon.svg')}" type="image/svg+xml">
<link rel="preload" href="${asset('fonts/cormorant-garamond-latin-600-normal.woff')}" as="font" type="font/woff" crossorigin>
<link rel="preload" href="${asset('fonts/jost-latin-400-normal.woff')}" as="font" type="font/woff" crossorigin>
<link rel="stylesheet" href="${asset('css/app.css')}">
</head>
<body class="${bodyClass}">
<a class="skip" href="#main">Skip to content</a>
${bare ? '' : nav(req, s, active)}
<main id="main" tabindex="-1">${body}</main>
${bare ? '' : footer(s, user)}
<div class="toasts" role="status" aria-live="polite" data-toasts></div>
${data ? html`<script type="application/json" id="page-data">${json(data)}</script>` : ''}
<script src="${asset('js/app.js')}" defer></script>
${scripts.map((sc) => html`<script src="${asset(`js/${sc}.js`)}" defer></script>`)}
</body>
</html>`;
}

function nav(req, s, active) {
  const user = req.user;
  const links = [
    ['home', '/', 'Home'], ['movies', '/movies', 'Movies'], ['series', '/series', 'Series'],
    ['genres', '/genres', 'Genres'], ['list', '/my-list', 'My List'],
  ];
  const link = ([key, href, label]) => html`<a href="${href}" ${active === key ? html`aria-current="page"` : ''}>${label}</a>`;
  return html`<header class="nav" data-nav>
  <div class="nav__inner">
    <button class="nav__burger" type="button" data-nav-toggle aria-label="Open menu" aria-expanded="false" aria-controls="nav-drawer">${icon('menu')}</button>
    <a class="brand" href="/" aria-label="${s.site_name} home">${icon('logo', 'brand__mark')}<span class="brand__name">${s.site_name}</span></a>
    <nav class="nav__links" aria-label="Main">${links.map(link)}</nav>
    <div class="nav__tools">
      <form class="search" action="/search" method="get" role="search" data-search>
        <label class="search__box">
          <span class="visually-hidden">Search titles, people and genres</span>
          ${icon('search', 'search__icon')}
          <input type="search" name="q" value="${req.query.q || ''}" placeholder="Titles, people, genres" autocomplete="off" maxlength="100" data-search-input>
        </label>
        <div class="search__suggest" data-search-suggest hidden></div>
      </form>
      ${user ? html`
      <div class="menu" data-menu="bell">
        <button class="nav__icon" type="button" data-menu-toggle aria-expanded="false" aria-label="Notifications" data-bell>
          ${icon('bell')}<span class="badge" data-bell-count hidden></span>
        </button>
        <div class="menu__panel menu__panel--wide" data-menu-panel hidden>
          <p class="menu__title">New releases</p>
          <div class="notif-list" data-bell-list><p class="muted small">Loading…</p></div>
        </div>
      </div>
      <div class="menu" data-menu="account">
        <button class="nav__avatar" type="button" data-menu-toggle aria-expanded="false" aria-label="Account menu">${avatar(user, 'sm')}</button>
        <div class="menu__panel" data-menu-panel hidden>
          <p class="menu__title">${user.display_name}<span class="muted small">${user.email}</span></p>
          <a href="/account">${icon('user')}Account</a>
          <a href="/my-list">${icon('list')}My List</a>
          <a href="/account/history">${icon('history')}Watch history</a>
          <a href="/account/downloads">${icon('download')}Downloads</a>
          <button type="button" data-logout>${icon('logout')}Log out</button>
        </div>
      </div>` : html`<a class="btn btn--red btn--sm nav__login" href="/login?next=${encodeURIComponent(req.originalUrl || '/')}">Log in</a>`}
    </div>
  </div>
  <div class="nav__drawer" id="nav-drawer" data-nav-drawer hidden>
    <nav aria-label="Mobile">${links.map(link)}
      ${user ? html`<a href="/account">Account</a><a href="/account/downloads">Downloads</a><button type="button" data-logout>Log out</button>`
        : html`<a href="/login">Log in</a><a href="/register">Create account</a>`}
    </nav>
  </div>
</header>`;
}

function footer(s, user) {
  return html`<footer class="footer">
  <div class="footer__inner">
    <div class="footer__brand">
      <a class="brand" href="/">${icon('logo', 'brand__mark')}<span class="brand__name">${s.site_name}</span></a>
      <p class="muted">${s.site_tagline}</p>
    </div>
    <nav class="footer__cols" aria-label="Footer">
      <div><p class="footer__head">Browse</p><a href="/movies">Movies</a><a href="/series">Series</a><a href="/genres">Genres</a><a href="/search">Search</a></div>
      <div><p class="footer__head">Your account</p>${user ? html`<a href="/account">Account</a><a href="/my-list">My List</a><a href="/account/downloads">Downloads</a>` : html`<a href="/login">Log in</a><a href="/register">Create account</a>`}</div>
      <div><p class="footer__head">Company</p><a href="/about">About</a><a href="/contact">Contact</a><a href="/privacy">Privacy policy</a><a href="/terms">Terms and conditions</a></div>
    </nav>
    <p class="footer__legal">© ${new Date().getFullYear()} ${s.site_name}. Every title is shown with the permission of its rights holders.</p>
  </div>
</footer>`;
}

function avatar(user, size = 'md') {
  const name = user.display_name || user.name || '?';
  const initials = name.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
  const hue = [...name].reduce((a, c) => a + c.charCodeAt(0), 0) % 360;
  return user.avatar_key
    ? html`<img class="avatar avatar--${size}" src="${img(user.avatar_key)}" alt="" width="40" height="40">`
    : html`<span class="avatar avatar--${size} avatar--initials" style="--h:${hue}" aria-hidden="true">${initials}</span>`;
}

function poster(m, { eager = false } = {}) {
  if (m.poster_key) {
    return html`<img src="${img(m.poster_key)}" alt="${m.title}" width="400" height="600" ${eager ? '' : html`loading="lazy"`} decoding="async">`;
  }
  return html`<span class="poster-fallback" style="--h:${(m.id * 47) % 360}"><span>${m.title}</span></span>`;
}

function metaBits(m, { genres = true } = {}) {
  return html`<span class="meta">
    ${m.release_year ? html`<span>${m.release_year}</span>` : ''}
    ${m.type === 'series' ? html`<span>Series</span>` : m.duration_minutes ? html`<span>${fmtRuntime(m.duration_minutes)}</span>` : ''}
    ${m.content_rating ? html`<span class="cert" title="Content rating">${m.content_rating}</span>` : ''}
    ${m.rating_count ? html`<span class="score" title="Average member rating from ${m.rating_count} ${m.rating_count === 1 ? 'review' : 'reviews'}">${icon('star')}${Number(m.rating_avg).toFixed(1)}</span>` : ''}
    ${genres && m.genres && m.genres.length ? html`<span class="meta__genres">${m.genres.slice(0, 3).map((g, i) => html`${i ? ', ' : ''}<a href="/genre/${g.slug}">${g.name}</a>`)}</span>` : ''}
  </span>`;
}

function card(m, { states = null, showTitle = false } = {}) {
  const inList = states ? states.list.has(m.id) : false;
  const progress = m.progress != null ? m.progress : null;
  const resume = m.episode_id ? `/watch/${m.slug}?ep=${m.episode_id}` : `/watch/${m.slug}`;
  return html`<article class="card${showTitle ? ' card--titled' : ''}">
  <a class="card__link" href="/title/${m.slug}">
    <span class="card__poster">${poster(m)}
      ${m.type === 'series' ? html`<span class="card__flag">Series</span>` : ''}
      ${progress != null ? html`<span class="card__progress" aria-label="${Math.round(progress * 100)}% watched"><span style="width:${Math.max(3, Math.round(progress * 100))}%"></span></span>` : ''}
    </span>
    ${showTitle ? html`<span class="card__caption"><span class="card__name">${m.title}</span><span class="meta meta--quiet">${m.release_year ? html`<span>${m.release_year}</span>` : ''}<span>${m.type === 'series' ? 'Series' : fmtRuntime(m.duration_minutes)}</span></span></span>` : ''}
  </a>
  <div class="card__peek">
    <div class="card__actions">
      <a class="icon-btn icon-btn--light" href="${progress != null ? resume : `/watch/${m.slug}`}" aria-label="Play ${m.title}">${icon('play')}</a>
      <button class="icon-btn" type="button" data-watchlist="${m.id}" aria-pressed="${inList ? 'true' : 'false'}" aria-label="${inList ? 'Remove from My List' : 'Add to My List'}">${icon('plus', 'when-off')}${icon('check', 'when-on')}</button>
      <a class="icon-btn" href="/title/${m.slug}" aria-label="More about ${m.title}">${icon('info')}</a>
    </div>
    <p class="card__peek-title">${m.title}</p>
    ${m.episode_title ? html`<p class="small muted">S${m.season_number}:E${m.episode_number} ${m.episode_title}</p>` : metaBits(m, { genres: false })}
  </div>
</article>`;
}

function row({ key, title, href, items, states }) {
  const id = `row-${key}`;
  return html`<section class="row" aria-labelledby="${id}" data-row>
  <div class="row__head">
    <h2 class="row__title" id="${id}">${title}</h2>
    ${href ? html`<a class="row__more" href="${href}">See all</a>` : ''}
  </div>
  <div class="row__viewport">
    <button class="row__nav row__nav--prev" type="button" data-row-prev aria-label="Scroll ${title} left" hidden>${icon('left')}</button>
    <div class="row__track" data-row-track>${items.map((m) => card(m, { states }))}</div>
    <button class="row__nav row__nav--next" type="button" data-row-next aria-label="Scroll ${title} right">${icon('right')}</button>
  </div>
</section>`;
}

function grid(items, states) {
  return html`<div class="grid">${items.map((m) => card(m, { states, showTitle: true }))}</div>`;
}

function downloadButton(m, user, cls = 'btn btn--ghost') {
  if (!m.download_enabled) return '';
  if (!user) return html`<a class="${cls}" href="/login?next=${encodeURIComponent(`/title/${m.slug}`)}">${icon('download')}<span>Download</span></a>`;
  return html`<button class="${cls}" type="button" data-download="${m.id}" data-title="${m.title}">${icon('download')}<span>Download</span></button>`;
}

function listButton(m, inList, cls = 'btn btn--ghost') {
  return html`<button class="${cls}" type="button" data-watchlist="${m.id}" aria-pressed="${inList ? 'true' : 'false'}">${icon('plus', 'when-off')}${icon('check', 'when-on')}<span class="when-off">My List</span><span class="when-on">In My List</span></button>`;
}

function hero(items, states, user) {
  if (!items.length) return '';
  return html`<section class="hero" data-hero aria-roledescription="carousel" aria-label="Featured titles">
  ${items.map((m, i) => html`<div class="hero__slide${i === 0 ? ' is-active' : ''}" data-slide="${i}" ${i ? html`aria-hidden="true" inert` : ''}>
    <div class="hero__media">${m.backdrop_key || m.poster_key ? html`<img src="${img(m.backdrop_key || m.poster_key)}" alt="" ${i === 0 ? html`fetchpriority="high"` : html`loading="lazy"`} decoding="async">` : ''}</div>
    <div class="hero__content">
      ${i === 0 ? html`<h1 class="hero__title">${m.title}</h1>` : html`<h2 class="hero__title">${m.title}</h2>`}
      ${metaBits(m)}
      <p class="hero__desc">${m.tagline || m.description}</p>
      <div class="hero__actions">
        <a class="btn btn--red btn--lg" href="/watch/${m.slug}">${icon('play')}<span>Play now</span></a>
        ${downloadButton(m, user, 'btn btn--light btn--lg')}
        ${listButton(m, states.list.has(m.id), 'btn btn--ghost btn--lg btn--icon-sm')}
        <a class="btn btn--ghost btn--lg btn--icon-sm" href="/title/${m.slug}">${icon('info')}<span>More info</span></a>
      </div>
    </div>
  </div>`)}
  ${items.length > 1 ? html`<div class="reel" role="tablist" aria-label="Choose a featured title">
    ${items.map((m, i) => html`<button class="reel__item${i === 0 ? ' is-active' : ''}" type="button" role="tab" aria-selected="${i === 0 ? 'true' : 'false'}" data-goto="${i}">
      <span class="reel__thumb">${m.backdrop_key || m.poster_key ? html`<img src="${img(m.backdrop_key || m.poster_key)}" alt="" loading="lazy">` : ''}</span>
      <span class="reel__label">${m.title}</span>
      <span class="reel__bar"><span></span></span>
    </button>`)}
  </div>` : ''}
</section>`;
}

function emptyState({ iconName = 'film', title, text, action = '' }) {
  return html`<div class="empty">${icon(iconName, 'empty__icon')}<h2>${title}</h2>${text ? html`<p class="muted">${text}</p>` : ''}${action}</div>`;
}

function pagination({ page, perPage, total, base, query = {} }) {
  const pages = Math.ceil(total / perPage);
  if (pages <= 1) return '';
  const url = (p) => {
    const q = new URLSearchParams(Object.entries({ ...query, page: p }).filter(([, v]) => v !== '' && v != null));
    return `${base}?${q}`;
  };
  const nums = [];
  for (let p = Math.max(1, page - 2); p <= Math.min(pages, page + 2); p++) nums.push(p);
  return html`<nav class="pager" aria-label="Pages">
    ${page > 1 ? html`<a class="btn btn--ghost btn--sm" href="${url(page - 1)}">${icon('left')}<span>Previous</span></a>` : ''}
    ${nums.map((p) => (p === page ? html`<span class="pager__num" aria-current="page">${p}</span>` : html`<a class="pager__num" href="${url(p)}">${p}</a>`))}
    ${page < pages ? html`<a class="btn btn--ghost btn--sm" href="${url(page + 1)}"><span>Next</span>${icon('right')}</a>` : ''}
  </nav>`;
}

function starsDisplay(value) {
  const pct = Math.max(0, Math.min(100, (Number(value) / 5) * 100));
  return html`<span class="stars" aria-label="${Number(value).toFixed(1)} out of 5"><span class="stars__base">${[1, 2, 3, 4, 5].map(() => icon('star'))}</span><span class="stars__fill" style="width:${pct}%">${[1, 2, 3, 4, 5].map(() => icon('star'))}</span></span>`;
}

module.exports = {
  page, img, avatar, poster, metaBits, card, row, grid, hero, emptyState, pagination, starsDisplay,
  downloadButton, listButton,
};
