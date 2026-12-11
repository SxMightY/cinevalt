'use strict';
const { HttpError } = require('./http');

function slugify(s) {
  return String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'title';
}

// exists(slug) -> boolean
function uniqueSlug(base, exists) {
  const root = slugify(base);
  let slug = root;
  for (let i = 2; exists(slug); i++) slug = `${root}-${i}`;
  return slug;
}

function fmtRuntime(minutes) {
  const m = Math.round(Number(minutes) || 0);
  if (!m) return '';
  const h = Math.floor(m / 60);
  return h ? `${h}h ${m % 60 ? `${m % 60}m` : ''}`.trim() : `${m}m`;
}

function fmtClock(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

function fmtBytes(n) {
  const b = Number(n) || 0;
  if (b < 1024) return `${b} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = b / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const parseStamp = (s) => (s ? new Date(`${String(s).replace(' ', 'T')}Z`) : null);
function fmtDate(s) {
  const d = parseStamp(s);
  if (!d || Number.isNaN(d.getTime())) return '';
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}
function fmtReleaseDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  return m ? `${+m[3]} ${MONTHS[+m[2] - 1]} ${m[1]}` : '';
}
function timeAgo(s) {
  const d = parseStamp(s);
  if (!d) return '';
  const sec = Math.max(0, (Date.now() - d.getTime()) / 1000);
  if (sec < 60) return 'just now';
  if (sec < 3600) return `${Math.floor(sec / 60)} min ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)} h ago`;
  if (sec < 86400 * 30) { const n = Math.floor(sec / 86400); return `${n} day${n > 1 ? 's' : ''} ago`; }
  return fmtDate(s);
}

const isEmail = (s) => /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,63}$/.test(String(s || ''));

// Field validation helpers that throw a 422 listing the offending field.
function fieldError(field, message) { return new HttpError(422, message, { fields: { [field]: message } }); }
function text(body, field, { required = false, max = 500, label = field } = {}) {
  const v = body[field] == null ? '' : String(body[field]).trim();
  if (required && !v) throw fieldError(field, `${label} is required.`);
  if (v.length > max) throw fieldError(field, `${label} must be ${max} characters or fewer.`);
  return v;
}
function integer(body, field, { min = -Infinity, max = Infinity, required = false, label = field } = {}) {
  const raw = body[field];
  if (raw == null || raw === '') {
    if (required) throw fieldError(field, `${label} is required.`);
    return null;
  }
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw fieldError(field, `${label} must be a whole number between ${min} and ${max}.`);
  return n;
}
const flag = (v) => v === true || v === 1 || v === '1' || v === 'on' || v === 'true';
function idList(v) {
  const arr = Array.isArray(v) ? v : v == null || v === '' ? [] : [v];
  return [...new Set(arr.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
}
function toId(v) {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(404, 'Not found.');
  return n;
}
const escapeLike = (s) => String(s).replace(/[\\%_]/g, (c) => `\\${c}`);

function pageInfo(query, perPage = 24) {
  const page = Math.max(1, Math.min(10000, parseInt(query.page, 10) || 1));
  return { page, perPage, offset: (page - 1) * perPage };
}

// Effective quality class from frame size (handles wide 2.39:1 films and 4:3).
function qualityFromDims(width, height) {
  const eff = Math.max(Number(height) || 0, Math.round(((Number(width) || 0) * 9) / 16));
  if (eff >= 2000) return '2160p';
  if (eff >= 1400) return '1440p';
  if (eff >= 1000) return '1080p';
  if (eff >= 700) return '720p';
  if (eff >= 460) return '480p';
  return '360p';
}
const QUALITIES = ['2160p', '1440p', '1080p', '720p', '480p', '360p'];
const qualityHeight = (q) => parseInt(q, 10) || 0;
const qualityLabel = (q) => ({ '2160p': '4K', '1440p': '1440p', '1080p': 'Full HD 1080p', '720p': 'HD 720p', '480p': 'SD 480p', '360p': 'Low 360p' }[q] || q);

// "Name as Character" per line -> [{ name, character }]
function parseCast(textValue) {
  return String(textValue || '').split(/\r?\n|,(?![^()]*\))/).map((l) => l.trim()).filter(Boolean).slice(0, 60).map((line) => {
    const m = /^(.+?)\s+(?:as|—|-|:)\s+(.+)$/i.exec(line);
    return m ? { name: m[1].trim().slice(0, 120), character: m[2].trim().slice(0, 120) } : { name: line.slice(0, 120), character: '' };
  });
}
const parseNames = (textValue) => String(textValue || '').split(/\r?\n|,/).map((s) => s.trim()).filter(Boolean).slice(0, 20).map((s) => s.slice(0, 120));

module.exports = {
  slugify, uniqueSlug, fmtRuntime, fmtClock, fmtBytes, fmtDate, fmtReleaseDate, timeAgo, parseStamp,
  isEmail, fieldError, text, integer, flag, idList, toId, escapeLike, pageInfo,
  qualityFromDims, QUALITIES, qualityHeight, qualityLabel, parseCast, parseNames,
};
