'use strict';
// Admin dashboard: pages and JSON API under /admin. Every route checks the admin session and role.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const db = require('../db');
const config = require('../config');
const auth = require('../services/auth');
const media = require('../lib/media');
const jobs = require('../lib/jobs');
const catalog = require('../services/catalog');
const views = require('../views/admin');
const publicViews = require('../views/public');
const { onPublished } = require('../services/notify');
const { HttpError, readJson, sendJson, sendHtml, redirect, safeNext } = require('../lib/http');
const { hashPassword, verifyPassword, dummyVerify, randomToken, safeEqual, createLimiter } = require('../lib/security');
const {
  text, integer, flag, idList, toId, fieldError, isEmail, uniqueSlug, slugify, pageInfo, parseCast, parseNames,
  qualityFromDims, QUALITIES, qualityLabel, fmtBytes, escapeLike,
} = require('../lib/util');
const { getSettings, saveSettings, isOn, DEFAULTS } = require('../services/settings');
const { queueEmail, isConfigured } = require('../lib/mailer');

const { requireAdmin, audit } = auth;
const loginIp = createLimiter({ windowMs: 15 * 60_000, max: 20 });
const loginEmail = createLimiter({ windowMs: 15 * 60_000, max: 6 });
const RATINGS = new Set(['', 'G', 'PG', 'PG-13', 'R', 'NC-17', 'TV-Y', 'TV-G', 'TV-PG', 'TV-14', 'TV-MA', '13+', '16+', '18+', 'NR']);
const RULES = new Set(['manual', 'trending', 'popular', 'latest', 'recent', 'top_rated']);

// One-time setup link for the very first admin account (printed in the server log).
let setupToken = null;
function getSetupToken() {
  if (db.get('SELECT 1 FROM admins LIMIT 1')) return null;
  if (!setupToken) setupToken = randomToken(24);
  return setupToken;
}

const page = (perm) => (req) => {
  requireAdmin(req, perm);
  if (auth.can(req.admin, 'messages')) req.newMessages = db.get("SELECT COUNT(*) AS n FROM contact_messages WHERE status = 'new'").n;
};
const api = (perm) => (req) => { requireAdmin(req, perm); };

const getMovie = (id) => {
  const m = db.get('SELECT * FROM movies WHERE id = ?', toId(id));
  if (!m) throw new HttpError(404, 'Title not found.');
  return m;
};
const isReady = (m) => (m.type === 'series'
  ? Boolean(db.get("SELECT 1 FROM video_files f JOIN episodes e ON e.id = f.episode_id WHERE e.movie_id = ? AND f.purpose = 'main' LIMIT 1", m.id))
  : Boolean(db.get("SELECT 1 FROM video_files WHERE movie_id = ? AND episode_id IS NULL AND purpose = 'main' LIMIT 1", m.id)));

function setGenres(movieId, ids) {
  db.run('DELETE FROM movie_genres WHERE movie_id = ?', movieId);
  for (const id of ids) if (db.get('SELECT 1 FROM genres WHERE id = ?', id)) db.run('INSERT INTO movie_genres (movie_id, genre_id) VALUES (?, ?)', movieId, id);
}
function setCategories(movieId, ids) {
  const keep = new Set(ids);
  for (const r of db.all('SELECT category_id FROM movie_categories WHERE movie_id = ?', movieId)) {
    if (!keep.has(r.category_id)) db.run('DELETE FROM movie_categories WHERE movie_id = ? AND category_id = ?', movieId, r.category_id);
  }
  for (const id of ids) {
    if (!db.get('SELECT 1 FROM categories WHERE id = ?', id) || db.get('SELECT 1 FROM movie_categories WHERE movie_id = ? AND category_id = ?', movieId, id)) continue;
    const pos = db.get('SELECT COALESCE(MAX(position), -1) + 1 AS p FROM movie_categories WHERE category_id = ?', id).p;
    db.run('INSERT INTO movie_categories (movie_id, category_id, position) VALUES (?, ?, ?)', movieId, id, pos);
  }
}
function setCredits(movieId, cast, directors) {
  db.run('DELETE FROM movie_credits WHERE movie_id = ?', movieId);
  cast.forEach((c, i) => db.run("INSERT INTO movie_credits (movie_id, role, name, character_name, position) VALUES (?, 'cast', ?, ?, ?)", movieId, c.name, c.character, i));
  directors.forEach((n, i) => db.run("INSERT INTO movie_credits (movie_id, role, name, position) VALUES (?, 'director', ?, ?)", movieId, n, i));
}

