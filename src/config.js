'use strict';
// Central configuration. Values come from environment variables or an optional .env file
// in the project root (loaded with Node's built-in process.loadEnvFile).
const path = require('node:path');
const fs = require('node:fs');

const root = path.resolve(__dirname, '..');
const envFile = path.join(root, '.env');
if (fs.existsSync(envFile) && !process.env.CV_SKIP_DOTENV) {
  try { process.loadEnvFile(envFile); } catch (err) { console.warn(`[config] Could not read .env: ${err.message}`); }
}

const env = process.env;
const bool = (v, d = false) => (v == null || v === '' ? d : /^(1|true|yes|on)$/i.test(String(v)));
const int = (v, d) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : d; };

const port = int(env.PORT, 3000);
const publicUrl = (env.PUBLIC_URL || `http://localhost:${port}`).replace(/\/+$/, '');
const dataDir = path.resolve(root, env.DATA_DIR || 'data');
const smtpPort = int(env.SMTP_PORT, 587);

module.exports = {
  root,
  dataDir,
  dbFile: path.join(dataDir, 'app.db'),
  storageDir: path.join(dataDir, 'storage'),
  tmpDir: path.join(dataDir, 'tmp'),
  publicDir: path.join(root, 'public'),
  port,
  host: env.HOST || '0.0.0.0',
  publicUrl,
  isProd: env.NODE_ENV === 'production',
  // Set TRUST_PROXY=true when running behind Nginx, Caddy, Cloudflare or a PaaS load balancer,
  // so client IPs (for rate limiting) come from X-Forwarded-For.
  trustProxy: bool(env.TRUST_PROXY, false),
  secureCookies: bool(env.SECURE_COOKIES, publicUrl.startsWith('https://')),
  defaultSiteName: env.SITE_NAME || 'CineVault',
  maxVideoBytes: int(env.MAX_VIDEO_MB, 20480) * 1024 * 1024,
  maxImageBytes: 12 * 1024 * 1024,
  maxSubtitleBytes: 3 * 1024 * 1024,
  maxAvatarBytes: 5 * 1024 * 1024,
  uploadChunkBytes: 8 * 1024 * 1024,
  smtp: {
    host: env.SMTP_HOST || '',
    port: smtpPort,
    secure: bool(env.SMTP_SECURE, smtpPort === 465),
    user: env.SMTP_USER || '',
    pass: env.SMTP_PASS || '',
    from: env.SMTP_FROM || env.SMTP_USER || '',
  },
  // Email through an HTTPS API instead of SMTP (for hosts that block SMTP, like Railway's free and Hobby plans).
  mailApi: {
    provider: (env.MAIL_API || '').toLowerCase(),   // 'resend' or 'brevo'
    key: env.MAIL_API_KEY || '',
    from: env.MAIL_FROM || env.SMTP_FROM || '',     // "Name <address@example.com>" or just the address
  },
  ffmpegPath: env.FFMPEG_PATH || 'ffmpeg',
  ffprobePath: env.FFPROBE_PATH || 'ffprobe',
  logRequests: bool(env.LOG_REQUESTS, false),
};
