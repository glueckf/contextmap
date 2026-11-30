// The frame around a type section: the filter bar (repo picker and scope
// filter), the file panel and dialogs. Type tabs and the repo page both
// use it, so a section looks the same in both places.

import { html, useState, useEffect } from '/vendor/preact-htm.js';
import { SCOPE_INFO } from './ui.js';
import { useRepoList, useSections } from './data.js';
import { tabHref, repoHref, rememberFilter } from './route.js';
import { FileDrawer } from './file-drawer.js';
import { InstructionsSection } from './sections/instructions.js';
import { SkillsSection, AgentsSection } from './sections/skills.js';
import { PermissionsSection } from './sections/permissions.js';
import { SettingsSection } from './sections/settings.js';
import { HooksMcpSection } from './sections/hooks-mcp.js';

/** Section component per type tab. */
export const SECTIONS = {
  instructions: InstructionsSection,
  skills: SkillsSection,
  agents: AgentsSection,
  permissions: PermissionsSection,
  settings: SettingsSection,
  hooks: HooksMcpSection,
};

/** Which parts of the sections data each tab shows, for its scope chips. */
const TAB_DATA = {
  instructions: ['instructions'],
  skills: ['skills', 'commands'],
  agents: ['agents'],
  permissions: ['permissions', 'settings'],
  settings: ['settings', 'env', 'plugins'],
  hooks: ['hooks', 'mcp'],
};

/** Scopes that items in these parts of the data come from. Null keys means all parts. */
export function scopesIn(data, keys = null) {
  const parts = Object.entries(data?.sections ?? {}).filter(([k]) => !keys || keys.includes(k));
  return new Set(parts.flatMap(([, items]) => items.flatMap((i) => [i.scope, ...(i.values ?? []).map((v) => v.scope)])));
}

/** The scope filter choices. Only the first three are always shown. */
const MAIN_SCOPES = ['user', 'project', 'local'];
const EXTRA_SCOPES = ['managed', 'parent', 'plugin'];

/**
 * Repo picker and scope filter.
 * filter: { repo: 'all' | 'global' | id, scope: 'all' | scope }.
 * onChange(nextFilter). `extraScopes` lists other scopes that have items,
 * so their chips appear too.
 */
export function FilterBar({ filter, onChange, extraScopes = [] }) {
  const repos = useRepoList();
  const globalOnly = filter.repo === 'global';
  const chip = (s) => {
    const off = globalOnly && (s === 'project' || s === 'local');
    const label = s === 'all' ? 'All scopes' : SCOPE_INFO[s]?.label ?? s;
    const tip = off ? 'The global layer has no repo files. Pick a repo to see these.' : s === 'all' ? 'Show every scope' : SCOPE_INFO[s]?.tip ?? '';
    return html`<button class="small ${filter.scope === s ? 'on' : ''} ${s !== 'all' ? `chip-${s}` : ''}" disabled=${off} data-tip=${tip} aria-pressed=${filter.scope === s} onClick=${() => onChange({ ...filter, scope: s })}>${label}</button>`;
  };
  return html`<div class="filter-bar">
    <label class="repo-picker">
      <span class="faint">Repo</span>
      <select value=${filter.repo} onChange=${(e) => onChange({ ...filter, repo: e.target.value })} aria-label="Repo">
        <option value="all">All repos</option>
        <option value="global">Global only (~/.claude)</option>
        ${repos.length > 0 && html`<optgroup label="Repos">${repos.map((r) => html`<option value=${r.id}>${r.name}</option>`)}</optgroup>`}
      </select>
    </label>
    <div class="scope-chips" role="group" aria-label="Filter by scope">
      ${chip('all')}
      ${MAIN_SCOPES.map(chip)}
      ${EXTRA_SCOPES.filter((s) => extraScopes.includes(s)).map(chip)}
    </div>
  </div>`;
}

/**
 * Shared state for a page with sections: which file the panel shows, and
 * which dialog is open. Returns [ctx, overlays].
 * ctx.onView(path, { editing, actions, title }) opens the file panel.
 */
export function usePageContext({ target, scope, repo }) {
  const [viewing, setViewing] = useState(null);
  const [dialog, setDialog] = useState(null);
  const ctx = {
    target,
    scope,
    repo,
    all: target === 'all',
    openDialog: setDialog,
    onView: (path, opts = {}) => setViewing({ path, ...opts }),
    closeView: () => setViewing(null),
  };
  const overlays = html`${viewing && html`<${FileDrawer} key=${viewing.path} path=${viewing.path} editing=${viewing.editing} actions=${viewing.actions} title=${viewing.title} onClose=${() => setViewing(null)} />`}
    ${dialog}`;
  return [ctx, overlays];
}

/** One type tab, like Skills, with its filter bar. */
export function TypePage({ page, filter }) {
  const repos = useRepoList();
  useEffect(() => rememberFilter(filter), [filter.repo, filter.scope]);
  const repo = filter.repo !== 'all' && filter.repo !== 'global' ? repos.find((r) => r.id === filter.repo) ?? { id: filter.repo, name: '…' } : null;
  const [ctx, overlays] = usePageContext({ target: filter.repo, scope: filter.scope, repo });
  const Section = SECTIONS[page];
  // Chips for managed, parent folder and plugin only appear if this view has such items.
  const { data } = useSections(filter.repo);
  const present = scopesIn(data, TAB_DATA[page]);
  const extraScopes = EXTRA_SCOPES.filter((s) => present.has(s) || filter.scope === s);
  const go = (next) => {
    location.hash = tabHref(page, next);
  };
  return html`<div class="page">
    <div class="page-narrow">
      <${FilterBar} filter=${filter} onChange=${go} extraScopes=${extraScopes} />
      ${repo && html`<div class="filter-note">Showing what applies in <b>${repo.name}</b>, including the global layer. <a href=${repoHref(repo.id, filter.scope)}>Open the repo page</a></div>`}
      ${filter.repo === 'all' && html`<div class="filter-note">Showing the global layer once, then what each repo adds on top.</div>`}
      <${Section} key=${`${filter.repo}`} target=${filter.repo} scope=${filter.scope} ctx=${ctx} />
    </div>
    ${overlays}
  </div>`;
}
