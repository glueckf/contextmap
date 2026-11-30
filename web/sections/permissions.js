// Permissions section: the allow, ask and deny rules from every scope, plus
// the permission settings (permissions.defaultMode and friends). Works on
// its own tab and embedded on the repo page.

import { html } from '/vendor/preact-htm.js';
import { ErrorBox, SCOPE_INFO } from '../ui.js';
import { useSections, matchesScope } from '../data.js';
import { rowActions } from '../actions.js';
import { PermissionDialog, SettingDialog } from '../editor.js';
import { SectionHead, Source, RepoTag, ValuesList, BeatenBy, RepoGroups, Paged, Scope, Value } from './common.js';

/** The lists in the order Claude Code checks them. */
const LISTS = [
  { key: 'deny', explain: 'Never allowed. A deny rule wins over allow rules from any scope.' },
  { key: 'ask', explain: 'Claude always asks first, even when an allow rule matches.' },
  { key: 'allow', explain: 'Claude may do this without asking.' },
];

const PAGE = 10;

/** Rule order inside a list in one repo, after the repo's own rules. */
const SCOPE_ORDER = ['local', 'project', 'managed', 'parent', 'user', 'plugin'];

const isPermissionSetting = (s) => typeof s.key === 'string' && s.key.startsWith('permissions.');
const isRepoScope = (s) => s === 'project' || s === 'local';

