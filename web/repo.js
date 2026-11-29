// Repo view: everything that applies to a Claude started in one repo,
// grouped into the three context buckets. With id = null it shows the
// global layer on its own.

import { html, useState } from '/vendor/preact-htm.js';
import { api } from './api.js';
import { useAsync, ErrorBox, Scope, Tokens, Status, Value, fmtTokens, useConfigChanged, SCOPE_INFO, openFile } from './ui.js';
import { FileDrawer } from './file-drawer.js';
import { groupActions, rowActions } from './actions.js';
import { RepoWarnings } from './warnings.js';

const BUCKETS = [
  { key: 'always', title: 'Always in context', explain: 'What Claude has from the first message of every session here. This costs context tokens.' },
  { key: 'onDemand', title: 'Loaded on demand', explain: 'What Claude can pull in later, when it is needed.' },
  { key: 'access', title: 'Access and behaviour', explain: 'What Claude may do and what runs automatically. Costs no context, but shapes behaviour.' },
];

const SCOPE_FILTERS = ['all', 'managed', 'parent', 'user', 'project', 'local', 'plugin'];
const PAGE = 8;

/** "~/.claude/settings.json" with a click to view, and a button to open it in your editor. */
function Source({ item, onView }) {
  if (!item.path) return null;
  return html`<span class="row-src">
    <button class="link" title="View this file" onClick=${() => onView(item.path)}>${item.display ?? item.path}</button>
    <button class="link" title="Open in your editor" onClick=${() => openFile(item.path)}>↗</button>
  </span>`;
}

function ValuesList({ item, onView }) {
  if (!item.values || item.values.length < 2) return null;
  const why = item.merge === 'concat' ? 'Lists from all scopes are combined.' : 'The more specific scope wins: local beats project beats global. Managed beats everything.';
  return html`<div class="values">
    ${item.values.map(
      (v) => html`<div class="v ${v.status === 'overridden' ? 'loses' : ''}">
        <${Scope} scope=${v.scope} />
        <${Value} value=${v.value} secret=${item.secret} />
        ${v.status === 'wins' && html`<span class="tag allow">wins</span>`}
        ${v.status === 'overridden' && html`<span class="tag">${v.sameAsWinner ? 'same value, overridden' : 'overridden'}</span>`}
        <button class="link faint mono" style="font-size:11px" onClick=${() => onView(v.path)}>${v.display}</button>
      </div>`,
    )}
    <div class="why">${why}</div>
  </div>`;
}

