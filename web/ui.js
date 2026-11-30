// Small shared UI pieces.

import { html, useState, useEffect } from '/vendor/preact-htm.js';
import { api } from './api.js';

/** Ask the server to open a file in the user's own editor. */
export async function openFile(path) {
  try {
    const r = await api.post('/api/open', { path });
    if (r.ok) toast(`Opened in ${r.editor}`);
    else toast(`Couldn't open an editor (${r.error}). Set CONTEXTMAP_EDITOR to choose one.`, { error: true });
  } catch (e) {
    toast(e.message, { error: true });
  }
}

export const SCOPE_INFO = {
  managed: { label: 'Managed', tip: 'Set by your organisation for everyone. Always wins. Read-only.' },
  user: { label: 'Everywhere', tip: 'Global. You, in every repo. Lives in ~/.claude. Not committed.' },
  project: { label: 'This repo, shared', tip: 'Everyone working on this repo. Committed to git.' },
  local: { label: 'Only me, this repo', tip: 'Only you, only in this repo. Not committed.' },
  parent: { label: 'Parent folder', tip: 'A CLAUDE.md in a folder above the repo. Loaded for every repo below it.' },
  plugin: { label: 'Plugin', tip: 'Comes from an installed plugin.' },
};

export function Scope({ scope }) {
  const info = SCOPE_INFO[scope] ?? { label: scope, tip: '' };
  return html`<span class="scope scope-${scope}" data-tip=${info.tip} tabindex="0">${info.label}</span>`;
}

export function fmtTokens(n) {
  if (n === null || n === undefined) return '–';
  if (n >= 10000) return `${(n / 1000).toFixed(0)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

export function Tokens({ n, note }) {
  if (n === null || n === undefined) {
    return html`<span class="tokens" data-tip=${note ?? 'Not estimated.'}>? tok</span>`;
  }
  return html`<span class="tokens" data-tip="Estimated tokens (about 4 characters per token).">≈ ${fmtTokens(n)} tok</span>`;
}

const STATUS_LABEL = {
  overridden: 'overridden',
  shadowed: 'shadowed',
  disabled: 'off',
  missing: 'not installed',
  'needs-approval': 'needs approval',
  conditional: 'conditional',
  'on-demand': 'on demand',
};

export function Status({ status, note }) {
  if (!status || status === 'active') return null;
  return html`<span class="status status-${status}" data-tip=${note ?? ''} tabindex=${note ? '0' : undefined}>${STATUS_LABEL[status] ?? status}</span>`;
}

/** A value from a settings file. Secrets are blurred until clicked. */
export function Value({ value, secret }) {
  const [shown, setShown] = useState(!secret);
  const text = typeof value === 'string' ? JSON.stringify(value) : JSON.stringify(value);
  if (!shown) {
    return html`<button type="button" class="value-code secret" title="Hidden because it may be a secret. Click to reveal." aria-label="Hidden value, may be a secret. Reveal" onClick=${() => setShown(true)}>${'•'.repeat(Math.min(12, Math.max(6, text.length)))}</button>`;
  }
  return html`<code class="value-code">${text.length > 160 ? text.slice(0, 157) + '…' : text}</code>`;
}

let toastSet = null;
export function Toaster() {
  const [toast, setToast] = useState(null);
  useEffect(() => {
    toastSet = setToast;
    return () => (toastSet = null);
  }, []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), toast.ms ?? 6000);
    return () => clearTimeout(t);
  }, [toast]);
  if (!toast) return null;
  return html`<div class="toast ${toast.error ? 'error' : ''}" role="status">
    <span>${toast.text}</span>
    ${toast.action && html`<button class="small" onClick=${() => { toast.action.run(); setToast(null); }}>${toast.action.label}</button>`}
    <button class="small ghost" style="color:inherit" onClick=${() => setToast(null)} aria-label="Dismiss">✕</button>
  </div>`;
}

export function toast(text, opts = {}) {
  toastSet?.({ text, ...opts, id: Math.random() });
}

export function useAsync(fn, deps) {
  const [state, setState] = useState({ loading: true, data: null, error: null });
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let live = true;
    setState((s) => ({ ...s, loading: true }));
    fn()
      .then((data) => live && setState({ loading: false, data, error: null }))
      .catch((error) => live && setState({ loading: false, data: null, error }));
    return () => {
      live = false;
    };
  }, [...deps, nonce]);
  return { ...state, reload: () => setNonce((n) => n + 1) };
}

export function ErrorBox({ error }) {
  return html`<div class="error-box"><b>Something went wrong.</b><div class="muted" style="margin-top:6px">${error?.message ?? String(error)}</div></div>`;
}

/** Listen for "config changed" events, so every view refreshes after a save or undo. */
const listeners = new Set();
export function onConfigChanged(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
export function configChanged() {
  for (const fn of listeners) fn();
}
export function useConfigChanged(reload) {
  useEffect(() => onConfigChanged(reload), []);
}
