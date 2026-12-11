'use strict';
// Media storage on local disk (outside the public web root), file-type validation by content,
// ffprobe metadata, and byte-range streaming for video playback and downloads.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const config = require('../config');

for (const d of ['images', 'avatars', 'videos', 'subtitles']) fs.mkdirSync(path.join(config.storageDir, d), { recursive: true });
fs.mkdirSync(path.join(config.tmpDir, 'uploads'), { recursive: true });

const KEY_RE = /^(images|avatars|videos|subtitles)\/(?:\d+\/)?[a-f0-9]{32}\.(jpg|png|webp|mp4|webm|mov|mkv|vtt)$/;
const isValidKey = (key) => typeof key === 'string' && KEY_RE.test(key);
function keyPath(key) {
  if (!isValidKey(key)) return null;
  const p = path.join(config.storageDir, key);
  return p.startsWith(config.storageDir + path.sep) ? p : null;
}
function newKey(folder, ext, sub = null) {
  const name = `${crypto.randomBytes(16).toString('hex')}.${ext}`;
  return sub == null ? `${folder}/${name}` : `${folder}/${sub}/${name}`;
}
async function moveIntoStorage(srcFile, key) {
  const dest = keyPath(key);
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  try { await fsp.rename(srcFile, dest); } catch (err) {
    if (err.code !== 'EXDEV') throw err;
    await fsp.copyFile(srcFile, dest);
    await fsp.unlink(srcFile);
  }
  return dest;
}
async function removeKey(key) {
  const p = keyPath(key);
  if (p) await fsp.rm(p, { force: true });
}

const MIME = {
  jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mkv: 'video/x-matroska', vtt: 'text/vtt; charset=utf-8',
};
const mimeForKey = (key) => MIME[path.extname(key).slice(1)] || 'application/octet-stream';

// Identify a file from its first bytes. Returns { kind, ext, mime } or null.
async function sniff(file) {
  const fh = await fsp.open(file, 'r');
  try {
    const buf = Buffer.alloc(4100);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    const b = buf.subarray(0, bytesRead);
    if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { kind: 'image', ext: 'jpg', mime: MIME.jpg };
    if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { kind: 'image', ext: 'png', mime: MIME.png };
    if (b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return { kind: 'image', ext: 'webp', mime: MIME.webp };
    if (b.length >= 12 && b.toString('latin1', 4, 8) === 'ftyp') {
      const brand = b.toString('latin1', 8, 12);
      if (brand === 'qt  ') return { kind: 'video', ext: 'mov', mime: MIME.mov };
      if (/^(heic|heix|mif1|msf1|avif)$/.test(brand)) return null; // still images in an ISO container
      return { kind: 'video', ext: 'mp4', mime: MIME.mp4 };
    }
    if (b.length >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) {
      const isWebm = b.subarray(0, 64).toString('latin1').includes('webm');
      return isWebm ? { kind: 'video', ext: 'webm', mime: MIME.webm } : { kind: 'video', ext: 'mkv', mime: MIME.mkv };
    }
    const textHead = b.toString('utf8').replace(/^\uFEFF/, '');
    if (/^WEBVTT(\s|$)/.test(textHead)) return { kind: 'subtitle', ext: 'vtt', format: 'vtt' };
    if (/^\s*\d+\s*\r?\n\s*\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}\s*-->\s*\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}/.test(textHead)) return { kind: 'subtitle', ext: 'vtt', format: 'srt' };
    return null;
  } finally {
    await fh.close();
  }
}

// SubRip (.srt) -> WebVTT
function srtToVtt(srt) {
  const body = String(srt).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim()
    .replace(/(\d{1,2}:\d{2}:\d{2}),(\d{1,3})/g, '$1.$2')
    .replace(/<\/?(?:font|script|style)[^>]*>/gi, '');
  return `WEBVTT\n\n${body}\n`;
}
function cleanVtt(vtt) {
  return String(vtt).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/<\/?(?:script|style)[^>]*>/gi, '');
}

let ffmpegOk = null;
function ffmpegAvailable() {
  if (ffmpegOk === null) {
    const a = spawnSync(config.ffmpegPath, ['-version'], { stdio: 'ignore' });
    const b = spawnSync(config.ffprobePath, ['-version'], { stdio: 'ignore' });
    ffmpegOk = a.status === 0 && b.status === 0;
  }
  return ffmpegOk;
}

