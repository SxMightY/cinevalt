'use strict';
// Read-side queries for the public site: homepage rows, search, detail pages, recommendations.
const db = require('../db');
const { escapeLike } = require('../lib/util');

const PUBLISHED = "m.status = 'published'";
const CARD_COLS = `m.id, m.slug, m.type, m.title, m.tagline, m.description, m.release_year, m.release_date,
  m.duration_minutes, m.content_rating, m.poster_key, m.backdrop_key, m.rating_avg, m.rating_count, m.view_count,
  m.download_enabled, m.published_at, m.trailer_url, m.status`;
const WEIGHTED = '((m.rating_avg * m.rating_count + 3.5 * 3) / (m.rating_count + 3.0))';
const ORDER = {
  trending: `(SELECT COUNT(*) FROM movie_views v WHERE v.movie_id = m.id AND v.created_at >= datetime('now','-7 days')) DESC, m.view_count DESC, m.published_at DESC`,
  popular: 'm.view_count DESC, m.rating_count DESC, m.published_at DESC',
  latest: 'm.release_date IS NULL, m.release_date DESC, m.published_at DESC',
  recent: 'm.published_at DESC, m.id DESC',
  top_rated: `${WEIGHTED} DESC, m.view_count DESC`,
  title: 'm.title COLLATE NOCASE ASC',
};

function attachGenres(movies) {
  if (!movies.length) return movies;
  const ids = movies.map((m) => m.id);
  const rows = db.all(`SELECT mg.movie_id, g.name, g.slug FROM movie_genres mg JOIN genres g ON g.id = mg.genre_id
    WHERE mg.movie_id IN (${db.placeholders(ids.length)}) ORDER BY g.name`, ...ids);
  const by = new Map();
  for (const r of rows) { if (!by.has(r.movie_id)) by.set(r.movie_id, []); by.get(r.movie_id).push({ name: r.name, slug: r.slug }); }
  for (const m of movies) m.genres = by.get(m.id) || [];
  return movies;
}

function categoryItems(cat, limit = 20) {
  const pinned = db.all(`SELECT ${CARD_COLS} FROM movie_categories mc JOIN movies m ON m.id = mc.movie_id
    WHERE mc.category_id = ? AND ${PUBLISHED} ORDER BY mc.position, m.published_at DESC LIMIT ?`, cat.id, limit);
  let items = pinned;
  if (cat.rule !== 'manual' && pinned.length < limit) {
    const exclude = pinned.map((m) => m.id);
    const not = exclude.length ? `AND m.id NOT IN (${db.placeholders(exclude.length)})` : '';
    let extraWhere = '';
    if (cat.rule === 'top_rated') extraWhere = 'AND m.rating_count > 0';
    if (cat.rule === 'trending') extraWhere = "AND (m.view_count > 0 OR m.published_at >= datetime('now','-30 days'))";
    const auto = db.all(`SELECT ${CARD_COLS} FROM movies m WHERE ${PUBLISHED} ${extraWhere} ${not} ORDER BY ${ORDER[cat.rule]} LIMIT ?`,
      ...exclude, limit - pinned.length);
    items = pinned.concat(auto);
  }
  return attachGenres(items);
}

function heroItems(limit = 5) {
  const featured = db.get("SELECT * FROM categories WHERE slug = 'featured'");
  let items = featured ? db.all(`SELECT ${CARD_COLS} FROM movie_categories mc JOIN movies m ON m.id = mc.movie_id
    WHERE mc.category_id = ? AND ${PUBLISHED} AND (m.backdrop_key IS NOT NULL OR m.poster_key IS NOT NULL)
    ORDER BY mc.position, m.published_at DESC LIMIT ?`, featured.id, limit) : [];
  if (items.length < 1) {
    items = db.all(`SELECT ${CARD_COLS} FROM movies m WHERE ${PUBLISHED} AND m.backdrop_key IS NOT NULL ORDER BY m.published_at DESC LIMIT ?`, limit);
  }
  return attachGenres(items);
}

