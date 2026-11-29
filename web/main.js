// App shell: top bar, hash routing, theme switch.

import { html, render, useState, useEffect } from '/vendor/preact-htm.js';
import { api } from './api.js';
import { Toaster, onConfigChanged } from './ui.js';
import { undoLast } from './editor.js';
import { OverviewPage } from './overview.js';
import { RepoPage } from './repo.js';
import { WarningsPage, useWarningCount } from './warnings.js';

function parseHash() {
  const h = location.hash.replace(/^#\/?/, '');
  const [page, id] = h.split('/');
  if (page === 'repo' && id) return { page: 'repo', id };
  if (page === 'global') return { page: 'global' };
  if (page === 'warnings') return { page: 'warnings' };
  return { page: 'overview' };
}

function ThemeToggle() {
  const [theme, setTheme] = useState(document.documentElement.dataset.theme ?? 'system');
  const next = { system: 'light', light: 'dark', dark: 'system' };
  const label = { system: 'Theme: system', light: 'Theme: light', dark: 'Theme: dark' };
  const flip = () => {
    const t = next[theme];
    setTheme(t);
    if (t === 'system') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = t;
    try {
      if (t === 'system') localStorage.removeItem('contextmap-theme');
      else localStorage.setItem('contextmap-theme', t);
    } catch {
      /* storage blocked */
    }
  };
  return html`<button class="ghost small" onClick=${flip} title="Switch between system, light and dark">${label[theme]}</button>`;
}

/** Shows the newest saved change and undoes it on click. */
function UndoButton() {
  const [last, setLast] = useState(null);
  const load = () =>
    api
      .get('/api/history')
      .then((h) => setLast(h.entries.find((e) => !e.undone) ?? null))
      .catch(() => {});
  useEffect(() => {
    load();
    return onConfigChanged(load);
  }, []);
  if (!last) return null;
  return html`<button class="small" title=${`Undo the last change contextmap saved: ${last.summary} (${last.files.map((f) => f.path).join(', ')})`} onClick=${undoLast}>↶ Undo: ${last.summary.length > 36 ? last.summary.slice(0, 34) + '…' : last.summary}</button>`;
}

function App() {
  const [route, setRoute] = useState(parseHash());
  const [meta, setMeta] = useState(null);
  const warningCount = useWarningCount();
  useEffect(() => {
    const on = () => setRoute(parseHash());
    window.addEventListener('hashchange', on);
    api.get('/api/meta').then(setMeta).catch(() => {});
    return () => window.removeEventListener('hashchange', on);
  }, []);

  const tab = (href, label, active, extra) => html`<a href=${href} class=${active ? 'active' : ''}>${label}${extra}</a>`;

  return html`<div class="app">
    <header class="topbar">
      <a class="brand" href="#/"><img src="/app/icon.svg" alt="" /> contextmap <small>for Claude Code</small></a>
      <nav class="nav">
        ${tab('#/', 'Overview', route.page === 'overview')}
        ${tab('#/global', 'Global', route.page === 'global')}
        ${tab('#/warnings', 'Warnings', route.page === 'warnings', warningCount ? html`<span class="count">${warningCount}</span>` : null)}
      </nav>
      <div class="spacer"></div>
      ${meta && html`<span class="root-label" title=${meta.root}>Scanning ${meta.rootDisplay}</span>`}
      <${UndoButton} />
      <${ThemeToggle} />
    </header>
    <div class="main">
      ${route.page === 'overview' && html`<${OverviewPage} />`}
      ${route.page === 'repo' && html`<${RepoPage} key=${route.id} id=${route.id} />`}
      ${route.page === 'global' && html`<${RepoPage} key="global" id=${null} />`}
      ${route.page === 'warnings' && html`<${WarningsPage} />`}
    </div>
    <${Toaster} />
  </div>`;
}

render(html`<${App} />`, document.getElementById('app'));
