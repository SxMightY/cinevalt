'use strict';
// Live progress for file downloads. The server counts the bytes it sends for each download,
// so members can watch progress on the site whatever browser or download manager they use.
const db = require('../db');

const live = new Map();

function begin(d, startByte) {
  let e = live.get(d.id);
  if (!e) {
    e = { bytes: startByte, size: d.size_bytes, status: 'in_progress', active: 0, lastWrite: 0, timer: null };
    live.set(d.id, e);
  }
  if (e.timer) { clearTimeout(e.timer); e.timer = null; }
  e.active++;
  if (e.status !== 'completed') e.status = 'in_progress';
  e.bytes = Math.max(startByte, e.status === 'completed' ? e.bytes : startByte);
  db.run("UPDATE downloads SET status = 'in_progress' WHERE id = ? AND status != 'completed'", d.id);
  return e;
}

function progress(id, position) {
  const e = live.get(id);
  if (!e) return;
  e.bytes = Math.max(e.bytes, position);
  if (Date.now() - e.lastWrite > 2000) {
    e.lastWrite = Date.now();
    db.run('UPDATE downloads SET bytes_sent = ? WHERE id = ? AND status != ?', e.bytes, id, 'completed');
  }
}

function end(d, { complete, endByte }) {
  const e = live.get(d.id);
  if (!e) return;
  e.active = Math.max(0, e.active - 1);
  if (complete && endByte >= d.size_bytes - 1 && e.status !== 'completed') {
    e.status = 'completed';
    e.bytes = d.size_bytes;
    db.tx(() => {
      const prev = db.get('SELECT status FROM downloads WHERE id = ?', d.id);
      db.run("UPDATE downloads SET status = 'completed', bytes_sent = ?, completed_at = ? WHERE id = ?", d.size_bytes, db.now(), d.id);
      if (prev && prev.status !== 'completed') db.run('UPDATE movies SET download_count = download_count + 1 WHERE id = ?', d.movie_id);
    });
  } else if (e.active === 0 && e.status !== 'completed') {
    e.status = 'interrupted';
    db.run("UPDATE downloads SET status = 'interrupted', bytes_sent = ? WHERE id = ? AND status != 'completed'", e.bytes, d.id);
  }
  if (e.active === 0) e.timer = setTimeout(() => live.delete(d.id), 120_000).unref();
}

const get = (id) => live.get(id) || null;

module.exports = { begin, progress, end, get };
