'use strict';
// Makes a consistent copy of the database while the site is running:  npm run backup
// Copies go to data/backups/. Back up data/storage/ (your uploaded files) separately, e.g. with rsync.
const fs = require('node:fs');
const path = require('node:path');
const config = require('../src/config');
const db = require('../src/db');

const dir = path.join(config.dataDir, 'backups');
fs.mkdirSync(dir, { recursive: true });
const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
const file = path.join(dir, `app-${stamp}.db`);
db.db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
console.log(`Database backed up to ${file} (${(fs.statSync(file).size / 1024 / 1024).toFixed(1)} MB)`);