function readMovieBody(body, existing = null) {
  const out = {
    title: text(body, 'title', { required: true, max: 200, label: 'Title' }),
    tagline: text(body, 'tagline', { max: 200, label: 'Tagline' }),
    description: text(body, 'description', { required: true, max: 5000, label: 'Description' }),
    duration_minutes: integer(body, 'duration_minutes', { min: 1, max: 1000, label: 'Runtime' }),
    language: text(body, 'language', { max: 60 }),
    country: text(body, 'country', { max: 60 }),
    trailer_url: text(body, 'trailer_url', { max: 300, label: 'Trailer link' }),
    content_rating: RATINGS.has(String(body.content_rating || '')) ? String(body.content_rating || '') : '',
  };
  const locked = existing && hasMedia(existing.id);
  out.type = locked ? existing.type : body.type === 'series' ? 'series' : 'movie';
  const rd = String(body.release_date || '').trim();
  if (rd) {
    const d = new Date(`${rd}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(rd) || Number.isNaN(d.getTime()) || d.getUTCFullYear() < 1880 || d.getUTCFullYear() > 2100) throw fieldError('release_date', 'Enter a valid date.');
  }
  out.release_date = rd || null;
  out.release_year = rd ? Number(rd.slice(0, 4)) : null;
  if (out.trailer_url && !/^https:\/\/(www\.|m\.)?(youtube\.com|youtu\.be|vimeo\.com)\/\S+$/i.test(out.trailer_url)) {
    throw fieldError('trailer_url', 'Use a YouTube or Vimeo link that starts with https://');
  }
  out.genres = idList(body.genres);
  out.categories = idList(body.categories);
  out.cast = parseCast(body.cast);
  out.directors = parseNames(body.directors);
  return out;
}
const hasMedia = (movieId) => Boolean(db.get('SELECT 1 FROM video_files WHERE movie_id = ? UNION SELECT 1 FROM episodes WHERE movie_id = ? LIMIT 1', movieId, movieId));

async function deleteMovieFiles(movieId, extraKeys = []) {
  const keys = [
    ...db.all('SELECT storage_key AS k FROM video_files WHERE movie_id = ?', movieId).map((r) => r.k),
    ...db.all('SELECT storage_key AS k FROM subtitles WHERE movie_id = ?', movieId).map((r) => r.k),
    ...extraKeys,
  ].filter(Boolean);
  return keys;
}
async function removeKeys(keys) {
  for (const k of keys) { try { await media.removeKey(k); } catch (err) { console.error('[storage] could not remove', k, err.message); } }
}

// Chunked upload sessions: create, PUT chunks at an offset, complete. Survives flaky connections and
// works behind proxies/CDNs that cap request sizes (e.g. 100 MB on Cloudflare).
const UPLOAD_KINDS = {
  video: { max: () => config.maxVideoBytes, exts: ['mp4', 'm4v', 'webm', 'mov', 'mkv'] },
  image: { max: () => config.maxImageBytes, exts: ['jpg', 'jpeg', 'png', 'webp'] },
  subtitle: { max: () => config.maxSubtitleBytes, exts: ['vtt', 'srt'] },
};
const uploadPath = (id) => path.join(config.tmpDir, 'uploads', `${id}.part`);
const locks = new Set();
function getUpload(req) {
  const id = String(req.params.id || '');
  if (!/^[a-f0-9]{32}$/.test(id)) throw new HttpError(404, 'Upload not found.');
  const u = db.get('SELECT * FROM uploads WHERE id = ? AND admin_id = ?', id, req.admin.id);
  if (!u) throw new HttpError(404, 'Upload not found. Start the upload again.');
  return { ...u, meta: JSON.parse(u.meta) };
}
async function dropUpload(u) {
  db.run('DELETE FROM uploads WHERE id = ?', u.id);
  await fsp.rm(uploadPath(u.id), { force: true });
}
setInterval(async () => {
  for (const u of db.all("SELECT id FROM uploads WHERE updated_at < datetime('now', '-1 day')")) await dropUpload(u);
}, 3600_000).unref();

async function finishVideo(req, u, file, sniffed) {
  const { meta } = u;
  const movie = getMovie(meta.movieId);
  let info = null;
  if (media.ffmpegAvailable()) {
    info = await media.probe(file);
    if (!info || info.noVideo) throw new HttpError(415, 'We couldn’t read a video stream from this file. Export it again as MP4 (H.264) and retry.');
  }
  const width = info ? info.width : meta.clientWidth || null;
  const height = info ? info.height : meta.clientHeight || null;
  const duration = (info && info.duration) || meta.clientDuration || null;
  const quality = meta.quality || (width || height ? qualityFromDims(width, height) : '1080p');
  const key = media.newKey('videos', sniffed.ext, movie.id);
  await media.moveIntoStorage(file, key);
  const purpose = meta.purpose === 'trailer' ? 'trailer' : 'main';
  const id = db.run(`INSERT INTO video_files (movie_id, episode_id, purpose, quality, storage_key, original_name, mime, size_bytes,
      duration_seconds, width, height, video_codec, audio_codec) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  movie.id, meta.episodeId || null, purpose, quality, key, u.original_name.slice(0, 200), sniffed.mime, u.size_bytes,
  duration, width, height, info ? info.videoCodec : null, info ? info.audioCodec : null).id;
  if (purpose === 'main' && duration) {
    const mins = Math.max(1, Math.round(duration / 60));
    if (meta.episodeId) db.run('UPDATE episodes SET duration_minutes = COALESCE(duration_minutes, ?) WHERE id = ?', mins, meta.episodeId);
    else db.run('UPDATE movies SET duration_minutes = COALESCE(duration_minutes, ?) WHERE id = ?', mins, movie.id);
  }
  db.run('UPDATE movies SET updated_at = ? WHERE id = ?', db.now(), movie.id);
  const row = db.get('SELECT * FROM video_files WHERE id = ?', id);
  const queued = await jobs.planAfterUpload(row, info, sniffed.ext, { autoDerive: isOn('auto_generate_qualities') });
  audit(req, `uploaded ${purpose === 'trailer' ? 'a trailer' : `a ${quality} video`} for`, 'movie', movie.id, movie.title);
  return { file: { id, quality, size: u.size_bytes }, jobs: queued.length };
}

async function finishImage(req, u, file, sniffed) {
  const movie = getMovie(u.meta.movieId);
  const col = u.meta.target === 'backdrop' ? 'backdrop_key' : 'poster_key';
  const key = media.newKey('images', sniffed.ext);
  await media.moveIntoStorage(file, key);
  db.run(`UPDATE movies SET ${col} = ?, updated_at = ? WHERE id = ?`, key, db.now(), movie.id);
  if (movie[col]) await media.removeKey(movie[col]);
  audit(req, `uploaded a new ${u.meta.target} for`, 'movie', movie.id, movie.title);
  return { url: `/media/img/${key}` };
}

async function finishSubtitle(req, u, file, sniffed) {
  const movie = getMovie(u.meta.movieId);
  const content = await fsp.readFile(file, 'utf8');
  const vtt = sniffed.format === 'srt' ? media.srtToVtt(content) : media.cleanVtt(content);
  const key = media.newKey('subtitles', 'vtt', movie.id);
  const dest = media.keyPath(key);
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  await fsp.writeFile(dest, vtt, 'utf8');
  await fsp.rm(file, { force: true });
  const episodeId = u.meta.episodeId || null;
  const first = !db.get('SELECT 1 FROM subtitles WHERE movie_id = ? AND episode_id IS ?', movie.id, episodeId);
  const id = db.run('INSERT INTO subtitles (movie_id, episode_id, language, label, storage_key, is_default) VALUES (?, ?, ?, ?, ?, ?)',
    movie.id, episodeId, u.meta.language, u.meta.label, key, first).id;
  audit(req, `added ${u.meta.label} subtitles to`, 'movie', movie.id, movie.title);
  return { subtitle: { id } };
}

const dashCache = { at: 0, storage: 0 };
async function storageUsed() {
  if (Date.now() - dashCache.at > 300_000) { dashCache.storage = await media.dirSize(config.storageDir); dashCache.at = Date.now(); }
  return dashCache.storage;
}

function lastNDays(n) {
  const out = [];
  for (let i = n - 1; i >= 0; i--) out.push(new Date(Date.now() - i * 86400_000).toISOString().slice(0, 10));
  return out;
}

module.exports = (router) => {
  // ---------- Auth ----------
  router.get('/admin/login', (req, res) => {
    if (req.admin) return redirect(res, '/admin');
    if (getSetupToken()) return sendHtml(req, res, 200, views.shell(req, { title: 'Set up', bare: true, body: require('../lib/html').html`<div class="adm-auth"><div class="panel"><h1>No admin account yet</h1><p class="muted">Open the setup link printed in the server log when the app started, or run <code>npm run create-admin</code> on the server.</p></div></div>` }));
    sendHtml(req, res, 200, views.login(req, { next: safeNext(req.query.next, '/admin'), notice: req.query.reason === 'timeout' ? 'Your session ended. Log in again.' : '' }));
  });

  router.post('/admin/api/login', async (req, res) => {
    const ipHit = loginIp.hit(req.ip);
    if (!ipHit.ok) throw new HttpError(429, 'Too many attempts. Wait 15 minutes and try again.');
    const body = await readJson(req);
    const email = String(body.email || '').trim().toLowerCase().slice(0, 200);
    const password = String(body.password || '');
    if (!email || !password) throw new HttpError(422, 'Enter your email and password.');
    if (!loginEmail.hit(email).ok) throw new HttpError(429, 'Too many failed attempts for this account. Wait 15 minutes.');
    const a = db.get('SELECT id, password_hash, status FROM admins WHERE email = ?', email);
    const ok = a ? await verifyPassword(password, a.password_hash) : await dummyVerify(password);
    if (!ok || a.status !== 'active') throw new HttpError(401, a && ok ? 'This admin account is disabled.' : 'That email and password don’t match an admin account.');
    loginEmail.reset(email);
    db.run('UPDATE admins SET last_login_at = ? WHERE id = ?', db.now(), a.id);
    auth.createSession(req, res, 'admin', a.id);
    req.admin = { id: a.id };
    audit(req, 'logged in');
    sendJson(req, res, 200, { ok: true });
  });

  router.post('/admin/api/logout', (req, res) => {
    auth.destroySession(req, res, 'admin');
    sendJson(req, res, 200, { ok: true, redirect: '/admin/login' });
  });

  router.get('/admin/setup', (req, res) => {
    const token = getSetupToken();
    if (!token) return redirect(res, '/admin/login');
    if (!safeEqual(req.query.token, token)) throw new HttpError(404, 'Not found');
    sendHtml(req, res, 200, views.setup(req, { token: req.query.token }));
  });

  router.post('/admin/api/setup', async (req, res) => {
    const token = getSetupToken();
    const body = await readJson(req);
    if (!token || !safeEqual(body.token, token)) throw new HttpError(403, 'This setup link is no longer valid.');
    const name = text(body, 'name', { required: true, max: 80, label: 'Name' });
    const email = text(body, 'email', { required: true, max: 200, label: 'Email' }).toLowerCase();
    if (!isEmail(email)) throw fieldError('email', 'Enter a valid email address.');
    if (String(body.password || '').length < 10) throw fieldError('password', 'Use at least 10 characters.');
    const id = db.run("INSERT INTO admins (email, name, password_hash, role) VALUES (?, ?, ?, 'superadmin')", email, name, await hashPassword(body.password)).id;
    setupToken = null;
    auth.createSession(req, res, 'admin', id);
    req.admin = { id };
    audit(req, 'created the first admin account');
    sendJson(req, res, 201, { ok: true });
  });

  // ---------- Dashboard ----------
  router.get('/admin', page(null), async (req, res) => {
    const days = lastNDays(30);
    const since = `${days[0]} 00:00:00`;
    const views30 = new Map(db.all('SELECT substr(created_at, 1, 10) AS d, COUNT(*) AS n FROM movie_views WHERE created_at >= ? GROUP BY d', since).map((r) => [r.d, r.n]));
    const dl30 = new Map(db.all("SELECT substr(completed_at, 1, 10) AS d, COUNT(*) AS n FROM downloads WHERE status = 'completed' AND completed_at >= ? GROUP BY d", since).map((r) => [r.d, r.n]));
    const t = db.get(`SELECT
      (SELECT COUNT(*) FROM movies) AS movies,
      (SELECT COUNT(*) FROM movies WHERE status = 'published') AS published,
      (SELECT COUNT(*) FROM users) AS users,
      (SELECT COUNT(*) FROM users WHERE created_at >= datetime('now','-7 days')) AS newUsers,
      (SELECT COALESCE(SUM(view_count), 0) FROM movies) AS views,
      (SELECT COUNT(*) FROM downloads WHERE status = 'completed') AS downloads,
      (SELECT COUNT(*) FROM video_files) AS videoFiles`);
    const d = {
      totals: {
        ...t, drafts: t.movies - t.published,
        views30: [...views30.values()].reduce((a, b) => a + b, 0),
        downloads30: [...dl30.values()].reduce((a, b) => a + b, 0),
        storage: await storageUsed(),
      },
      chart: days.map((day) => ({ day, views: views30.get(day) || 0, downloads: dl30.get(day) || 0 })),
      top: db.all('SELECT id, title, poster_key, view_count, download_count, rating_avg, rating_count FROM movies ORDER BY view_count DESC, download_count DESC LIMIT 8'),
      recentUsers: db.all('SELECT u.email, u.created_at, p.display_name, p.avatar_key FROM users u JOIN user_profiles p ON p.user_id = u.id ORDER BY u.created_at DESC, u.id DESC LIMIT 8'),
      jobs: db.all(`SELECT j.*, m.title FROM transcode_jobs j JOIN movies m ON m.id = j.movie_id
        WHERE j.status IN ('queued','running') OR (j.status = 'failed' AND j.finished_at >= datetime('now','-1 day')) ORDER BY j.id DESC LIMIT 10`),
      audit: db.all('SELECT l.*, a.name AS admin_name FROM audit_log l LEFT JOIN admins a ON a.id = l.admin_id ORDER BY l.id DESC LIMIT 12'),
    };
    sendHtml(req, res, 200, views.dashboard(req, d));
  });

  // ---------- Titles ----------
  router.get('/admin/movies', page('content'), (req, res) => {
    const { page: p, perPage, offset } = pageInfo(req.query, 30);
    const q = String(req.query.q || '').trim().slice(0, 100);
    const status = ['published', 'draft'].includes(req.query.status) ? req.query.status : '';
    const type = ['movie', 'series'].includes(req.query.type) ? req.query.type : '';
    const sort = ['views', 'title'].includes(req.query.sort) ? req.query.sort : '';
    const where = ['1=1'];
    const params = [];
    if (q) { where.push("m.title LIKE ? ESCAPE '\\'"); params.push(`%${escapeLike(q)}%`); }
    if (status) { where.push('m.status = ?'); params.push(status); }
    if (type) { where.push('m.type = ?'); params.push(type); }
    const order = sort === 'views' ? 'm.view_count DESC' : sort === 'title' ? 'm.title COLLATE NOCASE' : 'm.updated_at DESC, m.id DESC';
    const total = db.get(`SELECT COUNT(*) AS n FROM movies m WHERE ${where.join(' AND ')}`, ...params).n;
    const items = db.all(`SELECT m.*, (SELECT COUNT(*) FROM video_files f WHERE f.movie_id = m.id AND f.purpose = 'main') AS file_count,
        (SELECT COUNT(*) FROM episodes e WHERE e.movie_id = m.id) AS episode_count
      FROM movies m WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`, ...params, perPage, offset);
    sendHtml(req, res, 200, views.moviesList(req, { items, total, q, status, type, sort, page: p, perPage }));
  });

  const formData = (movie) => ({
    movie,
    genres: db.all('SELECT id, name FROM genres ORDER BY name'),
    categories: db.all('SELECT id, name FROM categories ORDER BY sort_order, id'),
    selectedGenres: new Set(movie ? db.all('SELECT genre_id FROM movie_genres WHERE movie_id = ?', movie.id).map((r) => r.genre_id) : []),
    selectedCats: new Set(movie ? db.all('SELECT category_id FROM movie_categories WHERE movie_id = ?', movie.id).map((r) => r.category_id) : []),
    credits: movie ? catalog.creditsFor(movie.id) : null,
  });

  router.get('/admin/movies/new', page('content'), (req, res) => {
    sendHtml(req, res, 200, views.shell(req, { title: 'Add a title', active: 'movies', body: views.movieForm(req, formData(null)) }));
  });

  const fileRows = (movieId, episodeId, purpose) => {
    const rows = db.all('SELECT * FROM video_files WHERE movie_id = ? AND episode_id IS ? AND purpose = ? ORDER BY height DESC, id', movieId, episodeId, purpose);
    const have = new Set(rows.map((f) => f.quality));
    return rows.map((f) => ({
      ...f,
      web_ok: f.mime === 'video/mp4' && (!f.video_codec || f.video_codec === 'h264'),
      can_derive: [1080, 720, 480].some((h) => h < (parseInt(f.quality, 10) || 0) && !have.has(`${h}p`)),
    }));
  };
  const jobRows = (movieId, episodeId) => db.all(`SELECT j.* FROM transcode_jobs j JOIN video_files f ON f.id = j.source_file_id
    WHERE j.movie_id = ? AND f.episode_id IS ? AND (j.status IN ('queued','running') OR j.finished_at >= datetime('now','-1 hour')) ORDER BY j.id DESC`, movieId, episodeId);

  router.get('/admin/movies/:id', page('content'), (req, res) => {
    const movie = getMovie(req.params.id);
    movie.locked_type = hasMedia(movie.id);
    const episodes = catalog.episodesFor(movie.id).list;
    const last = episodes[episodes.length - 1];
    sendHtml(req, res, 200, views.movieEdit(req, {
      ...formData(movie),
      files: fileRows(movie.id, null, 'main'),
      trailers: fileRows(movie.id, null, 'trailer'),
      subs: db.all('SELECT * FROM subtitles WHERE movie_id = ? AND episode_id IS NULL ORDER BY label', movie.id),
      jobs: jobRows(movie.id, null),
      episodes,
      nextEpisode: last ? { season: last.season_number, episode: last.episode_number + 1 } : { season: 1, episode: 1 },
      ffmpeg: media.ffmpegAvailable(),
      maxVideo: fmtBytes(config.maxVideoBytes),
    }));
  });

  router.get('/admin/movies/:id/episodes/:eid', page('content'), (req, res) => {
    const movie = getMovie(req.params.id);
    const episode = db.get('SELECT * FROM episodes WHERE id = ? AND movie_id = ?', toId(req.params.eid), movie.id);
    if (!episode) throw new HttpError(404, 'Episode not found');
    sendHtml(req, res, 200, views.episodeEdit(req, {
      movie, episode,
      files: fileRows(movie.id, episode.id, 'main'),
      subs: db.all('SELECT * FROM subtitles WHERE movie_id = ? AND episode_id = ? ORDER BY label', movie.id, episode.id),
      jobs: jobRows(movie.id, episode.id),
      ffmpeg: media.ffmpegAvailable(),
      maxVideo: fmtBytes(config.maxVideoBytes),
    }));
  });

  router.post('/admin/api/movies', api('content'), async (req, res) => {
    const b = readMovieBody(await readJson(req));
    const id = db.tx(() => {
      const slug = uniqueSlug(b.title, (s) => Boolean(db.get('SELECT 1 FROM movies WHERE slug = ?', s)));
      const newId = db.run(`INSERT INTO movies (slug, type, title, tagline, description, release_date, release_year, duration_minutes,
          content_rating, language, country, trailer_url, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      slug, b.type, b.title, b.tagline, b.description, b.release_date, b.release_year, b.duration_minutes,
      b.content_rating, b.language, b.country, b.trailer_url, req.admin.id).id;
      setGenres(newId, b.genres);
      setCategories(newId, b.categories);
      setCredits(newId, b.cast, b.directors);
      return newId;
    });
    audit(req, 'created', 'movie', id, b.title);
    sendJson(req, res, 201, { ok: true, id, redirect: `/admin/movies/${id}?created=1` });
  });

  router.put('/admin/api/movies/:id', api('content'), async (req, res) => {
    const movie = getMovie(req.params.id);
    const body = await readJson(req);
    const b = readMovieBody(body, movie);
    let slug = movie.slug;
    if (body.slug != null && String(body.slug).trim() && String(body.slug).trim() !== movie.slug) {
      const want = slugify(body.slug);
      if (db.get('SELECT 1 FROM movies WHERE slug = ? AND id != ?', want, movie.id)) throw fieldError('slug', 'Another title already uses this web address.');
      slug = want;
    }
    db.tx(() => {
      db.run(`UPDATE movies SET slug = ?, type = ?, title = ?, tagline = ?, description = ?, release_date = ?, release_year = ?,
          duration_minutes = ?, content_rating = ?, language = ?, country = ?, trailer_url = ?, updated_at = ? WHERE id = ?`,
      slug, b.type, b.title, b.tagline, b.description, b.release_date, b.release_year, b.duration_minutes,
      b.content_rating, b.language, b.country, b.trailer_url, db.now(), movie.id);
      setGenres(movie.id, b.genres);
      setCategories(movie.id, b.categories);
      setCredits(movie.id, b.cast, b.directors);
    });
    audit(req, 'edited', 'movie', movie.id, b.title);
    sendJson(req, res, 200, { ok: true, slug });
  });

  router.post('/admin/api/movies/:id/status', api('content'), async (req, res) => {
    const movie = getMovie(req.params.id);
    const { status } = await readJson(req);
    if (status === 'published') {
      if (!isReady(movie)) throw new HttpError(422, movie.type === 'series' ? 'Add an episode with a video before publishing.' : 'Upload a video before publishing.');
      db.run("UPDATE movies SET status = 'published', published_at = COALESCE(published_at, ?), updated_at = ? WHERE id = ?", db.now(), db.now(), movie.id);
      onPublished(movie.id);
      audit(req, 'published', 'movie', movie.id, movie.title);
    } else if (status === 'draft') {
      db.run("UPDATE movies SET status = 'draft', updated_at = ? WHERE id = ?", db.now(), movie.id);
      audit(req, 'unpublished', 'movie', movie.id, movie.title);
    } else throw new HttpError(422, 'Unknown status.');
    sendJson(req, res, 200, { ok: true, status });
  });

  router.post('/admin/api/movies/:id/downloads', api('content'), async (req, res) => {
    const movie = getMovie(req.params.id);
    const { enabled } = await readJson(req);
    db.run('UPDATE movies SET download_enabled = ?, updated_at = ? WHERE id = ?', flag(enabled), db.now(), movie.id);
    audit(req, flag(enabled) ? 'turned on downloads for' : 'turned off downloads for', 'movie', movie.id, movie.title);
    sendJson(req, res, 200, { ok: true, enabled: flag(enabled) });
  });

  router.delete('/admin/api/movies/:id', api('content'), async (req, res) => {
    const movie = getMovie(req.params.id);
    const keys = await deleteMovieFiles(movie.id, [movie.poster_key, movie.backdrop_key]);
    db.run('DELETE FROM movies WHERE id = ?', movie.id);
    await removeKeys(keys);
    for (const dir of ['videos', 'subtitles']) await fsp.rm(path.join(config.storageDir, dir, String(movie.id)), { recursive: true, force: true });
    audit(req, 'deleted', 'movie', movie.id, movie.title);
    sendJson(req, res, 200, { ok: true });
  });

  // ---------- Episodes ----------
  function readEpisode(body) {
    return {
      season: integer(body, 'season', { required: true, min: 1, max: 100, label: 'Season' }),
      episode: integer(body, 'episode', { required: true, min: 1, max: 999, label: 'Episode number' }),
      title: text(body, 'title', { required: true, max: 200, label: 'Episode title' }),
      description: text(body, 'description', { max: 2000 }),
      duration: integer(body, 'duration_minutes', { min: 1, max: 600, label: 'Runtime' }),
    };
  }
  router.post('/admin/api/movies/:id/episodes', api('content'), async (req, res) => {
    const movie = getMovie(req.params.id);
    if (movie.type !== 'series') throw new HttpError(422, 'Episodes can only be added to a series.');
    const e = readEpisode(await readJson(req));
    if (db.get('SELECT 1 FROM episodes WHERE movie_id = ? AND season_number = ? AND episode_number = ?', movie.id, e.season, e.episode)) throw fieldError('episode', `Season ${e.season} already has an episode ${e.episode}.`);
    const id = db.run('INSERT INTO episodes (movie_id, season_number, episode_number, title, description, duration_minutes) VALUES (?, ?, ?, ?, ?, ?)',
      movie.id, e.season, e.episode, e.title, e.description, e.duration).id;
    db.run('UPDATE movies SET updated_at = ? WHERE id = ?', db.now(), movie.id);
    audit(req, `added S${e.season}:E${e.episode} to`, 'movie', movie.id, movie.title);
    sendJson(req, res, 201, { ok: true, id, redirect: `/admin/movies/${movie.id}/episodes/${id}` });
  });
  router.put('/admin/api/episodes/:id', api('content'), async (req, res) => {
    const ep = db.get('SELECT * FROM episodes WHERE id = ?', toId(req.params.id));
    if (!ep) throw new HttpError(404, 'Episode not found.');
    const e = readEpisode(await readJson(req));
    if (db.get('SELECT 1 FROM episodes WHERE movie_id = ? AND season_number = ? AND episode_number = ? AND id != ?', ep.movie_id, e.season, e.episode, ep.id)) throw fieldError('episode', `Season ${e.season} already has an episode ${e.episode}.`);
    db.run('UPDATE episodes SET season_number = ?, episode_number = ?, title = ?, description = ?, duration_minutes = ? WHERE id = ?', e.season, e.episode, e.title, e.description, e.duration, ep.id);
    sendJson(req, res, 200, { ok: true });
  });
  router.delete('/admin/api/episodes/:id', api('content'), async (req, res) => {
    const ep = db.get('SELECT * FROM episodes WHERE id = ?', toId(req.params.id));
    if (!ep) throw new HttpError(404, 'Episode not found.');
    const keys = [...db.all('SELECT storage_key AS k FROM video_files WHERE episode_id = ?', ep.id), ...db.all('SELECT storage_key AS k FROM subtitles WHERE episode_id = ?', ep.id)].map((r) => r.k);
    db.tx(() => {
      db.run('DELETE FROM episodes WHERE id = ?', ep.id);
      db.run('DELETE FROM watch_history WHERE episode_id = ?', ep.id);
    });
    await removeKeys(keys);
    audit(req, `deleted S${ep.season_number}:E${ep.episode_number} from`, 'movie', ep.movie_id);
    sendJson(req, res, 200, { ok: true });
  });

  // ---------- Uploads ----------
  router.post('/admin/api/uploads', api('content'), async (req, res) => {
    const b = await readJson(req);
    const kind = UPLOAD_KINDS[b.kind];
    if (!kind) throw new HttpError(422, 'Unknown upload type.');
    const name = String(b.name || '').slice(0, 255);
    const ext = (name.split('.').pop() || '').toLowerCase();
    if (!kind.exts.includes(ext)) throw new HttpError(415, `Use one of these file types: ${kind.exts.join(', ')}.`);
    const size = Number(b.size);
    if (!Number.isInteger(size) || size <= 0) throw new HttpError(422, 'That file is empty.');
    if (size > kind.max()) throw new HttpError(413, `That file is larger than the ${fmtBytes(kind.max())} limit.`);
    const movie = getMovie(b.movieId);
    const meta = { movieId: movie.id };
    if (b.episodeId) {
      const ep = db.get('SELECT id FROM episodes WHERE id = ? AND movie_id = ?', toId(b.episodeId), movie.id);
      if (!ep) throw new HttpError(404, 'Episode not found.');
      meta.episodeId = ep.id;
    }
    if (b.kind === 'video') {
      meta.purpose = b.purpose === 'trailer' ? 'trailer' : 'main';
      if (meta.purpose === 'main' && movie.type === 'series' && !meta.episodeId) throw new HttpError(422, 'Upload series videos from an episode’s page.');
      if (meta.purpose === 'trailer') delete meta.episodeId;
      if (b.quality && !QUALITIES.includes(b.quality)) throw new HttpError(422, 'Unknown quality.');
      meta.quality = b.quality || null;
      const num = (v, max) => { const n = Number(v); return Number.isFinite(n) && n > 0 && n < max ? n : null; };
      meta.clientDuration = num(b.clientDuration, 86400);
      meta.clientWidth = num(b.clientWidth, 10000);
      meta.clientHeight = num(b.clientHeight, 10000);
    } else if (b.kind === 'image') {
      if (!['poster', 'backdrop'].includes(b.target)) throw new HttpError(422, 'Choose poster or backdrop.');
      meta.target = b.target;
    } else {
      const language = String(b.language || 'en').trim().toLowerCase().slice(0, 12);
      if (!/^[a-z]{2,3}(-[a-z0-9]{2,8})?$/.test(language)) throw new HttpError(422, 'Use a language code like en, fr or pt-br.');
      meta.language = language;
      meta.label = String(b.label || '').trim().slice(0, 40) || language.toUpperCase();
    }
    const id = crypto.randomBytes(16).toString('hex');
    await fsp.writeFile(uploadPath(id), Buffer.alloc(0));
    db.run('INSERT INTO uploads (id, admin_id, kind, original_name, size_bytes, meta) VALUES (?, ?, ?, ?, ?, ?)', id, req.admin.id, b.kind, name, size, JSON.stringify(meta));
    sendJson(req, res, 201, { id, chunkSize: config.uploadChunkBytes });
  });

  router.get('/admin/api/uploads/:id', api('content'), (req, res) => {
    const u = getUpload(req);
    sendJson(req, res, 200, { received: u.received_bytes, size: u.size_bytes });
  });

  router.put('/admin/api/uploads/:id', api('content'), async (req, res) => {
    const u = getUpload(req);
    const offset = Number(req.headers['upload-offset']);
    const len = Number(req.headers['content-length']);
    if (offset !== u.received_bytes) throw new HttpError(409, 'Upload offset mismatch.', { received: u.received_bytes });
    if (!Number.isInteger(len) || len <= 0) throw new HttpError(411, 'Send each chunk with a Content-Length.');
    if (len > config.uploadChunkBytes || offset + len > u.size_bytes) throw new HttpError(413, 'Chunk too large.');
    if (locks.has(u.id)) throw new HttpError(409, 'This upload is already receiving a chunk.', { received: u.received_bytes });
    locks.add(u.id);
    try {
      const written = await new Promise((resolve, reject) => {
        const out = fs.createWriteStream(uploadPath(u.id), { flags: 'r+', start: offset });
        let count = 0;
        req.on('data', (c) => { count += c.length; if (count > len) { req.destroy(); out.destroy(); reject(new HttpError(400, 'Chunk longer than declared.')); } });
        req.on('aborted', () => { out.destroy(); reject(new HttpError(400, 'Chunk upload interrupted.')); });
        out.on('finish', () => resolve(count));
        out.on('error', reject);
        req.pipe(out);
      });
      if (written !== len) {
        await fsp.truncate(uploadPath(u.id), offset);
        throw new HttpError(400, 'Chunk incomplete. Retry it.', { received: offset });
      }
      db.run('UPDATE uploads SET received_bytes = ?, updated_at = ? WHERE id = ?', offset + written, db.now(), u.id);
      sendJson(req, res, 200, { received: offset + written });
    } catch (err) {
      try { await fsp.truncate(uploadPath(u.id), offset); } catch { /* ignore */ }
      throw err;
    } finally {
      locks.delete(u.id);
    }
  });

  router.delete('/admin/api/uploads/:id', api('content'), async (req, res) => {
    await dropUpload(getUpload(req));
    sendJson(req, res, 200, { ok: true });
  });

  router.post('/admin/api/uploads/:id/complete', api('content'), async (req, res) => {
    const u = getUpload(req);
    if (u.received_bytes !== u.size_bytes) throw new HttpError(409, 'The upload is not finished yet.', { received: u.received_bytes });
    const file = uploadPath(u.id);
    const stat = await fsp.stat(file);
    if (stat.size !== u.size_bytes) throw new HttpError(409, 'The uploaded file is incomplete. Upload it again.');
    let result;
    try {
      const sniffed = await media.sniff(file);
      const expected = u.kind === 'image' ? 'image' : u.kind === 'subtitle' ? 'subtitle' : 'video';
      if (!sniffed || sniffed.kind !== expected) {
        throw new HttpError(415, expected === 'image' ? 'That file isn’t a JPG, PNG or WebP image.' : expected === 'subtitle' ? 'That file isn’t a WebVTT (.vtt) or SubRip (.srt) subtitle file.' : 'That file isn’t a supported video (MP4, WebM, MOV or MKV).');
      }
      if (u.kind === 'video') result = await finishVideo(req, u, file, sniffed);
      else if (u.kind === 'image') result = await finishImage(req, u, file, sniffed);
      else result = await finishSubtitle(req, u, file, sniffed);
    } finally {
      db.run('DELETE FROM uploads WHERE id = ?', u.id);
      await fsp.rm(file, { force: true });
    }
    sendJson(req, res, 200, { ok: true, ...result });
  });

  // ---------- Video files, subtitles, jobs ----------
  const getFile = (id) => {
    const f = db.get('SELECT * FROM video_files WHERE id = ?', toId(id));
    if (!f) throw new HttpError(404, 'File not found.');
    return f;
  };
  router.patch('/admin/api/video-files/:id', api('content'), async (req, res) => {
    const f = getFile(req.params.id);
    const b = await readJson(req);
    if (b.quality != null) {
      if (!QUALITIES.includes(b.quality)) throw new HttpError(422, 'Unknown quality.');
      db.run('UPDATE video_files SET quality = ? WHERE id = ?', b.quality, f.id);
    }
    if (b.downloadable != null) db.run('UPDATE video_files SET downloadable = ? WHERE id = ?', flag(b.downloadable), f.id);
    sendJson(req, res, 200, { ok: true });
  });
  router.delete('/admin/api/video-files/:id', api('content'), async (req, res) => {
    const f = getFile(req.params.id);
    const movie = getMovie(f.movie_id);
    if (f.purpose === 'main' && movie.status === 'published') {
      const others = db.get("SELECT COUNT(*) AS n FROM video_files WHERE movie_id = ? AND purpose = 'main' AND id != ?", movie.id, f.id).n;
      if (!others) throw new HttpError(422, 'This is the last video of a published title. Unpublish the title first.');
    }
    db.run('DELETE FROM video_files WHERE id = ?', f.id);
    await media.removeKey(f.storage_key);
    audit(req, `deleted a ${f.quality} file from`, 'movie', movie.id, movie.title);
    sendJson(req, res, 200, { ok: true });
  });
  router.post('/admin/api/video-files/:id/derive', api('content'), (req, res) => {
    const f = getFile(req.params.id);
    if (!media.ffmpegAvailable()) throw new HttpError(422, 'Install ffmpeg on the server to create quality versions.');
    const queued = jobs.deriveLower(f);
    jobs.kick();
    if (!queued.length) throw new HttpError(422, 'All lower qualities already exist or are being created.');
    sendJson(req, res, 200, { ok: true, queued: queued.length });
  });
  router.get('/admin/api/movies/:id/jobs', api('content'), (req, res) => {
    const movie = getMovie(req.params.id);
    sendJson(req, res, 200, { jobs: db.all("SELECT id, status, progress, mode, target_height, error FROM transcode_jobs WHERE movie_id = ? AND (status IN ('queued','running') OR finished_at >= datetime('now','-1 hour')) ORDER BY id DESC", movie.id) });
  });
  router.post('/admin/api/jobs/:id/cancel', api('content'), (req, res) => {
    sendJson(req, res, 200, { ok: jobs.cancelJob(toId(req.params.id)) });
  });
  router.delete('/admin/api/subtitles/:id', api('content'), async (req, res) => {
    const s = db.get('SELECT * FROM subtitles WHERE id = ?', toId(req.params.id));
    if (!s) throw new HttpError(404, 'Subtitles not found.');
    db.run('DELETE FROM subtitles WHERE id = ?', s.id);
    await media.removeKey(s.storage_key);
    sendJson(req, res, 200, { ok: true });
  });
  router.post('/admin/api/subtitles/:id/default', api('content'), (req, res) => {
    const s = db.get('SELECT * FROM subtitles WHERE id = ?', toId(req.params.id));
    if (!s) throw new HttpError(404, 'Subtitles not found.');
    db.tx(() => {
      db.run('UPDATE subtitles SET is_default = 0 WHERE movie_id = ? AND episode_id IS ?', s.movie_id, s.episode_id);
      db.run('UPDATE subtitles SET is_default = 1 WHERE id = ?', s.id);
    });
    sendJson(req, res, 200, { ok: true });
  });

  // ---------- Preview (admins can play drafts) ----------
  router.get('/admin/preview/:id', page('content'), (req, res) => {
    const movie = getMovie(req.params.id);
    const epId = req.query.ep ? toId(req.query.ep) : null;
    const episode = epId ? db.get('SELECT * FROM episodes WHERE id = ? AND movie_id = ?', epId, movie.id) : null;
    const fileId = req.query.file ? toId(req.query.file) : null;
    let sources = fileId ? db.all('SELECT * FROM video_files WHERE id = ? AND movie_id = ?', fileId, movie.id) : catalog.sourcesFor(movie.id, episode ? episode.id : null);
    if (!sources.length) throw new HttpError(404, 'No video to preview yet.');
    sources = sources.map((s) => ({ id: s.id, quality: s.quality, label: qualityLabel(s.quality), height: s.height || parseInt(s.quality, 10), url: `/admin/media/stream/${s.id}` }));
    const subs = catalog.subtitlesFor(movie.id, episode ? episode.id : null).map((s) => ({ id: s.id, label: s.label, lang: s.language, url: `/admin/media/subtitles/${s.id}.vtt`, default: Boolean(s.is_default) }));
    const backUrl = episode ? `/admin/movies/${movie.id}/episodes/${episode.id}` : `/admin/movies/${movie.id}`;
    sendHtml(req, res, 200, publicViews.watch(req, {
      movie, episode, sources, subtitles: subs, next: null, backUrl,
      poster: movie.backdrop_key ? `/media/img/${movie.backdrop_key}` : '',
      playerData: { movieId: movie.id, episodeId: episode ? episode.id : null, title: movie.title, preview: true, resume: 0, duration: 0, sources, subtitles: subs, next: null, backUrl },
    }));
  });
  router.get('/admin/media/stream/:id', api('content'), (req, res) => {
    const f = getFile(req.params.id);
    media.serveFile(req, res, media.keyPath(f.storage_key), { mime: f.mime });
  });
  router.get('/admin/media/subtitles/:file', api('content'), (req, res) => {
    const m = /^(\d+)\.vtt$/.exec(req.params.file);
    const s = m && db.get('SELECT storage_key FROM subtitles WHERE id = ?', Number(m[1]));
    if (!s) throw new HttpError(404, 'Not found');
    media.serveFile(req, res, media.keyPath(s.storage_key), { mime: 'text/vtt; charset=utf-8' });
  });

  // ---------- Categories and genres ----------
  router.get('/admin/categories', page('content'), (req, res) => {
    sendHtml(req, res, 200, views.categoriesPage(req, {
      categories: db.all('SELECT c.*, (SELECT COUNT(*) FROM movie_categories mc WHERE mc.category_id = c.id) AS pinned FROM categories c ORDER BY c.sort_order, c.id'),
      genres: db.all('SELECT g.*, (SELECT COUNT(*) FROM movie_genres mg WHERE mg.genre_id = g.id) AS count FROM genres g ORDER BY g.name'),
    }));
  });
  router.get('/admin/categories/:id', page('content'), (req, res) => {
    const c = db.get('SELECT * FROM categories WHERE id = ?', toId(req.params.id));
    if (!c) throw new HttpError(404, 'Section not found');
    const pinned = db.all('SELECT m.id, m.title, m.poster_key, m.status FROM movie_categories mc JOIN movies m ON m.id = mc.movie_id WHERE mc.category_id = ? ORDER BY mc.position, m.title', c.id);
    const candidates = db.all('SELECT id, title, status FROM movies WHERE id NOT IN (SELECT movie_id FROM movie_categories WHERE category_id = ?) ORDER BY title COLLATE NOCASE', c.id);
    sendHtml(req, res, 200, views.categoryEdit(req, { category: c, pinned, candidates }));
  });
  router.post('/admin/api/categories', api('content'), async (req, res) => {
    const b = await readJson(req);
    const name = text(b, 'name', { required: true, max: 60, label: 'Name' });
    const rule = RULES.has(b.rule) ? b.rule : 'manual';
    const slug = uniqueSlug(name, (s) => Boolean(db.get('SELECT 1 FROM categories WHERE slug = ?', s)));
    const order = db.get('SELECT COALESCE(MAX(sort_order), 0) + 10 AS o FROM categories').o;
    const id = db.run('INSERT INTO categories (name, slug, rule, sort_order) VALUES (?, ?, ?, ?)', name, slug, rule, order).id;
    audit(req, 'created section', 'category', id, name);
    sendJson(req, res, 201, { ok: true, id });
  });
  router.put('/admin/api/categories/:id', api('content'), async (req, res) => {
    const c = db.get('SELECT * FROM categories WHERE id = ?', toId(req.params.id));
    if (!c) throw new HttpError(404, 'Section not found.');
    const b = await readJson(req);
    const name = b.name != null ? text(b, 'name', { required: true, max: 60, label: 'Name' }) : c.name;
    const description = b.description != null ? text(b, 'description', { max: 200 }) : c.description;
    const rule = b.rule != null ? (RULES.has(b.rule) ? b.rule : c.rule) : c.rule;
    const show = b.show_on_home != null ? flag(b.show_on_home) : Boolean(c.show_on_home);
    const order = b.sort_order != null ? integer(b, 'sort_order', { min: 0, max: 999, label: 'Order' }) : c.sort_order;
    db.run('UPDATE categories SET name = ?, description = ?, rule = ?, show_on_home = ?, sort_order = ? WHERE id = ?', name, description, rule, show, order ?? c.sort_order, c.id);
    sendJson(req, res, 200, { ok: true });
  });
  router.delete('/admin/api/categories/:id', api('content'), (req, res) => {
    const c = db.get('SELECT * FROM categories WHERE id = ?', toId(req.params.id));
    if (!c) throw new HttpError(404, 'Section not found.');
    if (c.is_system) throw new HttpError(422, 'Built-in sections can be hidden but not deleted.');
    db.run('DELETE FROM categories WHERE id = ?', c.id);
    audit(req, 'deleted section', 'category', c.id, c.name);
    sendJson(req, res, 200, { ok: true });
  });
  router.post('/admin/api/categories/:id/pins', api('content'), async (req, res) => {
    const c = db.get('SELECT * FROM categories WHERE id = ?', toId(req.params.id));
    if (!c) throw new HttpError(404, 'Section not found.');
    const { movieId } = await readJson(req);
    const m = getMovie(movieId);
    if (!db.get('SELECT 1 FROM movie_categories WHERE movie_id = ? AND category_id = ?', m.id, c.id)) {
      const pos = db.get('SELECT COALESCE(MAX(position), -1) + 1 AS p FROM movie_categories WHERE category_id = ?', c.id).p;
      db.run('INSERT INTO movie_categories (movie_id, category_id, position) VALUES (?, ?, ?)', m.id, c.id, pos);
    }
    sendJson(req, res, 200, { ok: true });
  });
  router.delete('/admin/api/categories/:id/pins/:movieId', api('content'), (req, res) => {
    db.run('DELETE FROM movie_categories WHERE category_id = ? AND movie_id = ?', toId(req.params.id), toId(req.params.movieId));
    sendJson(req, res, 200, { ok: true });
  });
  router.put('/admin/api/categories/:id/pins', api('content'), async (req, res) => {
    const cid = toId(req.params.id);
    const order = idList((await readJson(req)).order);
    db.tx(() => order.forEach((mid, i) => db.run('UPDATE movie_categories SET position = ? WHERE category_id = ? AND movie_id = ?', i, cid, mid)));
    sendJson(req, res, 200, { ok: true });
  });

  router.post('/admin/api/genres', api('content'), async (req, res) => {
    const name = text(await readJson(req), 'name', { required: true, max: 40, label: 'Name' });
    if (db.get('SELECT 1 FROM genres WHERE name = ?', name)) throw fieldError('name', 'That genre already exists.');
    const slug = uniqueSlug(name, (s) => Boolean(db.get('SELECT 1 FROM genres WHERE slug = ?', s)));
    db.run('INSERT INTO genres (name, slug) VALUES (?, ?)', name, slug);
    sendJson(req, res, 201, { ok: true });
  });
  router.put('/admin/api/genres/:id', api('content'), async (req, res) => {
    const g = db.get('SELECT * FROM genres WHERE id = ?', toId(req.params.id));
    if (!g) throw new HttpError(404, 'Genre not found.');
    const name = text(await readJson(req), 'name', { required: true, max: 40, label: 'Name' });
    if (db.get('SELECT 1 FROM genres WHERE name = ? AND id != ?', name, g.id)) throw fieldError('name', 'That genre already exists.');
    db.run('UPDATE genres SET name = ? WHERE id = ?', name, g.id);
    sendJson(req, res, 200, { ok: true });
  });
  router.delete('/admin/api/genres/:id', api('content'), (req, res) => {
    db.run('DELETE FROM genres WHERE id = ?', toId(req.params.id));
    sendJson(req, res, 200, { ok: true });
  });

  // ---------- Members ----------
  router.get('/admin/users', page('users'), (req, res) => {
    const { page: p, perPage, offset } = pageInfo(req.query, 30);
    const q = String(req.query.q || '').trim().slice(0, 100);
    const status = ['active', 'blocked', 'deactivated'].includes(req.query.status) ? req.query.status : '';
    const role = ['member', 'moderator'].includes(req.query.role) ? req.query.role : '';
    const where = ['1=1'];
    const params = [];
    if (q) { where.push("(u.email LIKE ? ESCAPE '\\' OR p.display_name LIKE ? ESCAPE '\\')"); params.push(`%${escapeLike(q)}%`, `%${escapeLike(q)}%`); }
    if (status) { where.push('u.status = ?'); params.push(status); }
    if (role) { where.push('u.role = ?'); params.push(role); }
    const w = where.join(' AND ');
    const total = db.get(`SELECT COUNT(*) AS n FROM users u JOIN user_profiles p ON p.user_id = u.id WHERE ${w}`, ...params).n;
    const items = db.all(`SELECT u.*, p.display_name, p.avatar_key, (SELECT COUNT(*) FROM movie_views v WHERE v.user_id = u.id) AS views
      FROM users u JOIN user_profiles p ON p.user_id = u.id WHERE ${w} ORDER BY u.created_at DESC, u.id DESC LIMIT ? OFFSET ?`, ...params, perPage, offset);
    sendHtml(req, res, 200, views.usersPage(req, { items, total, q, status, role, page: p, perPage }));
  });
  router.get('/admin/users/:id', page('users'), (req, res) => {
    const u = db.get('SELECT u.*, p.display_name, p.avatar_key, p.bio FROM users u JOIN user_profiles p ON p.user_id = u.id WHERE u.id = ?', toId(req.params.id));
    if (!u) throw new HttpError(404, 'Member not found');
    sendHtml(req, res, 200, views.userDetail(req, {
      u,
      stats: db.get(`SELECT (SELECT COUNT(DISTINCT movie_id) FROM watch_history WHERE user_id = ?) AS watched,
        (SELECT COUNT(*) FROM downloads WHERE user_id = ?) AS downloads, (SELECT COUNT(*) FROM reviews WHERE user_id = ?) AS reviews,
        (SELECT COUNT(*) FROM watchlist WHERE user_id = ?) AS list`, u.id, u.id, u.id, u.id),
      history: db.all('SELECT h.updated_at, m.title, e.title AS episode_title FROM watch_history h JOIN movies m ON m.id = h.movie_id LEFT JOIN episodes e ON e.id = h.episode_id WHERE h.user_id = ? ORDER BY h.updated_at DESC LIMIT 10', u.id),
      downloads: db.all('SELECT d.status, d.quality, m.title FROM downloads d JOIN movies m ON m.id = d.movie_id WHERE d.user_id = ? ORDER BY d.id DESC LIMIT 10', u.id),
      reviews: db.all('SELECT r.*, m.title FROM reviews r JOIN movies m ON m.id = r.movie_id WHERE r.user_id = ? ORDER BY r.updated_at DESC LIMIT 10', u.id),
    }));
  });
  router.patch('/admin/api/users/:id', api('users'), async (req, res) => {
    const u = db.get('SELECT u.id, u.email, u.status, u.role FROM users u WHERE u.id = ?', toId(req.params.id));
    if (!u) throw new HttpError(404, 'Member not found.');
    const b = await readJson(req);
    if (b.role != null) {
      if (!['member', 'moderator'].includes(b.role)) throw new HttpError(422, 'Unknown role.');
      db.run('UPDATE users SET role = ? WHERE id = ?', b.role, u.id);
      audit(req, `changed role to ${b.role} for`, 'user', u.id, u.email);
    }
    if (b.status != null) {
      if (!['active', 'blocked', 'deactivated'].includes(b.status)) throw new HttpError(422, 'Unknown status.');
      db.run('UPDATE users SET status = ? WHERE id = ?', b.status, u.id);
      if (b.status !== 'active') auth.revokeSessions('user', u.id);
      audit(req, `${{ active: 'reactivated', blocked: 'blocked', deactivated: 'deactivated' }[b.status]}`, 'user', u.id, u.email);
    }
    sendJson(req, res, 200, { ok: true });
  });
  router.delete('/admin/api/users/:id', api('users'), async (req, res) => {
    const u = db.get('SELECT u.id, u.email, p.avatar_key FROM users u JOIN user_profiles p ON p.user_id = u.id WHERE u.id = ?', toId(req.params.id));
    if (!u) throw new HttpError(404, 'Member not found.');
    const movieIds = db.all('SELECT movie_id FROM reviews WHERE user_id = ?', u.id).map((r) => r.movie_id);
    db.tx(() => {
      db.run("DELETE FROM sessions WHERE kind = 'user' AND subject_id = ?", u.id);
      db.run('DELETE FROM users WHERE id = ?', u.id);
      movieIds.forEach((id) => catalog.refreshRating(id));
    });
    if (u.avatar_key) await media.removeKey(u.avatar_key);
    audit(req, 'deleted member', 'user', u.id, u.email);
    sendJson(req, res, 200, { ok: true });
  });

  // ---------- Reviews ----------
  router.get('/admin/reviews', page('moderation'), (req, res) => {
    const { page: p, perPage, offset } = pageInfo(req.query, 40);
    const status = req.query.status === 'hidden' ? 'hidden' : '';
    const where = status ? "r.status = 'hidden'" : '1=1';
    const total = db.get(`SELECT COUNT(*) AS n FROM reviews r WHERE ${where}`).n;
    const items = db.all(`SELECT r.*, m.title, p.display_name, u.email FROM reviews r JOIN movies m ON m.id = r.movie_id
      JOIN users u ON u.id = r.user_id JOIN user_profiles p ON p.user_id = r.user_id WHERE ${where} ORDER BY r.updated_at DESC LIMIT ? OFFSET ?`, perPage, offset);
    sendHtml(req, res, 200, views.reviewsPage(req, { items, status, total, page: p, perPage }));
  });
  router.patch('/admin/api/reviews/:id', api('moderation'), async (req, res) => {
    const r = db.get('SELECT * FROM reviews WHERE id = ?', toId(req.params.id));
    if (!r) throw new HttpError(404, 'Review not found.');
    const { status } = await readJson(req);
    if (!['visible', 'hidden'].includes(status)) throw new HttpError(422, 'Unknown status.');
    db.tx(() => { db.run('UPDATE reviews SET status = ? WHERE id = ?', status, r.id); catalog.refreshRating(r.movie_id); });
    audit(req, status === 'hidden' ? 'hid a review on' : 'restored a review on', 'movie', r.movie_id);
    sendJson(req, res, 200, { ok: true });
  });
  router.delete('/admin/api/reviews/:id', api('moderation'), (req, res) => {
    const r = db.get('SELECT * FROM reviews WHERE id = ?', toId(req.params.id));
    if (!r) throw new HttpError(404, 'Review not found.');
    db.tx(() => { db.run('DELETE FROM reviews WHERE id = ?', r.id); catalog.refreshRating(r.movie_id); });
    audit(req, 'deleted a review on', 'movie', r.movie_id);
    sendJson(req, res, 200, { ok: true });
  });

  // ---------- Messages ----------
  router.get('/admin/messages', page('messages'), (req, res) => {
    sendHtml(req, res, 200, views.messagesPage(req, { items: db.all('SELECT * FROM contact_messages ORDER BY created_at DESC, id DESC LIMIT 200') }));
  });
  router.post('/admin/api/messages/:id/read', api('messages'), (req, res) => {
    db.run("UPDATE contact_messages SET status = 'read' WHERE id = ?", toId(req.params.id));
    sendJson(req, res, 200, { ok: true });
  });
  router.delete('/admin/api/messages/:id', api('messages'), (req, res) => {
    db.run('DELETE FROM contact_messages WHERE id = ?', toId(req.params.id));
    sendJson(req, res, 200, { ok: true });
  });

  // ---------- Admin accounts ----------
  router.get('/admin/admins', page('admins'), (req, res) => {
    sendHtml(req, res, 200, views.adminsPage(req, {
      admins: db.all('SELECT id, email, name, role, status, last_login_at, created_at FROM admins ORDER BY created_at'),
      roles: db.all("SELECT * FROM admin_roles ORDER BY CASE name WHEN 'superadmin' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END"),
    }));
  });
  const activeSupers = (exceptId) => db.get("SELECT COUNT(*) AS n FROM admins WHERE role = 'superadmin' AND status = 'active' AND id != ?", exceptId).n;
  router.post('/admin/api/admins', api('admins'), async (req, res) => {
    const b = await readJson(req);
    const name = text(b, 'name', { required: true, max: 80, label: 'Name' });
    const email = text(b, 'email', { required: true, max: 200, label: 'Email' }).toLowerCase();
    if (!isEmail(email)) throw fieldError('email', 'Enter a valid email address.');
    if (!db.get('SELECT 1 FROM admin_roles WHERE name = ?', b.role)) throw new HttpError(422, 'Unknown role.');
    if (String(b.password || '').length < 10) throw fieldError('password', 'Use at least 10 characters.');
    if (db.get('SELECT 1 FROM admins WHERE email = ?', email)) throw fieldError('email', 'An admin with this email already exists.');
    const id = db.run('INSERT INTO admins (email, name, password_hash, role, must_change_password) VALUES (?, ?, ?, ?, 1)', email, name, await hashPassword(b.password), b.role).id;
    audit(req, `added admin (${b.role})`, 'admin', id, email);
    sendJson(req, res, 201, { ok: true });
  });
  router.patch('/admin/api/admins/:id', api('admins'), async (req, res) => {
    const a = db.get('SELECT * FROM admins WHERE id = ?', toId(req.params.id));
    if (!a) throw new HttpError(404, 'Admin not found.');
    if (a.id === req.admin.id) throw new HttpError(422, 'You can’t change your own role or status.');
    const b = await readJson(req);
    if (b.role != null) {
      if (!db.get('SELECT 1 FROM admin_roles WHERE name = ?', b.role)) throw new HttpError(422, 'Unknown role.');
      if (a.role === 'superadmin' && b.role !== 'superadmin' && !activeSupers(a.id)) throw new HttpError(422, 'Keep at least one active super admin.');
      db.run('UPDATE admins SET role = ? WHERE id = ?', b.role, a.id);
    }
    if (b.status != null) {
      if (!['active', 'disabled'].includes(b.status)) throw new HttpError(422, 'Unknown status.');
      if (b.status === 'disabled' && a.role === 'superadmin' && !activeSupers(a.id)) throw new HttpError(422, 'Keep at least one active super admin.');
      db.run('UPDATE admins SET status = ? WHERE id = ?', b.status, a.id);
      if (b.status === 'disabled') auth.revokeSessions('admin', a.id);
    }
    audit(req, 'updated admin', 'admin', a.id, a.email);
    sendJson(req, res, 200, { ok: true });
  });
  router.delete('/admin/api/admins/:id', api('admins'), (req, res) => {
    const a = db.get('SELECT * FROM admins WHERE id = ?', toId(req.params.id));
    if (!a) throw new HttpError(404, 'Admin not found.');
    if (a.id === req.admin.id) throw new HttpError(422, 'You can’t delete your own account.');
    if (a.role === 'superadmin' && !activeSupers(a.id)) throw new HttpError(422, 'Keep at least one active super admin.');
    db.tx(() => { auth.revokeSessions('admin', a.id); db.run('DELETE FROM admins WHERE id = ?', a.id); });
    audit(req, 'deleted admin', 'admin', a.id, a.email);
    sendJson(req, res, 200, { ok: true });
  });

  // ---------- Settings ----------
  router.get('/admin/settings', page('settings'), (req, res) => {
    sendHtml(req, res, 200, views.settingsPage(req, {
      s: getSettings(), ffmpeg: media.ffmpegAvailable(), smtp: isConfigured(), publicUrl: config.publicUrl,
      demoCount: db.get('SELECT COUNT(*) AS n FROM movies WHERE is_demo = 1').n,
    }));
  });
  router.put('/admin/api/settings', api('settings'), async (req, res) => {
    const b = await readJson(req, 512 * 1024);
    const out = {};
    out.site_name = text(b, 'site_name', { required: true, max: 40, label: 'Site name' });
    out.site_tagline = text(b, 'site_tagline', { max: 140 });
    out.contact_email = text(b, 'contact_email', { max: 200 });
    if (out.contact_email && !isEmail(out.contact_email)) throw fieldError('contact_email', 'Enter a valid email address.');
    for (const k of ['require_login_to_watch', 'allow_registration', 'auto_generate_qualities']) out[k] = flag(b[k]) ? '1' : '0';
    for (const k of ['page_about', 'page_privacy', 'page_terms']) out[k] = text(b, k, { max: 40000 }) || DEFAULTS[k];
    saveSettings(out);
    audit(req, 'updated site settings');
    sendJson(req, res, 200, { ok: true });
  });
  router.post('/admin/api/settings/test-email', api('settings'), async (req, res) => {
    const { to } = await readJson(req);
    if (!isEmail(to)) throw fieldError('to', 'Enter a valid email address.');
    const s = getSettings();
    queueEmail({ to, subject: `Test email from ${s.site_name}`, text: `This is a test email from ${s.site_name}. If you can read it, email delivery works.` });
    sendJson(req, res, 200, { ok: true, configured: isConfigured() });
  });
  router.post('/admin/api/demo/purge', api('settings'), async (req, res) => {
    const demo = db.all('SELECT id, poster_key, backdrop_key FROM movies WHERE is_demo = 1');
    for (const m of demo) {
      const keys = await deleteMovieFiles(m.id, [m.poster_key, m.backdrop_key]);
      db.run('DELETE FROM movies WHERE id = ?', m.id);
      await removeKeys(keys);
      for (const dir of ['videos', 'subtitles']) await fsp.rm(path.join(config.storageDir, dir, String(m.id)), { recursive: true, force: true });
    }
    const users = db.all('SELECT u.id, p.avatar_key FROM users u JOIN user_profiles p ON p.user_id = u.id WHERE u.is_demo = 1');
    db.run('DELETE FROM users WHERE is_demo = 1');
    await removeKeys(users.map((u) => u.avatar_key).filter(Boolean));
    audit(req, `removed demo content (${demo.length} titles)`);
    sendJson(req, res, 200, { ok: true, removed: demo.length });
  });

  // ---------- Own account ----------
  router.get('/admin/account', (req, res) => {
    req.allowWhilePasswordChange = true;
    requireAdmin(req);
    sendHtml(req, res, 200, views.accountPage(req));
  });
  router.put('/admin/api/account/password', async (req, res) => {
    req.allowWhilePasswordChange = true;
    requireAdmin(req);
    const b = await readJson(req);
    const row = db.get('SELECT password_hash FROM admins WHERE id = ?', req.admin.id);
    if (!(await verifyPassword(String(b.current || ''), row.password_hash))) throw fieldError('current', 'That password is incorrect.');
    if (String(b.next || '').length < 10) throw fieldError('next', 'Use at least 10 characters.');
    if (b.next === b.current) throw fieldError('next', 'Choose a password you haven’t used here before.');
    db.run('UPDATE admins SET password_hash = ?, must_change_password = 0 WHERE id = ?', await hashPassword(b.next), req.admin.id);
    auth.revokeSessions('admin', req.admin.id, req.admin.sessionId);
    audit(req, 'changed their password');
    sendJson(req, res, 200, { ok: true });
  });
};

module.exports.getSetupToken = getSetupToken;
