'use strict';
// Public pages: home, browse, search, genres, title detail, player, My List, static pages, errors.
const { html, richText } = require('../lib/html');
const { fmtRuntime, fmtReleaseDate, fmtDate, timeAgo, qualityLabel } = require('../lib/util');
const { getSettings, pageText } = require('../services/settings');
const { icon } = require('./icons');
const L = require('./layout');

const YEARS = () => { const y = new Date().getFullYear(); return Array.from({ length: 60 }, (_, i) => y + 1 - i); };
const SORTS = [['', 'Newest added'], ['popular', 'Most watched'], ['top_rated', 'Top rated'], ['latest', 'Release date'], ['title', 'A to Z']];

function select(name, options, value, label) {
  return html`<label class="field field--inline"><span class="field__label">${label}</span>
    <select name="${name}" data-autosubmit>${options.map(([v, t]) => html`<option value="${v}" ${String(value ?? '') === String(v) ? 'selected' : ''}>${t}</option>`)}</select></label>`;
}

function home(req, data, states) {
  const user = req.user;
  const s = getSettings();
  if (!data.hero.length && !data.rows.length) {
    return L.page(req, {
      active: 'home',
      body: html`<div class="container page-pad">${L.emptyState({ title: 'The first titles are on their way', text: `${s.site_name} is getting ready. Check back soon for films and series to stream and download.` })}</div>`,
    });
  }
  return L.page(req, {
    active: 'home',
    bodyClass: 'has-hero',
    body: html`${L.hero(data.hero, states, user)}
<div class="rows${data.hero.length ? ' rows--overlap' : ''}">
  ${data.continueRow.length ? L.row({ key: 'continue', title: `Continue watching for ${user.display_name}`, items: data.continueRow, states }) : ''}
  ${data.rows.map((r) => L.row({ ...r, states }))}
  ${data.genres.length ? html`<section class="row" aria-labelledby="row-genres">
    <div class="row__head"><h2 class="row__title" id="row-genres">Browse by genre</h2><a class="row__more" href="/genres">All genres</a></div>
    <div class="chips">${data.genres.map((g) => html`<a class="chip" href="/genre/${g.slug}">${g.name}<span class="chip__count">${g.count}</span></a>`)}</div>
  </section>` : ''}
</div>`,
  });
}

function browse(req, { kind, items, total, filters, genres, pageNo, perPage, states }) {
  const title = kind === 'series' ? 'Series' : 'Movies';
  const base = kind === 'series' ? '/series' : '/movies';
  return L.page(req, {
    title, active: kind === 'series' ? 'series' : 'movies',
    body: html`<div class="container page-pad">
  <header class="page-head">
    <h1 class="display">${title}</h1>
    <form class="filters" method="get" action="${base}">
      ${select('genre', [['', 'All genres'], ...genres.map((g) => [g.slug, g.name])], filters.genre, 'Genre')}
      ${select('year', [['', 'Any year'], ...YEARS().map((y) => [y, y])], filters.year, 'Year')}
      ${select('sort', SORTS, filters.sort, 'Sort by')}
      <noscript><button class="btn btn--ghost btn--sm">Apply</button></noscript>
    </form>
  </header>
  <p class="muted small results-count">${total} ${total === 1 ? 'title' : 'titles'}</p>
  ${items.length ? L.grid(items, states) : L.emptyState({ title: 'No titles match these filters', text: 'Try another genre or year, or clear the filters.', action: html`<a class="btn btn--ghost" href="${base}">Clear filters</a>` })}
  ${L.pagination({ page: pageNo, perPage, total, base, query: filters })}
</div>`,
  });
}