function continueWatching(userId, limit = 20) {
  const rows = db.all(`SELECT ${CARD_COLS}, h.position_seconds, h.duration_seconds, h.episode_id, h.updated_at AS watched_at,
      e.season_number, e.episode_number, e.title AS episode_title
    FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY movie_id ORDER BY updated_at DESC) AS rn FROM watch_history WHERE user_id = ?) h
    JOIN movies m ON m.id = h.movie_id
    LEFT JOIN episodes e ON e.id = h.episode_id
    WHERE h.rn = 1 AND h.completed = 0 AND h.position_seconds >= 10 AND ${PUBLISHED}
    ORDER BY h.updated_at DESC LIMIT ?`, userId, limit);
  return attachGenres(rows.map((r) => ({ ...r, progress: r.duration_seconds ? Math.min(1, r.position_seconds / r.duration_seconds) : 0 })));
}

function recentlyWatched(userId, limit = 20) {
  return attachGenres(db.all(`SELECT ${CARD_COLS}, MAX(h.updated_at) AS watched_at FROM watch_history h JOIN movies m ON m.id = h.movie_id
    WHERE h.user_id = ? AND ${PUBLISHED} GROUP BY m.id ORDER BY watched_at DESC LIMIT ?`, userId, limit));
}

// Genre affinity from what a member watched, saved, favourited and rated.
function recommendations(userId, limit = 20) {
  const weights = new Map();
  const add = (rows, w) => { for (const r of rows) weights.set(r.genre_id, (weights.get(r.genre_id) || 0) + w); };
  add(db.all('SELECT mg.genre_id FROM watch_history h JOIN movie_genres mg ON mg.movie_id = h.movie_id WHERE h.user_id = ? GROUP BY h.movie_id, mg.genre_id', userId), 1);
  add(db.all('SELECT mg.genre_id FROM favorites f JOIN movie_genres mg ON mg.movie_id = f.movie_id WHERE f.user_id = ?', userId), 3);
  add(db.all('SELECT mg.genre_id FROM watchlist w JOIN movie_genres mg ON mg.movie_id = w.movie_id WHERE w.user_id = ?', userId), 1);
  add(db.all('SELECT mg.genre_id FROM reviews r JOIN movie_genres mg ON mg.movie_id = r.movie_id WHERE r.user_id = ? AND r.rating >= 4', userId), 2);
  add(db.all('SELECT mg.genre_id FROM reviews r JOIN movie_genres mg ON mg.movie_id = r.movie_id WHERE r.user_id = ? AND r.rating <= 2', userId), -2);
  if (![...weights.values()].some((w) => w > 0)) return [];
  const cases = [...weights.entries()].map(([g, w]) => `WHEN ${Number(g)} THEN ${Number(w)}`).join(' ');
  return attachGenres(db.all(`SELECT ${CARD_COLS},
      (SELECT COALESCE(SUM(CASE mg.genre_id ${cases} ELSE 0 END), 0) FROM movie_genres mg WHERE mg.movie_id = m.id) AS affinity
    FROM movies m WHERE ${PUBLISHED}
      AND m.id NOT IN (SELECT movie_id FROM watch_history WHERE user_id = ? AND completed = 1)
      AND m.id NOT IN (SELECT movie_id FROM watch_history WHERE user_id = ? AND position_seconds > 60)
      AND m.id NOT IN (SELECT movie_id FROM favorites WHERE user_id = ?)
      AND m.id NOT IN (SELECT movie_id FROM watchlist WHERE user_id = ?)
    ORDER BY affinity DESC, ${WEIGHTED} DESC, m.view_count DESC LIMIT ?`, userId, userId, userId, userId, limit).filter((m) => m.affinity > 0));
}

function homeData(user) {
  const cats = db.all('SELECT * FROM categories WHERE show_on_home = 1 ORDER BY sort_order, id');
  const rows = [];
  for (const cat of cats) {
    const items = categoryItems(cat);
    if (items.length) rows.push({ key: cat.slug, title: cat.name, href: `/category/${cat.slug}`, items, rule: cat.rule, sort: cat.sort_order });
  }
  if (user) {
    const recs = recommendations(user.id);
    if (recs.length) rows.splice(Math.min(2, rows.length), 0, { key: 'recommended', title: 'Recommended for you', items: recs });
  }
  return {
    hero: heroItems(),
    continueRow: user ? continueWatching(user.id) : [],
    rows,
    genres: genresWithArt().filter((g) => g.count > 0),
  };
}

