'use strict';
// Entry point: `npm start`. Zero dependencies — Node.js 22.13+ only.
const http = require('node:http');
const config = require('./src/config');
const db = require('./src/db');
const { Router, HttpError, parseCookies, sendHtml, sendJson, redirect, clientIp, serveStatic, setCookie } = require('./src/lib/http');
const { applySecurityHeaders, randomToken, safeEqual } = require('./src/lib/security');
const auth = require('./src/services/auth');
const publicViews = require('./src/views/public');
const adminViews = require('./src/views/admin');
const { getSettings } = require('./src/services/settings');

const router = new Router();
require('./src/routes/public')(router);
require('./src/routes/api')(router);
require('./src/routes/media')(router);
const adminRoutes = require('./src/routes/admin');
adminRoutes(router);

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const isAdminPath = (p) => p === '/admin' || p.startsWith('/admin/');
const isApi = (p) => p.startsWith('/api/') || p.startsWith('/admin/api/');

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin || origin === 'null') return !origin;
  try {
    const host = (config.trustProxy && req.headers['x-forwarded-host']) || req.headers.host;
    return new URL(origin).host === String(host).split(',')[0].trim();
  } catch { return false; }
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  req.path = url.pathname;
  req.query = Object.fromEntries(url.searchParams);
  req.originalUrl = url.pathname + url.search;
  req.cookies = parseCookies(req.headers.cookie);
  req.ip = clientIp(req);
  applySecurityHeaders(res);

  if (req.path.startsWith('/static/')) {
    if ((req.method === 'GET' || req.method === 'HEAD') && serveStatic(req, res, decodeURIComponent(req.path.slice(8)))) return;
    throw new HttpError(404, 'Not found');
  }
  if (req.path === '/favicon.ico') return redirect(res, '/static/img/favicon.svg', 301);

  // CSRF protection: double-submit token. Every state-changing request must echo the cookie in a header.
  let csrf = req.cookies[auth.COOKIES.csrf];
  if (!csrf || csrf.length < 20 || csrf.length > 100) {
    csrf = randomToken(24);
    setCookie(res, auth.COOKIES.csrf, csrf, { httpOnly: false, sameSite: 'Lax', maxAge: 365 * 86400 });
  }
  req.csrfToken = csrf;

  if (isAdminPath(req.path)) req.admin = auth.loadAdmin(req);
  else req.user = auth.loadUser(req);

  if (MUTATING.has(req.method)) {
    if (!sameOrigin(req)) throw new HttpError(403, 'Cross-site request blocked.');
    if (!safeEqual(req.headers['x-csrf-token'], req.cookies[auth.COOKIES.csrf])) {
      throw new HttpError(403, 'Your session expired. Reload the page and try again.');
    }
  }

  const match = router.match(req.method, req.path);
  if (!match) throw new HttpError(404, 'Not found');
  if (match.methodNotAllowed) throw new HttpError(405, 'Method not allowed');
  req.params = match.params;
  for (const h of match.handlers) {
    await h(req, res);
    if (res.writableEnded) break;
  }
}

function onError(req, res, err) {
  if (res.headersSent) { if (!res.writableEnded) res.destroy(); return; }
  const known = err instanceof HttpError;
  const status = known ? err.status : 500;
  if (!known) console.error(`[error] ${req.method} ${req.url}\n`, err);
  try {
    if (err.extra && err.extra.retryAfter) res.setHeader('Retry-After', String(err.extra.retryAfter));
    const path = req.path || '/';
    const wantsJson = isApi(path) || String(req.headers.accept || '').includes('application/json') || path.startsWith('/media/') || path.startsWith('/admin/media/');
    if (wantsJson) {
      const body = { error: known ? err.message : 'Something went wrong on our side. Try again.' };
      if (known && err.extra) { if (err.extra.fields) body.fields = err.extra.fields; if (err.extra.received != null) body.received = err.extra.received; }
      return sendJson(req, res, status, body);
    }
    if (!req.csrfToken) req.csrfToken = '';
    if (!req.query) req.query = {};
    const inAdmin = isAdminPath(path);
    if (status === 401) return redirect(res, inAdmin ? `/admin/login?next=${encodeURIComponent(req.originalUrl || '/admin')}` : `/login?next=${encodeURIComponent(req.originalUrl || '/')}`);
    if (status === 403 && err.extra && err.extra.changePassword) return redirect(res, '/admin/account?required=1');
    if (inAdmin && req.admin) {
      return sendHtml(req, res, status, status === 404 ? adminViews.notFound(req) : adminViews.errorPage(req, status, known ? err.message : null));
    }
    if (status === 404 || status === 405) return sendHtml(req, res, 404, publicViews.notFound(req));
    return sendHtml(req, res, status, publicViews.errorPage(req, status, known && status < 500 ? err.message : null));
  } catch (inner) {
    console.error('[error] while rendering error page', inner);
    if (!res.headersSent) { res.statusCode = 500; res.end('Internal error'); }
  }
}

function createServer() {
  const server = http.createServer((req, res) => {
    const started = Date.now();
    if (config.logRequests) res.on('finish', () => console.log(`${req.method} ${req.url} ${res.statusCode} ${Date.now() - started}ms`));
    handle(req, res).catch((err) => onError(req, res, err));
  });
  server.requestTimeout = 15 * 60_000; // long enough for an 8 MB upload chunk on a slow link
  server.headersTimeout = 60_000;
  server.keepAliveTimeout = 65_000;
  return server;
}

function start(port = config.port, host = config.host) {
  const server = createServer();
  return new Promise((resolve) => server.listen(port, host, () => resolve(server)));
}

if (require.main === module) {
  require('./src/lib/mailer').startMailer();
  require('./src/lib/jobs').startJobs();
  start().then((server) => {
    const s = getSettings();
    const addr = server.address();
    console.log(`\n${s.site_name} is running on port ${addr.port}  ->  ${config.publicUrl}`);
    console.log(`Admin dashboard: ${config.publicUrl}/admin`);
    const token = adminRoutes.getSetupToken();
    if (token) {
      console.log('\nNo admin account exists yet. Create the first one here (this link works once):');
      console.log(`  ${config.publicUrl}/admin/setup?token=${token}\n  or run: npm run create-admin\n`);
    }
    if (!require('./src/lib/media').ffmpegAvailable()) console.log('Note: ffmpeg was not found. Uploads still work; automatic conversion and extra qualities are off.');
    if (!require('./src/lib/mailer').isConfigured()) console.log('Note: email is not configured (set MAIL_API or SMTP_*). Emails (like password resets) are printed here instead of sent.');
    const shutdown = () => { console.log('Shutting down…'); server.close(() => { db.db.close(); process.exit(0); }); setTimeout(() => process.exit(0), 5000).unref(); };
    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);
  });
}

module.exports = { start, createServer, router };
