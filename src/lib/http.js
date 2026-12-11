'use strict';
// HTTP plumbing: router, errors, cookies, body parsing, compressed responses, static assets.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const config = require('../config');

class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

class Router {
  constructor() { this.routes = []; }
  add(method, pattern, ...handlers) {
    const keys = [];
    const source = pattern.replace(/\/:([a-zA-Z_]+)/g, (_, k) => { keys.push(k); return '/([^/]+)'; });
    this.routes.push({ method, re: new RegExp(`^${source}/?$`), keys, handlers });
  }
  get(p, ...h) { this.add('GET', p, ...h); }
  post(p, ...h) { this.add('POST', p, ...h); }
  put(p, ...h) { this.add('PUT', p, ...h); }
  patch(p, ...h) { this.add('PATCH', p, ...h); }
  delete(p, ...h) { this.add('DELETE', p, ...h); }
  match(method, pathname) {
    const want = method === 'HEAD' ? 'GET' : method;
    let pathMatched = false;
    for (const r of this.routes) {
      const m = r.re.exec(pathname);
      if (!m) continue;
      pathMatched = true;
      if (r.method !== want) continue;
      const params = {};
      r.keys.forEach((k, i) => {
        try { params[k] = decodeURIComponent(m[i + 1]); } catch { throw new HttpError(400, 'Malformed URL.'); }
      });
      return { handlers: r.handlers, params };
    }
    return pathMatched ? { methodNotAllowed: true } : null;
  }
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k in out) continue;
    try { out[k] = decodeURIComponent(v); } catch { out[k] = v; }
  }
  return out;
}

function setCookie(res, name, value, opts = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${opts.path || '/'}`];
  if (opts.maxAge != null) parts.push(`Max-Age=${Math.floor(opts.maxAge)}`);
  if (opts.httpOnly !== false) parts.push('HttpOnly');
  parts.push(`SameSite=${opts.sameSite || 'Lax'}`);
  if (config.secureCookies) parts.push('Secure');
  const prev = res.getHeader('Set-Cookie');
  const list = prev ? (Array.isArray(prev) ? prev : [prev]) : [];
  res.setHeader('Set-Cookie', [...list, parts.join('; ')]);
}
const clearCookie = (res, name, opts = {}) => setCookie(res, name, '', { ...opts, maxAge: 0 });

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const declared = parseInt(req.headers['content-length'] || '0', 10);
    if (declared > limit) { reject(new HttpError(413, 'That request is too large.')); req.resume(); return; }
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new HttpError(413, 'That request is too large.')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson(req, limit = 256 * 1024) {
  const type = String(req.headers['content-type'] || '');
  if (!type.startsWith('application/json')) throw new HttpError(415, 'Send the request as JSON.');
  const buf = await readBody(req, limit);
  if (!buf.length) return {};
  try {
    const data = JSON.parse(buf.toString('utf8'));
    if (data === null || typeof data !== 'object' || Array.isArray(data)) throw new Error('not an object');
    return data;
  } catch { throw new HttpError(400, 'The request body is not valid JSON.'); }
}

function compress(req, res, buf) {
  const ae = String(req.headers['accept-encoding'] || '');
  if (buf.length < 1024) return buf;
  res.setHeader('Vary', 'Accept-Encoding');
  if (/\bbr\b/.test(ae)) {
    res.setHeader('Content-Encoding', 'br');
    return zlib.brotliCompressSync(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } });
  }
  if (/\bgzip\b/.test(ae)) {
    res.setHeader('Content-Encoding', 'gzip');
    return zlib.gzipSync(buf, { level: 6 });
  }
  return buf;
}

function send(req, res, status, body, type) {
  let buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
  res.statusCode = status;
  res.setHeader('Content-Type', type);
  if (!res.getHeader('Cache-Control')) res.setHeader('Cache-Control', 'no-store');
  buf = compress(req, res, buf);
  res.setHeader('Content-Length', buf.length);
  res.end(req.method === 'HEAD' ? undefined : buf);
}
const sendHtml = (req, res, status, body) => send(req, res, status, String(body), 'text/html; charset=utf-8');
const sendJson = (req, res, status, obj) => send(req, res, status, JSON.stringify(obj), 'application/json; charset=utf-8');

function redirect(res, location, status = 303) {
  res.statusCode = status;
  res.setHeader('Location', location);
  res.setHeader('Cache-Control', 'no-store');
  res.end();
}

function clientIp(req) {
  if (config.trustProxy) {
    const cf = req.headers['cf-connecting-ip'];
    if (cf) return String(cf).trim();
    const xff = req.headers['x-forwarded-for'];
    if (xff) return String(xff).split(',')[0].trim();
  }
  return req.socket.remoteAddress || '';
}

// Only allow same-site relative paths as post-login redirect targets.
function safeNext(next, fallback = '/') {
  const s = String(next || '');
  return /^\/(?![/\\])[^\s]*$/.test(s) ? s : fallback;
}

// ---- Static assets (public/) with content hashes for cache busting ----
const TYPES = {
  '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
};
const assets = new Map();
function loadAsset(rel) {
  const file = path.join(config.publicDir, rel);
  if (!file.startsWith(config.publicDir + path.sep)) return null;
  let stat;
  try { stat = fs.statSync(file); } catch { return null; }
  if (!stat.isFile()) return null;
  const cached = assets.get(rel);
  if (cached && cached.mtime === stat.mtimeMs) return cached;
  const buf = fs.readFileSync(file);
  const ext = path.extname(file).toLowerCase();
  const type = TYPES[ext] || 'application/octet-stream';
  const textual = /^(text|image\/svg|application\/(json|manifest))/.test(type);
  const entry = {
    buf, type, mtime: stat.mtimeMs,
    hash: crypto.createHash('sha1').update(buf).digest('hex').slice(0, 10),
    br: textual ? zlib.brotliCompressSync(buf) : null,
    gz: textual ? zlib.gzipSync(buf, { level: 9 }) : null,
  };
  assets.set(rel, entry);
  return entry;
}
function asset(rel) {
  const clean = rel.replace(/^\/+/, '');
  const a = loadAsset(clean);
  return `/static/${clean}${a ? `?v=${a.hash}` : ''}`;
}
function serveStatic(req, res, rel) {
  if (rel.includes('..') || rel.includes('\0')) return false;
  const a = loadAsset(rel);
  if (!a) return false;
  const versioned = /[?&]v=/.test(req.url);
  res.setHeader('Content-Type', a.type);
  res.setHeader('Cache-Control', versioned ? 'public, max-age=31536000, immutable' : 'public, max-age=3600');
  res.setHeader('ETag', `"${a.hash}"`);
  if (req.headers['if-none-match'] === `"${a.hash}"`) { res.statusCode = 304; res.end(); return true; }
  const ae = String(req.headers['accept-encoding'] || '');
  let body = a.buf;
  if (a.br && /\bbr\b/.test(ae)) { body = a.br; res.setHeader('Content-Encoding', 'br'); }
  else if (a.gz && /\bgzip\b/.test(ae)) { body = a.gz; res.setHeader('Content-Encoding', 'gzip'); }
  if (a.br) res.setHeader('Vary', 'Accept-Encoding');
  res.setHeader('Content-Length', body.length);
  res.statusCode = 200;
  res.end(req.method === 'HEAD' ? undefined : body);
  return true;
}

module.exports = {
  HttpError, Router, parseCookies, setCookie, clearCookie, readBody, readJson,
  sendHtml, sendJson, redirect, clientIp, safeNext, asset, serveStatic,
};