function genresWithArt() {
  return db.all(`SELECT g.id, g.name, g.slug, g.description,
      (SELECT COUNT(*) FROM movie_genres mg JOIN movies m ON m.id = mg.movie_id WHERE mg.genre_id = g.id AND ${PUBLISHED}) AS count,
      (SELECT m.backdrop_key FROM movie_genres mg JOIN movies m ON m.id = mg.movie_id
         WHERE mg.genre_id = g.id AND ${PUBLISHED} AND m.backdrop_key IS NOT NULL ORDER BY m.view_count DESC LIMIT 1) AS backdrop_key
    FROM genres g ORDER BY g.name`);
}

// Browse + search with filters. Returns { items, total }.
function findTitles({ q = '', type = '', genre = '', yearFrom = null, yearTo = null, minRating = null, sort = '', limit = 24, offset = 0 } = {}) {
  const where = [PUBLISHED];
  const params = [];
  let relevance = '';
  const relParams = [];
  if (q) {
    const like = `%${escapeLike(q)}%`;
    where.push(`(m.title LIKE ? ESCAPE '\\' OR m.tagline LIKE ? ESCAPE '\\' OR m.description LIKE ? ESCAPE '\\'
      OR EXISTS (SELECT 1 FROM movie_credits c WHERE c.movie_id = m.id AND c.name LIKE ? ESCAPE '\\')
      OR EXISTS (SELECT 1 FROM movie_genres mg JOIN genres g ON g.id = mg.genre_id WHERE mg.movie_id = m.id AND g.name LIKE ? ESCAPE '\\'))`);
    params.push(like, like, like, like, like);
    relevance = "(m.title LIKE ? ESCAPE '\\') DESC, (m.title LIKE ? ESCAPE '\\') DESC,";
    relParams.push(`${escapeLike(q)}%`, like);
  }
  if (type === 'movie' || type === 'series') { where.push('m.type = ?'); params.push(type); }
  if (genre) { where.push('EXISTS (SELECT 1 FROM movie_genres mg JOIN genres g ON g.id = mg.genre_id WHERE mg.movie_id = m.id AND g.slug = ?)'); params.push(genre); }
  if (yearFrom) { where.push('m.release_year >= ?'); params.push(yearFrom); }
  if (yearTo) { where.push('m.release_year <= ?'); params.push(yearTo); }
  if (minRating) { where.push('m.rating_avg >= ? AND m.rating_count > 0'); params.push(minRating); }
  const useRelevance = q && !ORDER[sort];
  const orderSql = ORDER[sort] || (useRelevance ? `${relevance} ${ORDER.popular}` : ORDER.recent);
  const whereSql = where.join(' AND ');
  const total = db.get(`SELECT COUNT(*) AS n FROM movies m WHERE ${whereSql}`, ...params).n;
  const items = db.all(`SELECT ${CARD_COLS} FROM movies m WHERE ${whereSql} ORDER BY ${orderSql} LIMIT ? OFFSET ?`,
    ...params, ...(useRelevance ? relParams : []), limit, offset);
  return { items: attachGenres(items), total };
}

function suggest(q, limit = 6) {
  if (!q || q.length < 2) return [];
  const like = `%${escapeLike(q)}%`;
  return db.all(`SELECT m.id, m.slug, m.title, m.type, m.release_year, m.poster_key FROM movies m
    WHERE ${PUBLISHED} AND (m.title LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM movie_credits c WHERE c.movie_id = m.id AND c.name LIKE ? ESCAPE '\\'))
    ORDER BY (m.title LIKE ? ESCAPE '\\') DESC, m.view_count DESC LIMIT ?`, like, like, `${escapeLike(q)}%`, limit);
}

const byIds = (ids) => (ids.length ? attachGenres(db.all(`SELECT ${CARD_COLS} FROM movies m WHERE m.id IN (${db.placeholders(ids.length)})`, ...ids)) : []);

function findBySlug(slug, { includeDrafts = false } = {}) {
  return db.get(`SELECT m.* FROM movies m WHERE m.slug = ? ${includeDrafts ? '' : `AND ${PUBLISHED}`}`, slug) || null;
}

function moreLikeThis(movie, limit = 12) {
  return attachGenres(db.all(`SELECT ${CARD_COLS},
      (SELECT COUNT(*) FROM movie_genres a JOIN movie_genres b ON a.genre_id = b.genre_id WHERE a.movie_id = m.id AND b.movie_id = ?) AS overlap
    FROM movies m WHERE ${PUBLISHED} AND m.id != ? ORDER BY overlap DESC, ${WEIGHTED} DESC, m.view_count DESC LIMIT ?`, movie.id, movie.id, limit));
}

