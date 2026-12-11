'use strict';
// Outgoing email over SMTP, or over an HTTPS email API (Resend or Brevo) when MAIL_API is set (works with Gmail, Brevo, Mailgun, SendGrid, Resend, Zoho, Amazon SES...).
// Built on node:net / node:tls so it needs no packages. Emails go through a small database queue
// with retries. When SMTP is not configured, emails are written to the server log instead.
const net = require('node:net');
const tls = require('node:tls');
const os = require('node:os');
const crypto = require('node:crypto');
const config = require('../config');
const db = require('../db');

const apiConfigured = () => Boolean(['resend', 'brevo'].includes(config.mailApi.provider) && config.mailApi.key && config.mailApi.from);
const isConfigured = () => apiConfigured() || Boolean(config.smtp.host && config.smtp.from);

// Send through an HTTPS email API (Resend or Brevo). Plain web requests, so no SMTP port is needed.
async function apiSend({ to, subject, text, html, fromName }) {
  const { provider, key, from } = config.mailApi;
  const m = /^\s*(.*?)\s*<([^>]+)>\s*$/.exec(from);
  const address = m ? m[2].trim() : from.trim();
  const name = (m && m[1].replace(/^"|"$/g, '')) || fromName || '';
  let url, headers, body;
  if (provider === 'resend') {
    url = 'https://api.resend.com/emails';
    headers = { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
    body = { from: name ? `${name} <${address}>` : address, to: [to], subject, text, ...(html ? { html } : {}) };
  } else {
    url = 'https://api.brevo.com/v3/smtp/email';
    headers = { 'api-key': key, 'Content-Type': 'application/json', accept: 'application/json' };
    body = { sender: { email: address, ...(name ? { name } : {}) }, to: [{ email: to }], subject, textContent: text, ...(html ? { htmlContent: html } : {}) };
  }
  let res;
  try {
    res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
  } catch (err) {
    throw new Error(`${provider} API request failed: ${err.cause ? `${err.cause.code || ''} ${err.cause.message || ''}` : err.message}`.trim());
  }
  if (!res.ok) throw new Error(`${provider} API error ${res.status}: ${(await res.text().catch(() => '')).slice(0, 300)}`);
}

function encodeHeader(s) {
  // RFC 2047 for non-ASCII subjects and names
  return /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`;
}
const wrap76 = (b64) => b64.replace(/.{1,76}/g, '$&\r\n');
const addressOnly = (s) => { const m = /<([^>]+)>/.exec(s); return (m ? m[1] : s).trim(); };

function buildMessage({ from, fromName, to, subject, text, html }) {
  const boundary = `b_${crypto.randomBytes(12).toString('hex')}`;
  const domain = addressOnly(from).split('@')[1] || 'localhost';
  const headers = [
    `From: ${fromName ? `"${encodeHeader(fromName).replace(/"/g, '')}" ` : ''}<${addressOnly(from)}>`,
    `To: <${to}>`,
    `Subject: ${encodeHeader(subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${crypto.randomBytes(16).toString('hex')}@${domain}>`,
    'MIME-Version: 1.0',
  ];
  let body;
  if (html) {
    headers.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);
    body = [
      `--${boundary}`, 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '',
      wrap76(Buffer.from(text, 'utf8').toString('base64')),
      `--${boundary}`, 'Content-Type: text/html; charset=utf-8', 'Content-Transfer-Encoding: base64', '',
      wrap76(Buffer.from(html, 'utf8').toString('base64')),
      `--${boundary}--`, '',
    ].join('\r\n');
  } else {
    headers.push('Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64');
    body = `\r\n${wrap76(Buffer.from(text, 'utf8').toString('base64'))}`;
  }
  return `${headers.join('\r\n')}\r\n${html ? '\r\n' : ''}${body}`;
}

// Minimal SMTP client: EHLO, STARTTLS, AUTH PLAIN/LOGIN, MAIL, RCPT, DATA, QUIT.
function smtpSend(opts, message) {
  return new Promise((resolve, reject) => {
    let socket;
    let buffer = '';
    let waiter = null;
    let done = false;
    const lines = [];
    const fail = (err) => { if (done) return; done = true; try { socket.destroy(); } catch { /* ignore */ } reject(err); };

    function onData(chunk) {
      buffer += chunk.toString('utf8');
      let idx;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).replace(/\r$/, '');
        buffer = buffer.slice(idx + 1);
        lines.push(line);
        if (/^\d{3} /.test(line) || /^\d{3}$/.test(line)) {
          const reply = { code: parseInt(line.slice(0, 3), 10), lines: lines.splice(0) };
          if (waiter) { const w = waiter; waiter = null; w(reply); }
        }
      }
    }
    const read = () => new Promise((res) => { waiter = res; });
    const attach = (s) => {
      s.setTimeout(opts.timeoutMs || 20000, () => fail(new Error('SMTP connection timed out')));
      s.on('data', onData);
      s.on('error', fail);
    };
    async function cmd(line, expect) {
      socket.write(`${line}\r\n`);
      const r = await read();
      if (!expect.includes(r.code)) throw new Error(`SMTP ${line.split(' ')[0]} failed: ${r.lines.join(' | ')}`);
      return r;
    }

    const tlsOpts = { host: opts.host, servername: opts.host, rejectUnauthorized: opts.rejectUnauthorized !== false };
    socket = opts.secure ? tls.connect({ ...tlsOpts, port: opts.port }) : net.connect({ host: opts.host, port: opts.port });
    attach(socket);

    (async () => {
      const greet = await read();
      if (greet.code !== 220) throw new Error(`SMTP greeting failed: ${greet.lines.join(' ')}`);
      const hostname = os.hostname() || 'localhost';
      let ehlo = await cmd(`EHLO ${hostname}`, [250]);
      if (!opts.secure && ehlo.lines.some((l) => /STARTTLS/i.test(l))) {
        await cmd('STARTTLS', [220]);
        socket.removeListener('data', onData);
        socket = tls.connect({ ...tlsOpts, socket });
        attach(socket);
        await new Promise((res, rej) => { socket.once('secureConnect', res); socket.once('error', rej); });
        ehlo = await cmd(`EHLO ${hostname}`, [250]);
      }
      if (opts.user) {
        const caps = ehlo.lines.join(' ').toUpperCase();
        if (caps.includes('PLAIN') || !caps.includes('LOGIN')) {
          await cmd(`AUTH PLAIN ${Buffer.from(`\0${opts.user}\0${opts.pass}`).toString('base64')}`, [235]);
        } else {
          await cmd('AUTH LOGIN', [334]);
          await cmd(Buffer.from(opts.user).toString('base64'), [334]);
          await cmd(Buffer.from(opts.pass).toString('base64'), [235]);
        }
      }
      await cmd(`MAIL FROM:<${addressOnly(opts.from)}>`, [250]);
      await cmd(`RCPT TO:<${message.to}>`, [250, 251]);
      await cmd('DATA', [354]);
      const data = buildMessage({ ...message, from: opts.from, fromName: message.fromName })
        .replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..');
      await cmd(`${data}\r\n.`, [250]);
      try { await cmd('QUIT', [221]); } catch { /* some servers just close */ }
      done = true;
      socket.end();
      resolve(true);
    })().catch(fail);
  });
}

function queueEmail({ to, subject, text, html, delayMs = 0 }) {
  db.run('INSERT INTO email_queue (to_email, subject, text_body, html_body, send_after) VALUES (?, ?, ?, ?, ?)',
    to, subject, text, html || null, db.fromNow(delayMs));
  kick();
}

let running = false;
let timer = null;
async function processQueue() {
  if (running) return;
  running = true;
  try {
    const { getSetting } = require('../services/settings');
    const fromName = getSetting('site_name');
    const batch = db.all("SELECT * FROM email_queue WHERE status = 'queued' AND send_after <= ? ORDER BY id LIMIT 20", db.now());
    for (const m of batch) {
      try {
        if (apiConfigured()) {
          await apiSend({ to: m.to_email, subject: m.subject, text: m.text_body, html: m.html_body, fromName });
        } else if (isConfigured()) {
          await smtpSend(config.smtp, { to: m.to_email, subject: m.subject, text: m.text_body, html: m.html_body, fromName });
        } else {
          console.log(`\n[mail] SMTP is not configured, so this email was logged instead of sent.\n  To: ${m.to_email}\n  Subject: ${m.subject}\n${m.text_body.split('\n').map((l) => `  ${l}`).join('\n')}\n`);
        }
        db.run("UPDATE email_queue SET status = 'sent', sent_at = ?, attempts = attempts + 1 WHERE id = ?", db.now(), m.id);
      } catch (err) {
        const attempts = m.attempts + 1;
        const failed = attempts >= 5;
        db.run('UPDATE email_queue SET attempts = ?, last_error = ?, status = ?, send_after = ? WHERE id = ?',
          attempts, String(err.message).slice(0, 500), failed ? 'failed' : 'queued', db.fromNow(attempts * attempts * 60_000), m.id);
        console.error(`[mail] Could not send to ${m.to_email}: ${err.message}`);
      }
    }
  } finally {
    running = false;
  }
}
function kick() { setImmediate(() => processQueue().catch((e) => console.error('[mail]', e))); }
function startMailer() {
  if (timer) return;
  timer = setInterval(kick, 15_000);
  timer.unref();
  kick();
}

// Simple branded HTML wrapper for transactional emails.
function emailLayout({ siteName, heading, bodyHtml, buttonText, buttonUrl, footer }) {
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  return `<!doctype html><html><body style="margin:0;background:#070605;padding:32px 16px;font-family:Arial,Helvetica,sans-serif;color:#f3f0ea">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="100%" style="max-width:520px;background:#12100d;border:1px solid #3a3223;border-radius:10px;padding:32px" cellpadding="0" cellspacing="0">
<tr><td style="font-size:22px;font-weight:bold;color:#e0bd68;font-family:Georgia,'Times New Roman',serif;letter-spacing:1px;padding-bottom:20px">${esc(siteName)}</td></tr>
<tr><td style="font-size:20px;font-weight:bold;padding-bottom:12px">${esc(heading)}</td></tr>
<tr><td style="font-size:15px;line-height:1.6;color:#d6d1c8">${bodyHtml}</td></tr>
${buttonUrl ? `<tr><td style="padding:24px 0"><a href="${esc(buttonUrl)}" style="background:#c9a24b;color:#17110a;text-decoration:none;font-weight:bold;padding:12px 22px;border-radius:6px;display:inline-block">${esc(buttonText)}</a></td></tr>` : ''}
<tr><td style="font-size:12px;color:#8f8a82;padding-top:8px">${esc(footer || '')}</td></tr>
</table></td></tr></table></body></html>`;
}

module.exports = { smtpSend, buildMessage, queueEmail, processQueue, startMailer, isConfigured, emailLayout };
