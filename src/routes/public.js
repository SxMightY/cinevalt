'use strict';
// Server-rendered public pages.
const db = require('../db');
const config = require('../config');
const catalog = require('../services/catalog');
const views = require('../views/public');
const accountViews = require('../views/account');
const { HttpError, sendHtml, redirect, safeNext } = require('../lib/http');
const { requireUser } = require('../services/auth');
const { isOn } = require('../services/settings');
const { pageInfo, toId, qualityLabel } = require('../lib/util');
const { sha256 } = require('../lib/security');

const ids = (...lists) => [...new Set(lists.flat().map((m) => m.id))];
const yearParam = (v) => { const n = parseInt(v, 10); return n >= 1880 && n <= 2100 ? n : null; };
const SORT_KEYS = new Set(['popular', 'top_rated', 'latest', 'title', 'recent', 'trending']);
const sortParam = (v) => (SORT_KEYS.has(v) ? v : '');
const authBackdrop = () => (db.get("SELECT backdrop_key FROM movies WHERE status = 'published' AND backdrop_key IS NOT NULL ORDER BY view_count DESC LIMIT 1") || {}).backdrop_key || null;

module.exports = (router) => {
  router.get('/', (req, res) => {
    const data = catalog.homeData(req.user);
    const states = catalog.listStates(req.user && req.user.id, ids(data.hero, data.continueRow, ...data.rows.map((r) => r.items)));
    sendHtml(req, res, 200, views.home(req, data, states));
  });

  const browse = (kind) => (req, res) => {
    const { page, perPage, offset } = pageInfo(req.query, 24);
    const filters = { genre: String(req.query.genre || '').slice(0, 60), year: yearParam(req.query.year) || '', sort: sortParam(req.query.sort) };
    const { items, total } = catalog.findTitles({ type: kind, genre: filters.genre, yearFrom: filters.year || null, yearTo: filters.year || null, sort: filters.sort, limit: perPage, offset });
    const states = catalog.listStates(req.user && req.user.id, ids(items));
    const genres = db.all('SELECT name, slug FROM genres ORDER BY name');
    sendHtml(req, res, 200, views.browse(req, { kind, items, total, filters, genres, pageNo: page, perPage, states }));
  };
  router.get('/movies', browse('movie'));
  router.get('/series', browse('series'));

  router.get('/genres', (req, res) => {
    sendHtml(req, res, 200, views.genresPage(req, catalog.genresWithArt().filter((g) => g.count > 0)));
  });

  router.get('/genre/:slug', (req, res) => {
    const g = db.get('SELECT * FROM genres WHERE slug = ?', req.params.slug);
    if (!g) throw new HttpError(404, 'Genre not found');
    const { page, perPage, offset } = pageInfo(req.query, 24);
    const sort = sortParam(req.query.sort);
    const { items, total } = catalog.findTitles({ genre: g.slug, sort, limit: perPage, offset });
    const states = catalog.listStates(req.user && req.user.id, ids(items));
    sendHtml(req, res, 200, views.listing(req, { title: g.name, description: g.description, items, total, pageNo: page, perPage, base: `/genre/${g.slug}`, query: { sort }, states, active: 'genres' }));
  });

  router.get('/category/:slug', (req, res) => {
    const c = db.get('SELECT * FROM categories WHERE slug = ?', req.params.slug);
    if (!c) throw new HttpError(404, 'Category not found');
    const items = catalog.categoryItems(c, 60);
    const states = catalog.listStates(req.user && req.user.id, ids(items));
    sendHtml(req, res, 200, views.listing(req, { title: c.name, items, total: items.length, base: `/category/${c.slug}`, query: {}, states, sortSelect: false }));
  });

  router.get('/search', (req, res) => {
    const q = String(req.query.q || '').trim().slice(0, 100);
    const filters = {
      type: ['movie', 'series'].includes(req.query.type) ? req.query.type : '',
      genre: String(req.query.genre || '').slice(0, 60),
      from: yearParam(req.query.from) || '',
      to: yearParam(req.query.to) || '',
      rating: ['3', '4'].includes(req.query.rating) ? req.query.rating : '',
      sort: sortParam(req.query.sort),
    };
    const { page, perPage, offset } = pageInfo(req.query, 24);
    const active = q || filters.type || filters.genre || filters.from || filters.to || filters.rating;
    const result = active ? catalog.findTitles({ q, type: filters.type, genre: filters.genre, yearFrom: filters.from || null, yearTo: filters.to || null, minRating: filters.rating ? Number(filters.rating) : null, sort: filters.sort, limit: perPage, offset }) : { items: [], total: 0 };
    const states = catalog.listStates(req.user && req.user.id, ids(result.items));
    const genres = db.all('SELECT name, slug FROM genres ORDER BY name');
    sendHtml(req, res, 200, views.search(req, { q, ...result, filters, genres, pageNo: page, perPage, states }));
  });

  router.get('/title/:slug', (req, res) => {
    const movie = catalog.findBySlug(req.params.slug);
    if (!movie) throw new HttpError(404, 'Title not found');
    const userId = req.user && req.user.id;
    const more = catalog.moreLikeThis(movie);
    const d = {
      movie,
      genres: catalog.attachGenres([{ id: movie.id }])[0].genres,
      credits: catalog.creditsFor(movie.id),
      episodes: catalog.episodesFor(movie.id),
      state: catalog.userState(userId, movie.id),
      reviews: catalog.reviewsFor(movie.id),
      breakdown: catalog.ratingBreakdown(movie.id),
      trailerFile: db.get("SELECT id FROM video_files WHERE movie_id = ? AND purpose = 'trailer' ORDER BY height DESC LIMIT 1", movie.id),
      more,
      states: catalog.listStates(userId, ids(more)),
    };
    sendHtml(req, res, 200, views.title(req, d));
  });

  router.get('/watch/:slug', (req, res) => {
    const movie = catalog.findBySlug(req.params.slug);
    if (!movie) throw new HttpError(404, 'Title not found');
    if (isOn('require_login_to_watch') && !req.user) return redirect(res, `/login?next=${encodeURIComponent(req.originalUrl)}&reason=watch`);
    let episode = null;
    if (movie.type === 'series') {
      const epId = parseInt(req.query.ep, 10);
      episode = epId
        ? db.get('SELECT * FROM episodes WHERE id = ? AND movie_id = ?', epId, movie.id)
        : db.get("SELECT e.* FROM episodes e WHERE e.movie_id = ? AND EXISTS (SELECT 1 FROM video_files f WHERE f.episode_id = e.id AND f.purpose = 'main') ORDER BY season_number, episode_number LIMIT 1", movie.id);
      if (!episode) throw new HttpError(404, 'Episode not found');
    }
    const epId = episode ? episode.id : null;
    const sources = catalog.sourcesFor(movie.id, epId);
    if (!sources.length) return sendHtml(req, res, 404, views.errorPage(req, 404, 'This title isn’t ready to play yet. Check back soon.'));
    const subs = catalog.subtitlesFor(movie.id, epId);
    const progress = req.user ? db.get('SELECT * FROM watch_history WHERE user_id = ? AND movie_id = ? AND episode_id = ?', req.user.id, movie.id, epId || 0) : null;
    let resume = progress && !progress.completed ? progress.position_seconds : 0;
    if (req.query.t != null) resume = Math.max(0, Number(req.query.t) || 0);
    let next = null;
    if (episode) {
      const n = db.get(`SELECT * FROM episodes e WHERE e.movie_id = ? AND (e.season_number > ? OR (e.season_number = ? AND e.episode_number > ?))
        AND EXISTS (SELECT 1 FROM video_files f WHERE f.episode_id = e.id AND f.purpose = 'main') ORDER BY e.season_number, e.episode_number LIMIT 1`,
      movie.id, episode.season_number, episode.season_number, episode.episode_number);
      if (n) next = { url: `/watch/${movie.slug}?ep=${n.id}`, title: `S${n.season_number}:E${n.episode_number} ${n.title}` };
    }
    const backUrl = `/title/${movie.slug}`;
    const poster = movie.backdrop_key ? `/media/img/${movie.backdrop_key}` : '';
    const playerData = {
      movieId: movie.id,
      episodeId: epId,
      title: movie.title,
      signedIn: Boolean(req.user),
      resume,
      duration: sources[0].duration_seconds || (episode ? episode.duration_minutes : movie.duration_minutes) * 60 || 0,
      sources: sources.map((s) => ({ id: s.id, quality: s.quality, label: qualityLabel(s.quality), height: s.height || parseInt(s.quality, 10), url: `/media/stream/${s.id}` })),
      subtitles: subs.map((s) => ({ id: s.id, label: s.label, lang: s.language, url: `/media/subtitles/${s.id}.vtt`, default: Boolean(s.is_default) })),
      next,
      backUrl,
    };
    sendHtml(req, res, 200, views.watch(req, { movie, episode, sources, subtitles: subs, resume, next, poster, backUrl, playerData }));
  });

  router.get('/my-list', (req, res) => {
    const user = requireUser(req);
    const tab = ['favorites', 'recent'].includes(req.query.tab) ? req.query.tab : 'list';
    let items;
    if (tab === 'recent') items = catalog.recentlyWatched(user.id, 60);
    else {
      const table = tab === 'favorites' ? 'favorites' : 'watchlist';
      items = catalog.attachGenres(db.all(`SELECT ${catalog.CARD_COLS} FROM ${table} t JOIN movies m ON m.id = t.movie_id WHERE t.user_id = ? AND ${catalog.PUBLISHED} ORDER BY t.created_at DESC`, user.id));
    }
    sendHtml(req, res, 200, views.myList(req, { tab, items, states: catalog.listStates(user.id, ids(items)) }));
  });

  router.get('/about', (req, res) => sendHtml(req, res, 200, views.prose(req, { title: 'About us', key: 'page_about' })));
  router.get('/privacy', (req, res) => sendHtml(req, res, 200, views.prose(req, { title: 'Privacy policy', key: 'page_privacy' })));
  router.get('/terms', (req, res) => sendHtml(req, res, 200, views.prose(req, { title: 'Terms and conditions', key: 'page_terms' })));
  router.get('/contact', (req, res) => sendHtml(req, res, 200, views.contact(req)));

  router.get('/login', (req, res) => {
    const next = safeNext(req.query.next);
    if (req.user) return redirect(res, next);
    const notice = req.query.reason === 'watch' ? 'Log in or create a free account to start watching.' : req.query.reset === '1' ? 'Your password was changed. Log in with your new password.' : '';
    sendHtml(req, res, 200, accountViews.login(req, { next, backdrop: authBackdrop(), notice }));
  });
  router.get('/register', (req, res) => {
    const next = safeNext(req.query.next);
    if (req.user) return redirect(res, next);
    sendHtml(req, res, 200, accountViews.register(req, { next, backdrop: authBackdrop() }));
  });
  router.get('/forgot-password', (req, res) => sendHtml(req, res, 200, accountViews.forgot(req, { backdrop: authBackdrop() })));
  router.get('/reset-password', (req, res) => {
    const token = String(req.query.token || '');
    const valid = token.length > 20 && Boolean(db.get("SELECT 1 FROM password_resets WHERE token_hash = ? AND used_at IS NULL AND expires_at > datetime('now')", sha256(token)));
    sendHtml(req, res, 200, accountViews.reset(req, { token, valid, backdrop: authBackdrop() }));
  });

  router.get('/account', (req, res) => { requireUser(req); sendHtml(req, res, 200, accountViews.account(req)); });
  router.get('/account/history', (req, res) => {
    const user = requireUser(req);
    const rows = db.all(`SELECT h.*, m.slug, m.title, m.poster_key, m.type, e.title AS episode_title, e.season_number, e.episode_number
      FROM watch_history h JOIN movies m ON m.id = h.movie_id LEFT JOIN episodes e ON e.id = h.episode_id
      WHERE h.user_id = ? ORDER BY h.updated_at DESC LIMIT 200`, user.id);
    sendHtml(req, res, 200, accountViews.history(req, rows));
  });
  router.get('/account/downloads', (req, res) => {
    const user = requireUser(req);
    const rows = db.all(`SELECT d.*, m.slug, m.title, m.poster_key, m.type, e.title AS episode_title, e.season_number, e.episode_number,
        (m.status = 'published' AND m.download_enabled = 1 AND f.id IS NOT NULL AND f.downloadable = 1) AS can_download
      FROM downloads d JOIN movies m ON m.id = d.movie_id LEFT JOIN video_files f ON f.id = d.video_file_id LEFT JOIN episodes e ON e.id = d.episode_id
      WHERE d.user_id = ? ORDER BY d.created_at DESC, d.id DESC LIMIT 200`, user.id);
    sendHtml(req, res, 200, accountViews.downloads(req, rows));
  });

  router.get('/robots.txt', (req, res) => {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end(`User-agent: *\nDisallow: /admin\nDisallow: /api/\nDisallow: /account\nDisallow: /watch/\nDisallow: /media/\nSitemap: ${config.publicUrl}/sitemap.xml\n`);
  });
  router.get('/sitemap.xml', (req, res) => {
    const rows = db.all("SELECT slug, updated_at FROM movies WHERE status = 'published' ORDER BY published_at DESC LIMIT 5000");
    const urls = ['/', '/movies', '/series', '/genres', '/about', '/contact'].map((p) => `<url><loc>${config.publicUrl}${p}</loc></url>`)
      .concat(rows.map((r) => `<url><loc>${config.publicUrl}/title/${encodeURIComponent(r.slug)}</loc><lastmod>${r.updated_at.slice(0, 10)}</lastmod></url>`));
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.end(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.join('')}</urlset>`);
  });

  // Keep id-based links working (e.g. from emails)
  router.get('/t/:id', (req, res) => {
    const m = db.get("SELECT slug FROM movies WHERE id = ? AND status = 'published'", toId(req.params.id));
    if (!m) throw new HttpError(404, 'Not found');
    redirect(res, `/title/${m.slug}`, 301);
  });
};
