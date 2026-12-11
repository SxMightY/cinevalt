'use strict';
// Sign-in, registration, password reset and member account pages.
const { html } = require('../lib/html');
const { fmtBytes, fmtDate, timeAgo, fmtClock, qualityLabel } = require('../lib/util');
const { getSettings } = require('../services/settings');
const { icon } = require('./icons');
const L = require('./layout');

function authShell(req, { title, heading, intro, form, below, backdrop }) {
  return L.page(req, {
    title, noindex: true, bodyClass: 'is-auth',
    body: html`<div class="auth">
  ${backdrop ? html`<div class="auth__bg"><img src="${L.img(backdrop)}" alt=""></div>` : ''}
  <div class="auth__panel">
    <h1 class="auth__title">${heading}</h1>
    ${intro ? html`<p class="muted">${intro}</p>` : ''}
    ${form}
    ${below ? html`<div class="auth__below">${below}</div>` : ''}
  </div>
</div>`,
  });
}

const pwField = (name, label, autocomplete, hint = '') => html`<label class="field"><span class="field__label">${label}</span>
  <span class="pw"><input type="password" name="${name}" required minlength="8" maxlength="200" autocomplete="${autocomplete}">
  <button class="pw__toggle" type="button" data-pw-toggle aria-label="Show password">${icon('eye', 'when-off')}${icon('eyeOff', 'when-on')}</button></span>
  ${hint ? html`<span class="field__hint">${hint}</span>` : ''}<span class="field__error" data-error-for="${name}"></span></label>`;

function login(req, { next, backdrop, notice }) {
  const s = getSettings();
  return authShell(req, {
    title: 'Log in', heading: 'Log in', backdrop,
    form: html`<form class="form" data-api="/api/auth/login" data-method="POST" data-success="redirect" data-redirect="${next}">
      ${notice ? html`<p class="notice">${notice}</p>` : ''}
      <label class="field"><span class="field__label">Email</span><input type="email" name="email" required maxlength="200" autocomplete="email" autofocus><span class="field__error" data-error-for="email"></span></label>
      ${pwField('password', 'Password', 'current-password')}
      <div class="form-row"><label class="check"><input type="checkbox" name="remember" checked><span>Keep me logged in</span></label><a class="small" href="/forgot-password">Forgot password?</a></div>
      <p class="form-error" data-form-error hidden></p>
      <button class="btn btn--red btn--block btn--lg">Log in</button>
    </form>`,
    below: s.allow_registration === '1' ? html`<p class="muted">New to ${s.site_name}? <a href="/register${next !== '/' ? `?next=${encodeURIComponent(next)}` : ''}">Create an account</a></p>` : '',
  });
}

function register(req, { next, backdrop }) {
  const s = getSettings();
  if (s.allow_registration !== '1') {
    return authShell(req, { title: 'Create account', heading: 'Registration is closed', backdrop, intro: `${s.site_name} is not accepting new accounts right now.`, form: html`<a class="btn btn--ghost btn--block" href="/login">Log in instead</a>` });
  }
  return authShell(req, {
    title: 'Create account', heading: 'Create your account', backdrop,
    intro: 'Free to join. Save titles to your list, pick up where you left off and download for offline viewing.',
    form: html`<form class="form" data-api="/api/auth/register" data-method="POST" data-success="redirect" data-redirect="${next}">
      <label class="field"><span class="field__label">Your name</span><input name="name" required maxlength="60" autocomplete="name" autofocus><span class="field__error" data-error-for="name"></span></label>
      <label class="field"><span class="field__label">Email</span><input type="email" name="email" required maxlength="200" autocomplete="email"><span class="field__error" data-error-for="email"></span></label>
      ${pwField('password', 'Password', 'new-password', 'At least 8 characters, with a number or symbol.')}
      <label class="check"><input type="checkbox" name="emailNewReleases"><span>Email me when new titles are added</span></label>
      <label class="check"><input type="checkbox" name="acceptTerms" required><span>I agree to the <a href="/terms" target="_blank">terms</a> and <a href="/privacy" target="_blank">privacy policy</a></span></label>
      <span class="field__error" data-error-for="acceptTerms"></span>
      <p class="form-error" data-form-error hidden></p>
      <button class="btn btn--red btn--block btn--lg">Create account</button>
    </form>`,
    below: html`<p class="muted">Already a member? <a href="/login${next !== '/' ? `?next=${encodeURIComponent(next)}` : ''}">Log in</a></p>`,
  });
}

