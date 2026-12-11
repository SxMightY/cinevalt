'use strict';
// Create an admin account, or reset an existing admin's password.
//
//   npm run create-admin
//   npm run create-admin -- --email you@example.com --name "Your Name" --role superadmin
//
// The password is asked for interactively (input hidden). For automated setups you can pass it
// in the ADMIN_PASSWORD environment variable instead.
const readline = require('node:readline');
const db = require('../src/db');
const { hashPassword } = require('../src/lib/security');
const { isEmail } = require('../src/lib/util');

const argv = process.argv.slice(2);
const opt = (name) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };

function ask(question, { hidden = false } = {}) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: Boolean(process.stdin.isTTY) });
    if (hidden && process.stdin.isTTY) {
      const write = rl._writeToOutput.bind(rl);
      rl._writeToOutput = (s) => { if (rl.muted && !s.includes(question)) rl.output.write(s.replace(/[^\r\n]/g, '*')); else write(s); };
    }
    rl.question(question, (answer) => { rl.close(); if (hidden && process.stdin.isTTY) process.stdout.write('\n'); resolve(answer.trim()); });
    rl.muted = true;
  });
}

(async () => {
  const roles = db.all('SELECT name FROM admin_roles').map((r) => r.name);
  let email = (opt('email') || '').toLowerCase();
  while (!isEmail(email)) email = (await ask('Admin email: ')).toLowerCase();
  const existing = db.get('SELECT * FROM admins WHERE email = ?', email);
  let name = opt('name') || (existing ? existing.name : '');
  while (!name) name = await ask('Name: ');
  const role = opt('role') || (existing ? existing.role : 'superadmin');
  if (!roles.includes(role)) { console.error(`Role must be one of: ${roles.join(', ')}`); process.exit(1); }
  let password = process.env.ADMIN_PASSWORD || '';
  while (password.length < 10) {
    password = await ask('Password (at least 10 characters): ', { hidden: true });
    if (password.length < 10) { console.log('Too short. Use at least 10 characters.'); continue; }
    const again = await ask('Repeat password: ', { hidden: true });
    if (again !== password) { console.log('Those passwords didn’t match. Try again.'); password = ''; }
  }
  const hash = await hashPassword(password);
  if (existing) {
    db.run("UPDATE admins SET name = ?, role = ?, password_hash = ?, status = 'active', must_change_password = 0 WHERE id = ?", name, role, hash, existing.id);
    db.run("DELETE FROM sessions WHERE kind = 'admin' AND subject_id = ?", existing.id);
    console.log(`Updated admin ${email} (${role}). The password was reset and old sessions were signed out.`);
  } else {
    db.run('INSERT INTO admins (email, name, password_hash, role) VALUES (?, ?, ?, ?)', email, name, hash, role);
    console.log(`Created admin ${email} (${role}). Log in at /admin.`);
  }
  process.exit(0);
})().catch((err) => { console.error(err.message); process.exit(1); });
