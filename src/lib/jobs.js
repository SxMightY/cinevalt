'use strict';
// Background video processing with ffmpeg (optional — everything else works without it):
//  - convert: re-encode files browsers can't play everywhere (MKV, HEVC, ProRes...) to H.264 MP4
//  - faststart: move the MP4 index to the front so playback starts instantly
//  - derive: create lower qualities (e.g. 720p and 480p from a 1080p upload) for the quality menu
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const config = require('../config');
const db = require('../db');
const media = require('./media');
const { qualityFromDims, qualityHeight } = require('./util');

const BOXES = { 2160: [3840, 2160], 1440: [2560, 1440], 1080: [1920, 1080], 720: [1280, 720], 480: [854, 480] };
const MAXRATE = { 2160: '16M', 1440: '9M', 1080: '5M', 720: '2800k', 480: '1200k' };

function queueJob(file, mode, targetHeight = null) {
  return db.run('INSERT INTO transcode_jobs (source_file_id, movie_id, mode, target_height) VALUES (?, ?, ?, ?)',
    file.id, file.movie_id, mode, targetHeight).id;
}

// Decide what processing a freshly uploaded video needs.
async function planAfterUpload(file, info, ext, { autoDerive }) {
  if (!media.ffmpegAvailable()) return [];
  const jobs = [];
  if (!media.isWebFriendly(info, ext)) jobs.push(queueJob(file, 'convert'));
  else if (await media.moovAtEnd(media.keyPath(file.storage_key))) jobs.push(queueJob(file, 'faststart'));
  if (autoDerive && file.purpose === 'main') jobs.push(...deriveLower(file));
  kick();
  return jobs;
}

function deriveLower(file, heights = null) {
  const srcClass = qualityHeight(file.quality);
  const existing = new Set(db.all("SELECT quality FROM video_files WHERE movie_id = ? AND episode_id IS ? AND purpose = 'main'", file.movie_id, file.episode_id).map((r) => r.quality));
  const pending = new Set(db.all("SELECT j.target_height FROM transcode_jobs j JOIN video_files f ON f.id = j.source_file_id WHERE j.mode = 'derive' AND j.status IN ('queued','running') AND f.movie_id = ? AND f.episode_id IS ?", file.movie_id, file.episode_id).map((r) => r.target_height));
  const want = (heights || [1080, 720, 480]).filter((h) => BOXES[h] && h < srcClass && !existing.has(`${h}p`) && !pending.has(h));
  return want.map((h) => queueJob(file, 'derive', h));
}

let active = null;

function argsFor(job, src, input, output) {
  const base = ['-hide_banner', '-loglevel', 'error', '-y', '-i', input];
  const progress = ['-progress', 'pipe:1', '-nostats'];
  if (job.mode === 'faststart') return [...base, '-map', '0:v:0', '-map', '0:a:0?', '-c', 'copy', '-movflags', '+faststart', ...progress, output];
  const h = job.mode === 'derive' ? job.target_height : Math.min(qualityHeight(src.quality) || 1080, 2160);
  const [bw, bh] = BOXES[h] || BOXES[1080];
  const rate = MAXRATE[h] || '5M';
  const vf = `scale=w='min(iw,${bw})':h='min(ih,${bh})':force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2`;
  return [...base, '-map', '0:v:0', '-map', '0:a:0?', '-vf', vf,
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-maxrate', rate, '-bufsize', `${parseInt(rate, 10) * 2}${rate.replace(/\d+/, '')}`,
    '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-c:a', 'aac', '-b:a', '128k', '-ac', '2',
    '-movflags', '+faststart', ...progress, output];
}

async function finishJob(job, src, output) {
  const info = await media.probe(output);
  if (!info || info.noVideo) throw new Error('ffmpeg produced an unreadable file.');
  const stillThere = db.get('SELECT id FROM video_files WHERE id = ?', src.id);
  if (!stillThere) { await fsp.rm(output, { force: true }); return null; }
  const key = media.newKey('videos', 'mp4', src.movie_id);
  await media.moveIntoStorage(output, key);
  const size = fs.statSync(media.keyPath(key)).size;
  if (job.mode === 'derive') {
    return db.run(`INSERT INTO video_files (movie_id, episode_id, purpose, quality, storage_key, original_name, mime, size_bytes,
        duration_seconds, width, height, video_codec, audio_codec, downloadable, source)
      VALUES (?, ?, ?, ?, ?, ?, 'video/mp4', ?, ?, ?, ?, ?, ?, ?, 'generated')`,
    src.movie_id, src.episode_id, src.purpose, qualityFromDims(info.width, info.height), key,
    `${src.original_name || 'video'} (${job.target_height}p)`, size, info.duration, info.width, info.height,
    info.videoCodec, info.audioCodec, src.downloadable).id;
  }
  db.run(`UPDATE video_files SET storage_key = ?, mime = 'video/mp4', size_bytes = ?, duration_seconds = ?, width = ?, height = ?,
      video_codec = ?, audio_codec = ? WHERE id = ?`,
  key, size, info.duration, info.width, info.height, info.videoCodec, info.audioCodec, src.id);
  await media.removeKey(src.storage_key);
  return src.id;
}

