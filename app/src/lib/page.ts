/**
 * Shared HTML page helpers for the SaaS app.
 *
 * All /app/* pages use the same dark-mode, earth-tone aesthetic (deep ink +
 * cream + terracotta + amber). This module exports:
 *
 *   PAGE_CSS        — the full stylesheet (topbar, cards, fields, tables,
 *                       buttons, errors, etc.)
 *   escape()        — HTML-escape a string for safe interpolation
 *   renderShell()   — wrap a page body in the standard <html><head>... shell
 *
 * Pages build the body string themselves and call renderShell.
 */
import type { SessionUser } from './auth-middleware';

export type { SessionUser };

export const PAGE_CSS = `
:root {
  --ink: #0E0B08;
  --ink-2: #1A1410;
  --ink-3: #2A1F1A;
  --paper: #F5EFE6;
  --paper-2: #D4CABA;
  --paper-3: #8B7E70;
  --terra: #E07856;
  --terra-deep: #C75A3C;
  --amber: #D4A055;
  --rule: rgba(245, 239, 230, 0.12);
  --rule-strong: rgba(245, 239, 230, 0.22);
  --success: #6B9E6E;
  --danger: #C75A3C;
  --warn: #D4A055;
}
*, *::before, *::after { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body {
  font-family: 'Inter', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
  font-size: 16px;
  line-height: 1.6;
  color: var(--paper);
  background: var(--ink);
  min-height: 100vh;
  background-image:
    radial-gradient(ellipse 80% 60% at 80% 0%, rgba(224, 120, 86, 0.06), transparent 60%),
    radial-gradient(ellipse 60% 50% at 0% 100%, rgba(212, 160, 85, 0.03), transparent 60%);
}
h1, h2, h3, h4 {
  font-family: 'Fraunces', Georgia, 'Times New Roman', serif;
  font-weight: 500;
  letter-spacing: -0.02em;
  line-height: 1.05;
  margin: 0;
  color: var(--paper);
}
.eyebrow {
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.18em;
  text-transform: uppercase;
  color: var(--amber);
}
.mono { font-family: ui-monospace, 'JetBrains Mono', monospace; }

a { color: var(--terra); text-decoration: none; }
a:hover { color: var(--terra-deep); }
:focus-visible { outline: 2px solid var(--terra); outline-offset: 2px; border-radius: 4px; }

/* Topbar */
.topbar {
  display: flex; align-items: center; justify-content: space-between;
  padding: 18px 32px;
  border-bottom: 1px solid var(--rule);
  position: sticky; top: 0; z-index: 10;
  background: rgba(14, 11, 8, 0.85);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
}
.brand {
  display: inline-flex; align-items: center; gap: 10px;
  font-family: 'Fraunces', Georgia, serif;
  font-size: 20px; font-weight: 500; letter-spacing: -0.02em;
  color: var(--paper); text-decoration: none;
}
.brand-mark {
  width: 28px; height: 28px;
  background: var(--terra); border-radius: 5px;
  display: inline-flex; align-items: center; justify-content: center;
  color: var(--ink); font-weight: 700; font-size: 16px;
  font-family: 'Fraunces', Georgia, serif;
}
.topnav { display: inline-flex; align-items: center; gap: 4px; margin-left: 24px; }
.topnav a {
  color: var(--paper-3); padding: 6px 12px; border-radius: 6px;
  font-size: 14px; font-weight: 500;
  transition: color 200ms ease, background 200ms ease;
}
.topnav a:hover { color: var(--paper); background: var(--rule); }
.topnav a.active { color: var(--paper); background: rgba(224, 120, 86, 0.12); }

.user-info { display: inline-flex; align-items: center; gap: 16px; }
.user-email { color: var(--paper-2); font-size: 14px; }

/* Shell */
.shell { max-width: 1080px; margin: 0 auto; padding: 48px 32px 64px; }
.shell-narrow { max-width: 720px; margin: 0 auto; padding: 48px 32px 64px; }
.greeting { margin-bottom: 32px; }
.greeting h1 { font-size: 44px; margin: 8px 0 12px; }
.greeting .lede { color: var(--paper-2); font-size: 17px; max-width: 600px; margin: 0; }
.page-head {
  display: flex; align-items: flex-end; justify-content: space-between; gap: 24px;
  margin-bottom: 32px; flex-wrap: wrap;
}
.page-head h1 { font-size: 40px; margin: 8px 0 0; }
.page-head .page-sub { color: var(--paper-2); font-size: 15px; margin-top: 6px; }

/* Cards */
.card {
  background: var(--ink-2);
  border: 1px solid var(--rule);
  border-radius: 16px;
  padding: 24px 28px;
}
.card-label {
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  font-size: 11px; letter-spacing: 0.16em; text-transform: uppercase;
  color: var(--paper-3);
  margin-bottom: 8px;
}
.card-value {
  font-family: 'Fraunces', Georgia, serif;
  font-size: 24px; font-weight: 500; color: var(--paper);
  letter-spacing: -0.01em;
}
.card-sub { color: var(--paper-2); font-size: 14px; margin-top: 4px; }

/* Module / dashboard tiles */
.modules {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 16px;
  margin-top: 32px;
}
.module {
  background: var(--ink-2);
  border: 1px solid var(--rule);
  border-radius: 14px;
  padding: 24px 24px 22px;
  display: flex; flex-direction: column;
  min-height: 160px;
  transition: border-color 200ms ease, transform 200ms ease;
  text-decoration: none; color: inherit;
}
.module:hover { border-color: var(--rule-strong); transform: translateY(-1px); }
.module-icon {
  width: 32px; height: 32px;
  background: var(--ink-3);
  border: 1px solid var(--rule);
  border-radius: 7px;
  display: inline-flex; align-items: center; justify-content: center;
  color: var(--terra);
  margin-bottom: 16px;
}
.module h3 { font-size: 18px; margin: 0 0 6px; }
.module .module-sub { color: var(--paper-2); font-size: 14px; margin: 0 0 16px; flex: 1; }
.module .module-pill {
  display: inline-flex; align-items: center; gap: 6px;
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  font-size: 10px; letter-spacing: 0.14em; text-transform: uppercase;
  color: var(--paper-3);
  background: var(--ink-3);
  padding: 4px 10px;
  border-radius: 999px;
  width: fit-content;
}

/* Buttons */
.btn {
  display: inline-flex; align-items: center; gap: 8px;
  padding: 11px 18px;
  border-radius: 8px;
  font-weight: 600; font-size: 14px;
  border: 1px solid var(--rule-strong);
  background: transparent;
  color: var(--paper);
  cursor: pointer;
  text-decoration: none;
  transition: all 200ms ease;
  font-family: inherit;
}
.btn:hover { border-color: var(--paper-2); }
.btn:disabled { opacity: 0.5; cursor: not-allowed; }
.btn-primary {
  background: var(--terra); color: var(--ink);
  border-color: var(--terra);
}
.btn-primary:hover { background: var(--terra-deep); border-color: var(--terra-deep); }
.btn-ghost { border: 0; padding: 8px 12px; color: var(--paper-2); }
.btn-ghost:hover { color: var(--paper); background: var(--rule); }
.btn-danger { color: var(--danger); border-color: rgba(199, 90, 60, 0.3); }
.btn-danger:hover { color: var(--paper); background: rgba(199, 90, 60, 0.15); border-color: var(--danger); }
.btn-sm { padding: 7px 12px; font-size: 13px; }

/* Footer */
.footer {
  margin-top: 64px;
  padding-top: 24px;
  border-top: 1px solid var(--rule);
  display: flex; justify-content: space-between; align-items: center;
  font-size: 13px; color: var(--paper-3);
  flex-wrap: wrap; gap: 16px;
}
.footer a { color: var(--paper-3); }
.footer a:hover { color: var(--paper); }

/* Sign-in form */
.auth-shell { max-width: 420px; margin: 0 auto; padding: 96px 24px 64px; }
.auth-card {
  background: var(--ink-2);
  border: 1px solid var(--rule);
  border-radius: 18px;
  padding: 40px 36px 32px;
}
.auth-card .auth-brand { display: flex; align-items: center; gap: 12px; margin-bottom: 28px; }
.auth-card .auth-brand .brand-mark { width: 36px; height: 36px; font-size: 20px; }
.auth-card h1 { font-size: 32px; margin: 0; }
.auth-card .auth-sub { color: var(--paper-2); font-size: 14px; margin: 8px 0 28px; }
.tabs { display: flex; gap: 0; border-bottom: 1px solid var(--rule); margin-bottom: 24px; }
.tab {
  background: none; border: 0; padding: 10px 16px; margin-bottom: -1px;
  color: var(--paper-3); font-size: 14px; font-weight: 500;
  cursor: pointer; border-bottom: 1px solid transparent;
  font-family: inherit;
  transition: color 200ms ease, border-color 200ms ease;
}
.tab:hover { color: var(--paper-2); }
.tab.active { color: var(--paper); border-bottom-color: var(--terra); }

.field { display: flex; flex-direction: column; gap: 6px; margin-bottom: 16px; }
.field-row { display: flex; gap: 12px; }
.field-row > .field { flex: 1; }
.field label {
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  font-size: 11px; letter-spacing: 0.14em; text-transform: uppercase;
  color: var(--paper-3);
}
.field input, .field select, .field textarea {
  background: var(--ink);
  color: var(--paper);
  border: 1px solid var(--rule);
  border-radius: 8px;
  padding: 12px 14px;
  font-size: 15px; font-family: inherit;
  outline: none; transition: border-color 200ms ease;
  width: 100%;
}
.field input:focus, .field select:focus, .field textarea:focus { border-color: var(--terra); }
.field input::placeholder, .field textarea::placeholder { color: var(--paper-3); }
.field-hint { font-size: 12px; color: var(--paper-3); margin-top: 2px; }
.field-error { font-size: 12px; color: var(--danger); margin-top: 2px; }

.submit-row { margin-top: 8px; }
.submit-row .btn { width: 100%; justify-content: center; padding: 14px 18px; font-size: 15px; }

.error {
  background: rgba(224, 120, 86, 0.10);
  border: 1px solid var(--terra);
  color: var(--paper);
  padding: 10px 14px;
  border-radius: 8px;
  font-size: 14px;
  margin-bottom: 16px;
  display: none;
}
.error.show { display: block; }

.toast {
  position: fixed; bottom: 24px; right: 24px; z-index: 100;
  background: var(--ink-2); border: 1px solid var(--terra);
  color: var(--paper); padding: 12px 18px; border-radius: 10px;
  font-size: 14px; box-shadow: 0 8px 32px rgba(0,0,0,0.4);
  opacity: 0; transform: translateY(8px);
  transition: opacity 200ms ease, transform 200ms ease;
  pointer-events: none;
}
.toast.show { opacity: 1; transform: translateY(0); }
.toast.toast-success { border-color: var(--success); }
.toast.toast-error { border-color: var(--danger); }

.auth-footer { margin-top: 24px; text-align: center; font-size: 13px; color: var(--paper-3); }
.auth-footer a { color: var(--paper-2); }
.auth-footer a:hover { color: var(--paper); }

.field-hidden { display: none; }

/* Tables */
.table {
  width: 100%; border-collapse: collapse;
  background: var(--ink-2);
  border: 1px solid var(--rule);
  border-radius: 14px;
  overflow: hidden;
}
.table th, .table td {
  text-align: left; padding: 14px 18px;
  border-bottom: 1px solid var(--rule);
  font-size: 14px;
}
.table th {
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  font-size: 11px; letter-spacing: 0.14em; text-transform: uppercase;
  color: var(--paper-3); font-weight: 500;
  background: var(--ink-3);
}
.table tr:last-child td { border-bottom: 0; }
.table tr:hover td { background: rgba(245, 239, 230, 0.03); }
.table td a { font-weight: 500; }
.table-empty {
  background: var(--ink-2);
  border: 1px solid var(--rule);
  border-radius: 14px;
  padding: 48px 32px; text-align: center;
  color: var(--paper-2);
}

/* Badges */
.badge {
  display: inline-flex; align-items: center; gap: 6px;
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  font-size: 10px; letter-spacing: 0.14em; text-transform: uppercase;
  padding: 4px 10px;
  border-radius: 999px;
  font-weight: 500;
}
.badge-draft { background: rgba(139, 126, 112, 0.2); color: var(--paper-2); }
.badge-sent { background: rgba(212, 160, 85, 0.2); color: var(--amber); }
.badge-viewed { background: rgba(107, 158, 110, 0.2); color: var(--success); }
.badge-won { background: rgba(107, 158, 110, 0.25); color: var(--success); }
.badge-lost { background: rgba(199, 90, 60, 0.18); color: var(--danger); }

/* Bid builder layout */
.bid-builder {
  display: grid; grid-template-columns: 1.1fr 0.9fr;
  gap: 32px;
  margin-top: 8px;
}
@media (max-width: 920px) {
  .bid-builder { grid-template-columns: 1fr; }
}

.preview-card {
  background: var(--ink-2);
  border: 1px solid var(--rule);
  border-radius: 16px;
  padding: 24px 28px;
  position: sticky; top: 96px;
  align-self: start;
}
.preview-card h3 { font-size: 16px; margin-bottom: 16px; }
.preview-total {
  font-family: 'Fraunces', Georgia, serif;
  font-size: 36px; font-weight: 500; color: var(--paper);
  letter-spacing: -0.02em;
  margin: 8px 0 0;
}
.preview-monthly {
  color: var(--paper-2); font-size: 14px; margin-top: 4px;
}
.preview-lines { margin: 20px 0 0; }
.preview-line {
  display: flex; justify-content: space-between; align-items: baseline;
  padding: 10px 0; border-bottom: 1px solid var(--rule);
  font-size: 14px;
}
.preview-line:last-child { border-bottom: 0; }
.preview-line .name { color: var(--paper); }
.preview-line .meta { color: var(--paper-3); font-size: 12px; font-family: ui-monospace, 'JetBrains Mono', monospace; margin-left: 8px; }
.preview-line .amount { color: var(--paper); font-family: ui-monospace, 'JetBrains Mono', monospace; }
.preview-breakdown { margin-top: 20px; padding-top: 16px; border-top: 1px solid var(--rule); }
.preview-breakdown .row { display: flex; justify-content: space-between; font-size: 13px; padding: 4px 0; color: var(--paper-2); }
.preview-breakdown .row.total { color: var(--paper); font-weight: 600; border-top: 1px solid var(--rule); margin-top: 8px; padding-top: 8px; }

/* Areas editor (bid builder) */
.areas-editor { display: flex; flex-direction: column; gap: 8px; }
.area-row {
  display: grid;
  grid-template-columns: 1.4fr 0.7fr 0.8fr auto;
  gap: 8px; align-items: center;
}
.area-row input, .area-row select {
  padding: 9px 10px; font-size: 14px;
  background: var(--ink); border: 1px solid var(--rule); border-radius: 6px;
  color: var(--paper); font-family: inherit;
}
.area-row input:focus, .area-row select:focus { outline: none; border-color: var(--terra); }
.area-row .btn-remove {
  background: transparent; border: 0; cursor: pointer;
  color: var(--paper-3); padding: 6px 8px; font-size: 16px;
}
.area-row .btn-remove:hover { color: var(--danger); }
.area-row .field-error { grid-column: 1 / -1; margin-top: 4px; }

.add-row {
  margin-top: 8px;
  display: inline-flex; align-items: center; gap: 6px;
  padding: 8px 12px;
  background: transparent;
  border: 1px dashed var(--rule-strong);
  border-radius: 6px;
  color: var(--paper-2); font-size: 13px;
  cursor: pointer; font-family: inherit;
}
.add-row:hover { color: var(--terra); border-color: var(--terra); }

/* Side-by-side comparison */
.compare-grid {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 12px;
}
.compare-card {
  background: var(--ink-2);
  border: 1px solid var(--rule);
  border-radius: 12px;
  padding: 16px 18px;
}
.compare-card .name { font-weight: 500; color: var(--paper); }
.compare-card .price { font-family: 'Fraunces', Georgia, serif; font-size: 24px; margin: 8px 0 4px; }
.compare-card .meta { color: var(--paper-3); font-size: 12px; font-family: ui-monospace, 'JetBrains Mono', monospace; }

/* Profile editor */
.profile-grid {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  gap: 16px;
  margin-bottom: 20px;
}
.productivity-grid { display: flex; flex-direction: column; gap: 8px; margin-top: 8px; }
.productivity-row {
  display: grid; grid-template-columns: 1.4fr 0.8fr auto;
  gap: 8px; align-items: center;
}
.productivity-row input {
  padding: 9px 10px; font-size: 14px;
  background: var(--ink); border: 1px solid var(--rule); border-radius: 6px;
  color: var(--paper); font-family: inherit;
}
.productivity-row input:focus { outline: none; border-color: var(--terra); }
.productivity-row .btn-remove {
  background: transparent; border: 0; cursor: pointer;
  color: var(--paper-3); padding: 6px 8px; font-size: 16px;
}
.productivity-row .btn-remove:hover { color: var(--danger); }

/* Toast (for save confirmations) */
.confirm-bar {
  display: flex; gap: 12px; align-items: center;
  padding: 14px 18px; background: rgba(107, 158, 110, 0.12);
  border: 1px solid var(--success); border-radius: 10px;
  color: var(--paper); font-size: 14px; margin-bottom: 20px;
}
.confirm-bar.error { background: rgba(199, 90, 60, 0.12); border-color: var(--danger); }

/* Detail view */
.detail-grid {
  display: grid; grid-template-columns: 1.5fr 1fr; gap: 32px;
}
@media (max-width: 920px) { .detail-grid { grid-template-columns: 1fr; } }
.detail-section { margin-bottom: 32px; }
.detail-section h2 { font-size: 22px; margin-bottom: 12px; }
.kv-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px 24px; }
.kv-grid .kv { display: flex; flex-direction: column; gap: 2px; }
.kv-grid .kv-label { font-family: ui-monospace, 'JetBrains Mono', monospace; font-size: 11px; letter-spacing: 0.14em; text-transform: uppercase; color: var(--paper-3); }
.kv-grid .kv-value { font-size: 15px; color: var(--paper); }
.action-bar { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 16px; }

/* Mobile */
@media (max-width: 600px) {
  .greeting h1 { font-size: 32px; }
  .page-head h1 { font-size: 32px; }
  .shell, .shell-narrow { padding: 32px 20px 48px; }
  .topbar { padding: 14px 20px; }
  .user-email { display: none; }
  .topnav { display: none; }
  .preview-card { position: static; }
  .area-row { grid-template-columns: 1fr; }
  .field-row { flex-direction: column; }
}
`;