function Row({ item, ctx }) {
  const inactive = item.status && !['active', 'on-demand', 'conditional'].includes(item.status);
  const onView = ctx.onView;
  let name;
  let detail = null;
  switch (item.kind) {
    case 'permission':
      name = html`<span class="tag ${item.list}">${item.list}</span> <span class="row-name mono">${item.rule}</span>`;
      break;
    case 'hook':
      name = html`<span class="row-name">${item.event}</span>${item.matcher && html`<span class="tag mono">${item.matcher}</span>`}`;
      detail = html`<code class="value-code">${item.command}</code>`;
      break;
    case 'setting':
      name = html`<span class="row-name mono" data-tip=${item.help ?? ''}>${item.key}</span> <${Value} value=${item.effective} />`;
      detail = html`<${ValuesList} item=${item} onView=${onView} />`;
      break;
    case 'env':
      name = html`<span class="row-name mono">${item.name}</span> <${Value} value=${item.effective} secret=${item.secret} />`;
      detail = html`<${ValuesList} item=${item} onView=${onView} />`;
      break;
    case 'mcp': {
      const c = item.config ?? {};
      name = html`<span class="row-name">${item.name}</span><span class="tag">${item.transport}</span>${item.plugin && html`<span class="tag">${item.plugin}</span>`}`;
      detail = html`<div class="row-gap">
        <code class="value-code">${c.url ?? [c.command, ...(c.args ?? [])].filter(Boolean).join(' ')}</code>
        ${(item.secretKeys ?? []).map((k) => html`<span class="row-gap"><span class="mono faint" style="font-size:11.5px">${k}</span><${Value} value=${k.split('.').reduce((o, p) => o?.[p], c)} secret=${true} /></span>`)}
      </div>`;
      break;
    }
    case 'plugin':
      name = html`<span class="row-name">${item.name}</span>`;
      detail = item.counts
        ? html`<span class="muted" style="font-size:12px">${Object.entries(item.counts).filter(([, n]) => n).map(([k, n]) => `${n} ${k}`).join(' · ') || 'No skills, agents, commands, hooks or MCP servers. It may bring other things, such as a language server.'}</span>`
        : null;
      break;
    case 'memory':
      name = html`<span class="row-name mono">${item.name}</span>`;
      detail = html`${item.imports?.length > 0 &&
        html`<div class="imports">
          ${item.imports.map(
            (i) => html`<div class="row-gap">
              <span>${'  '.repeat(i.level - 1)}imports <button class="link mono" style="font-size:11.5px" onClick=${() => i.exists && onView(i.path)}>@${i.ref}</button></span>
              ${!i.exists && html`<span class="status status-missing">file not found</span>`}
              ${i.duplicate && html`<span class="status status-disabled" data-tip="This file is imported more than once. It is only counted once here.">imported again</span>`}
              ${i.exists && !i.duplicate && html`<${Tokens} n=${i.tokens} />`}
            </div>`,
          )}
        </div>`}`;
      break;
    default:
      name = html`<span class="row-name">${ctx.slash && (item.kind === 'skill' || item.kind === 'command') ? '/' : ''}${item.name}</span>${item.plugin && html`<span class="tag">${item.plugin}</span>`}`;
      detail = item.description ? html`<div class="row-desc" title=${item.description}>${item.description}</div>` : null;
  }

  return html`<div class="row ${inactive ? 'inactive' : ''}">
    <div class="row-main">
      <div class="row-line">${name} <${Scope} scope=${item.scope} /> <${Status} status=${item.status} note=${item.statusNote} /></div>
      ${detail}
      ${item.statusNote && html`<div class="row-note">${item.statusNote}</div>`}
      <${Source} item=${item} onView=${onView} />
    </div>
    <div class="row-side">
      ${ctx.showTokens && html`<${Tokens} n=${item.status === 'shadowed' ? 0 : item.tokens} note=${item.tokensNote} />`}
      ${rowActions(item, ctx)}
    </div>
  </div>`;
}

function Group({ group, ctx, bucket }) {
  const [open, setOpen] = useState(group.items.length > 0);
  const [all, setAll] = useState(false);
  const items = group.items.filter((i) => ctx.filter === 'all' || i.scope === ctx.filter);
  const tokens = items.reduce((n, i) => n + (typeof i.tokens === 'number' && i.status !== 'shadowed' ? i.tokens : 0), 0);
  const shown = all ? items : items.slice(0, PAGE);
  const showTokens = bucket !== 'access';
  return html`<div class="group">
    <div class="group-head" onClick=${() => setOpen(!open)}>
      <span class="chev">${open ? '▾' : '▸'}</span>
      <h3>${group.title}</h3>
      <span class="n">${items.length}</span>
      <span class="explain">${group.explain}</span>
      <div class="group-actions" onClick=${(e) => e.stopPropagation()}>
        ${showTokens && bucket === 'always' && html`<${Tokens} n=${tokens} />`}
        ${groupActions(group, ctx)}
      </div>
    </div>
    ${open &&
    html`<div class="rows">
      ${items.length === 0 && html`<div class="empty-group">Nothing here${ctx.filter !== 'all' ? ' for this scope' : ''}.</div>`}
      ${shown.map((item) => html`<${Row} key=${item.id} item=${item} ctx=${{ ...ctx, showTokens, slash: group.key === 'skills' || group.key === 'commands' }} />`)}
      ${items.length > PAGE && html`<div class="empty-group"><button class="link" onClick=${() => setAll(!all)}>${all ? 'Show fewer' : `Show all ${items.length}`}</button></div>`}
    </div>`}
  </div>`;
}

