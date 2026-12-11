'use strict';
// "New release" notifications: an in-site bell notification for everyone, plus email for members who opted in.
const db = require('../db');
const config = require('../config');
const { getSettings } = require('./settings');
const { queueEmail, emailLayout } = require('../lib/mailer');
const { escapeHtml } = require('../lib/html');

function onPublished(movieId) {
  const movie = db.get('SELECT * FROM movies WHERE id = ?', movieId);
  if (!movie || movie.status !== 'published' || movie.notified_at || movie.is_demo) return false;
  const s = getSettings();
  const link = `/title/${movie.slug}`;
  const blurb = (movie.tagline || movie.description || '').slice(0, 160);
  db.tx(() => {
    db.run('INSERT INTO notifications (movie_id, title, body, link) VALUES (?, ?, ?, ?)',
      movie.id, `New ${movie.type === 'series' ? 'series' : 'film'}: ${movie.title}`, blurb, link);
    db.run('UPDATE movies SET notified_at = ? WHERE id = ?', db.now(), movie.id);
  });
  const recipients = db.all(`SELECT u.email, p.display_name FROM users u JOIN user_profiles p ON p.user_id = u.id
    WHERE u.status = 'active' AND u.email_new_releases = 1 AND u.is_demo = 0`);
  const url = `${config.publicUrl}${link}`;
  recipients.forEach((u, i) => {
    queueEmail({
      to: u.email,
      subject: `Now streaming on ${s.site_name}: ${movie.title}`,
      text: `Hi ${u.display_name},\n\n${movie.title} is now on ${s.site_name}.\n${blurb}\n\nWatch it here: ${url}\n\nYou get these emails because you turned on new release alerts. Turn them off any time from your account page: ${config.publicUrl}/account`,
      html: emailLayout({
        siteName: s.site_name,
        heading: `${movie.title} is now streaming`,
        bodyHtml: `<p>Hi ${escapeHtml(u.display_name)},</p><p>${escapeHtml(blurb)}</p>`,
        buttonText: 'Watch now',
        buttonUrl: url,
        footer: 'You get these emails because you turned on new release alerts. Turn them off from your account page.',
      }),
      delayMs: i * 1000,
    });
  });
  return true;
}

module.exports = { onPublished };
