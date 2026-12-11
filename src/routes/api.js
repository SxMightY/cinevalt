'use strict';
// JSON API for members: authentication, lists, progress, reviews, downloads, profile.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const db = require('../db');
const config = require('../config');
const catalog = require('../services/catalog');
const auth = require('../services/auth');
const media = require('../lib/media');
const downloadsLive = require('../services/downloads');
const { HttpError, readJson, sendJson, safeNext } = require('../lib/http');
const { hashPassword, verifyPassword, dummyVerify, randomToken, sha256, passwordProblem, createLimiter } = require('../lib/security');
const { text, fieldError, isEmail, flag, toId, qualityLabel } = require('../lib/util');
const { getSettings, isOn } = require('../services/settings');
const { queueEmail, emailLayout } = require('../lib/mailer');
const { escapeHtml } = require('../lib/html');

const limits = {
  loginIp: createLimiter({ windowMs: 15 * 60_000, max: 30 }),
  loginEmail: createLimiter({ windowMs: 15 * 60_000, max: 8 }),
  register: createLimiter({ windowMs: 60 * 60_000, max: 10 }),
  forgotIp: createLimiter({ windowMs: 60 * 60_000, max: 10 }),
  forgotEmail: createLimiter({ windowMs: 60 * 60_000, max: 3 }),
  contact: createLimiter({ windowMs: 60 * 60_000, max: 5 }),
  reviews: createLimiter({ windowMs: 60 * 60_000, max: 30 }),
  downloads: createLimiter({ windowMs: 60 * 60_000, max: 40 }),
  avatar: createLimiter({ windowMs: 60 * 60_000, max: 20 }),
};
function limit(limiter, key, message = 'Too many attempts. Wait a few minutes and try again.') {
  const r = limiter.hit(key);
  if (!r.ok) throw new HttpError(429, message, { retryAfter: r.retryAfter });
}

const publishedMovie = (id) => {
  const m = db.get("SELECT * FROM movies WHERE id = ? AND status = 'published'", toId(id));
  if (!m) throw new HttpError(404, 'That title is not available.');
  return m;
};

function createUserSession(req, res, userId, remember = true) {
  db.run('UPDATE users SET last_login_at = ? WHERE id = ?', db.now(), userId);
  auth.createSession(req, res, 'user', userId, { remember });
}