function Summary({ data, isGlobal }) {
  const t = data.totals;
  const other = Math.max(0, t.alwaysTokens - t.instructionTokens - t.listingTokens);
  const pct = (n) => (t.alwaysTokens ? (100 * n) / t.alwaysTokens : 0);
  const access = Object.fromEntries(data.buckets.access.map((g) => [g.key, g.items]));
  const activePerms = access.permissions.filter((p) => p.status === 'active').length;
  return html`<div class="summary">
    <div class="stat" style="flex:2">
      <div class="value">≈ ${t.alwaysTokens.toLocaleString()} tokens</div>
      <div class="label">${isGlobal ? 'The global layer adds this to every session, in every repo.' : 'Every session in this repo starts with this much configuration.'} Estimates, about 4 characters per token. MCP tool lists are not counted.</div>
      <div class="bar" aria-hidden="true">
        <span style="width:${pct(t.instructionTokens)}%;background:var(--scope-user)" title="Instructions"></span>
        <span style="width:${pct(t.listingTokens)}%;background:var(--scope-project)" title="Skill, command and agent descriptions"></span>
        <span style="width:${pct(other)}%;background:var(--faint)"></span>
      </div>
      <div class="row-gap faint" style="font-size:12px;margin-top:6px">
        <span>■ <span style="color:var(--scope-user)">instructions ≈ ${fmtTokens(t.instructionTokens)}</span></span>
        <span>■ <span style="color:var(--scope-project)">descriptions ≈ ${fmtTokens(t.listingTokens)}</span></span>
      </div>
    </div>
    <div class="stat">
      <div class="value">${activePerms}</div>
      <div class="label">permission rules in effect</div>
    </div>
    <div class="stat">
      <div class="value">${access.hooks.filter((h) => h.status === 'active').length}</div>
      <div class="label">hooks that run automatically</div>
    </div>
    <div class="stat">
      <div class="value">${t.mcpServersRunning}</div>
      <div class="label">MCP servers</div>
    </div>
  </div>`;
}

export function RepoPage({ id }) {
  const isGlobal = id === null;
  const { data, error, reload } = useAsync(() => api.get(isGlobal ? '/api/global' : `/api/repos/${id}`), [id]);
  useConfigChanged(reload);
  const [filter, setFilter] = useState('all');
  const [viewing, setViewing] = useState(null);
  const [dialog, setDialog] = useState(null);

  if (error) return html`<div class="page"><${ErrorBox} error=${error} /></div>`;
  if (!data) return html`<div class="page"><div class="loading">Loading…</div></div>`;

  const present = new Set(Object.values(data.buckets).flatMap((gs) => gs.flatMap((g) => g.items.map((i) => i.scope))));
  const ctx = { filter, onView: setViewing, repo: data.repo, data, openDialog: setDialog, isGlobal };

  return html`<div class="page">
    <div class="page-narrow">
      <div class="repo-head">
        <div>
          <div class="row-gap"><a href="#/" class="muted" style="font-size:13px">← Overview</a></div>
          <h1 style="margin-top:6px">${isGlobal ? 'Global layer' : data.repo.name}</h1>
          <div class="path mono">${isGlobal ? '~/.claude, applies to every repo. Repo settings can override it.' : data.repo.display}</div>
        </div>
        <div class="row-gap">${groupActions({ key: 'header' }, ctx)}</div>
      </div>
      ${isGlobal && data.homeLocalSettings && html`<div class="callout" style="margin-bottom:16px">
        There is also <button class="link mono" onClick=${() => setViewing(data.homeLocalSettings.path)}>${data.homeLocalSettings.display}</button>.
        Claude Code treats it as the personal settings of your home folder, so it only applies when you start Claude in ~ itself, not in your repos.
      </div>`}
      <${RepoWarnings} repoId=${isGlobal ? null : data.repo.id} onView=${setViewing} />
      <${Summary} data=${data} isGlobal=${isGlobal} />
      <div class="filters" role="group" aria-label="Filter by scope">
        ${SCOPE_FILTERS.filter((s) => s === 'all' || present.has(s)).map(
          (s) => html`<button class="small ${filter === s ? 'on' : ''}" onClick=${() => setFilter(s)} title=${SCOPE_INFO[s]?.tip ?? 'Show everything'}>${s === 'all' ? 'All scopes' : SCOPE_INFO[s].label}</button>`,
        )}
      </div>
      ${BUCKETS.map(
        (b) => html`<section class="bucket">
          <div class="bucket-head"><h2>${b.title}</h2><p>${b.explain}</p></div>
          ${data.buckets[b.key].map((g) => html`<${Group} key=${g.key} group=${g} ctx=${ctx} bucket=${b.key} />`)}
        </section>`,
      )}
    </div>
    ${viewing && html`<${FileDrawer} path=${viewing} onClose=${() => setViewing(null)} ctx=${ctx} />`}
    ${dialog}
  </div>`;
}