// Returns { duration, width, height, videoCodec, audioCodec, formatName } or null when unreadable.
function probe(file) {
  return new Promise((resolve) => {
    if (!ffmpegAvailable()) return resolve(null);
    const p = spawn(config.ffprobePath, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]);
    let out = '';
    p.stdout.on('data', (c) => { out += c; });
    p.on('error', () => resolve(null));
    p.on('close', (code) => {
      if (code !== 0) return resolve(null);
      try {
        const j = JSON.parse(out);
        const v = (j.streams || []).find((s) => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
        const a = (j.streams || []).find((s) => s.codec_type === 'audio');
        if (!v) return resolve({ noVideo: true });
        resolve({
          duration: parseFloat(j.format && j.format.duration) || parseFloat(v.duration) || null,
          width: v.width || null,
          height: v.height || null,
          videoCodec: v.codec_name || null,
          audioCodec: a ? a.codec_name : null,
          formatName: (j.format && j.format.format_name) || '',
        });
      } catch { resolve(null); }
    });
  });
}

// True when the MP4's index (moov) comes after the media data, which makes playback start slowly.
async function moovAtEnd(file) {
  const fh = await fsp.open(file, 'r');
  try {
    const { size } = await fh.stat();
    let pos = 0;
    const head = Buffer.alloc(16);
    for (let i = 0; i < 50 && pos < size; i++) {
      const { bytesRead } = await fh.read(head, 0, 16, pos);
      if (bytesRead < 8) break;
      let boxSize = head.readUInt32BE(0);
      const type = head.toString('latin1', 4, 8);
      if (boxSize === 1 && bytesRead >= 16) boxSize = Number(head.readBigUInt64BE(8));
      else if (boxSize === 0) boxSize = size - pos;
      if (type === 'moov') return false;
      if (type === 'mdat') return true;
      if (boxSize < 8) break;
      pos += boxSize;
    }
    return false;
  } finally {
    await fh.close();
  }
}

const isWebFriendly = (info, ext) => ext === 'mp4' && info && info.videoCodec === 'h264' && (!info.audioCodec || ['aac', 'mp3'].includes(info.audioCodec));

// Stream a file with HTTP Range support. Hooks let callers track bytes for download progress.
function serveFile(req, res, file, { mime, size, disposition, cache = 'private, max-age=0, must-revalidate', onBytes, onEnd } = {}) {
  let stat;
  try { stat = fs.statSync(file); } catch { res.statusCode = 404; res.end(); return; }
  const total = size || stat.size;
  const etag = `"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  let start = 0;
  let end = total - 1;
  let status = 200;
  const range = req.headers.range;
  const ifRange = req.headers['if-range'];
  const rangeAllowed = !ifRange || ifRange === etag;
  if (range && rangeAllowed) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
    if (m && (m[1] !== '' || m[2] !== '')) {
      if (m[1] === '') {
        start = Math.max(total - parseInt(m[2], 10), 0);
      } else {
        start = parseInt(m[1], 10);
        if (m[2] !== '') end = Math.min(parseInt(m[2], 10), total - 1);
      }
      if (start > end || start >= total) {
        res.statusCode = 416;
        res.setHeader('Content-Range', `bytes */${total}`);
        res.end();
        return;
      }
      status = 206;
    }
  }
  res.statusCode = status;
  res.setHeader('Content-Type', mime || 'application/octet-stream');
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Length', end - start + 1);
  res.setHeader('ETag', etag);
  res.setHeader('Last-Modified', new Date(stat.mtimeMs).toUTCString());
  res.setHeader('Cache-Control', cache);
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  if (status === 206) res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
  if (disposition) res.setHeader('Content-Disposition', disposition);
  if (req.method === 'HEAD') { res.end(); return; }
  const stream = fs.createReadStream(file, { start, end, highWaterMark: 256 * 1024 });
  let sent = 0;
  if (onBytes) stream.on('data', (c) => { sent += c.length; onBytes(c.length); });
  let finished = false;
  res.on('finish', () => { finished = true; if (onEnd) onEnd({ complete: true, start, end, sent }); });
  res.on('close', () => { if (!finished) { stream.destroy(); if (onEnd) onEnd({ complete: false, start, end, sent }); } });
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}

function attachmentHeader(fileName) {
  const ascii = fileName.normalize('NFKD').replace(/[^\x20-\x7e]/g, '').replace(/["\\]/g, '').trim() || 'download';
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

async function dirSize(dir) {
  let total = 0;
  let entries;
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return 0; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) total += await dirSize(p);
    else { try { total += (await fsp.stat(p)).size; } catch { /* gone */ } }
  }
  return total;
}

module.exports = {
  isValidKey, keyPath, newKey, moveIntoStorage, removeKey, mimeForKey, sniff, srtToVtt, cleanVtt,
  ffmpegAvailable, probe, moovAtEnd, isWebFriendly, serveFile, attachmentHeader, dirSize, MIME,
};
