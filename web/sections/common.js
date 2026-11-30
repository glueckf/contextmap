// Pieces shared by the type sections: section headings, source links,
// the list of values behind an override, and grouping by repo.

import { html, useState } from '/vendor/preact-htm.js';
import { Scope, Value, Tokens, Status, openFile } from '../ui.js';
import { byRepo } from '../data.js';

/** Heading of one type section. `actions` go on the right. */
export function SectionHead({ id, title, explain, count, tokens, actions, level = 2 }) {
  const H = level === 2 ? 'h2' : 'h3';
  return html`<div class="section-head" id=${id}>
    <div class="section-title">
      <${H}>${title}</${H}>
      ${count !== undefined && html`<span class="n">${count}</span>`}
      ${tokens !== undefined && html`<${Tokens} n=${tokens} />`}
    </div>
    ${explain && html`<p class="section-explain">${explain}</p>`}
    ${actions && html`<div class="section-actions">${actions}</div>`}
  </div>`;
}

/** "~/.claude/settings.json": click to view, ↗ to open in your editor. */
export function Source({ path, display, ctx }) {
  if (!path) return null;
  return html`<span class="row-src">
    <button class="link" title="View this file" onClick=${() => ctx.onView(path)}>${display ?? path}</button>
    <button class="link" title="Open in your editor" onClick=${() => openFile(path)}>↗</button>
  </span>`;
}

/** A small label with the repo an item belongs to, for the all-repos view. */
export function RepoTag({ repo }) {
  if (!repo) return null;
  return html`<a class="repo-tag" href=${`#/repo/${repo.id}`} title=${repo.display ?? repo.name} onClick=${(e) => e.stopPropagation()}>${repo.name}</a>`;
}

/**
 * Every value of a setting that is set in more than one place, with the
 * winner marked. This is how overrides show inline.
 */
export function ValuesList({ item, ctx }) {
  if (!item.values || item.values.length < 2) return null;
  const why = item.merge === 'concat' ? 'Lists from all scopes are combined.' : 'The most specific file wins: Only me, this repo beats This repo, shared, and both beat Everywhere. Managed beats everything.';
  return html`<div class="values">
    ${item.values.map(
      (v) => html`<div class="v ${v.status === 'overridden' || v.status === 'ignored' ? 'loses' : ''}">
        <${Scope} scope=${v.scope} />
        <${Value} value=${v.value} secret=${item.secret} />
        ${v.status === 'wins' && html`<span class="tag allow">wins</span>`}
        ${v.status === 'overridden' && html`<span class="tag">${v.sameAsWinner ? 'same value, overridden' : 'overridden'}</span>`}
        ${v.status === 'ignored' && html`<span class="tag" data-tip="Claude Code ignores this value when it comes from a repo file.">ignored</span>`}
        <button class="link faint mono" style="font-size:11px" onClick=${() => ctx.onView(v.path)}>${v.display}</button>
      </div>`,
    )}
    <div class="why">${why}</div>
  </div>`;
}

/** "Beaten by" note for a shadowed skill or agent, or a permission a deny rule covers. */
export function BeatenBy({ item, ctx }) {
  const b = item.beatenBy;
  if (!b) return null;
  return html`<div class="beaten">
    ${b.rule ? html`Covered by <span class="tag ${b.list}">${b.list}</span> <code>${b.rule}</code>` : 'Loses to'}
    ${b.scope && html` <${Scope} scope=${b.scope} />`}
    ${b.path && html` <button class="link mono" onClick=${() => ctx.onView(b.path)}>${b.display ?? b.path}</button>`}
  </div>`;
}

/**
 * In the all-repos view, items are grouped under "Global" and each repo.
 * In a single repo or global view this renders the items directly.
 * `render(items)` draws one group's items.
 */
export function RepoGroups({ items, all, render, empty = 'Nothing here.' }) {
  if (!items.length) return html`<div class="empty-group empty-box">${empty}</div>`;
  if (!all) return render(items);
  return html`${byRepo(items).map(
    (g) => html`<div class="repo-group" key=${g.repo?.id ?? 'global'}>
      <div class="repo-group-head">
        ${g.repo ? html`<a href=${`#/repo/${g.repo.id}`}>${g.repo.name}</a>` : html`<a href="#/global">Global</a>`}
        <span class="faint">${g.repo ? g.repo.display : '~/.claude, applies to every repo'}</span>
      </div>
      ${render(g.items)}
    </div>`,
  )}`;
}

/** Show the first `page` children, with a "Show all" button for the rest. */
export function Paged({ items, page = 12, render }) {
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, page);
  return html`${shown.map(render)}
    ${items.length > page && html`<div class="empty-group"><button class="link" onClick=${() => setAll(!all)}>${all ? 'Show fewer' : `Show all ${items.length}`}</button></div>`}`;
}

export { Scope, Value, Tokens, Status };
