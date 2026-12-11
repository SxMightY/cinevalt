'use strict';
// Media delivery: images, video streaming (HTTP range requests), subtitles, trailers, downloads.
const db = require('../db');
const media = require('../lib/media');
const downloads = require('../services/downloads');
const { HttpError } = require('../lib/http');
const { isOn } = require('../services/settings');
const { sha256 } = require('../lib/security');
const { toId, slugify } = require('../lib/util');

function playableFile(id, purpose) {
  const f = db.get(`SELECT f.*, m.status, m.title, m.slug FROM video_files f JOIN movies m ON m.id = f.movie_id
    WHERE f.id = ? AND f.purpose = ?`, toId(id), purpose);
  if (!f || f.status !== 'published') throw new HttpError(404, 'Not found');
  return f;
}

module.exports = (router) => {
  router.get('/media/img/:folder/:name', (req, res) => {
    const key = `${req.params.folder}/${req.params.name}`;
    if (!['images', 'avatars'].includes(req.params.folder) || !media.isValidKey(key)) throw new HttpError(404, 'Not found');
    media.serveFile(req, res, media.keyPath(key), { mime: media.mimeForKey(key), cache: 'public, max-age=31536000, immutable' });
  });

  router.get('/media/stream/:id', (req, res) => {
    const f = playableFile(req.params.id, 'main');
    if (isOn('require_login_to_watch') && !req.user) throw new HttpError(401, 'Log in to watch.');
    media.serveFile(req, res, media.keyPath(f.storage_key), { mime: f.mime });
  });

  router.get('/media/trailer/:id', (req, res) => {
    const f = playableFile(req.params.id, 'trailer');
    media.serveFile(req, res, media.keyPath(f.storage_key), { mime: f.mime, cache: 'public, max-age=3600' });
  });

  router.get('/media/subtitles/:file', (req, res) => {
    const m = /^(\d+)\.vtt$/.exec(req.params.file);
    if (!m) throw new HttpError(404, 'Not found');
    const s = db.get(`SELECT s.storage_key, mv.status FROM subtitles s JOIN movies mv ON mv.id = s.movie_id WHERE s.id = ?`, Number(m[1]));
    if (!s || s.status !== 'published') throw new HttpError(404, 'Not found');
    media.serveFile(req, res, media.keyPath(s.storage_key), { mime: 'text/vtt; charset=utf-8', cache: 'private, max-age=3600' });
  });

  router.get('/media/download/:token', (req, res) => {
    const d = db.get("SELECT * FROM downloads WHERE token_hash = ? AND expires_at > datetime('now')", sha256(req.params.token));
    if (!d) throw new HttpError(410, 'This download link has expired. Start the download again from the title page.');
    const ctx = db.get(`SELECT u.status AS user_status, m.status, m.download_enabled, m.title, m.release_year, f.storage_key, f.mime, f.downloadable,
        e.season_number, e.episode_number
      FROM downloads d JOIN users u ON u.id = d.user_id JOIN movies m ON m.id = d.movie_id
      LEFT JOIN video_files f ON f.id = d.video_file_id LEFT JOIN episodes e ON e.id = d.episode_id WHERE d.id = ?`, d.id);
    if (!ctx || ctx.user_status !== 'active' || ctx.status !== 'published' || !ctx.download_enabled || !ctx.storage_key || !ctx.downloadable) {
      throw new HttpError(403, 'This title can no longer be downloaded.');
    }
    const ext = ctx.storage_key.split('.').pop();
    const ep = ctx.season_number ? ` S${String(ctx.season_number).padStart(2, '0')}E${String(ctx.episode_number).padStart(2, '0')}` : '';
    const name = `${ctx.title}${ep}${ctx.release_year && !ep ? ` (${ctx.release_year})` : ''} ${d.quality}.${ext}`.replace(/[\\/:*?"<>|]+/g, '');
    let started = false;
    let base = 0;
    if (req.method === 'HEAD') {
      return media.serveFile(req, res, media.keyPath(ctx.storage_key), { mime: ctx.mime, disposition: media.attachmentHeader(name || `${slugify(ctx.title)}.${ext}`) });
    }
    media.serveFile(req, res, media.keyPath(ctx.storage_key), {
      mime: ctx.mime,
      disposition: media.attachmentHeader(name || `${slugify(ctx.title)}.${ext}`),
      cache: 'private, no-store',
      onBytes: (n) => {
        if (!started) {
          started = true;
          const range = /bytes=(\d+)-/.exec(String(req.headers.range || ''));
          base = range ? Number(range[1]) : 0;
          downloads.begin(d, base);
        }
        base += n;
        downloads.progress(d.id, base);
      },
      onEnd: ({ complete, end }) => { if (started) downloads.end(d, { complete, endByte: end }); },
    });
  });
};
