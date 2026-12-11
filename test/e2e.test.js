'use strict';
// End-to-end tests over real HTTP: run with `npm test`. Uses a throwaway data folder and a fake SMTP server.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-test-'));
// The app reads its configuration when first loaded, so set the environment before requiring anything from src/.
Object.assign(process.env, {
  CV_SKIP_DOTENV: '1', DATA_DIR: DATA, NODE_ENV: 'test', SMTP_HOST: '127.0.0.1', SMTP_PORT: '2525',
  SMTP_SECURE: 'false', SMTP_USER: 'mailer', SMTP_PASS: 'secret', SMTP_FROM: 'noreply@test.local',
});
const SAMPLE_480 = path.join(ROOT, 'demo/media/sample-480p.mp4');
const SAMPLE_720 = path.join(ROOT, 'demo/media/sample-720p.mp4');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

// ---------- fake SMTP server ----------
const mail = [];
function startSmtp() {
  const server = net.createServer((sock) => {
    sock.write('220 fake ESMTP\r\n');
    let buf = '';
    let inData = false;
    let data = '';
    sock.on('data', (chunk) => {
      buf += chunk.toString('latin1');
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (inData) {
          if (line === '.') { inData = false; mail.push(data); data = ''; sock.write('250 queued\r\n'); } else data += `${line.startsWith('..') ? line.slice(1) : line}\n`;
          continue;
        }
        const cmd = line.slice(0, 4).toUpperCase();
        if (cmd === 'EHLO') sock.write('250-fake\r\n250-AUTH PLAIN LOGIN\r\n250 OK\r\n');
        else if (cmd === 'AUTH') sock.write('235 ok\r\n');
        else if (cmd === 'DATA') { inData = true; sock.write('354 go ahead\r\n'); }
        else if (cmd === 'QUIT') { sock.write('221 bye\r\n'); sock.end(); }
        else sock.write('250 ok\r\n');
      }
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}
const decodeMail = (raw) => raw.split(/\n\n/).map((part) => {
  const b = part.replace(/\s+/g, '');
  if (/^[A-Za-z0-9+/=]{40,}$/.test(b)) { try { return Buffer.from(b, 'base64').toString('utf8'); } catch { return ''; } }
  return part;
}).join('\n');
async function waitFor(fn, ms = 8000, step = 100) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('Timed out waiting for condition');
    await new Promise((r) => setTimeout(r, step));
  }
}

// ---------- HTTP client with a cookie jar and CSRF header ----------
let BASE = '';
class Client {
  constructor() { this.jar = new Map(); }
  cookieHeader() { return [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '); }
  store(res) {
    for (const c of res.headers.getSetCookie()) {
      const [pair, ...attrs] = c.split(';');
      const i = pair.indexOf('=');
      const name = pair.slice(0, i).trim();
      const value = pair.slice(i + 1).trim();
      if (attrs.some((a) => /max-age=0/i.test(a.trim())) || value === '') this.jar.delete(name); else this.jar.set(name, value);
    }
  }
  csrf() { return decodeURIComponent(this.jar.get('cv_csrf') || ''); }
  async req(method, url, { json, body, headers = {}, csrf = true, redirect = 'manual', bootstrap = true } = {}) {
    if (bootstrap && !this.jar.has('cv_csrf')) await this.req('GET', '/robots.txt', { csrf: false, bootstrap: false });
    const h = { Cookie: this.cookieHeader(), ...headers };
    if (csrf && method !== 'GET' && method !== 'HEAD') h['X-CSRF-Token'] = this.csrf();
    if (json !== undefined) { h['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
    const res = await fetch(BASE + url, { method, headers: h, body, redirect });
    this.store(res);
    return res;
  }
  async json(method, url, opts) {
    const res = await this.req(method, url, opts);
    let data = null;
    try { data = await res.json(); } catch { /* empty */ }
    return { status: res.status, data, res };
  }
  async text(url) { const res = await this.req('GET', url); return { status: res.status, body: await res.text(), res }; }
}

async function upload(client, meta, buf, chunk = 256 * 1024) {
  const created = await client.json('POST', '/admin/api/uploads', { json: { ...meta, size: buf.length } });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const { id } = created.data;
  for (let off = 0; off < buf.length; off += chunk) {
    const part = buf.subarray(off, Math.min(buf.length, off + chunk));
    const r = await client.json('PUT', `/admin/api/uploads/${id}`, { body: part, headers: { 'Content-Type': 'application/octet-stream', 'Upload-Offset': String(off) } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.received, off + part.length);
  }
  return client.json('POST', `/admin/api/uploads/${id}/complete`);
}

let server;
let smtp;
let db;
let config;
const admin = new Client();
const alice = new Client();
const bob = new Client();
const anon = new Client();
const ctx = {};

before(async () => {
  smtp = await startSmtp();
  config = require('../src/config');
  config.smtp.port = smtp.address().port;
  db = require('../src/db');
  const app = require('../server');
  require('../src/lib/jobs').startJobs();
  server = await app.start(0, '127.0.0.1');
  BASE = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  await new Promise((r) => server.close(r));
  smtp.close();
  fs.rmSync(DATA, { recursive: true, force: true });
  setTimeout(() => process.exit(0), 50).unref();
});

test('public pages render with security headers', async () => {
  for (const p of ['/', '/movies', '/series', '/genres', '/search?q=test', '/login', '/register', '/forgot-password', '/about', '/contact', '/privacy', '/terms']) {
    const r = await anon.text(p);
    assert.equal(r.status, 200, p);
    assert.match(r.res.headers.get('content-security-policy'), /default-src 'self'/);
    assert.equal(r.res.headers.get('x-frame-options'), 'DENY');
    assert.equal(r.res.headers.get('x-content-type-options'), 'nosniff');
  }
  const nf = await anon.text('/definitely-not-a-page');
  assert.equal(nf.status, 404);
  assert.match(nf.body, /This reel is missing/);
});

test('first admin is created through the one-time setup link', async () => {
  const { getSetupToken } = require('../src/routes/admin');
  const token = getSetupToken();
  assert.ok(token);
  assert.equal((await admin.text('/admin/setup?token=wrong')).status, 404);
  assert.equal((await admin.text(`/admin/setup?token=${token}`)).status, 200);
  const r = await admin.json('POST', '/admin/api/setup', { json: { token, name: 'Owner', email: 'owner@test.local', password: 'Sup3r-secret-pass' } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(getSetupToken(), null);
  const again = await anon.json('POST', '/admin/api/setup', { json: { token, name: 'X', email: 'x@test.local', password: 'Sup3r-secret-pass' } });
  assert.equal(again.status, 403);
  assert.equal((await admin.text('/admin')).status, 200);
});

test('state-changing requests need the CSRF token', async () => {
  const c = new Client();
  const r = await c.json('POST', '/api/auth/register', { csrf: false, json: { name: 'X', email: 'x@test.local', password: 'abc12345', acceptTerms: true } });
  assert.equal(r.status, 403);
  const cross = await c.json('POST', '/api/auth/register', { headers: { Origin: 'https://evil.example' }, json: { name: 'X', email: 'x@test.local', password: 'abc12345', acceptTerms: true } });
  assert.equal(cross.status, 403);
});

test('members register, log in and get clear errors', async () => {
  let r = await alice.json('POST', '/api/auth/register', { json: { name: 'Alice', email: 'alice@test.local', password: 'short', acceptTerms: true } });
  assert.equal(r.status, 422);
  assert.ok(r.data.fields.password);
  r = await alice.json('POST', '/api/auth/register', { json: { name: 'Alice', email: 'alice@test.local', password: 'Popcorn-123', acceptTerms: true, emailNewReleases: true } });
  assert.equal(r.status, 201);
  assert.ok(alice.jar.has('cv_sid'));
  r = await bob.json('POST', '/api/auth/register', { json: { name: 'Bob', email: 'ALICE@test.local', password: 'Popcorn-123', acceptTerms: true } });
  assert.equal(r.status, 422, 'duplicate email is rejected case-insensitively');
  r = await bob.json('POST', '/api/auth/register', { json: { name: 'Bob', email: 'bob@test.local', password: 'Popcorn-456', acceptTerms: true } });
  assert.equal(r.status, 201);
  const page = await alice.text('/account');
  assert.equal(page.status, 200);
  assert.match(page.body, /alice@test\.local/);
  const c = new Client();
  assert.equal((await c.json('POST', '/api/auth/login', { json: { email: 'alice@test.local', password: 'wrong-pass-1' } })).status, 401);
  assert.equal((await c.json('POST', '/api/auth/login', { json: { email: 'alice@test.local', password: 'Popcorn-123' } })).status, 200);
});

test('login attempts are rate limited per account', async () => {
  const c = new Client();
  let last;
  for (let i = 0; i < 10; i++) last = await c.json('POST', '/api/auth/login', { json: { email: 'ratelimit@test.local', password: `nope-${i}x` } });
  assert.equal(last.status, 429);
  assert.ok(last.res.headers.get('retry-after'));
});

test('admin endpoints reject members and anonymous visitors', async () => {
  assert.equal((await alice.json('POST', '/admin/api/movies', { json: { title: 'X', description: 'Y' } })).status, 401);
  assert.equal((await anon.json('GET', '/admin/api/movies/1/jobs')).status, 401);
  const page = await alice.req('GET', '/admin/movies');
  assert.equal(page.status, 303);
  assert.match(page.headers.get('location'), /^\/admin\/login/);
});

test('admin creates a title; validation and publishing rules apply', async () => {
  let r = await admin.json('POST', '/admin/api/movies', { json: { title: '', description: '' } });
  assert.equal(r.status, 422);
  const genres = db.all('SELECT id FROM genres LIMIT 2').map((g) => String(g.id));
  const featured = String(db.get("SELECT id FROM categories WHERE slug = 'featured'").id);
  r = await admin.json('POST', '/admin/api/movies', { json: {
    title: 'The Test Reel <script>alert(1)</script>', type: 'movie', description: 'A film used by the automated tests.', tagline: 'Testing, testing.',
    release_date: '2025-05-01', content_rating: 'PG', genres, categories: [featured], directors: 'Ada Lovelace',
    cast: 'Grace Hopper as The Admiral\nAlan Turing', trailer_url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
  } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  ctx.movieId = r.data.id;
  ctx.slug = db.get('SELECT slug FROM movies WHERE id = ?', ctx.movieId).slug;
  assert.equal((await admin.json('PUT', `/admin/api/movies/${ctx.movieId}`, { json: { title: 'X', description: 'Y', trailer_url: 'javascript:alert(1)' } })).status, 422);
  r = await admin.json('POST', `/admin/api/movies/${ctx.movieId}/status`, { json: { status: 'published' } });
  assert.equal(r.status, 422, 'cannot publish without a video');
  assert.equal((await anon.text(`/title/${ctx.slug}`)).status, 404, 'drafts are hidden');
});

test('uploads validate content, resume at the right offset and land in storage', async () => {
  // Poster
  let r = await upload(admin, { kind: 'image', name: 'poster.png', movieId: ctx.movieId, target: 'poster' }, PNG);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const img = await anon.req('GET', r.data.url);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/png');
  assert.match(img.headers.get('cache-control'), /immutable/);
  // A disguised HTML file is rejected and removed
  const evil = Buffer.from('<html><script>alert(document.cookie)</script></html>');
  r = await upload(admin, { kind: 'image', name: 'evil.png', movieId: ctx.movieId, target: 'backdrop' }, evil);
  assert.equal(r.status, 415);
  assert.equal(fs.readdirSync(path.join(DATA, 'tmp', 'uploads')).length, 0, 'temp files are cleaned up');
  // Wrong file extension is refused up front
  assert.equal((await admin.json('POST', '/admin/api/uploads', { json: { kind: 'video', name: 'virus.exe', size: 100, movieId: ctx.movieId } })).status, 415);
  // Video in several chunks, including an out-of-order chunk that the server refuses with the right offset
  const video = fs.readFileSync(SAMPLE_480);
  const created = await admin.json('POST', '/admin/api/uploads', { json: { kind: 'video', name: 'film.mp4', size: video.length, movieId: ctx.movieId } });
  const id = created.data.id;
  const bad = await admin.json('PUT', `/admin/api/uploads/${id}`, { body: video.subarray(1000, 2000), headers: { 'Content-Type': 'application/octet-stream', 'Upload-Offset': '1000' } });
  assert.equal(bad.status, 409);
  assert.equal(bad.data.received, 0);
  for (let off = 0; off < video.length; off += 300_000) {
    const part = video.subarray(off, Math.min(video.length, off + 300_000));
    const p = await admin.json('PUT', `/admin/api/uploads/${id}`, { body: part, headers: { 'Content-Type': 'application/octet-stream', 'Upload-Offset': String(off) } });
    assert.equal(p.status, 200);
  }
  r = await admin.json('POST', `/admin/api/uploads/${id}/complete`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  ctx.fileId = r.data.file.id;
  const row = db.get('SELECT * FROM video_files WHERE id = ?', ctx.fileId);
  assert.equal(row.quality, '480p');
  assert.equal(row.video_codec, 'h264');
  assert.ok(fs.existsSync(path.join(DATA, 'storage', row.storage_key)));
  assert.equal(db.get('SELECT duration_minutes FROM movies WHERE id = ?', ctx.movieId).duration_minutes, 1, 'runtime filled from the video');
  // Subtitles: SRT is converted to WebVTT
  const srt = Buffer.from('1\n00:00:01,000 --> 00:00:03,000\nHello there\n\n2\n00:00:04,000 --> 00:00:06,000\nSecond line\n');
  r = await upload(admin, { kind: 'subtitle', name: 'english.srt', movieId: ctx.movieId, label: 'English', language: 'en' }, srt);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  ctx.subId = r.data.subtitle.id;
});

test('ffmpeg creates lower qualities in the background', async (t) => {
  if (!require('../src/lib/media').ffmpegAvailable()) { t.skip('ffmpeg is not installed'); return; }
  const r = await upload(admin, { kind: 'video', name: 'film-720.mp4', movieId: ctx.movieId }, fs.readFileSync(SAMPLE_720), 2 * 1024 * 1024);
  assert.equal(r.status, 200);
  assert.equal(db.get("SELECT quality FROM video_files WHERE id = ?", r.data.file.id).quality, '720p');
  // 480p already exists, so nothing to derive: ask for it explicitly and expect a clear refusal
  const d = await admin.json('POST', `/admin/api/video-files/${r.data.file.id}/derive`);
  assert.equal(d.status, 422);
  // Delete the 480p and derive it from the 720p
  assert.equal((await admin.json('DELETE', `/admin/api/video-files/${ctx.fileId}`)).status, 200);
  const d2 = await admin.json('POST', `/admin/api/video-files/${r.data.file.id}/derive`);
  assert.equal(d2.status, 200, JSON.stringify(d2.data));
  const done = await waitFor(() => db.get("SELECT * FROM transcode_jobs WHERE mode = 'derive' AND status IN ('done','failed')"), 90_000, 500);
  assert.equal(done.status, 'done', done.error || '');
  const out = db.get('SELECT * FROM video_files WHERE id = ?', done.output_file_id);
  assert.equal(out.quality, '480p');
  assert.equal(out.source, 'generated');
  ctx.fileId = r.data.file.id;
});

test('publishing makes the title public and notifies opted-in members', async () => {
  const r = await admin.json('POST', `/admin/api/movies/${ctx.movieId}/status`, { json: { status: 'published' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const home = await anon.text('/');
  assert.match(home.body, /The Test Reel/);
  assert.ok(!home.body.includes('<script>alert(1)</script>'), 'titles are escaped');
  assert.match(home.body, /The Test Reel &lt;script&gt;/);
  assert.equal((await anon.text(`/title/${ctx.slug}`)).status, 200);
  assert.match((await anon.text('/movies')).body, /The Test Reel/);
  assert.match((await anon.text('/search?q=Grace+Hopper')).body, /The Test Reel/, 'search covers cast names');
  const s = await anon.json('GET', '/api/search/suggest?q=test%20reel');
  assert.equal(s.data.items[0].url, `/title/${ctx.slug}`);
  const n = await alice.json('GET', '/api/notifications');
  assert.equal(n.data.unread, 1);
  const msg = await waitFor(() => mail.find((m) => decodeMail(m).includes('is now on') || /Now streaming/.test(m)));
  assert.match(msg, /alice@test\.local/);
  assert.ok(!mail.some((m) => m.includes('bob@test.local')), 'members who did not opt in get no email');
});

test('streaming supports byte ranges and requires login by default', async () => {
  const url = `/media/stream/${ctx.fileId}`;
  assert.equal((await anon.req('GET', url)).status, 401);
  const size = db.get('SELECT size_bytes FROM video_files WHERE id = ?', ctx.fileId).size_bytes;
  let r = await alice.req('GET', url, { headers: { Range: 'bytes=0-99' } });
  assert.equal(r.status, 206);
  assert.equal(r.headers.get('content-range'), `bytes 0-99/${size}`);
  assert.equal((await r.arrayBuffer()).byteLength, 100);
  r = await alice.req('GET', url, { headers: { Range: 'bytes=-10' } });
  assert.equal(r.status, 206);
  assert.equal((await r.arrayBuffer()).byteLength, 10);
  r = await alice.req('GET', url, { headers: { Range: `bytes=${size + 10}-` } });
  assert.equal(r.status, 416);
  r = await alice.req('HEAD', url);
  assert.equal(r.status, 200);
  assert.equal(Number(r.headers.get('content-length')), size);
  assert.equal(r.headers.get('accept-ranges'), 'bytes');
  const sub = await alice.text(`/media/subtitles/${ctx.subId}.vtt`);
  assert.equal(sub.status, 200);
  assert.match(sub.body, /^WEBVTT/);
  assert.match(sub.body, /00:00:01\.000 --> 00:00:03\.000/);
  const watch = await alice.text(`/watch/${ctx.slug}`);
  assert.equal(watch.status, 200);
  assert.match(watch.body, /"sources":\[/);
  const guest = await anon.req('GET', `/watch/${ctx.slug}`);
  assert.equal(guest.status, 303);
});

test('progress, continue watching, views, My List and favourites', async () => {
  let r = await alice.json('POST', '/api/progress', { json: { movieId: ctx.movieId, position: 12, duration: 30 } });
  assert.equal(r.status, 200);
  assert.equal(r.data.completed, false);
  assert.match((await alice.text('/')).body, /Continue watching for Alice/);
  assert.match((await alice.text(`/watch/${ctx.slug}`)).body, /"resume":12/);
  r = await alice.json('POST', '/api/views', { json: { movieId: ctx.movieId } });
  assert.equal(r.data.counted, true);
  r = await alice.json('POST', '/api/views', { json: { movieId: ctx.movieId } });
  assert.equal(r.data.counted, false, 'repeat views within 6 hours count once');
  assert.equal(db.get('SELECT view_count FROM movies WHERE id = ?', ctx.movieId).view_count, 1);
  r = await alice.json('POST', `/api/watchlist/${ctx.movieId}`);
  assert.equal(r.data.inList, true);
  assert.match((await alice.text('/my-list')).body, /The Test Reel/);
  r = await alice.json('POST', `/api/favorites/${ctx.movieId}`);
  assert.equal(r.data.favorite, true);
  assert.match((await alice.text('/my-list?tab=favorites')).body, /The Test Reel/);
  r = await alice.json('POST', `/api/watchlist/${ctx.movieId}`);
  assert.equal(r.data.inList, false);
  assert.equal((await anon.json('POST', `/api/watchlist/${ctx.movieId}`)).status, 401);
  r = await alice.json('POST', '/api/progress', { json: { movieId: ctx.movieId, position: 29.5, duration: 30 } });
  assert.equal(r.data.completed, true);
  assert.doesNotMatch((await alice.text('/')).body, /Continue watching for Alice/);
});

test('downloads respect the admin switch, track progress and support resuming', async () => {
  let r = await alice.json('GET', `/api/titles/${ctx.movieId}/downloads`);
  assert.equal(r.status, 403, 'downloads are off by default');
  assert.equal((await admin.json('POST', `/admin/api/movies/${ctx.movieId}/downloads`, { json: { enabled: true } })).status, 200);
  r = await alice.json('GET', `/api/titles/${ctx.movieId}/downloads`);
  assert.equal(r.status, 200);
  assert.ok(r.data.files.length >= 1);
  const file = r.data.files.find((f) => f.id === ctx.fileId) || r.data.files[0];
  r = await alice.json('POST', '/api/downloads', { json: { fileId: file.id } });
  assert.equal(r.status, 201);
  const full = await alice.req('GET', r.data.url);
  assert.equal(full.status, 200);
  assert.match(full.headers.get('content-disposition'), /^attachment; filename="The Test Reel/);
  assert.equal((await full.arrayBuffer()).byteLength, file.size);
  const status = await waitFor(async () => { const s = await alice.json('GET', `/api/downloads/${r.data.id}`); return s.data.status === 'completed' && s.data; });
  assert.equal(status.bytes, file.size);
  assert.equal(db.get('SELECT download_count FROM movies WHERE id = ?', ctx.movieId).download_count, 1);
  // Interrupted then resumed with a Range request
  r = await alice.json('POST', '/api/downloads', { json: { fileId: file.id } });
  const part = await alice.req('GET', r.data.url, { headers: { Range: 'bytes=0-999' } });
  assert.equal(part.status, 206);
  await part.arrayBuffer();
  await waitFor(async () => (await alice.json('GET', `/api/downloads/${r.data.id}`)).data.status === 'interrupted');
  const rest = await alice.req('GET', r.data.url, { headers: { Range: 'bytes=1000-' } });
  assert.equal(rest.status, 206);
  await rest.arrayBuffer();
  await waitFor(async () => (await alice.json('GET', `/api/downloads/${r.data.id}`)).data.status === 'completed');
  assert.equal((await bob.json('GET', `/api/downloads/${r.data.id}`)).status, 404, 'members only see their own downloads');
  assert.match((await alice.text('/account/downloads')).body, /Completed/);
  assert.equal((await anon.req('GET', '/media/download/not-a-real-token')).status, 410);
});

test('reviews update ratings; only authors and moderators can remove them', async () => {
  let r = await alice.json('POST', `/api/reviews/${ctx.movieId}`, { json: { rating: 5, body: 'Brilliant.' } });
  assert.equal(r.status, 200);
  r = await bob.json('POST', `/api/reviews/${ctx.movieId}`, { json: { rating: 2, body: '<b>meh</b>' } });
  assert.equal(r.status, 200);
  assert.equal(db.get('SELECT rating_avg FROM movies WHERE id = ?', ctx.movieId).rating_avg, 3.5);
  const page = (await anon.text(`/title/${ctx.slug}`)).body;
  assert.match(page, /&lt;b&gt;meh&lt;\/b&gt;/);
  const aliceReview = db.get('SELECT id FROM reviews WHERE body = ?', 'Brilliant.').id;
  assert.equal((await bob.json('DELETE', `/api/reviews/${aliceReview}`)).status, 403);
  const bobId = db.get("SELECT id FROM users WHERE email = 'bob@test.local'").id;
  assert.equal((await admin.json('PATCH', `/admin/api/users/${bobId}`, { json: { role: 'moderator' } })).status, 200);
  assert.equal((await bob.json('DELETE', `/api/reviews/${aliceReview}`)).status, 200);
  assert.equal(db.get('SELECT rating_avg FROM movies WHERE id = ?', ctx.movieId).rating_avg, 2);
  assert.equal((await alice.json('POST', `/api/reviews/${ctx.movieId}`, { json: { rating: 9 } })).status, 422);
});

test('password reset by email: single-use link, other sessions signed out', async () => {
  const before = mail.length;
  let r = await anon.json('POST', '/api/auth/forgot', { json: { email: 'alice@test.local' } });
  assert.equal(r.status, 200);
  r = await anon.json('POST', '/api/auth/forgot', { json: { email: 'nobody@test.local' } });
  assert.equal(r.status, 200, 'same answer for unknown emails');
  const msg = await waitFor(() => mail.slice(before).map(decodeMail).find((m) => m.includes('reset-password?token=')));
  const token = /reset-password\?token=([\w-]+)/.exec(msg)[1];
  assert.match((await anon.text(`/reset-password?token=${token}`)).body, /Set a new password/);
  const fresh = new Client();
  r = await fresh.json('POST', '/api/auth/reset', { json: { token, password: 'New-popcorn-789' } });
  assert.equal(r.status, 200);
  assert.equal((await alice.json('GET', '/api/notifications')).status, 401, 'old session was revoked');
  assert.equal((await fresh.json('POST', '/api/auth/reset', { json: { token, password: 'Another-pass-1' } })).status, 400, 'link works once');
  r = await alice.json('POST', '/api/auth/login', { json: { email: 'alice@test.local', password: 'New-popcorn-789' } });
  assert.equal(r.status, 200);
});

test('account: profile, avatar, password change', async () => {
  let r = await alice.json('PUT', '/api/account/profile', { json: { displayName: 'Alice A.', bio: 'Film fan', emailNewReleases: false } });
  assert.equal(r.status, 200);
  r = await alice.json('POST', '/api/account/avatar', { body: PNG, headers: { 'Content-Type': 'image/png' } });
  assert.equal(r.status, 200);
  assert.equal((await anon.req('GET', r.data.url)).status, 200);
  r = await alice.json('POST', '/api/account/avatar', { body: Buffer.from('GIF89a not really'), headers: { 'Content-Type': 'image/gif' } });
  assert.equal(r.status, 415);
  r = await alice.json('PUT', '/api/account/password', { json: { current: 'wrong-pass-9', next: 'Newer-pass-123' } });
  assert.equal(r.status, 422);
  r = await alice.json('PUT', '/api/account/password', { json: { current: 'New-popcorn-789', next: 'Newer-pass-123' } });
  assert.equal(r.status, 200);
  assert.match((await alice.text('/account')).body, /Alice A\./);
});

test('blocking a member signs them out and stops log in', async () => {
  const bobId = db.get("SELECT id FROM users WHERE email = 'bob@test.local'").id;
  assert.equal((await admin.json('PATCH', `/admin/api/users/${bobId}`, { json: { status: 'blocked' } })).status, 200);
  assert.equal((await bob.json('GET', '/api/notifications')).status, 401);
  const r = await bob.json('POST', '/api/auth/login', { json: { email: 'bob@test.local', password: 'Popcorn-456' } });
  assert.equal(r.status, 403);
  assert.match(r.data.error, /blocked/);
  assert.equal((await admin.json('PATCH', `/admin/api/users/${bobId}`, { json: { status: 'active' } })).status, 200);
});

test('admin roles: editors manage content but not members, and must change a temporary password', async () => {
  let r = await admin.json('POST', '/admin/api/admins', { json: { name: 'Eddie', email: 'editor@test.local', role: 'editor', password: 'Temp-password-1' } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const editor = new Client();
  assert.equal((await editor.json('POST', '/admin/api/login', { json: { email: 'editor@test.local', password: 'Temp-password-1' } })).status, 200);
  r = await editor.json('POST', '/admin/api/genres', { json: { name: 'Nollywood' } });
  assert.equal(r.status, 403, 'temporary password must be changed first');
  assert.equal((await editor.json('PUT', '/admin/api/account/password', { json: { current: 'Temp-password-1', next: 'Editor-password-22' } })).status, 200);
  assert.equal((await editor.json('POST', '/admin/api/genres', { json: { name: 'Nollywood' } })).status, 201);
  const aliceId = db.get("SELECT id FROM users WHERE email = 'alice@test.local'").id;
  assert.equal((await editor.json('PATCH', `/admin/api/users/${aliceId}`, { json: { status: 'blocked' } })).status, 403);
  assert.equal((await editor.json('PUT', '/admin/api/settings', { json: { site_name: 'Hacked' } })).status, 403);
  assert.equal((await editor.req('GET', '/admin/users')).status, 403);
  const ownerId = db.get("SELECT id FROM admins WHERE email = 'owner@test.local'").id;
  assert.equal((await admin.json('DELETE', `/admin/api/admins/${ownerId}`)).status, 422, 'cannot delete yourself');
});

test('paths outside storage and static folders are unreachable', async () => {
  for (const p of ['/media/img/images/..%2f..%2fapp.db', '/media/img/../app.db', '/static/../server.js', '/static/%2e%2e/server.js', '/media/img/storage/x.jpg']) {
    const r = await anon.req('GET', p);
    assert.ok([400, 404].includes(r.status), `${p} -> ${r.status}`);
  }
});

test('contact form saves to the database and shows in the admin inbox', async () => {
  const r = await anon.json('POST', '/api/contact', { json: { name: 'Visitor', email: 'v@test.local', subject: 'Licensing', message: 'Can we list our film?' } });
  assert.equal(r.status, 201);
  assert.match((await admin.text('/admin/messages')).body, /Licensing/);
});

test('settings: open streaming for guests, rename the site', async () => {
  const s = require('../src/services/settings').getSettings();
  const r = await admin.json('PUT', '/admin/api/settings', { json: { ...s, site_name: 'Reel Test', require_login_to_watch: false, allow_registration: true, auto_generate_qualities: true } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match((await anon.text('/')).body, /Reel Test/);
  const g = await anon.req('GET', `/media/stream/${ctx.fileId}`, { headers: { Range: 'bytes=0-9' } });
  assert.equal(g.status, 206);
});

test('admin dashboard, lists and editor pages render', async () => {
  for (const p of ['/admin', '/admin/movies', '/admin/movies/new', `/admin/movies/${ctx.movieId}`, '/admin/categories', '/admin/users', '/admin/reviews', '/admin/admins', '/admin/settings', '/admin/account', `/admin/preview/${ctx.movieId}`]) {
    const r = await admin.text(p);
    assert.equal(r.status, 200, p);
  }
});

test('demo content installs and is fully removed', async () => {
  execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'scripts/seed-demo.js'), '--titles-only'], { env: { ...process.env }, stdio: 'pipe' });
  assert.equal(db.get('SELECT COUNT(*) AS n FROM movies WHERE is_demo = 1').n, 15);
  assert.match((await anon.text('/')).body, /Neon Requiem/);
  const r = await admin.json('POST', '/admin/api/demo/purge');
  assert.equal(r.status, 200);
  assert.equal(r.data.removed, 15);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM movies WHERE is_demo = 1').n, 0);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM users WHERE is_demo = 1').n, 0);
});

test('deleting a title removes its files from storage', async () => {
  const keys = db.all('SELECT storage_key FROM video_files WHERE movie_id = ?', ctx.movieId).map((r) => r.storage_key);
  assert.ok(keys.length > 0);
  const r = await admin.json('DELETE', `/admin/api/movies/${ctx.movieId}`);
  assert.equal(r.status, 200);
  for (const k of keys) assert.equal(fs.existsSync(path.join(DATA, 'storage', k)), false, k);
  assert.equal(fs.existsSync(path.join(DATA, 'storage', 'videos', String(ctx.movieId))), false);
  assert.equal((await anon.text(`/title/${ctx.slug}`)).status, 404);
});