function forgot(req, { backdrop }) {
  return authShell(req, {
    title: 'Reset password', heading: 'Reset your password', backdrop,
    intro: 'Enter the email you signed up with and we will send you a link to set a new password.',
    form: html`<form class="form" data-api="/api/auth/forgot" data-method="POST" data-success="replace">
      <div data-form-body>
        <label class="field"><span class="field__label">Email</span><input type="email" name="email" required maxlength="200" autocomplete="email" autofocus></label>
        <p class="form-error" data-form-error hidden></p>
        <button class="btn btn--red btn--block btn--lg">Send reset link</button>
      </div>
      <div class="form-done" data-form-done hidden>${icon('mail', 'form-done__icon')}<h2>Check your email</h2><p class="muted">If an account exists for that address, a reset link is on its way. The link works for one hour.</p></div>
    </form>`,
    below: html`<p class="muted"><a href="/login">Back to log in</a></p>`,
  });
}

function reset(req, { token, valid, backdrop }) {
  return authShell(req, {
    title: 'Set a new password', heading: valid ? 'Set a new password' : 'This link has expired', backdrop,
    intro: valid ? 'Choose a new password. You will be logged out on other devices.' : 'Reset links work once and expire after an hour. Request a new one.',
    form: valid ? html`<form class="form" data-api="/api/auth/reset" data-method="POST" data-success="redirect" data-redirect="/">
      <input type="hidden" name="token" value="${token}">
      ${pwField('password', 'New password', 'new-password', 'At least 8 characters, with a number or symbol.')}
      <p class="form-error" data-form-error hidden></p>
      <button class="btn btn--red btn--block btn--lg">Set new password</button>
    </form>` : html`<a class="btn btn--red btn--block" href="/forgot-password">Request a new link</a>`,
  });
}

function accountNav(current) {
  const items = [['profile', '/account', 'Profile', 'user'], ['history', '/account/history', 'Watch history', 'history'], ['downloads', '/account/downloads', 'Downloads', 'download']];
  return html`<nav class="tabs" aria-label="Account sections">${items.map(([k, href, label]) => html`<a href="${href}" ${k === current ? html`aria-current="page"` : ''}>${label}</a>`)}</nav>`;
}

function account(req) {
  const u = req.user;
  return L.page(req, {
    title: 'Account', noindex: true,
    body: html`<div class="container page-pad narrow">
  <header class="page-head"><h1 class="display">Account</h1></header>
  ${accountNav('profile')}
  <section class="panel" aria-labelledby="profile-title">
    <h2 id="profile-title">Profile</h2>
    <div class="avatar-edit">
      <span data-avatar-preview>${L.avatar(u, 'lg')}</span>
      <div>
        <label class="btn btn--ghost btn--sm file-btn">${icon('upload')}<span>Change photo</span><input type="file" accept="image/jpeg,image/png,image/webp" data-avatar-input hidden></label>
        ${u.avatar_key ? html`<button class="link-btn small" type="button" data-avatar-remove>Remove photo</button>` : ''}
        <p class="field__hint">JPG, PNG or WebP, up to 5 MB.</p>
      </div>
    </div>
    <form class="form" data-api="/api/account/profile" data-method="PUT" data-success="toast" data-toast="Profile saved">
      <label class="field"><span class="field__label">Display name</span><input name="displayName" required maxlength="60" value="${u.display_name}"><span class="field__error" data-error-for="displayName"></span></label>
      <label class="field"><span class="field__label">About you <span class="muted">(optional, shown with your reviews)</span></span><textarea name="bio" rows="2" maxlength="300">${u.bio}</textarea></label>
      <label class="check"><input type="checkbox" name="emailNewReleases" ${u.email_new_releases ? 'checked' : ''}><span>Email me when new titles are added</span></label>
      <p class="form-error" data-form-error hidden></p>
      <button class="btn btn--red">Save profile</button>
    </form>
  </section>
  <section class="panel" aria-labelledby="email-title">
    <h2 id="email-title">Email address</h2>
    <p class="muted">You log in with <strong>${u.email}</strong>.</p>
    <form class="form" data-api="/api/account/email" data-method="PUT" data-success="reload">
      <label class="field"><span class="field__label">New email</span><input type="email" name="email" required maxlength="200" autocomplete="email"><span class="field__error" data-error-for="email"></span></label>
      ${pwField('password', 'Current password', 'current-password')}
      <p class="form-error" data-form-error hidden></p>
      <button class="btn btn--ghost">Change email</button>
    </form>
  </section>
  <section class="panel" aria-labelledby="pw-title">
    <h2 id="pw-title">Password</h2>
    <form class="form" data-api="/api/account/password" data-method="PUT" data-success="toast" data-toast="Password changed. Other devices were logged out." data-reset>
      ${pwField('current', 'Current password', 'current-password')}
      ${pwField('next', 'New password', 'new-password', 'At least 8 characters, with a number or symbol.')}
      <p class="form-error" data-form-error hidden></p>
      <button class="btn btn--ghost">Change password</button>
    </form>
  </section>
  <section class="panel panel--danger" aria-labelledby="delete-title">
    <h2 id="delete-title">Delete account</h2>
    <p class="muted">This permanently removes your profile, list, history, ratings and reviews. It can’t be undone.</p>
    <form class="form" data-api="/api/account" data-method="DELETE" data-success="redirect" data-redirect="/" data-confirm="Delete your account and all of its data? This can’t be undone." data-confirm-action="Delete account">
      ${pwField('password', 'Current password', 'current-password')}
      <p class="form-error" data-form-error hidden></p>
      <button class="btn btn--danger">Delete account</button>
    </form>
  </section>
</div>`,
  });
}

