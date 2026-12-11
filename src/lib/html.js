'use strict';
// Tiny HTML templating: every interpolated value is escaped unless it is already safe HTML.
class Safe {
  constructor(value) { this.value = value; }
  toString() { return this.value; }
}
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c]);

function toHtml(v) {
  if (v == null || v === false || v === true) return '';
  if (v instanceof Safe) return v.value;
  if (Array.isArray(v)) return v.map(toHtml).join('');
  return escapeHtml(v);
}

function html(strings, ...values) {
  let out = strings[0];
  for (let i = 0; i < values.length; i++) out += toHtml(values[i]) + strings[i + 1];
  return new Safe(out);
}

const raw = (s) => new Safe(String(s));
// JSON for <script type="application/json"> blocks (never executed, CSP-safe).
const json = (obj) => raw(JSON.stringify(obj ?? null)
  .replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026')
  .replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029'));

// Plain text with blank-line paragraphs and "## " headings -> safe HTML (used for editable pages).
function richText(text) {
  const blocks = String(text || '').replace(/\r\n/g, '\n').split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);
  return raw(blocks.map((b) => {
    if (b.startsWith('## ')) return `<h2>${escapeHtml(b.slice(3))}</h2>`;
    if (b.split('\n').every((l) => /^[-*] /.test(l))) {
      return `<ul>${b.split('\n').map((l) => `<li>${escapeHtml(l.slice(2))}</li>`).join('')}</ul>`;
    }
    return `<p>${escapeHtml(b).replace(/\n/g, '<br>')}</p>`;
  }).join('\n'));
}

module.exports = { html, raw, json, escapeHtml, richText, Safe };
