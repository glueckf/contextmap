// Repo page: everything that applies to a Claude started in one repo, as
// the same type sections the tabs use, stacked on one page. With id = null
// it shows the global layer on its own.

import { html, useEffect } from '/vendor/preact-htm.js';
import { ErrorBox, fmtTokens } from './ui.js';
import { useSections } from './data.js';
import { TYPE_TABS, repoHref, rememberFilter } from './route.js';
import { FilterBar, SECTIONS, usePageContext } from './shell.js';
import { groupActions } from './actions.js';
import { RepoWarnings } from './warnings.js';

function Summary({ data, isGlobal }) {
  const t = data.totals;
  const s = data.sections;
  const other = Math.max(0, t.alwaysTokens - t.instructionTokens - t.listingTokens);
  const pct = (n) => (t.alwaysTokens ? (100 * n) / t.alwaysTokens : 0);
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
      <div class="value">${s.permissions.filter((p) => p.status === 'active').length}</div>
      <div class="label">permission rules in effect</div>
    </div>
    <div class="stat">
      <div class="value">${s.hooks.filter((h) => h.status === 'active').length}</div>
      <div class="label">hooks that run automatically</div>
    </div>
    <div class="stat">
      <div class="value">${t.mcpServersRunning}</div>
      <div class="label">MCP servers running${s.mcp.length > t.mcpServersRunning ? `, ${s.mcp.length - t.mcpServersRunning} more need approval or are off` : ''}</div>
    </div>
  </div>`;
}

export function RepoPage({ id, filter }) {
  const isGlobal = id === null;
  const target = isGlobal ? 'global' : id;
  const scope = filter?.scope ?? 'all';
  const { data, error } = useSections(target);
  const [ctx, overlays] = usePageContext({ target, scope, repo: data?.repo ?? null });
  useEffect(() => rememberFilter({ repo: target, scope }), [target, scope]);

  if (error) return html`<div class="page"><${ErrorBox} error=${error} /></div>`;
  if (!data) return html`<div class="page"><div class="loading">Loading…</div></div>`;

  const present = new Set(Object.values(data.sections).flatMap((items) => items.flatMap((i) => [i.scope, ...(i.values ?? []).map((v) => v.scope)])));
  const extraScopes = ['managed', 'parent', 'plugin'].filter((s) => present.has(s));
  const go = (next) => {
    location.hash = next.repo === 'all' ? `#/instructions${next.scope !== 'all' ? `?scope=${next.scope}` : ''}` : repoHref(next.repo, next.scope);
  };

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
        There is also <button class="link mono" onClick=${() => ctx.onView(data.homeLocalSettings.path)}>${data.homeLocalSettings.display}</button>.
        Claude Code treats it as the personal settings of your home folder, so it only applies when you start Claude in ~ itself, not in your repos.
      </div>`}
      <${RepoWarnings} repoId=${isGlobal ? null : data.repo.id} onView=${ctx.onView} />
      <${Summary} data=${data} isGlobal=${isGlobal} />
      <div class="sticky-filters">
        <${FilterBar} filter=${{ repo: target, scope }} onChange=${go} extraScopes=${extraScopes} />
        <nav class="section-nav" aria-label="Sections">
          ${TYPE_TABS.map((t) => html`<a href=${`#section-${t.key}`} onClick=${(e) => { e.preventDefault(); document.getElementById(`section-${t.key}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }}>${t.label}</a>`)}
        </nav>
      </div>
      ${TYPE_TABS.map((t) => {
        const Section = SECTIONS[t.key];
        return html`<section class="type-section" id=${`section-${t.key}`} key=${t.key}>
          <${Section} target=${target} scope=${scope} ctx=${ctx} embedded=${true} />
        </section>`;
      })}
    </div>
    ${overlays}
  </div>`;
}