function history(req, rows) {
  return L.page(req, {
    title: 'Watch history', noindex: true,
    body: html`<div class="container page-pad narrow">
  <header class="page-head"><h1 class="display">Account</h1>
    ${rows.length ? html`<button class="btn btn--ghost btn--sm" type="button" data-clear-history>${icon('trash')}<span>Clear history</span></button>` : ''}</header>
  ${accountNav('history')}
  ${rows.length ? html`<ul class="list-rows">${rows.map((r) => {
    const pct = r.duration_seconds ? Math.min(100, Math.round((r.position_seconds / r.duration_seconds) * 100)) : 0;
    const href = `/watch/${r.slug}${r.episode_id ? `?ep=${r.episode_id}` : ''}`;
    return html`<li class="list-row" data-history-row="${r.id}">
      <a class="list-row__thumb" href="/title/${r.slug}">${L.poster(r)}</a>
      <div class="list-row__body">
        <a class="list-row__title" href="/title/${r.slug}">${r.title}</a>
        ${r.episode_title ? html`<p class="small">S${r.season_number}:E${r.episode_number} ${r.episode_title}</p>` : ''}
        <p class="muted small">${r.completed ? 'Finished' : `${fmtClock(r.position_seconds)} of ${fmtClock(r.duration_seconds)}`}  <span>${timeAgo(r.updated_at)}</span></p>
        <span class="meter" aria-label="${pct}% watched"><span style="width:${r.completed ? 100 : pct}%"></span></span>
      </div>
      <div class="list-row__actions">
        <a class="btn btn--ghost btn--sm" href="${href}">${icon('play')}<span>${r.completed ? 'Watch again' : 'Resume'}</span></a>
        <button class="icon-btn" type="button" data-remove-history="${r.id}" aria-label="Remove ${r.title} from history">${icon('x')}</button>
      </div>
    </li>`;
  })}</ul>` : L.emptyState({ iconName: 'history', title: 'No watch history yet', text: 'Titles you watch appear here so you can pick up where you left off.', action: html`<a class="btn btn--red" href="/">Find something to watch</a>` })}
</div>`,
  });
}

const STATUS = { pending: 'Starting', in_progress: 'Downloading', completed: 'Completed', interrupted: 'Interrupted' };
function downloads(req, rows) {
  return L.page(req, {
    title: 'Downloads', noindex: true,
    body: html`<div class="container page-pad narrow">
  <header class="page-head"><h1 class="display">Account</h1></header>
  ${accountNav('downloads')}
  <p class="muted">Downloads save to your device’s Downloads folder. Progress shows here while a file is transferring.</p>
  ${rows.length ? html`<ul class="list-rows" data-downloads>${rows.map((r) => {
    const pct = r.size_bytes ? Math.min(100, Math.round((r.bytes_sent / r.size_bytes) * 100)) : 0;
    const active = r.status === 'pending' || r.status === 'in_progress';
    return html`<li class="list-row" data-download-row="${r.id}" data-status="${r.status}">
      <a class="list-row__thumb" href="/title/${r.slug}">${L.poster(r)}</a>
      <div class="list-row__body">
        <a class="list-row__title" href="/title/${r.slug}">${r.title}</a>
        ${r.episode_title ? html`<p class="small">S${r.season_number}:E${r.episode_number} ${r.episode_title}</p>` : ''}
        <p class="muted small"><span>${qualityLabel(r.quality)}</span>  <span>${fmtBytes(r.size_bytes)}</span>  <span>${fmtDate(r.created_at)}</span></p>
        <p class="small"><span class="pill pill--${r.status}" data-dl-status>${STATUS[r.status]}</span> <span class="muted" data-dl-pct>${active || r.status === 'interrupted' ? `${pct}%` : ''}</span></p>
        <span class="meter${active ? ' meter--live' : ''}"><span data-dl-bar style="width:${r.status === 'completed' ? 100 : pct}%"></span></span>
      </div>
      <div class="list-row__actions">
        ${r.can_download ? html`<button class="btn btn--ghost btn--sm" type="button" data-redownload="${r.video_file_id}">${icon('download')}<span>Download again</span></button>` : html`<span class="muted small">No longer available</span>`}
      </div>
    </li>`;
  })}</ul>` : L.emptyState({ iconName: 'download', title: 'No downloads yet', text: 'Look for the Download button on titles that can be saved for offline viewing.', action: html`<a class="btn btn--red" href="/movies">Browse movies</a>` })}
</div>`,
  });
}

module.exports = { login, register, forgot, reset, account, history, downloads };
