'use strict';
// Installs the demo catalogue (fictional titles, original artwork and a sample clip) so you can
// try every feature before uploading your own films. Remove it any time: Admin > Settings > Demo content.
//
//   npm run seed:demo              install demo titles, sample members, reviews and activity
//   npm run seed:demo -- --reset   remove existing demo content first, then reinstall
//   npm run seed:demo -- --titles-only   skip sample members and activity
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const config = require('../src/config');
const db = require('../src/db');
const media = require('../src/lib/media');
const { refreshRating } = require('../src/services/catalog');
const { slugify } = require('../src/lib/util');

const args = new Set(process.argv.slice(2));
const DEMO = path.join(config.root, 'demo');
const catalog = JSON.parse(fs.readFileSync(path.join(DEMO, 'catalog.json'), 'utf8'));
const rand = (() => { let s = 20251211; return () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; }; })();
const pick = (arr) => arr[Math.floor(rand() * arr.length)];
const daysAgo = (d, h = 12) => db.stamp(Date.now() - d * 86400_000 - h * 3600_000 + Math.floor(rand() * 3600_000));

function place(src, folder, ext, sub = null) {
  const key = media.newKey(folder, ext, sub);
  const dest = media.keyPath(key);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  try { fs.linkSync(src, dest); } catch { fs.copyFileSync(src, dest); }
  return key;
}

function purge() {
  const movies = db.all('SELECT id, poster_key, backdrop_key FROM movies WHERE is_demo = 1');
  for (const m of movies) {
    const keys = [m.poster_key, m.backdrop_key,
      ...db.all('SELECT storage_key AS k FROM video_files WHERE movie_id = ?', m.id).map((r) => r.k),
      ...db.all('SELECT storage_key AS k FROM subtitles WHERE movie_id = ?', m.id).map((r) => r.k)].filter(Boolean);
    db.run('DELETE FROM movies WHERE id = ?', m.id);
    keys.forEach((k) => { const p = media.keyPath(k); if (p) fs.rmSync(p, { force: true }); });
    for (const dir of ['videos', 'subtitles']) fs.rmSync(path.join(config.storageDir, dir, String(m.id)), { recursive: true, force: true });
  }
  db.run('DELETE FROM users WHERE is_demo = 1');
  return movies.length;
}

const CLIPS = [
  { quality: '1080p', file: 'sample-1080p.mp4', width: 1920, height: 1080 },
  { quality: '720p', file: 'sample-720p.mp4', width: 1280, height: 720 },
  { quality: '480p', file: 'sample-480p.mp4', width: 854, height: 480 },
].map((c) => ({ ...c, path: path.join(DEMO, 'media', c.file), size: fs.statSync(path.join(DEMO, 'media', c.file)).size }));

function addVideos(movieId, episodeId) {
  for (const c of CLIPS) {
    db.run(`INSERT INTO video_files (movie_id, episode_id, purpose, quality, storage_key, original_name, mime, size_bytes, duration_seconds, width, height, video_codec, audio_codec)
      VALUES (?, ?, 'main', ?, ?, ?, 'video/mp4', ?, 30, ?, ?, 'h264', 'aac')`, movieId, episodeId, c.quality, place(c.path, 'videos', 'mp4', movieId), c.file, c.size, c.width, c.height);
  }
  [['en', 'English', 1, 'subtitles-en.vtt'], ['fr', 'Français', 0, 'subtitles-fr.vtt']].forEach(([lang, label, def, file]) => {
    db.run('INSERT INTO subtitles (movie_id, episode_id, language, label, storage_key, is_default) VALUES (?, ?, ?, ?, ?, ?)',
      movieId, episodeId, lang, label, place(path.join(DEMO, 'media', file), 'subtitles', 'vtt', movieId), def);
  });
}

