'use strict';
// Sessions for members and admins. Members and admins live in separate tables, use separate
// cookies (the admin cookie is scoped to /admin) and separate session lifetimes.
const db = require('../db');
const config = require('../config');
const { HttpError, setCookie, clearCookie } = require('../lib/http');
const { randomToken, sha256 } = require('../lib/security');

const secure = config.secureCookies;
const COOKIES = {
  user: secure ? '__Host-cv_sid' : 'cv_sid',
  admin: secure ? '__Secure-cv_admin' : 'cv_admin',
  csrf: secure ? '__Host-cv_csrf' : 'cv_csrf',
};
const DAY = 86_400_000;
const ADMIN_TTL = 12 * 3600_000;
const ADMIN_IDLE = 2 * 3600_000;

function createSession(req, res, kind, subjectId, { remember = true } = {}) {
  const token = randomToken(32);
  const ttl = kind === 'admin' ? ADMIN_TTL : remember ? 30 * DAY : DAY;
  db.run('INSERT INTO sessions (id, kind, subject_id, ip, user_agent, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
    sha256(token), kind, subjectId, req.ip, String(req.headers['user-agent'] || '').slice(0, 300), db.fromNow(ttl));
  const persistent = kind === 'user' && remember;
  setCookie(res, COOKIES[kind], token, { path: kind === 'admin' ? '/admin' : '/', maxAge: persistent ? ttl / 1000 : undefined });
  return token;
}

function readSession(req, kind) {
  const token = req.cookies[COOKIES[kind]];
  if (!token || token.length > 100) return null;
  const s = db.get("SELECT * FROM sessions WHERE id = ? AND kind = ? AND expires_at > datetime('now')", sha256(token), kind);
  if (!s) return null;
  const lastUsed = Date.parse(`${s.last_used_at.replace(' ', 'T')}Z`);
  if (kind === 'admin' && Date.now() - lastUsed > ADMIN_IDLE) {
    db.run('DELETE FROM sessions WHERE id = ?', s.id);
    return null;
  }
  if (Date.now() - lastUsed > 60_000) db.run('UPDATE sessions SET last_used_at = ? WHERE id = ?', db.now(), s.id);
  return s;
}

const lastSeenWrites = new Map();
function loadUser(req) {
  const s = readSession(req, 'user');
  if (!s) return null;
  const u = db.get(`SELECT u.id, u.email, u.role, u.status, u.email_new_releases, u.notifications_seen_at, u.created_at,
      p.display_name, p.avatar_key, p.bio
    FROM users u JOIN user_profiles p ON p.user_id = u.id WHERE u.id = ?`, s.subject_id);
  if (!u || u.status !== 'active') {
    db.run('DELETE FROM sessions WHERE id = ?', s.id);
    return null;
  }
  const t = lastSeenWrites.get(u.id) || 0;
  if (Date.now() - t > 300_000) {
    lastSeenWrites.set(u.id, Date.now());
    db.run('UPDATE users SET last_seen_at = ? WHERE id = ?', db.now(), u.id);
  }
  return { ...u, sessionId: s.id, isModerator: u.role === 'moderator' };
}

function loadAdmin(req) {
  const s = readSession(req, 'admin');
  if (!s) return null;
  const a = db.get(`SELECT a.id, a.email, a.name, a.role, a.status, a.must_change_password, r.label AS role_label, r.permissions
    FROM admins a JOIN admin_roles r ON r.name = a.role WHERE a.id = ?`, s.subject_id);
  if (!a || a.status !== 'active') {
    db.run('DELETE FROM sessions WHERE id = ?', s.id);
    return null;
  }
  let perms = [];
  try { perms = JSON.parse(a.permissions); } catch { /* keep empty */ }
  return { ...a, perms, sessionId: s.id };
}

function destroySession(req, res, kind) {
  const token = req.cookies[COOKIES[kind]];
  if (token) db.run('DELETE FROM sessions WHERE id = ? AND kind = ?', sha256(token), kind);
  clearCookie(res, COOKIES[kind], { path: kind === 'admin' ? '/admin' : '/' });
}

function revokeSessions(kind, subjectId, exceptSessionId = null) {
  db.run('DELETE FROM sessions WHERE kind = ? AND subject_id = ? AND id IS NOT ?', kind, subjectId, exceptSessionId);
}

function requireUser(req) {
  if (!req.user) throw new HttpError(401, 'Sign in to continue.', { login: true });
  return req.user;
}

const can = (admin, perm) => Boolean(admin && admin.perms.includes(perm));
function requireAdmin(req, perm) {
  if (!req.admin) throw new HttpError(401, 'Sign in to the admin dashboard to continue.', { adminLogin: true });
  if (req.admin.must_change_password && !req.allowWhilePasswordChange) {
    throw new HttpError(403, 'Set a new password before continuing.', { changePassword: true });
  }
  if (perm && !can(req.admin, perm)) throw new HttpError(403, 'Your admin role does not allow this action.');
  return req.admin;
}

function audit(req, action, targetType = null, targetId = null, details = null) {
  db.run('INSERT INTO audit_log (admin_id, action, target_type, target_id, details, ip) VALUES (?, ?, ?, ?, ?, ?)',
    req.admin ? req.admin.id : null, action, targetType, targetId, details ? String(details).slice(0, 500) : null, req.ip);
}

// Purge expired sessions and reset tokens.
setInterval(() => {
  db.run("DELETE FROM sessions WHERE expires_at <= datetime('now')");
  db.run("DELETE FROM password_resets WHERE expires_at <= datetime('now', '-1 day')");
}, 3600_000).unref();

module.exports = {
  COOKIES, createSession, loadUser, loadAdmin, destroySession, revokeSessions,
  requireUser, requireAdmin, can, audit,
};
