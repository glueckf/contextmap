// Warnings page. Warnings only explain. Fixes go through the normal
// editor, so every change still shows its diff first.

import { html, useState, useEffect } from '/vendor/preact-htm.js';
import { api } from './api.js';
import { useAsync, ErrorBox, Scope, openFile, onConfigChanged, useConfigChanged } from './ui.js';
import { FileDrawer } from './file-drawer.js';

const TYPES = {
  bloated: 'Bloated CLAUDE.md',
  conflict: 'Duplicates and conflicts',
  repeated: 'Repeated across repos',
  risky: 'Risky permissions',
  instruction: 'Could be a setting or hook',
};
const SEVERITY = { high: 'High', medium: 'Medium', info: 'Info' };

export function useWarningCount() {
  const [n, setN] = useState(0);
  useEffect(() => {
    const load = () =>
      api
        .get('/api/warnings')
        .then((r) => setN(r.counts.high + r.counts.medium))
        .catch(() => {});
    load();
    return onConfigChanged(load);
  }, []);
  return n;
}

export function WarningCard({ w, onView }) {
  return html`<article class="warning ${w.severity}">
    <div class="row-gap" style="justify-content:space-between">
      <h3>${w.title}</h3>
      <span class="row-gap">
        <span class="tag">${TYPES[w.type]}</span>
        <span class="tag ${w.severity === 'high' ? 'deny' : w.severity === 'medium' ? 'ask' : ''}">${SEVERITY[w.severity]}</span>
        ${w.repo ? html`<a class="tag" href=${`#/repo/${w.repo.id}`}>${w.repo.name}</a>` : html`<span class="tag">global</span>`}
      </span>
    </div>
    <p class="what">${w.what}</p>
    <p><b>Why it matters.</b> ${w.why}</p>
    <div class="files">
      ${w.files.map(
        (f) => html`<div class="f">
          ${f.scope && html`<${Scope} scope=${f.scope} />`}
          <button class="link mono" style="font-size:12px" onClick=${() => onView(f.path)}>${f.display}</button>
          <button class="link faint" title="Open in your editor" onClick=${() => openFile(f.path)}>↗</button>
          ${f.note && html`<span class="faint">${f.note}</span>`}
        </div>`,
      )}
    </div>
    <p class="suggest"><b>What you could do.</b> ${w.suggestion}</p>
  </article>`;
}

export function WarningsPage() {
  const { data, error, reload } = useAsync(() => api.get('/api/warnings'), []);
  useConfigChanged(reload);
  const [type, setType] = useState('all');
  const [severity, setSeverity] = useState('all');
  const [viewing, setViewing] = useState(null);

  if (error) return html`<div class="page"><${ErrorBox} error=${error} /></div>`;
  if (!data) return html`<div class="page"><div class="loading">Checking your configuration…</div></div>`;

  const list = data.warnings.filter((w) => (type === 'all' || w.type === type) && (severity === 'all' || w.severity === severity));
  const count = (t) => data.warnings.filter((w) => w.type === t).length;

  return html`<div class="page">
    <div class="page-narrow">
      <h1>Warnings</h1>
      <p class="muted" style="margin:6px 0 0">
        Things worth a look. They only explain. If you want to change something, use the editor in the repo or global view, so you see the diff first.
      </p>
      <div class="filters">
        <button class="small ${type === 'all' ? 'on' : ''}" onClick=${() => setType('all')}>All ${data.counts.total}</button>
        ${Object.entries(TYPES).map(([k, v]) => html`<button class="small ${type === k ? 'on' : ''}" onClick=${() => setType(k)} disabled=${!count(k)}>${v} ${count(k)}</button>`)}
        <span style="width:12px"></span>
        ${['all', 'high', 'medium', 'info'].map((s) => html`<button class="small ${severity === s ? 'on' : ''}" onClick=${() => setSeverity(s)}>${s === 'all' ? 'Any severity' : SEVERITY[s]}</button>`)}
      </div>
      ${list.length === 0 && html`<div class="callout">${data.warnings.length ? 'Nothing matches these filters.' : 'No warnings. Your configuration looks tidy.'}</div>`}
      ${list.map((w) => html`<${WarningCard} key=${w.id} w=${w} onView=${setViewing} />`)}
    </div>
    ${viewing && html`<${FileDrawer} path=${viewing} onClose=${() => setViewing(null)} />`}
  </div>`;
}

/** Compact list of one repo's warnings, shown at the top of the repo view. */
export function RepoWarnings({ repoId, onView }) {
  const { data, reload } = useAsync(() => api.get('/api/warnings'), [repoId]);
  const [open, setOpen] = useState(false);
  useConfigChanged(reload);
  if (!data) return null;
  // Repo view: warnings about this repo. Global view: warnings about the global layer.
  const mine = data.warnings.filter((w) => (repoId ? w.repo?.id === repoId : !w.repo));
  if (!mine.length) return null;
  return html`<div class="callout warn" style="margin-bottom:16px">
    <div class="row-gap" style="justify-content:space-between">
      <span><b>${mine.length} warning${mine.length === 1 ? '' : 's'}</b> ${repoId ? 'for this repo' : 'for the global layer'}.</span>
      <button class="small" onClick=${() => setOpen(!open)}>${open ? 'Hide' : 'Show'}</button>
    </div>
    ${open && html`<div style="margin-top:10px">${mine.map((w) => html`<${WarningCard} key=${w.id} w=${w} onView=${onView} />`)}</div>`}
  </div>`;
}