function install() {
  const genreId = (name) => {
    const g = db.get('SELECT id FROM genres WHERE name = ?', name);
    return g ? g.id : db.run('INSERT INTO genres (name, slug) VALUES (?, ?)', name, slugify(name)).id;
  };
  const catId = (slug) => (db.get('SELECT id FROM categories WHERE slug = ?', slug) || {}).id;
  const added = [1, 6, 3, 11, 19, 9, 24, 14, 2, 30, 21, 5, 4, 8, 16];
  const ids = [];
  catalog.titles.forEach((t, i) => {
    let slug = t.slug;
    if (db.get('SELECT 1 FROM movies WHERE slug = ?', slug)) slug = `${slug}-demo`;
    const id = db.run(`INSERT INTO movies (slug, type, title, tagline, description, release_date, release_year, duration_minutes, content_rating,
        language, country, poster_key, backdrop_key, trailer_url, status, download_enabled, is_demo, published_at, notified_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', ?, 1, ?, ?, ?, ?)`,
    slug, t.type, t.title, t.tagline, t.description, t.release_date, Number(t.release_date.slice(0, 4)), t.type === 'movie' ? t.duration : null,
    t.rating, t.language, t.country,
    place(path.join(DEMO, 'art', `${t.slug}-poster.jpg`), 'images', 'jpg'),
    place(path.join(DEMO, 'art', `${t.slug}-backdrop.jpg`), 'images', 'jpg'),
    t.trailer_url || '', t.downloads ? 1 : 0, daysAgo(added[i] || 10), daysAgo(added[i] || 10), daysAgo((added[i] || 10) + 1), daysAgo(added[i] || 10)).id;
    ids.push(id);
    t.genres.forEach((g) => db.run('INSERT OR IGNORE INTO movie_genres (movie_id, genre_id) VALUES (?, ?)', id, genreId(g)));
    t.cast.forEach((c, n) => {
      const [name, character = ''] = c.split(/\s+as\s+/);
      db.run("INSERT INTO movie_credits (movie_id, role, name, character_name, position) VALUES (?, 'cast', ?, ?, ?)", id, name, character, n);
    });
    db.run("INSERT INTO movie_credits (movie_id, role, name, position) VALUES (?, 'director', ?, 0)", id, t.director);
    (t.pin || []).forEach((p) => {
      const c = catId(p);
      if (!c) return;
      const pos = db.get('SELECT COALESCE(MAX(position), -1) + 1 AS p FROM movie_categories WHERE category_id = ?', c).p;
      db.run('INSERT INTO movie_categories (movie_id, category_id, position) VALUES (?, ?, ?)', id, c, pos);
    });
    if (t.type === 'series') {
      t.episodes.forEach((e) => {
        const eid = db.run('INSERT INTO episodes (movie_id, season_number, episode_number, title, description, duration_minutes) VALUES (?, ?, ?, ?, ?, ?)',
          id, e.season, e.number, e.title, e.description, e.duration).id;
        addVideos(id, eid);
      });
    } else addVideos(id, null);
    if (t.trailer) {
      const c = CLIPS[2];
      db.run(`INSERT INTO video_files (movie_id, purpose, quality, storage_key, original_name, mime, size_bytes, duration_seconds, width, height, video_codec, audio_codec, downloadable)
        VALUES (?, 'trailer', ?, ?, 'trailer.mp4', 'video/mp4', ?, 30, ?, ?, 'h264', 'aac', 0)`, id, c.quality, place(c.path, 'videos', 'mp4', id), c.size, c.width, c.height);
    }
  });
  // A few "new release" notifications so the bell has something in it.
  ids.slice(0, 3).forEach((id, n) => {
    const m = db.get('SELECT * FROM movies WHERE id = ?', id);
    db.run('INSERT INTO notifications (movie_id, title, body, link, created_at) VALUES (?, ?, ?, ?, ?)',
      id, `New ${m.type === 'series' ? 'series' : 'film'}: ${m.title}`, m.tagline, `/title/${m.slug}`, daysAgo(n * 2 + 1));
  });
  return ids;
}

const NAMES = ['Amaka Obi', 'Daniel Mensah', 'Sofia Rossi', 'Tunde Bakare', 'Leah Cohen', 'Yaw Boateng', 'Chiara Lin', 'Ifeoma Nnaji', 'Marcus Webb', 'Zainab Yusuf'];
const REVIEWS = [
  'Gorgeous to look at, and the ending stayed with me for days.',
  'Slow start, but the last half hour is worth it.',
  'Watched it twice in one weekend. The soundtrack is something else.',
  'Great performances all round. I would happily watch a sequel.',
  'Not my usual genre, but I was hooked from the first scene.',
  'A bit long. Still a solid family watch.',
  'The cinematography alone is worth it.',
  'Clever, tense and surprisingly funny in places.',
  'Loved the characters and want more episodes.',
  'Good, not great. The middle drags a little.',
  '',
  '',
];