// Mirrors denyCovers in src/resolve.js, so the all-repos view can show
// which repos block a global rule. Simple cases only, like the server.
function parseRule(rule) {
  const m = String(rule).match(/^([^(]+?)(?:\((.*)\))?$/);
  if (!m) return { tool: String(rule), spec: null };
  return { tool: m[1].trim(), spec: m[2] ?? null };
}
function denyCovers(d, r) {
  if (d === r) return true;
  const D = parseRule(d);
  const R = parseRule(r);
  if (D.tool.startsWith('mcp__')) {
    const server = D.tool.replace(/__\*$/, '');
    if (R.tool === server || R.tool.startsWith(`${server}__`)) return D.tool.split('__').length <= 2 || D.tool.endsWith('__*');
  }
  if (D.tool !== R.tool) return false;
  return D.spec === null || D.spec === '*';
}

/** Drops entries that point at the same place twice. */
function uniqueBy(list, key) {
  const seen = new Set();
  return list.filter((x) => {
    const k = key(x);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/**
 * In the all-repos view a global rule is resolved without any repo, so it
 * can't know that a repo beats or repeats it. Work that out here from the
 * rules each repo adds, the same two ways the server does: a repo deny that
 * covers it, or (for an allow) a repo ask with the same rule.
 * Returns a Map from item id to { beatenIn, repeatedIn }. `beatenIn` has one
 * entry per repo: { repo, how: 'blocked' | 'asks', by: [rules] }.
 */
function crossRepoNotes(rules) {
  const notes = new Map();
  const repoRules = rules.filter((r) => r.repo && isRepoScope(r.scope));
  for (const g of rules) {
    if (g.repo) continue;
    const byRepo = new Map();
    for (const r of repoRules) {
      const blocks = g.list !== 'deny' && r.list === 'deny' && denyCovers(r.rule, g.rule);
      const asks = g.list === 'allow' && r.list === 'ask' && r.rule === g.rule;
      if (!blocks && !asks) continue;
      const how = blocks ? 'blocked' : 'asks';
      const cur = byRepo.get(r.repo.id);
      // A deny says more than an ask, so it replaces one.
      if (!cur || (cur.how === 'asks' && how === 'blocked')) byRepo.set(r.repo.id, { repo: r.repo, how, by: [r] });
      else if (cur.how === how) cur.by.push(r);
    }
    const beatenIn = [...byRepo.values()];
    const repeatedIn = uniqueBy(
      repoRules.filter((r) => r.list === g.list && r.rule === g.rule),
      (r) => `${r.repo.id}|${r.path}`,
    );
    if (beatenIn.length || repeatedIn.length) notes.set(g.id, { beatenIn, repeatedIn });
  }
  return notes;
}

/** "blocked in infra": a global rule that one repo beats. Hover for the rule, click for the file. */
function CrossChip({ note, ctx }) {
  const tip = note.by.map((r) => `${r.list === 'deny' ? 'Deny' : 'Ask'} rule ${r.rule}, ${SCOPE_INFO[r.scope]?.label ?? r.scope}, in ${r.display}`).join('. ');
  const label = note.how === 'blocked' ? 'blocked in' : 'still asks in';
  return html`<button class="perm-chip ${note.how}" data-tip=${`${tip}.`} onClick=${() => ctx.onView(note.by[0].path)}>${label} ${note.repo.name}</button>`;
}

function openDialog(ctx, Dialog, props = {}) {
  ctx.openDialog(html`<${Dialog} ctx=${ctx} onClose=${() => ctx.openDialog(null)} ...${props} />`);
}

/** "blocked" or "still asks" for a rule another rule beats, with the reason as a tooltip. */
function RuleStatus({ item }) {
  if (item.status !== 'overridden') return null;
  const label = item.beatenBy?.list === 'ask' ? 'still asks' : 'blocked';
  return html`<span class="status status-overridden" data-tip=${item.statusNote ?? ''} tabindex="0">${label}</span>`;
}

function RuleRow({ item, ctx, notes }) {
  const beaten = item.status === 'overridden';
  const cross = notes?.get(item.id);
  const dupes = uniqueBy(item.duplicates ?? [], (d) => `${d.scope}|${d.path}`);
  const why =
    item.beatenBy?.list === 'ask'
      ? 'Ask is checked before allow, so Claude still asks.'
      : item.list === 'ask'
        ? 'Deny is checked first, so Claude never gets to ask.'
        : 'Deny rules win over allow rules from any scope.';
  return html`<div class="row perm-row ${beaten ? 'inactive' : ''}">
    <div class="row-main">
      <div class="row-line">
        <span class="tag ${item.list}">${item.list}</span>
        <code class="perm-rule ${beaten ? 'beaten' : ''}">${item.rule}</code>
        <${Scope} scope=${item.scope} />
        <${RuleStatus} item=${item} />
        ${cross?.beatenIn.map((n) => html`<${CrossChip} key=${n.repo.id} note=${n} ctx=${ctx} />`)}
        <span class="perm-src"><${Source} path=${item.path} display=${item.display} ctx=${ctx} /></span>
      </div>
      ${beaten && item.beatenBy
        ? html`<div class="perm-why"><${BeatenBy} item=${item} ctx=${ctx} /><span class="faint">${why}</span></div>`
        : item.statusNote && html`<div class="perm-note">${item.statusNote}</div>`}
      ${dupes.length > 0 &&
      html`<div class="perm-dupes">
        ${dupes.map(
          (d) => html`<span class="perm-dupe">also in <${Scope} scope=${d.scope} /> <button class="link mono" onClick=${() => ctx.onView(d.path)}>${d.path === item.path ? 'the same file' : d.display}</button></span>`,
        )}
      </div>`}
      ${cross?.repeatedIn.length > 0 &&
      html`<div class="perm-dupes">
        ${cross.repeatedIn.map((d) => html`<span class="perm-dupe">also in <${RepoTag} repo=${d.repo} /> <${Scope} scope=${d.scope} /> <button class="link mono" onClick=${() => ctx.onView(d.path)}>${d.display}</button></span>`)}
      </div>`}
    </div>
    <div class="row-side">${rowActions(item, ctx)}</div>
  </div>`;
}

/** One list (deny, ask or allow) as a small panel with its rows. */
function RuleList({ list, rules, ctx, notes, showEmpty }) {
  if (!rules.length && !showEmpty) return null;
  const blocked = rules.filter((r) => r.status === 'overridden').length;
  const beatenInRepos = notes ? rules.filter((r) => notes.get(r.id)?.beatenIn.length).length : 0;
  return html`<div class="group perm-list" data-list=${list.key}>
    <div class="perm-list-head">
      <span class="tag ${list.key}">${list.key}</span>
      <span class="n">${rules.length}</span>
      ${blocked > 0 && html`<span class="faint perm-blocked-n">${blocked} beaten by another rule</span>`}
      ${beatenInRepos > 0 && html`<span class="faint perm-blocked-n">${beatenInRepos} beaten in some repos</span>`}
      <span class="perm-explain">${list.explain}</span>
    </div>
    <div class="rows">
      ${rules.length === 0
        ? html`<div class="empty-group">No ${list.key} rules${ctx.scope !== 'all' ? ' from this scope' : ''}.</div>`
        : html`<${Paged} items=${rules} page=${PAGE} render=${(item) => html`<${RuleRow} key=${item.id} item=${item} ctx=${ctx} notes=${notes} />`} />`}
    </div>
  </div>`;
}

function SettingRow({ item, ctx }) {
  const short = item.key.slice('permissions.'.length);
  return html`<div class="row perm-row">
    <div class="row-main">
      <div class="row-line">
        <span class="perm-key mono" data-tip=${item.help ?? ''}><span class="faint">permissions.</span>${short}</span>
        <${Value} value=${item.effective} secret=${item.secret} />
        ${(!item.values || item.values.length < 2) && html`<${Scope} scope=${item.scope} />`}
        ${item.statusNote && html`<span class="status status-needs-approval" data-tip=${item.statusNote} tabindex="0">ignored</span>`}
      </div>
      ${item.help && html`<div class="row-desc">${item.help}</div>`}
      ${item.statusNote && html`<div class="row-note">${item.statusNote}</div>`}
      <${ValuesList} item=${item} ctx=${ctx} />
      ${(!item.values || item.values.length < 2) && html`<${Source} path=${item.path} display=${item.display} ctx=${ctx} />`}
    </div>
    <div class="row-side">${rowActions(item, ctx)}</div>
  </div>`;
}

/** The small block of permission settings above the rules. */
function SettingsBlock({ settings, ctx, showEmpty, canSetMode }) {
  if (!settings.length && !showEmpty) return null;
  return html`<div class="group perm-settings">
    <div class="perm-list-head">
      <span class="perm-settings-title">Permission settings</span>
      <span class="perm-explain">How a session starts and which folders Claude may reach.</span>
      ${canSetMode &&
      html`<span class="perm-head-actions"><button class="small ghost" onClick=${() => openDialog(ctx, SettingDialog, { initialKey: 'permissions.defaultMode', initialValue: 'acceptEdits' })}>Set mode</button></span>`}
    </div>
    <div class="rows">
      ${settings.length === 0
        ? html`<div class="empty-group">Nothing set${ctx.scope !== 'all' ? ' from this scope' : ''}. Without permissions.defaultMode a session starts in the default mode, where Claude asks the first time it uses each tool.</div>`
        : settings.map((s) => html`<${SettingRow} key=${s.id} item=${s} ctx=${ctx} />`)}
    </div>
  </div>`;
}

/** Settings and the three lists for one group (one repo, or everything in a single view). */
function Block({ items, ctx, notes, showEmpty, canSetMode }) {
  const settings = items.filter((i) => i.kind !== 'permission');
  const rules = items.filter((i) => i.kind === 'permission');
  return html`<div class="perm-block">
    <${SettingsBlock} settings=${settings} ctx=${ctx} showEmpty=${showEmpty} canSetMode=${canSetMode} />
    ${LISTS.map((l) => html`<${RuleList} key=${l.key} list=${l} rules=${rules.filter((r) => r.list === l.key)} ctx=${ctx} notes=${notes} showEmpty=${showEmpty} />`)}
  </div>`;
}

function countLine(rules) {
  const n = (k) => rules.filter((r) => r.list === k).length;
  return LISTS.filter((l) => n(l.key) > 0).map((l) => `${n(l.key)} ${l.key}`).join(', ');
}

export function PermissionsSection({ target, scope, ctx, embedded }) {
  const { data, error } = useSections(target);
  const all = target === 'all';
  const addRule = html`<button class="small" onClick=${() => openDialog(ctx, PermissionDialog)}>+ Add rule</button>`;
  const head = (rules) => html`<${SectionHead}
    id=${embedded ? undefined : 'permissions'}
    title="Permissions"
    count=${rules?.length}
    explain=${html`What Claude may do without asking, must ask about, or may never do. Claude Code checks deny first, then ask, then allow. Rules from every scope add up.${rules?.length ? html` <span class="faint">(${countLine(rules)})</span>` : ''}`}
    actions=${addRule}
  />`;

  if (error) return html`${head()}<${ErrorBox} error=${error} />`;
  if (!data) return html`${head()}<div class="loading">Loading…</div>`;

  const allRules = data.sections.permissions ?? [];
  const allSettings = (data.sections.settings ?? []).filter(isPermissionSetting);
  const rules = allRules.filter((i) => matchesScope(i, scope));
  // In one repo the repo's own rules come first, so a long global list can't
  // hide them behind "Show all". Then rules another rule beats, so they are
  // easy to spot. Claude Code doesn't care about the order within a list.
  const oneRepo = target !== 'all' && target !== 'global';
  const own = (r) => (oneRepo && isRepoScope(r.scope) ? 0 : 1);
  const beatenFirst = (r) => (r.status === 'overridden' ? 0 : 1);
  const scopeRank = (r) => (oneRepo ? SCOPE_ORDER.indexOf(r.scope) : 0);
  rules.sort((a, b) => own(a) - own(b) || beatenFirst(a) - beatenFirst(b) || scopeRank(a) - scopeRank(b));
  const settings = allSettings.filter((i) => matchesScope(i, scope));
  const items = [...settings, ...rules];
  const notes = all ? crossRepoNotes(allRules) : null;

  let body;
  if (!allRules.length && !allSettings.length) {
    body = html`<div class="perm-empty">
      <p><b>No permission rules yet.</b> Claude asks before it runs a command or edits a file for the first time.</p>
      <p class="muted">Add an allow rule for things you are happy to let it do, like <code>Bash(npm run test *)</code>. Add a deny rule for things it must never touch, like <code>Read(./.env)</code>.</p>
      <div>${addRule}</div>
    </div>`;
  } else if (!items.length) {
    const label = SCOPE_INFO[scope]?.label ?? scope;
    body = html`<div class="perm-empty">
      <p>No permission rules or settings at this scope.</p>
      <p class="muted">The filter only shows <b>${label}</b>. Pick All scopes above to see the rest, or add a rule with + Add rule.</p>
    </div>`;
  } else if (all) {
    // Each group only shows the lists it has, so say it when there are no rules at all.
    body = html`<${RepoGroups} items=${items} all=${true} render=${(group) => html`<${Block} items=${group} ctx=${ctx} notes=${notes} showEmpty=${false} />`} />
      ${rules.length === 0 &&
      html`<div class="perm-empty">
        <p>No allow, ask or deny rules ${scope === 'all' ? 'anywhere yet' : 'at this scope'}. Claude asks before it runs a command or edits a file for the first time.</p>
        <div>${addRule}</div>
      </div>`}`;
  } else {
    body = html`<${Block} items=${items} ctx=${ctx} notes=${notes} showEmpty=${true} canSetMode=${!allSettings.some((s) => s.key === 'permissions.defaultMode')} />`;
  }

  return html`<div class="perm-section">${head(rules)}${body}</div>`;
}