async function runJob(job) {
  const src = db.get('SELECT * FROM video_files WHERE id = ?', job.source_file_id);
  if (!src) { db.run("UPDATE transcode_jobs SET status = 'failed', error = 'The source file was removed.' WHERE id = ?", job.id); return; }
  if (job.mode === 'derive') {
    const exists = db.get("SELECT 1 FROM video_files WHERE movie_id = ? AND episode_id IS ? AND purpose = ? AND quality = ?", src.movie_id, src.episode_id, src.purpose, `${job.target_height}p`);
    if (exists) { db.run("UPDATE transcode_jobs SET status = 'cancelled', error = 'That quality already exists.' WHERE id = ?", job.id); return; }
  }
  const input = media.keyPath(src.storage_key);
  const output = path.join(config.tmpDir, `job-${job.id}-${Date.now()}.mp4`);
  db.run("UPDATE transcode_jobs SET status = 'running', started_at = ?, progress = 0, error = NULL WHERE id = ?", db.now(), job.id);
  const duration = src.duration_seconds || 0;
  await new Promise((resolve) => {
    const proc = spawn(config.ffmpegPath, argsFor(job, src, input, output), { stdio: ['ignore', 'pipe', 'pipe'] });
    active = { id: job.id, proc };
    let stderr = '';
    let lastWrite = 0;
    proc.stdout.on('data', (chunk) => {
      const m = /out_time_(?:us|ms)=(\d+)/.exec(String(chunk).split('\n').reverse().join('\n'));
      if (m && duration > 0 && Date.now() - lastWrite > 1500) {
        lastWrite = Date.now();
        const p = Math.min(0.99, Number(m[1]) / 1e6 / duration);
        const r = db.run("UPDATE transcode_jobs SET progress = ? WHERE id = ? AND status = 'running'", p, job.id);
        if (!r.changes) proc.kill('SIGKILL');
      }
    });
    proc.stderr.on('data', (c) => { stderr = (stderr + c).slice(-2000); });
    proc.on('error', (err) => { stderr = err.message; });
    proc.on('close', async (code) => {
      active = null;
      const current = db.get('SELECT status FROM transcode_jobs WHERE id = ?', job.id);
      try {
        if (!current || current.status !== 'running') throw new Error('cancelled');
        if (code !== 0) throw new Error(stderr.trim().split('\n').slice(-3).join(' ') || `ffmpeg exited with code ${code}`);
        const outId = await finishJob(job, src, output);
        db.run("UPDATE transcode_jobs SET status = 'done', progress = 1, output_file_id = ?, finished_at = ? WHERE id = ?", outId, db.now(), job.id);
      } catch (err) {
        await fsp.rm(output, { force: true });
        if (err.message !== 'cancelled') {
          db.run("UPDATE transcode_jobs SET status = 'failed', error = ?, finished_at = ? WHERE id = ?", String(err.message).slice(0, 500), db.now(), job.id);
        }
      }
      resolve();
    });
  });
}

let busy = false;
async function tick() {
  if (busy || !media.ffmpegAvailable()) return;
  busy = true;
  try {
    for (;;) {
      const job = db.get("SELECT * FROM transcode_jobs WHERE status = 'queued' ORDER BY id LIMIT 1");
      if (!job) break;
      await runJob(job);
    }
  } catch (err) {
    console.error('[jobs]', err);
  } finally {
    busy = false;
  }
}
const kick = () => setImmediate(() => tick());

function cancelJob(id) {
  const r = db.run("UPDATE transcode_jobs SET status = 'cancelled', finished_at = ? WHERE id = ? AND status IN ('queued','running')", db.now(), id);
  if (active && active.id === id) active.proc.kill('SIGKILL');
  return r.changes > 0;
}

function startJobs() {
  db.run("UPDATE transcode_jobs SET status = 'queued' WHERE status = 'running'");
  setInterval(tick, 5000).unref();
  kick();
}

module.exports = { planAfterUpload, deriveLower, queueJob, cancelJob, startJobs, kick };