function episodesFor(movieId) {
  const eps = db.all(`SELECT e.*, (SELECT COUNT(*) FROM video_files f WHERE f.episode_id = e.id AND f.purpose = 'main') AS file_count
    FROM episodes e WHERE e.movie_id = ? ORDER BY e.season_number, e.episode_number`, movieId);
  const seasons = new Map();
  for (const e of eps) { if (!seasons.has(e.season_number)) seasons.set(e.season_number, []); seasons.get(e.season_number).push(e); }
  return { list: eps, seasons: [...seasons.entries()].map(([number, episodes]) => ({ number, episodes })) };
}

function sourcesFor(movieId, episodeId = null, purpose = 'main') {
  return db.all(`SELECT id, quality, mime, size_bytes, duration_seconds, width, height, downloadable FROM video_files
    WHERE movie_id = ? AND episode_id IS ? AND purpose = ? ORDER BY height DESC, size_bytes DESC`, movieId, episodeId, purpose);
}
function subtitlesFor(movieId, episodeId = null) {
  return db.all('SELECT id, language, label, is_default FROM subtitles WHERE movie_id = ? AND episode_id IS ? ORDER BY is_default DESC, label', movieId, episodeId);
}

function userState(userId, movieId) {
  if (!userId) return { inList: false, favorite: false, progress: null, review: null };
  return {
    inList: Boolean(db.get('SELECT 1 FROM watchlist WHERE user_id = ? AND movie_id = ?', userId, movieId)),
    favorite: Boolean(db.get('SELECT 1 FROM favorites WHERE user_id = ? AND movie_id = ?', userId, movieId)),
    progress: db.get('SELECT * FROM watch_history WHERE user_id = ? AND movie_id = ? ORDER BY updated_at DESC LIMIT 1', userId, movieId) || null,
    review: db.get('SELECT * FROM reviews WHERE user_id = ? AND movie_id = ?', userId, movieId) || null,
  };
}
function listStates(userId, ids) {
  if (!userId || !ids.length) return { list: new Set(), fav: new Set() };
  const ph = db.placeholders(ids.length);
  return {
    list: new Set(db.all(`SELECT movie_id FROM watchlist WHERE user_id = ? AND movie_id IN (${ph})`, userId, ...ids).map((r) => r.movie_id)),
    fav: new Set(db.all(`SELECT movie_id FROM favorites WHERE user_id = ? AND movie_id IN (${ph})`, userId, ...ids).map((r) => r.movie_id)),
  };
}

function reviewsFor(movieId, limit = 30) {
  return db.all(`SELECT r.*, p.display_name, p.avatar_key FROM reviews r JOIN user_profiles p ON p.user_id = r.user_id
    WHERE r.movie_id = ? AND r.status = 'visible' ORDER BY r.updated_at DESC LIMIT ?`, movieId, limit);
}
function ratingBreakdown(movieId) {
  const rows = db.all("SELECT rating, COUNT(*) AS n FROM reviews WHERE movie_id = ? AND status = 'visible' GROUP BY rating", movieId);
  const out = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  for (const r of rows) out[r.rating] = r.n;
  return out;
}
function refreshRating(movieId) {
  const r = db.get("SELECT COUNT(*) AS n, AVG(rating) AS avg FROM reviews WHERE movie_id = ? AND status = 'visible'", movieId);
  db.run('UPDATE movies SET rating_avg = ?, rating_count = ? WHERE id = ?', r.n ? Math.round(r.avg * 100) / 100 : 0, r.n, movieId);
}

function creditsFor(movieId) {
  const rows = db.all('SELECT role, name, character_name FROM movie_credits WHERE movie_id = ? ORDER BY role, position', movieId);
  return { cast: rows.filter((r) => r.role === 'cast'), directors: rows.filter((r) => r.role === 'director') };
}

module.exports = {
  CARD_COLS, PUBLISHED, attachGenres, categoryItems, heroItems, continueWatching, recentlyWatched, recommendations,
  homeData, genresWithArt, findTitles, suggest, byIds, findBySlug, moreLikeThis, episodesFor, sourcesFor, subtitlesFor,
  userState, listStates, reviewsFor, ratingBreakdown, refreshRating, creditsFor,
};
