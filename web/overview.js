// Overview page: repo list on the left, graph on the right.

import { html, useState } from '/vendor/preact-htm.js';
import { api } from './api.js';
import { useAsync, ErrorBox, Scope, fmtTokens, useConfigChanged } from './ui.js';
import { OverviewGraph } from './graph.js';

export function OverviewPage() {
  const { data, error, loading, reload } = useAsync(() => api.get('/api/overview'), []);
  useConfigChanged(reload);
  const [filter, setFilter] = useState('');
  const [showRepoItemsChoice, setShowRepoItems] = useState(null);

  if (error) return html`<${ErrorBox} error=${error} />`;
  if (!data) return html`<div class="loading">${loading ? 'Reading your configuration…' : ''}</div>`;

  // With many repos the graph gets tall, so repo details start hidden.
  const showRepoItems = showRepoItemsChoice ?? data.repos.length <= 10;
  const q = filter.trim().toLowerCase();
  const repos = data.repos.filter((r) => !q || r.name.toLowerCase().includes(q));

  return html`<div class="overview">
    <aside class="sidebar">
      <div class="sidebar-head">
        <div class="row-gap" style="justify-content:space-between">
          <h2>${data.repos.length} repo${data.repos.length === 1 ? '' : 's'}</h2>
          <button class="small ghost" onClick=${() => api.get('/api/overview?refresh=1').then(reload)} title="Scan the folder again">Rescan</button>
        </div>
        <input type="search" placeholder="Filter repos" value=${filter} onInput=${(e) => setFilter(e.target.value)} />
        <label class="muted" style="font-size:12px;display:flex;gap:6px;align-items:center">
          <input type="checkbox" checked=${showRepoItems} onChange=${(e) => setShowRepoItems(e.target.checked)} />
          Show what each repo adds
        </label>
      </div>
      <div class="sidebar-list">
        <a class="repo-link" href="#/global">
          <span class="name"><b>Global</b> <span class="faint">${data.global.display}</span></span>
          <span class="tokens" data-tip="Estimated tokens this layer adds to every session in every repo.">≈ ${fmtTokens(data.global.alwaysTokens)}</span>
        </a>
        ${repos.map(
          (r) => html`<a class="repo-link" href=${`#/repo/${r.id}`} title=${r.display}>
            <span class="name">${r.name}</span>
            <span class="row-gap">
              ${r.overrides.length + r.shadowedGlobal.length > 0 && html`<span class="status status-needs-approval" data-tip=${`Overrides global: ${[...r.overrides, ...r.shadowedGlobal].join(', ')}`}>overrides</span>`}
              ${r.overrides.length + r.shadowedGlobal.length === 0 && r.repeats.length > 0 && html`<span class="status status-disabled" data-tip=${`Repeats the global value: ${r.repeats.join(', ')}`}>repeats</span>`}
              <span class="tokens" data-tip="Estimated tokens a session in this repo starts with.">≈ ${fmtTokens(r.alwaysTokens)}</span>
            </span>
          </a>`,
        )}
        ${!data.repos.length && html`<p class="muted" style="padding:8px">No repos with Claude Code configuration below ${data.rootDisplay}. Try a parent folder, or run with --all.</p>`}
      </div>
      <div class="legend">
        <${Scope} scope="user" /><${Scope} scope="project" /><${Scope} scope="local" /><${Scope} scope="parent" />${data.managed && html`<${Scope} scope="managed" />`}
      </div>
    </aside>
    <${OverviewGraph} data=${data} filter=${filter} showRepoItems=${showRepoItems} />
  </div>`;
}