function search(req, { q, items, total, filters, genres, pageNo, perPage, states }) {
  return L.page(req, {
    title: q ? `Results for “${q}”` : 'Search', noindex: true,
    body: html`<div class="container page-pad">
  <header class="page-head page-head--stack">
    <h1 class="display">${q ? html`Results for “${q}”` : 'Search'}</h1>
    <form class="filters filters--search" method="get" action="/search">
      <label class="field field--grow"><span class="field__label">Search</span>
        <input type="search" name="q" value="${q}" placeholder="Title, actor, director or genre" maxlength="100" ${q ? '' : 'autofocus'}></label>
      ${select('type', [['', 'Movies and series'], ['movie', 'Movies'], ['series', 'Series']], filters.type, 'Type')}
      ${select('genre', [['', 'All genres'], ...genres.map((g) => [g.slug, g.name])], filters.genre, 'Genre')}
      ${select('from', [['', 'Any'], ...YEARS().map((y) => [y, y])], filters.from, 'From year')}
      ${select('to', [['', 'Any'], ...YEARS().map((y) => [y, y])], filters.to, 'To year')}
      ${select('rating', [['', 'Any rating'], ['4', '4 stars and up'], ['3', '3 stars and up']], filters.rating, 'Rating')}
      ${select('sort', [['', 'Best match'], ...SORTS.slice(1), ['recent', 'Newest added']], filters.sort, 'Sort by')}
      <button class="btn btn--red btn--sm filters__go">${icon('search')}<span>Search</span></button>
    </form>
  </header>
  ${q || Object.values(filters).some(Boolean) ? html`<p class="muted small results-count">${total} ${total === 1 ? 'result' : 'results'}</p>` : ''}
  ${items.length ? L.grid(items, states) : L.emptyState({ iconName: 'search', title: q ? `Nothing found for “${q}”` : 'Find something to watch', text: q ? 'Check the spelling, or search for an actor, director or genre instead.' : 'Search by title, actor, director or genre.' })}
  ${L.pagination({ page: pageNo, perPage, total, base: '/search', query: { q, ...filters } })}
</div>`,
  });
}

function genresPage(req, genres) {
  return L.page(req, {
    title: 'Genres', active: 'genres',
    body: html`<div class="container page-pad">
  <header class="page-head"><h1 class="display">Genres</h1></header>
  ${genres.length ? html`<div class="genre-grid">${genres.map((g) => html`<a class="genre-tile" href="/genre/${g.slug}">
    ${g.backdrop_key ? html`<img src="${L.img(g.backdrop_key)}" alt="" loading="lazy">` : ''}
    <span class="genre-tile__name">${g.name}</span><span class="genre-tile__count">${g.count} ${g.count === 1 ? 'title' : 'titles'}</span></a>`)}</div>`
    : L.emptyState({ title: 'No genres yet', text: 'Genres appear here once titles are published.' })}
</div>`,
  });
}

function listing(req, { title, description, items, total, pageNo, perPage, base, query, states, sortSelect = true, active = '' }) {
  return L.page(req, {
    title, active,
    body: html`<div class="container page-pad">
  <header class="page-head">
    <div><h1 class="display">${title}</h1>${description ? html`<p class="muted lead">${description}</p>` : ''}</div>
    ${sortSelect ? html`<form class="filters" method="get" action="${base}">${select('sort', SORTS, query.sort, 'Sort by')}</form>` : ''}
  </header>
  ${items.length ? L.grid(items, states) : L.emptyState({ title: 'Nothing here yet', text: 'Titles will appear here once they are published.' })}
  ${pageNo ? L.pagination({ page: pageNo, perPage, total, base, query }) : ''}
</div>`,
  });
}

function playLabel(movie, state, episodes) {
  const p = state.progress;
  if (p && !p.completed && p.position_seconds >= 10) {
    const ep = p.episode_id ? episodes.list.find((e) => e.id === p.episode_id) : null;
    return { href: `/watch/${movie.slug}${ep ? `?ep=${ep.id}` : ''}`, label: ep ? `Resume S${ep.season_number}:E${ep.episode_number}` : 'Resume', progress: p.duration_seconds ? p.position_seconds / p.duration_seconds : 0 };
  }
  if (movie.type === 'series') {
    const first = episodes.list.find((e) => e.file_count > 0);
    return first ? { href: `/watch/${movie.slug}?ep=${first.id}`, label: `Play S${first.season_number}:E${first.episode_number}` } : null;
  }
  return { href: `/watch/${movie.slug}`, label: 'Play' };
}