export function escape(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}

export type TopNavItem = { href: string; label: string; active?: boolean };

export function renderShell(opts: {
  title: string;
  body: string;
  env: 'signed-in' | 'signed-out';
  user: SessionUser | null;
  topnav?: TopNavItem[];
}): string {
  const { title, body, env, user, topnav } = opts;
  const navHtml = topnav && topnav.length > 0
    ? `<nav class="topnav">${topnav.map((n) => `<a href="${escape(n.href)}"${n.active ? ' class="active"' : ''}>${escape(n.label)}</a>`).join('')}</nav>`
    : '';
  const topbarRight = env === 'signed-in'
    ? `<div class="user-info"><span class="user-email">${user ? escape(user.email) : ''}</span><button class="btn btn-ghost" data-action="sign-out">Sign out</button></div>`
    : `<a class="btn btn-ghost" href="/">Back</a>`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="color-scheme" content="dark" />
  <meta name="theme-color" content="#0E0B08" />
  <title>${escape(title)}</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,500;9..144,600&family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet" />
  <link rel="icon" type="image/svg+xml" href="data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'><rect width='32' height='32' rx='6' fill='%23E07856'/><text x='50%25' y='58%25' text-anchor='middle' font-family='Georgia,serif' font-size='22' font-weight='700' fill='%230E0B08'>T</text></svg>" />
  <style>${PAGE_CSS}</style>
</head>
<body>
  <header class="topbar">
    <div style="display:flex;align-items:center;">
      <a class="brand" href="/app">
        <span class="brand-mark">T</span>
        <span>Tidy</span>
      </a>
      ${navHtml}
    </div>
    ${topbarRight}
  </header>
  <main>
    ${body}
  </main>
  <div class="toast" id="toast" role="status" aria-live="polite"></div>
  <script>
    // Sign out
    document.querySelectorAll('[data-action="sign-out"]').forEach(function (btn) {
      btn.addEventListener('click', async function () {
        btn.disabled = true;
        try { await fetch('/api/auth/sign-out', { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}) }); } catch (e) {}
        window.location.href = '/';
      });
    });
    // Toast helper
    window.tidyToast = function (msg, kind) {
      var t = document.getElementById('toast');
      if (!t) return;
      t.textContent = msg;
      t.className = 'toast show' + (kind ? ' toast-' + kind : '');
      clearTimeout(window.__toastT);
      window.__toastT = setTimeout(function () { t.className = 'toast' + (kind ? ' toast-' + kind : ''); }, 2400);
    };
    // Format cents as $X.XX
    window.formatCents = function (cents) {
      var sign = cents < 0 ? '-' : '';
      var abs = Math.abs(cents);
      var d = Math.floor(abs / 100);
      var c = abs - d * 100;
      return sign + '$' + d.toLocaleString('en-US') + '.' + (c < 10 ? '0' : '') + c;
    };
  </script>
</body>
</html>`;
}

/** Standard topnav for signed-in /app pages. */
export const APP_TOPNAV: TopNavItem[] = [
  { href: '/app', label: 'Dashboard' },
  { href: '/app/bids', label: 'Bids' },
  { href: '/app/profiles', label: 'Profiles' },
  { href: '/app/customers', label: 'Customers' },
  { href: '/app/buildings', label: 'Buildings' },
];