module.exports = (router) => {
  // ---------- Authentication ----------
  router.post('/api/auth/register', async (req, res) => {
    if (!isOn('allow_registration')) throw new HttpError(403, 'Registration is closed right now.');
    limit(limits.register, req.ip, 'Too many accounts created from this network. Try again later.');
    const body = await readJson(req);
    const name = text(body, 'name', { required: true, max: 60, label: 'Your name' });
    const email = text(body, 'email', { required: true, max: 200, label: 'Email' }).toLowerCase();
    if (!isEmail(email)) throw fieldError('email', 'Enter a valid email address.');
    const problem = passwordProblem(body.password);
    if (problem) throw fieldError('password', problem);
    if (!flag(body.acceptTerms)) throw fieldError('acceptTerms', 'Accept the terms to create an account.');
    if (db.get('SELECT 1 FROM users WHERE email = ?', email)) throw fieldError('email', 'An account with this email already exists. Log in instead.');
    const hash = await hashPassword(body.password);
    const id = db.tx(() => {
      const u = db.run('INSERT INTO users (email, password_hash, email_new_releases) VALUES (?, ?, ?)', email, hash, flag(body.emailNewReleases));
      db.run('INSERT INTO user_profiles (user_id, display_name) VALUES (?, ?)', u.id, name);
      return u.id;
    });
    createUserSession(req, res, id, true);
    sendJson(req, res, 201, { ok: true, redirect: safeNext(body.next) });
  });

  router.post('/api/auth/login', async (req, res) => {
    limit(limits.loginIp, req.ip);
    const body = await readJson(req);
    const email = String(body.email || '').trim().toLowerCase().slice(0, 200);
    const password = String(body.password || '');
    if (!email || !password) throw new HttpError(422, 'Enter your email and password.');
    limit(limits.loginEmail, email, 'Too many failed attempts for this account. Wait 15 minutes or reset your password.');
    const user = db.get('SELECT id, password_hash, status FROM users WHERE email = ?', email);
    const ok = user ? await verifyPassword(password, user.password_hash) : await dummyVerify(password);
    if (!ok) throw new HttpError(401, 'That email and password don’t match an account.');
    if (user.status === 'blocked') throw new HttpError(403, 'This account has been blocked. Contact us if you think this is a mistake.');
    if (user.status === 'deactivated') throw new HttpError(403, 'This account is deactivated. Contact us to reactivate it.');
    limits.loginEmail.reset(email);
    createUserSession(req, res, user.id, body.remember !== false && body.remember !== 'false');
    sendJson(req, res, 200, { ok: true });
  });

  router.post('/api/auth/logout', (req, res) => {
    auth.destroySession(req, res, 'user');
    sendJson(req, res, 200, { ok: true, redirect: '/' });
  });

  router.post('/api/auth/forgot', async (req, res) => {
    limit(limits.forgotIp, req.ip);
    const body = await readJson(req);
    const email = String(body.email || '').trim().toLowerCase().slice(0, 200);
    if (!isEmail(email)) throw fieldError('email', 'Enter a valid email address.');
    const allowed = limits.forgotEmail.hit(email).ok;
    const user = db.get(`SELECT u.id, u.email, u.status, p.display_name FROM users u JOIN user_profiles p ON p.user_id = u.id WHERE u.email = ?`, email);
    if (allowed && user && user.status === 'active') {
      const token = randomToken(32);
      db.run('UPDATE password_resets SET used_at = ? WHERE user_id = ? AND used_at IS NULL', db.now(), user.id);
      db.run('INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES (?, ?, ?)', user.id, sha256(token), db.fromNow(3600_000));
      const s = getSettings();
      const link = `${config.publicUrl}/reset-password?token=${token}`;
      queueEmail({
        to: user.email,
        subject: `Reset your ${s.site_name} password`,
        text: `Hi ${user.display_name},\n\nUse this link to set a new password. It works once and expires in one hour:\n${link}\n\nIf you didn’t ask for this, you can ignore this email. Your password won’t change.`,
        html: emailLayout({ siteName: s.site_name, heading: 'Reset your password', bodyHtml: `<p>Hi ${escapeHtml(user.display_name)},</p><p>Use the button below to set a new password. The link works once and expires in one hour.</p>`, buttonText: 'Set a new password', buttonUrl: link, footer: 'If you didn’t ask for this, ignore this email. Your password won’t change.' }),
      });
    }
    sendJson(req, res, 200, { ok: true });
  });

  router.post('/api/auth/reset', async (req, res) => {
    limit(limits.forgotIp, req.ip);
    const body = await readJson(req);
    const row = db.get("SELECT * FROM password_resets WHERE token_hash = ? AND used_at IS NULL AND expires_at > datetime('now')", sha256(String(body.token || '')));
    if (!row) throw new HttpError(400, 'This reset link has expired. Request a new one.');
    const problem = passwordProblem(body.password);
    if (problem) throw fieldError('password', problem);
    const user = db.get('SELECT id, status FROM users WHERE id = ?', row.user_id);
    if (!user || user.status !== 'active') throw new HttpError(403, 'This account can’t be reset. Contact us for help.');
    const hash = await hashPassword(body.password);
    db.tx(() => {
      db.run('UPDATE users SET password_hash = ? WHERE id = ?', hash, user.id);
      db.run('UPDATE password_resets SET used_at = ? WHERE user_id = ? AND used_at IS NULL', db.now(), user.id);
      auth.revokeSessions('user', user.id);
    });
    createUserSession(req, res, user.id, true);
    sendJson(req, res, 200, { ok: true, redirect: '/' });
  });

  // ---------- Catalogue helpers ----------
  router.get('/api/search/suggest', (req, res) => {
    const q = String(req.query.q || '').trim().slice(0, 100);
    const items = catalog.suggest(q).map((m) => ({ title: m.title, year: m.release_year, type: m.type, url: `/title/${m.slug}`, poster: m.poster_key ? `/media/img/${m.poster_key}` : null }));
    res.setHeader('Cache-Control', 'private, max-age=30');
    sendJson(req, res, 200, { items });
  });

  const toggle = (table, key) => async (req, res) => {
    const user = auth.requireUser(req);
    const m = publishedMovie(req.params.id);
    const exists = db.get(`SELECT 1 FROM ${table} WHERE user_id = ? AND movie_id = ?`, user.id, m.id);
    if (exists) db.run(`DELETE FROM ${table} WHERE user_id = ? AND movie_id = ?`, user.id, m.id);
    else db.run(`INSERT INTO ${table} (user_id, movie_id) VALUES (?, ?)`, user.id, m.id);
    sendJson(req, res, 200, { [key]: !exists });
  };
  router.post('/api/watchlist/:id', toggle('watchlist', 'inList'));
  router.post('/api/favorites/:id', toggle('favorites', 'favorite'));

  router.post('/api/progress', async (req, res) => {
    const user = auth.requireUser(req);
    const body = await readJson(req);
    const m = publishedMovie(body.movieId);
    const episodeId = body.episodeId ? toId(body.episodeId) : 0;
    if (episodeId && !db.get('SELECT 1 FROM episodes WHERE id = ? AND movie_id = ?', episodeId, m.id)) throw new HttpError(404, 'Episode not found.');
    const duration = Math.max(0, Math.min(86400, Number(body.duration) || 0));
    const position = Math.max(0, Math.min(duration || 86400, Number(body.position) || 0));
    const completed = duration > 0 && (position / duration >= 0.95 || (duration > 600 && duration - position < 90)) ? 1 : 0;
    db.run(`INSERT INTO watch_history (user_id, movie_id, episode_id, position_seconds, duration_seconds, completed, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(user_id, movie_id, episode_id) DO UPDATE SET
      position_seconds = excluded.position_seconds, duration_seconds = excluded.duration_seconds,
      completed = excluded.completed, updated_at = excluded.updated_at`,
    user.id, m.id, episodeId, completed ? duration : position, duration, completed, db.now());
    sendJson(req, res, 200, { ok: true, completed: Boolean(completed) });
  });

  const recentViews = new Map();
  router.post('/api/views', async (req, res) => {
    const body = await readJson(req);
    const m = publishedMovie(body.movieId);
    const episodeId = body.episodeId ? toId(body.episodeId) : 0;
    const who = req.user ? `u${req.user.id}` : `ip${req.ip}`;
    const key = `${who}:${m.id}:${episodeId}`;
    const last = recentViews.get(key) || 0;
    let counted = false;
    const recentDb = req.user && db.get("SELECT 1 FROM movie_views WHERE user_id = ? AND movie_id = ? AND episode_id = ? AND created_at > datetime('now','-6 hours')", req.user.id, m.id, episodeId);
    if (Date.now() - last > 6 * 3600_000 && !recentDb) {
      recentViews.set(key, Date.now());
      if (recentViews.size > 50_000) recentViews.clear();
      db.tx(() => {
        db.run('INSERT INTO movie_views (movie_id, episode_id, user_id) VALUES (?, ?, ?)', m.id, episodeId, req.user ? req.user.id : null);
        db.run('UPDATE movies SET view_count = view_count + 1 WHERE id = ?', m.id);
      });
      counted = true;
    }
    sendJson(req, res, 200, { ok: true, counted });
  });

  // ---------- Downloads ----------
  router.get('/api/titles/:id/downloads', (req, res) => {
    auth.requireUser(req);
    const m = publishedMovie(req.params.id);
    if (!m.download_enabled) throw new HttpError(403, 'Downloads aren’t available for this title.');
    const episodeId = req.query.episode ? toId(req.query.episode) : null;
    if (m.type === 'series' && !episodeId) throw new HttpError(422, 'Choose an episode to download.');
    if (episodeId && !db.get('SELECT 1 FROM episodes WHERE id = ? AND movie_id = ?', episodeId, m.id)) throw new HttpError(404, 'Episode not found.');
    const files = catalog.sourcesFor(m.id, episodeId).filter((f) => f.downloadable)
      .map((f) => ({ id: f.id, quality: f.quality, label: qualityLabel(f.quality), size: f.size_bytes, mime: f.mime }));
    sendJson(req, res, 200, { title: m.title, files });
  });

  router.post('/api/downloads', async (req, res) => {
    const user = auth.requireUser(req);
    limit(limits.downloads, `u${user.id}`, 'You have started a lot of downloads. Try again in a little while.');
    const body = await readJson(req);
    const f = db.get("SELECT * FROM video_files WHERE id = ? AND purpose = 'main'", toId(body.fileId));
    if (!f) throw new HttpError(404, 'That file is not available.');
    const m = publishedMovie(f.movie_id);
    if (!m.download_enabled || !f.downloadable) throw new HttpError(403, 'Downloads aren’t available for this title.');
    const token = randomToken(32);
    const id = db.run(`INSERT INTO downloads (user_id, movie_id, episode_id, video_file_id, quality, size_bytes, token_hash, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, user.id, m.id, f.episode_id || 0, f.id, f.quality, f.size_bytes, sha256(token), db.fromNow(6 * 3600_000)).id;
    sendJson(req, res, 201, { id, url: `/media/download/${token}`, size: f.size_bytes, quality: f.quality });
  });

  router.get('/api/downloads/:id', (req, res) => {
    const user = auth.requireUser(req);
    const d = db.get('SELECT id, status, bytes_sent, size_bytes FROM downloads WHERE id = ? AND user_id = ?', toId(req.params.id), user.id);
    if (!d) throw new HttpError(404, 'Download not found.');
    const live = downloadsLive.get(d.id);
    sendJson(req, res, 200, { id: d.id, status: live ? live.status : d.status, bytes: live ? live.bytes : d.bytes_sent, size: d.size_bytes });
  });

  // ---------- Reviews ----------
  router.post('/api/reviews/:id', async (req, res) => {
    const user = auth.requireUser(req);
    limit(limits.reviews, `u${user.id}`, 'You are posting reviews too quickly. Try again later.');
    const m = publishedMovie(req.params.id);
    const body = await readJson(req);
    const rating = Number(body.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw fieldError('rating', 'Choose a rating from 1 to 5 stars.');
    const reviewText = text(body, 'body', { max: 2000, label: 'Review' });
    db.tx(() => {
      db.run(`INSERT INTO reviews (user_id, movie_id, rating, body) VALUES (?, ?, ?, ?)
        ON CONFLICT(user_id, movie_id) DO UPDATE SET rating = excluded.rating, body = excluded.body, updated_at = ?`, user.id, m.id, rating, reviewText, db.now());
      catalog.refreshRating(m.id);
    });
    sendJson(req, res, 200, { ok: true });
  });

  router.delete('/api/reviews/:id', (req, res) => {
    const user = auth.requireUser(req);
    const r = db.get('SELECT * FROM reviews WHERE id = ?', toId(req.params.id));
    if (!r) throw new HttpError(404, 'Review not found.');
    if (r.user_id !== user.id && !user.isModerator) throw new HttpError(403, 'You can only delete your own reviews.');
    db.tx(() => {
      db.run('DELETE FROM reviews WHERE id = ?', r.id);
      catalog.refreshRating(r.movie_id);
    });
    sendJson(req, res, 200, { ok: true });
  });

  // ---------- Notifications ----------
  router.get('/api/notifications', (req, res) => {
    const user = auth.requireUser(req);
    const since = user.notifications_seen_at || user.created_at;
    const items = db.all(`SELECT n.id, n.title, n.body, n.link, n.created_at, m.poster_key FROM notifications n
      LEFT JOIN movies m ON m.id = n.movie_id WHERE (m.id IS NULL OR m.status = 'published') ORDER BY n.created_at DESC, n.id DESC LIMIT 12`);
    const unread = db.get(`SELECT COUNT(*) AS n FROM notifications n LEFT JOIN movies m ON m.id = n.movie_id
      WHERE n.created_at > ? AND (m.id IS NULL OR m.status = 'published')`, since).n;
    sendJson(req, res, 200, {
      unread,
      items: items.map((n) => ({ title: n.title, body: n.body, link: n.link, createdAt: n.created_at, unread: n.created_at > since, poster: n.poster_key ? `/media/img/${n.poster_key}` : null })),
    });
  });
  router.post('/api/notifications/seen', (req, res) => {
    const user = auth.requireUser(req);
    db.run('UPDATE users SET notifications_seen_at = ? WHERE id = ?', db.now(), user.id);
    sendJson(req, res, 200, { ok: true });
  });

  // ---------- Account ----------
  router.put('/api/account/profile', async (req, res) => {
    const user = auth.requireUser(req);
    const body = await readJson(req);
    const name = text(body, 'displayName', { required: true, max: 60, label: 'Display name' });
    const bio = text(body, 'bio', { max: 300, label: 'About you' });
    db.tx(() => {
      db.run('UPDATE user_profiles SET display_name = ?, bio = ?, updated_at = ? WHERE user_id = ?', name, bio, db.now(), user.id);
      db.run('UPDATE users SET email_new_releases = ? WHERE id = ?', flag(body.emailNewReleases), user.id);
    });
    sendJson(req, res, 200, { ok: true });
  });

  router.put('/api/account/email', async (req, res) => {
    const user = auth.requireUser(req);
    limit(limits.loginEmail, `change:${user.id}`);
    const body = await readJson(req);
    const email = text(body, 'email', { required: true, max: 200, label: 'Email' }).toLowerCase();
    if (!isEmail(email)) throw fieldError('email', 'Enter a valid email address.');
    const row = db.get('SELECT password_hash FROM users WHERE id = ?', user.id);
    if (!(await verifyPassword(String(body.password || ''), row.password_hash))) throw fieldError('password', 'That password is incorrect.');
    if (db.get('SELECT 1 FROM users WHERE email = ? AND id != ?', email, user.id)) throw fieldError('email', 'Another account already uses this email.');
    db.run('UPDATE users SET email = ? WHERE id = ?', email, user.id);
    sendJson(req, res, 200, { ok: true });
  });

  router.put('/api/account/password', async (req, res) => {
    const user = auth.requireUser(req);
    limit(limits.loginEmail, `change:${user.id}`);
    const body = await readJson(req);
    const row = db.get('SELECT password_hash FROM users WHERE id = ?', user.id);
    if (!(await verifyPassword(String(body.current || ''), row.password_hash))) throw fieldError('current', 'That password is incorrect.');
    const problem = passwordProblem(body.next);
    if (problem) throw fieldError('next', problem);
    db.run('UPDATE users SET password_hash = ? WHERE id = ?', await hashPassword(body.next), user.id);
    auth.revokeSessions('user', user.id, user.sessionId);
    sendJson(req, res, 200, { ok: true });
  });

  router.post('/api/account/avatar', async (req, res) => {
    const user = auth.requireUser(req);
    limit(limits.avatar, `u${user.id}`);
    const declared = parseInt(req.headers['content-length'] || '0', 10);
    if (!declared) throw new HttpError(411, 'Choose an image to upload.');
    if (declared > config.maxAvatarBytes) throw new HttpError(413, 'That image is larger than 5 MB.');
    const tmp = path.join(config.tmpDir, `avatar-${crypto.randomBytes(8).toString('hex')}`);
    try {
      await new Promise((resolve, reject) => {
        const out = fs.createWriteStream(tmp);
        let size = 0;
        req.on('data', (c) => { size += c.length; if (size > config.maxAvatarBytes) { req.destroy(); out.destroy(); reject(new HttpError(413, 'That image is larger than 5 MB.')); } });
        req.pipe(out);
        out.on('finish', resolve);
        out.on('error', reject);
        req.on('error', reject);
      });
      const kind = await media.sniff(tmp);
      if (!kind || kind.kind !== 'image') throw new HttpError(415, 'Use a JPG, PNG or WebP image.');
      const key = media.newKey('avatars', kind.ext);
      await media.moveIntoStorage(tmp, key);
      const old = db.get('SELECT avatar_key FROM user_profiles WHERE user_id = ?', user.id);
      db.run('UPDATE user_profiles SET avatar_key = ?, updated_at = ? WHERE user_id = ?', key, db.now(), user.id);
      if (old && old.avatar_key) await media.removeKey(old.avatar_key);
      sendJson(req, res, 200, { ok: true, url: `/media/img/${key}` });
    } finally {
      await fsp.rm(tmp, { force: true });
    }
  });

  router.delete('/api/account/avatar', async (req, res) => {
    const user = auth.requireUser(req);
    const old = db.get('SELECT avatar_key FROM user_profiles WHERE user_id = ?', user.id);
    db.run('UPDATE user_profiles SET avatar_key = NULL WHERE user_id = ?', user.id);
    if (old && old.avatar_key) await media.removeKey(old.avatar_key);
    sendJson(req, res, 200, { ok: true });
  });

  router.delete('/api/account', async (req, res) => {
    const user = auth.requireUser(req);
    limit(limits.loginEmail, `change:${user.id}`);
    const body = await readJson(req);
    const row = db.get('SELECT password_hash FROM users WHERE id = ?', user.id);
    if (!(await verifyPassword(String(body.password || ''), row.password_hash))) throw fieldError('password', 'That password is incorrect.');
    const prof = db.get('SELECT avatar_key FROM user_profiles WHERE user_id = ?', user.id);
    const movieIds = db.all('SELECT movie_id FROM reviews WHERE user_id = ?', user.id).map((r) => r.movie_id);
    db.tx(() => {
      db.run("DELETE FROM sessions WHERE kind = 'user' AND subject_id = ?", user.id);
      db.run('DELETE FROM users WHERE id = ?', user.id);
      movieIds.forEach((id) => catalog.refreshRating(id));
    });
    if (prof && prof.avatar_key) await media.removeKey(prof.avatar_key);
    auth.destroySession(req, res, 'user');
    sendJson(req, res, 200, { ok: true, redirect: '/' });
  });

  router.delete('/api/history/:id', (req, res) => {
    const user = auth.requireUser(req);
    db.run('DELETE FROM watch_history WHERE id = ? AND user_id = ?', toId(req.params.id), user.id);
    sendJson(req, res, 200, { ok: true });
  });
  router.delete('/api/history', (req, res) => {
    const user = auth.requireUser(req);
    db.run('DELETE FROM watch_history WHERE user_id = ?', user.id);
    sendJson(req, res, 200, { ok: true });
  });

  // ---------- Contact ----------
  router.post('/api/contact', async (req, res) => {
    limit(limits.contact, req.ip, 'You have sent several messages already. Try again later.');
    const body = await readJson(req, 64 * 1024);
    const name = text(body, 'name', { required: true, max: 100, label: 'Your name' });
    const email = text(body, 'email', { required: true, max: 200, label: 'Email' });
    if (!isEmail(email)) throw fieldError('email', 'Enter a valid email address.');
    const subject = text(body, 'subject', { required: true, max: 150, label: 'Subject' });
    const message = text(body, 'message', { required: true, max: 5000, label: 'Message' });
    db.run('INSERT INTO contact_messages (user_id, name, email, subject, message, ip) VALUES (?, ?, ?, ?, ?, ?)',
      req.user ? req.user.id : null, name, email, subject, message, req.ip);
    const s = getSettings();
    if (s.contact_email) {
      queueEmail({ to: s.contact_email, subject: `[${s.site_name}] ${subject}`, text: `New message from ${name} <${email}>:\n\n${message}\n\nReply from the admin dashboard: ${config.publicUrl}/admin/messages` });
    }
    sendJson(req, res, 201, { ok: true });
  });
};