function activity(movieIds) {
  const placeholder = `scrypt$32768$8$1$${crypto.randomBytes(16).toString('base64')}$${crypto.randomBytes(64).toString('base64')}`;
  const users = NAMES.map((name, i) => {
    const email = `${name.toLowerCase().replace(/[^a-z]+/g, '.')}@example.com`;
    const existing = db.get('SELECT id FROM users WHERE email = ?', email);
    if (existing) return existing.id;
    const id = db.run('INSERT INTO users (email, password_hash, is_demo, email_new_releases, created_at, last_seen_at) VALUES (?, ?, 1, 0, ?, ?)',
      email, placeholder, daysAgo(40 - i * 3), daysAgo(Math.floor(rand() * 5))).id;
    db.run('INSERT INTO user_profiles (user_id, display_name) VALUES (?, ?)', id, name);
    return id;
  });
  const popularity = movieIds.map(() => 0.3 + rand());
  const quality = movieIds.map(() => 3.2 + rand() * 1.6);
  movieIds.forEach((movieId, i) => {
    const m = db.get('SELECT * FROM movies WHERE id = ?', movieId);
    const hot = i % 4 === 0;
    const n = Math.round(popularity[i] * (hot ? 140 : 70));
    for (let k = 0; k < n; k++) {
      const age = hot ? Math.floor(rand() ** 2 * 30) : Math.floor(rand() * 30);
      db.run('INSERT INTO movie_views (movie_id, user_id, created_at) VALUES (?, ?, ?)', movieId, rand() < 0.6 ? pick(users) : null, daysAgo(age, Math.floor(rand() * 24)));
    }
    db.run('UPDATE movies SET view_count = (SELECT COUNT(*) FROM movie_views WHERE movie_id = ?) WHERE id = ?', movieId, movieId);
    const reviewers = users.slice().sort(() => rand() - 0.5).slice(0, 2 + Math.floor(rand() * 5));
    reviewers.forEach((u) => {
      const rating = Math.max(1, Math.min(5, Math.round(quality[i] + (rand() - 0.5) * 1.6)));
      const when = daysAgo(Math.floor(rand() * 25));
      db.run('INSERT OR IGNORE INTO reviews (user_id, movie_id, rating, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', u, movieId, rating, pick(REVIEWS), when, when);
    });
    refreshRating(movieId);
    if (m.download_enabled) {
      const files = db.all("SELECT * FROM video_files WHERE movie_id = ? AND purpose = 'main' LIMIT 3", movieId);
      const dl = Math.round(popularity[i] * 12);
      for (let k = 0; k < dl; k++) {
        const f = pick(files);
        const when = daysAgo(Math.floor(rand() * 30), Math.floor(rand() * 24));
        db.run(`INSERT INTO downloads (user_id, movie_id, episode_id, video_file_id, quality, size_bytes, bytes_sent, status, expires_at, created_at, completed_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?, ?)`, pick(users), movieId, f.episode_id || 0, f.id, f.quality, f.size_bytes, f.size_bytes, when, when, when);
      }
      db.run("UPDATE movies SET download_count = (SELECT COUNT(*) FROM downloads WHERE movie_id = ? AND status = 'completed') WHERE id = ?", movieId, movieId);
    }
  });
  return users.length;
}

for (const c of CLIPS) if (!fs.existsSync(c.path)) { console.error(`Missing demo file ${c.path}`); process.exit(1); }
const existing = db.get('SELECT COUNT(*) AS n FROM movies WHERE is_demo = 1').n;
if (existing && !args.has('--reset')) {
  console.log(`Demo content is already installed (${existing} titles). Run "npm run seed:demo -- --reset" to reinstall it.`);
  process.exit(0);
}
db.tx(() => {
  if (existing) console.log(`Removed ${purge()} existing demo titles.`);
  const ids = install();
  console.log(`Installed ${ids.length} demo titles with artwork, sample video in 3 qualities and subtitles.`);
  if (!args.has('--titles-only')) console.log(`Added ${activity(ids)} sample members with reviews, views and downloads.`);
});
console.log('Remove all demo content any time from Admin > Settings.');