function trailerData(movie, trailerFile) {
  if (trailerFile) return { kind: 'file', src: `/media/trailer/${trailerFile.id}` };
  const url = movie.trailer_url || '';
  let m = /(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([\w-]{11})/.exec(url);
  if (m) return { kind: 'embed', src: `https://www.youtube-nocookie.com/embed/${m[1]}?autoplay=1&rel=0` };
  m = /vimeo\.com\/(?:video\/)?(\d+)/.exec(url);
  if (m) return { kind: 'embed', src: `https://player.vimeo.com/video/${m[1]}?autoplay=1` };
  return null;
}

function title(req, d) {
  const { movie: m, genres, credits, episodes, state, reviews, breakdown, more, trailerFile, states } = d;
  const user = req.user;
  const play = playLabel(m, state, episodes);
  const trailer = trailerData(m, trailerFile);
  const directors = credits.directors.map((c) => c.name);
  const mWithGenres = { ...m, genres };
  return L.page(req, {
    title: m.title,
    description: (m.tagline || m.description).slice(0, 160),
    ogImage: m.backdrop_key ? L.img(m.backdrop_key) : '',
    bodyClass: 'has-hero',
    data: { trailer, movieId: m.id },
    body: html`<article class="detail">
  <div class="detail__backdrop">${m.backdrop_key || m.poster_key ? html`<img src="${L.img(m.backdrop_key || m.poster_key)}" alt="" fetchpriority="high">` : ''}</div>
  <div class="container detail__head">
    <div class="detail__poster">${L.poster(m, { eager: true })}</div>
    <div class="detail__info">
      <h1 class="detail__title">${m.title}</h1>
      ${m.tagline ? html`<p class="detail__tagline">${m.tagline}</p>` : ''}
      ${L.metaBits(mWithGenres)}
      <div class="detail__actions">
        ${play ? html`<a class="btn btn--red btn--lg${play.progress ? ' btn--progress' : ''}" href="${play.href}">${icon('play')}<span>${play.label}</span>${play.progress ? html`<span class="btn__progress" style="width:${Math.round(play.progress * 100)}%"></span>` : ''}</a>`
          : html`<span class="btn btn--ghost btn--lg is-disabled" aria-disabled="true">${icon('clock')}<span>Episodes coming soon</span></span>`}
        ${m.type === 'movie' ? L.downloadButton(m, user, 'btn btn--light btn--lg') : ''}
        ${L.listButton(m, state.inList, 'btn btn--ghost btn--lg')}
        <button class="icon-btn icon-btn--lg" type="button" data-favorite="${m.id}" aria-pressed="${state.favorite ? 'true' : 'false'}" aria-label="${state.favorite ? 'Remove from favourites' : 'Add to favourites'}">${icon('heart', 'when-off')}${icon('heartFill', 'when-on')}</button>
        ${trailer ? html`<button class="btn btn--ghost btn--lg" type="button" data-trailer>${icon('film')}<span>Trailer</span></button>` : ''}
      </div>
      <p class="detail__desc">${m.description}</p>
      <dl class="facts">
        ${directors.length ? html`<div><dt>${directors.length > 1 ? 'Directors' : 'Director'}</dt><dd>${directors.map((n, i) => html`${i ? ', ' : ''}<a href="/search?q=${encodeURIComponent(n)}">${n}</a>`)}</dd></div>` : ''}
        ${credits.cast.length ? html`<div><dt>Starring</dt><dd>${credits.cast.slice(0, 5).map((c, i) => html`${i ? ', ' : ''}<a href="/search?q=${encodeURIComponent(c.name)}">${c.name}</a>`)}</dd></div>` : ''}
        ${m.release_date ? html`<div><dt>Released</dt><dd>${fmtReleaseDate(m.release_date)}</dd></div>` : m.release_year ? html`<div><dt>Released</dt><dd>${m.release_year}</dd></div>` : ''}
        ${m.type === 'series' && episodes.list.length ? html`<div><dt>Episodes</dt><dd>${episodes.list.length} across ${episodes.seasons.length} ${episodes.seasons.length === 1 ? 'season' : 'seasons'}</dd></div>` : ''}
        ${m.language ? html`<div><dt>Language</dt><dd>${m.language}</dd></div>` : ''}
        ${m.country ? html`<div><dt>Country</dt><dd>${m.country}</dd></div>` : ''}
      </dl>
    </div>
  </div>

  ${m.type === 'series' ? html`<section class="container section" id="episodes" aria-labelledby="episodes-title">
    <div class="section__head">
      <h2 id="episodes-title">Episodes</h2>
      ${episodes.seasons.length > 1 ? html`<label class="field field--inline"><span class="visually-hidden">Season</span><select data-season-select>${episodes.seasons.map((s) => html`<option value="${s.number}">Season ${s.number}</option>`)}</select></label>` : episodes.seasons.length ? html`<span class="muted">Season ${episodes.seasons[0].number}</span>` : ''}
    </div>
    ${episodes.seasons.length ? episodes.seasons.map((s, i) => html`<ol class="episodes" data-season="${s.number}" ${i ? 'hidden' : ''}>
      ${s.episodes.map((e) => html`<li class="episode${e.file_count ? '' : ' is-pending'}">
        ${e.file_count ? html`<a class="episode__link" href="/watch/${m.slug}?ep=${e.id}">` : html`<div class="episode__link">`}
          <span class="episode__num">${e.episode_number}</span>
          <span class="episode__thumb">${m.backdrop_key ? html`<img src="${L.img(m.backdrop_key)}" alt="" loading="lazy">` : ''}${e.file_count ? icon('play', 'episode__play') : ''}</span>
          <span class="episode__body">
            <span class="episode__title">${e.title}</span>
            <span class="muted small">${e.file_count ? fmtRuntime(e.duration_minutes) || '' : 'Coming soon'}</span>
            ${e.description ? html`<span class="episode__desc">${e.description}</span>` : ''}
          </span>
        ${e.file_count ? html`</a>` : html`</div>`}
        ${m.download_enabled && e.file_count ? (user ? html`<button class="icon-btn" type="button" data-download="${m.id}" data-episode="${e.id}" data-title="${m.title} S${s.number}:E${e.episode_number}" aria-label="Download episode ${e.episode_number}">${icon('download')}</button>` : '') : ''}
      </li>`)}
    </ol>`) : html`<p class="muted">Episodes are coming soon.</p>`}
  </section>` : ''}

  ${credits.cast.length > 5 ? html`<section class="container section" aria-labelledby="cast-title">
    <h2 id="cast-title">Cast</h2>
    <ul class="cast">${credits.cast.map((c) => html`<li><a href="/search?q=${encodeURIComponent(c.name)}">${c.name}</a>${c.character_name ? html`<span class="muted small">${c.character_name}</span>` : ''}</li>`)}</ul>
  </section>` : ''}

  <section class="container section" id="reviews" aria-labelledby="reviews-title">
    <h2 id="reviews-title">Ratings and reviews</h2>
    <div class="reviews">
      <div class="reviews__summary">
        ${m.rating_count ? html`<p class="reviews__avg">${Number(m.rating_avg).toFixed(1)}<span class="muted"> / 5</span></p>
          ${L.starsDisplay(m.rating_avg)}
          <p class="muted small">${m.rating_count} ${m.rating_count === 1 ? 'rating' : 'ratings'}</p>
          <ul class="bars">${[5, 4, 3, 2, 1].map((n) => html`<li><span>${n}</span><span class="bars__track"><span style="width:${m.rating_count ? Math.round((breakdown[n] / m.rating_count) * 100) : 0}%"></span></span><span class="muted small">${breakdown[n]}</span></li>`)}</ul>`
          : html`<p class="muted">No ratings yet. Be the first to rate ${m.title}.</p>`}
      </div>
      <div class="reviews__main">
        ${user ? reviewForm(m, state.review) : html`<p class="review-cta"><a class="btn btn--ghost" href="/login?next=${encodeURIComponent(`/title/${m.slug}#reviews`)}">Log in to rate and review</a></p>`}
        <ul class="review-list">
          ${reviews.map((r) => html`<li class="review">
            ${L.avatar({ display_name: r.display_name, avatar_key: r.avatar_key }, 'sm')}
            <div class="review__body">
              <p class="review__head"><strong>${r.display_name}</strong>${L.starsDisplay(r.rating)}<span class="muted small">${timeAgo(r.updated_at)}</span></p>
              ${r.body ? html`<p>${r.body}</p>` : ''}
              ${user && (user.id === r.user_id || user.isModerator) ? html`<button class="link-btn small" type="button" data-delete-review="${r.id}">${user.id === r.user_id ? 'Delete my review' : 'Remove review'}</button>` : ''}
            </div>
          </li>`)}
        </ul>
      </div>
    </div>
  </section>

  ${more.length ? L.row({ key: 'more', title: 'More like this', items: more, states }) : ''}
</article>`,
    scripts: [],
  });
}

function reviewForm(m, review) {
  const current = review ? review.rating : 0;
  return html`<form class="review-form" data-api="/api/reviews/${m.id}" data-method="POST" data-success="reload">
    <fieldset class="star-input">
      <legend>${review ? 'Your rating' : 'Rate this title'}</legend>
      <div class="star-input__stars">${[5, 4, 3, 2, 1].map((n) => html`<input type="radio" id="rate-${n}" name="rating" value="${n}" ${current === n ? 'checked' : ''} required><label for="rate-${n}" title="${n} ${n === 1 ? 'star' : 'stars'}">${icon('star')}<span class="visually-hidden">${n} ${n === 1 ? 'star' : 'stars'}</span></label>`)}</div>
    </fieldset>
    <label class="field"><span class="field__label">Your review <span class="muted">(optional)</span></span>
      <textarea name="body" rows="3" maxlength="2000" placeholder="What did you think?">${review ? review.body : ''}</textarea></label>
    <p class="form-error" data-form-error hidden></p>
    <button class="btn btn--red">${review ? 'Update review' : 'Post review'}</button>
  </form>`;
}

function watch(req, d) {
  const { movie: m, episode, sources, subtitles, resume, next, poster, playerData } = d;
  return L.page(req, {
    title: episode ? `${m.title}: ${episode.title}` : m.title,
    bare: true,
    noindex: true,
    bodyClass: 'is-player',
    data: playerData,
    scripts: ['player'],
    body: html`<div class="player" data-player data-state="loading" tabindex="-1">
  <video class="player__video" playsinline preload="metadata" ${poster ? html`poster="${poster}"` : ''} aria-label="${m.title}"></video>
  <div class="player__shade"></div>
  <div class="player__top">
    <a class="player__back" href="${d.backUrl}" aria-label="Back to ${m.title}">${icon('arrowLeft')}</a>
    <div class="player__heading">
      <p class="player__title">${m.title}</p>
      ${episode ? html`<p class="player__sub">S${episode.season_number}:E${episode.episode_number}  ${episode.title}</p>` : ''}
    </div>
  </div>
  <button class="player__center" type="button" data-act="toggle" aria-label="Play">${icon('play', 'i-play')}${icon('pause', 'i-pause')}</button>
  <div class="player__spinner" aria-hidden="true"></div>
  <div class="player__notice" data-notice hidden></div>
  <div class="player__bottom">
    <div class="scrub" data-scrub role="slider" tabindex="0" aria-label="Seek" aria-valuemin="0" aria-valuemax="0" aria-valuenow="0" aria-valuetext="0:00">
      <div class="scrub__rail"><div class="scrub__buffer" data-buffer></div><div class="scrub__played" data-played></div></div>
      <div class="scrub__thumb" data-thumb></div>
      <div class="scrub__tip" data-tip hidden>0:00</div>
    </div>
    <div class="controls">
      <button class="ctl" type="button" data-act="toggle" aria-label="Play">${icon('play', 'i-play')}${icon('pause', 'i-pause')}</button>
      <button class="ctl" type="button" data-act="back" aria-label="Back 10 seconds">${icon('back10')}</button>
      <button class="ctl" type="button" data-act="fwd" aria-label="Forward 10 seconds">${icon('fwd10')}</button>
      <div class="volume">
        <button class="ctl" type="button" data-act="mute" aria-label="Mute">${icon('volume', 'i-vol')}${icon('mute', 'i-mute')}</button>
        <input class="volume__slider" type="range" min="0" max="1" step="0.05" value="1" aria-label="Volume" data-volume>
      </div>
      <span class="time"><span data-current>0:00</span><span class="muted"> / <span data-duration>0:00</span></span></span>
      <span class="controls__spacer"></span>
      ${next ? html`<a class="ctl" href="${next.url}" aria-label="Next episode: ${next.title}" title="Next episode">${icon('next')}</a>` : ''}
      ${subtitles.length ? html`<button class="ctl" type="button" data-menu-btn="subs" aria-label="Subtitles" aria-haspopup="true">${icon('cc')}</button>` : ''}
      <button class="ctl" type="button" data-menu-btn="settings" aria-label="Quality and speed" aria-haspopup="true">${icon('sliders')}<span class="ctl__badge" data-quality-badge></span></button>
      <button class="ctl" type="button" data-act="fullscreen" aria-label="Full screen">${icon('expand', 'i-expand')}${icon('shrink', 'i-shrink')}</button>
    </div>
  </div>
  <div class="player__menu" data-menu="subs" hidden>
    <p class="player__menu-title">Subtitles</p>
    <div data-subs-list></div>
  </div>
  <div class="player__menu" data-menu="settings" hidden>
    <p class="player__menu-title">Quality</p>
    <div data-quality-list></div>
    <p class="player__menu-title">Speed</p>
    <div data-speed-list></div>
  </div>
  <div class="player__end" data-endcard hidden>
    ${next ? html`<p class="muted">Up next</p><p class="player__end-title">${next.title}</p>
      <p class="muted small" data-next-countdown></p>
      <div class="player__end-actions"><a class="btn btn--red" href="${next.url}" data-next-link>${icon('play')}<span>Play next episode</span></a><button class="btn btn--ghost" type="button" data-act="cancel-next">Cancel</button></div>`
      : html`<p class="player__end-title">You finished ${m.title}</p>
      <div class="player__end-actions"><button class="btn btn--ghost" type="button" data-act="replay">${icon('refresh')}<span>Watch again</span></button><a class="btn btn--red" href="${d.backUrl}">Rate this title</a><a class="btn btn--ghost" href="/">Browse more</a></div>`}
  </div>
</div>`,
  });
}

function myList(req, { tab, items, states }) {
  return L.page(req, {
    title: 'My List', active: 'list',
    body: html`<div class="container page-pad">
  <header class="page-head"><h1 class="display">My List</h1></header>
  <nav class="tabs" aria-label="My List sections">
    <a href="/my-list" ${tab === 'list' ? html`aria-current="page"` : ''}>Watch later</a>
    <a href="/my-list?tab=favorites" ${tab === 'favorites' ? html`aria-current="page"` : ''}>Favourites</a>
    <a href="/my-list?tab=recent" ${tab === 'recent' ? html`aria-current="page"` : ''}>Recently watched</a>
  </nav>
  ${items.length ? L.grid(items, states) : L.emptyState({
    iconName: tab === 'favorites' ? 'heart' : tab === 'recent' ? 'history' : 'list',
    title: tab === 'favorites' ? 'No favourites yet' : tab === 'recent' ? 'You haven’t watched anything yet' : 'Your list is empty',
    text: tab === 'favorites' ? 'Tap the heart on any title to keep it here.' : tab === 'recent' ? 'Titles you start watching show up here.' : 'Add titles with the + button and they will wait for you here.',
    action: html`<a class="btn btn--red" href="/movies">Browse movies</a>`,
  })}
</div>`,
  });
}

function prose(req, { title: t, key, active = '' }) {
  return L.page(req, {
    title: t, active,
    body: html`<div class="container page-pad"><article class="prose"><h1 class="display">${t}</h1>${richText(pageText(key))}</article></div>`,
  });
}

function contact(req) {
  const s = getSettings();
  const u = req.user;
  return L.page(req, {
    title: 'Contact',
    body: html`<div class="container page-pad">
  <div class="split">
    <div class="prose">
      <h1 class="display">Contact us</h1>
      <p class="lead">Questions about your account, a title or licensing? Send us a message and we will reply by email.</p>
      ${s.contact_email ? html`<p>You can also email <a href="mailto:${s.contact_email}">${s.contact_email}</a>.</p>` : ''}
    </div>
    <form class="panel form" data-api="/api/contact" data-method="POST" data-success="replace">
      <div data-form-body>
        <label class="field"><span class="field__label">Your name</span><input name="name" required maxlength="100" value="${u ? u.display_name : ''}" autocomplete="name"></label>
        <label class="field"><span class="field__label">Email</span><input type="email" name="email" required maxlength="200" value="${u ? u.email : ''}" autocomplete="email"></label>
        <label class="field"><span class="field__label">Subject</span><input name="subject" required maxlength="150"></label>
        <label class="field"><span class="field__label">Message</span><textarea name="message" required rows="6" maxlength="5000"></textarea></label>
        <p class="form-error" data-form-error hidden></p>
        <button class="btn btn--red btn--block">Send message</button>
      </div>
      <div class="form-done" data-form-done hidden>${icon('check', 'form-done__icon')}<h2>Message sent</h2><p class="muted">Thanks for getting in touch. We will reply to your email address.</p></div>
    </form>
  </div>
</div>`,
  });
}

function notFound(req) {
  return L.page(req, {
    title: 'Page not found', noindex: true,
    body: html`<div class="container page-pad lost">
  <p class="lost__code">404</p>
  <h1 class="display">This reel is missing</h1>
  <p class="muted lead">The page you were looking for has moved, was removed, or never existed. Try searching for the title instead.</p>
  <form class="lost__search" action="/search" method="get" role="search">
    <input type="search" name="q" placeholder="Search titles, people, genres" aria-label="Search titles" maxlength="100">
    <button class="btn btn--red">${icon('search')}<span>Search</span></button>
  </form>
  <p><a class="btn btn--ghost" href="/">Go to the homepage</a></p>
</div>`,
  });
}

function errorPage(req, status, message) {
  return L.page(req, {
    title: status === 403 ? 'Not allowed' : 'Something went wrong', noindex: true,
    body: html`<div class="container page-pad lost">
  <p class="lost__code">${status}</p>
  <h1 class="display">${status === 403 ? 'You can’t open this page' : status === 429 ? 'Slow down a little' : 'Something went wrong'}</h1>
  <p class="muted lead">${message || 'The server hit a problem loading this page. Try again in a moment.'}</p>
  <p><a class="btn btn--ghost" href="/">Go to the homepage</a></p>
</div>`,
  });
}

module.exports = {
  home, browse, search, genresPage, listing, title, watch, myList, prose, contact, notFound, errorPage,
  fmtDate, qualityLabel,
};
