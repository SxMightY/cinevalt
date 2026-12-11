'use strict';
// Site settings stored in the database and editable from Admin → Settings.
const db = require('../db');
const config = require('../config');

const DEFAULT_PAGES = {
  page_about: `{site} is a home for films and series that we have the rights to share. Every title on the site is uploaded by our team, and we only publish work we are licensed or permitted to distribute.

## What you can do here
- Stream titles in the best quality your connection allows, and pick up where you left off on any device.
- Download titles that the rights holders allow us to offer for offline viewing.
- Keep a list of what you want to watch, rate what you have seen and share reviews with other members.

## Get in touch
Questions, licensing enquiries or feedback: write to us from the contact page or at {email}.`,
  page_privacy: `This policy explains what {site} collects when you use the site and how we use it. Review it with a legal adviser before you launch, and update it whenever your practices change.

## What we collect
- Account details you give us: your name, email address, password (stored only as a secure hash) and an optional profile picture.
- Activity on the site: what you watch and how far you got, your list, favourites, ratings, reviews and downloads.
- Technical data: your IP address and browser details, used to keep the service secure and to prevent abuse.

## How we use it
We use this information to run your account, remember your progress, recommend titles, send emails you asked for (such as password resets and new release alerts) and protect the site. We do not sell your personal information.

## Cookies
We use essential cookies to keep you signed in and to protect forms against forgery. We do not use advertising cookies.

## Your choices
You can update your details, turn off email alerts, clear your watch history or delete your account at any time from your account page. To ask about your data, contact {email}.`,
  page_terms: `By creating an account or using {site}, you agree to these terms. Review them with a legal adviser before you launch.

## Your account
You must give accurate details and keep your password private. You are responsible for activity on your account. We may suspend accounts that break these terms.

## Using the content
Titles are licensed to you for personal, non-commercial viewing only. Downloads are for your own offline viewing and must not be shared, re-uploaded, sold or publicly shown. Availability of titles and download options can change at any time.

## Reviews and other contributions
Keep reviews respectful and on topic. We may remove content that is unlawful, abusive or infringes someone else's rights.

## Rights
All titles remain the property of their rights holders. If you believe something on the site infringes your rights, contact {email} and we will review it promptly.

## Changes
We may update these terms. If we make significant changes we will let members know on the site.`,
};

const DEFAULTS = {
  site_name: config.defaultSiteName,
  site_tagline: 'Films and series you can stream tonight or keep for the road.',
  contact_email: '',
  require_login_to_watch: '1',
  allow_registration: '1',
  auto_generate_qualities: '1',
  ...DEFAULT_PAGES,
};

let cache = null;
function getSettings() {
  if (!cache) {
    cache = { ...DEFAULTS };
    for (const r of db.all('SELECT key, value FROM settings')) cache[r.key] = r.value;
  }
  return cache;
}
const getSetting = (key) => getSettings()[key];
const isOn = (key) => getSetting(key) === '1';
function saveSettings(values) {
  db.tx(() => {
    for (const [k, v] of Object.entries(values)) {
      if (!(k in DEFAULTS)) continue;
      db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', k, String(v));
    }
  });
  cache = null;
}
function pageText(key) {
  const s = getSettings();
  return String(s[key] || '').replaceAll('{site}', s.site_name).replaceAll('{email}', s.contact_email || 'our contact page');
}

module.exports = { getSettings, getSetting, isOn, saveSettings, pageText, DEFAULTS, DEFAULT_PAGES };
