// Skills and Agents sections. One line per skill, command or subagent,
// grouped into Yours / From plugins / Synced. A click opens the file in
// the side panel, rendered, with Edit, Move and Delete in its header.

import { html } from '/vendor/preact-htm.js';
import { SectionHead, RepoGroups, Paged } from './common.js';
import { Scope, Status, ErrorBox, fmtTokens, SCOPE_INFO } from '../ui.js';
import { useSections, matchesScope } from '../data.js';
import { CreateDialog, MoveDialog, QuickDialog } from '../editor.js';

const EDITABLE_SCOPES = new Set(['user', 'project']);
const SCOPE_RANK = ['managed', 'user', 'project', 'local', 'parent', 'plugin'];
// A group longer than this gets a "Show all" button.
const PAGE = 25;

const ORIGINS = [
  { key: 'yours', title: 'Yours' },
  { key: 'plugin', title: 'From plugins', explain: 'Comes with an installed plugin. Plugin updates replace it, so changes here would not last.' },
  { key: 'synced', title: 'Synced', explain: 'From your claude.ai account. Read-only here, change it on claude.ai.' },
];

const TEXT = {
  skills: {
    title: 'Skills',
    explain: 'Claude sees the name and description of every skill in each session. The full skill only loads when it is used.',
    yours: 'Skills and commands you or your team wrote, in ~/.claude or in a repo.',
    empty: 'No skills or commands here.',
    newLabel: '+ New skill',
    newKind: 'skill',
  },
  agents: {
    title: 'Agents',
    explain: 'Claude sees the name and description of every subagent and delegates to one when a task fits. Its prompt runs in a separate context.',
    yours: 'Subagents you or your team wrote, in ~/.claude or in a repo.',
    empty: 'No subagents here.',
    newLabel: '+ New subagent',
    newKind: 'agent',
  },
};

export function SkillsSection(props) {
  return html`<${ItemsSection} ...${props} type="skills" />`;
}

export function AgentsSection(props) {
  return html`<${ItemsSection} ...${props} type="agents" />`;
}

/** Listing tokens of the items Claude actually sees. */
const listed = (items) => items.reduce((n, i) => n + (i.status === 'active' && typeof i.tokens === 'number' ? i.tokens : 0), 0);

function ItemsSection({ target, scope, ctx, type }) {
  const t = TEXT[type];
  const { data, error } = useSections(target);
  const newButton = html`<button class="small" onClick=${() => openDialog(ctx, CreateDialog, { kind: t.newKind })}>${t.newLabel}</button>`;
  const head = (count, total) => html`<${SectionHead} title=${t.title} explain=${t.explain} count=${count} actions=${newButton} />
    ${total && html`<div class="sk-total faint">${total}</div>`}`;

  if (error) return html`${head()}<${ErrorBox} error=${error} />`;
  if (!data) return html`${head()}<div class="sk-box"><div class="empty-group">Loading…</div></div>`;

  const s = data.sections;
  const all = type === 'skills' ? [...s.skills, ...s.commands] : s.agents;
  const items = all.filter((i) => matchesScope(i, scope)).sort(byName);
  const isAll = target === 'all';
  const total = isAll ? null : totalLine(all, items, scope);

  if (!items.length) {
    const why = scope === 'local' ? `Claude Code has no personal, per-repo place for ${type === 'skills' ? 'skills' : 'subagents'}. They live in ~/.claude or in a repo's .claude folder.` : t.empty;
    return html`${head(0, total)}<div class="empty-group empty-box">${why}</div>`;
  }

  return html`${head(items.length, total)}
    ${ORIGINS.map((o) => {
      const group = items.filter((i) => (i.origin ?? 'yours') === o.key);
      if (!group.length) return null;
      return html`<div class="sk-group" key=${o.key}>
        <div class="sk-group-head">
          <span class="sk-group-title">${o.title}</span>
          <span class="n">${group.length}</span>
          <span class="sk-group-explain">${o.explain ?? t.yours}</span>
        </div>
        <${RepoGroups}
          items=${group}
          all=${isAll}
          render=${(g) => html`<div class="sk-box" role="list">
            <${Paged} items=${g} page=${PAGE} render=${(item) => html`<${Line} key=${item.id} item=${item} items=${all} ctx=${ctx} />`} />
          </div>`}
        />
      </div>`;
    })}`;
}

/**
 * The token line under the heading. It always counts everything Claude
 * loads here, because a scope filter doesn't change what Claude sees.
 * In the all-repos view there is no total, it would add up repos that
 * never load together.
 */
function totalLine(all, shown, scope) {
  const every = listed(all);
  const part = listed(shown);
  let text = `≈ ${fmtTokens(every)} tokens in every session, for the names and descriptions.`;
  if (scope !== 'all' && part !== every) text += ` The ones shown here are ≈ ${fmtTokens(part)} of that.`;
  return text;
}

/** Sort by name, then by scope, so a name and the one it shadows sit together. */
function byName(a, b) {
  return a.name.localeCompare(b.name) || SCOPE_RANK.indexOf(a.scope) - SCOPE_RANK.indexOf(b.scope) || (a.repo?.name ?? '').localeCompare(b.repo?.name ?? '');
}

/** Frontmatter values can be lists or maps. Show those as JSON, never as a raw object. */
const str = (v) => (v == null ? '' : typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : JSON.stringify(v));
const slashName = (item) => (item.kind === 'agent' ? item.name : `/${item.name}`);
const kindWord = (kind) => (kind === 'agent' ? 'subagent' : kind);
const sameRepo = (a, b) => (a.repo?.id ?? null) === (b.repo?.id ?? null);

/** What kind of thing a file is, from its path, for winners not in the list. */
function kindOfPath(p) {
  if (/[\\/]SKILL\.md$/.test(p)) return 'skill';
  if (/[\\/]commands[\\/]/.test(p)) return 'command';
  if (/[\\/]agents[\\/]/.test(p)) return 'agent';
  return null;
}

/** A display path short enough for the line. The end is the part that tells files apart. */
function shortPath(display) {
  const p = str(display).replace(/[\\/]SKILL\.md$/, '');
  return p.length > 44 ? `…${p.slice(-43)}` : p;
}

/**
 * The items this one wins a name clash against, including commands a skill
 * beats. A global item (repo null) in the all-repos view counts the repo
 * items it beats too, so both sides of an override agree.
 */
function winsOver(item, items) {
  const out = new Map();
  for (const s of item.shadows ?? []) out.set(s.path, s);
  for (const o of items) {
    if (o === item || o.beatenBy?.path !== item.path) continue;
    if (item.repo && !sameRepo(o, item)) continue;
    out.set(o.path, o);
  }
  return [...out.values()];
}

function openDialog(ctx, Dialog, props = {}) {
  ctx.openDialog(html`<${Dialog} ctx=${ctx} onClose=${() => ctx.openDialog(null)} ...${props} />`);
}

function canChange(item) {
  return EDITABLE_SCOPES.has(item.scope) && !item.readOnly && !item.plugin && item.origin === 'yours' && item.status !== 'on-demand';
}

/** The file panel header: the item's state and model, then Move and Delete where you can change it. */
function panelActions(item, ctx) {
  const invalid = item.kind === 'agent' && item.status === 'disabled';
  const model = str(item.model);
  const state = html`${invalid
      ? html`<span class="sk-flag" data-tip=${str(item.statusNote) || 'Claude Code skips this subagent.'}>invalid</span>`
      : html`<${Status} status=${item.status} note=${str(item.statusNote)} />`}
    ${model && html`<span class="tag" data-tip="Runs on this model.">${model}</span>`}`;
  if (!canChange(item)) return state;

  // In the all-repos view the item's own repo is the one that matters.
  const c = item.repo ? { ...ctx, repo: item.repo } : ctx;
  const run = (Dialog, props) => () => {
    ctx.closeView();
    openDialog(c, Dialog, props);
  };
  const del = {
    title: `Delete ${kindWord(item.kind)} ${item.name}`,
    op: { type: 'delete', path: item.path },
    children: html`<p style="margin:0">This deletes ${item.kind === 'skill' ? 'the skill folder with all its files' : 'the file'}. A backup is kept and you can undo it.</p>`,
  };
  return html`${state}
    ${item.kind !== 'command' && html`<button class="small" onClick=${run(MoveDialog, { item })}>Move</button>`}
    <button class="small danger" onClick=${run(QuickDialog, del)}>Delete</button>`;
}

/** "loses to skill ~/.claude/skills/review-pr [Everywhere]". Opens the winner. */
function LosesTo({ item, items, ctx }) {
  const b = item.beatenBy;
  const winner = items.find((o) => o.path === b.path);
  const kind = winner?.kind ?? kindOfPath(str(b.path));
  const origin = winner?.origin === 'synced' ? 'synced ' : winner?.origin === 'plugin' ? 'plugin ' : '';
  const title = winner ? slashName(winner) : shortPath(b.display ?? b.path);
  const open = (e) => {
    e.stopPropagation();
    ctx.onView(b.path, { title, actions: winner ? panelActions(winner, ctx) : null });
  };
  return html`<button class="link sk-vs" data-tip=${`${str(item.statusNote)} Click to open it.`.trim()} onClick=${open}>
    loses to ${origin}${kind ? kindWord(kind) : ''}
    <span class="sk-vs-path mono">${shortPath(b.display ?? b.path)}</span>
    <span class="scope scope-${b.scope}">${SCOPE_INFO[b.scope]?.label ?? b.scope}</span>
  </button>`;
}

function Line({ item, items, ctx }) {
  const open = () => ctx.onView(item.path, { title: slashName(item), actions: panelActions(item, ctx) });
  const onKey = (e) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      open();
    }
  };
  const wins = winsOver(item, items);
  const invalid = item.kind === 'agent' && item.status === 'disabled';
  const hidden = item.status === 'active' && item.kind !== 'agent' && item.modelInvocable === false;
  const inactive = item.status !== 'active';
  const what = kindWord(item.kind);
  const model = str(item.model);
  const note = str(item.statusNote);

  const listTip =
    item.status === 'on-demand'
      ? `Not in the list until Claude works in ${item.subfolder}/.`
      : hidden
        ? 'Not listed for Claude, so it costs nothing until you run it.'
        : invalid
          ? `Not in context. ${note || 'Claude Code skips this subagent.'}`
          : inactive
            ? `Not in context, because it is ${item.status === 'shadowed' ? 'shadowed' : 'switched off'}.`
            : `Always in context: the name and description, so Claude knows the ${what} exists.`;
  const bodyTip = `When used: the full ${item.kind === 'agent' ? 'prompt runs in its own context' : what + ' loads'}, ≈ ${fmtTokens(item.bodyTokens)} tokens.`;
  const winsTip = `Wins over the same name in ${wins.map((w) => (w.repo && !item.repo ? `${w.display} (${w.repo.name})` : w.display)).join(', ')}.`;

  // The whole line opens the file. The focusable button sits over the line,
  // so the links and chips inside stay real links and chips.
  const label = `${slashName(item)}, ${SCOPE_INFO[item.scope]?.label ?? item.scope}${inactive ? `, ${invalid ? 'invalid' : item.status}` : ''}, ${typeof item.tokens === 'number' ? `${item.tokens} tokens` : 'not listed'}, ${item.bodyTokens ?? 0} when used`;
  return html`<div class="sk-line ${inactive ? 'inactive' : ''}" role="listitem" onClick=${open}>
    <div class="sk-hit" role="button" tabindex="0" aria-label=${label} onKeyDown=${onKey}></div>
    <div class="sk-main">
      <span class="sk-name mono">${slashName(item)}</span>
      ${item.kind === 'command' && html`<span class="tag" data-tip="A legacy command from a commands folder. Claude Code treats it like a skill.">command</span>`}
      ${model && html`<span class="tag sk-model" data-tip="Runs on this model.">${model}</span>`}
      ${invalid && !item.description ? html`<span class="sk-desc sk-warn">${note}</span>` : html`<span class="sk-desc">${item.description}</span>`}
      ${invalid
        ? html`<span class="sk-flag" data-tip=${note || 'Claude Code skips this subagent.'}>invalid</span>`
        : html`<${Status} status=${item.status} note=${note} />`}
      ${item.frontmatterError && html`<span class="sk-flag" data-tip=${`The frontmatter could not be read: ${str(item.frontmatterError)}`}>frontmatter</span>`}
      ${item.status === 'on-demand' && item.subfolder && html`<span class="tag" data-tip=${note}>in ${item.subfolder}/</span>`}
      ${hidden && html`<span class="tag" data-tip=${note}>only when you run it</span>`}
      ${item.beatenBy && html`<${LosesTo} item=${item} items=${items} ctx=${ctx} />`}
      ${wins.length > 0 && html`<span class="sk-vs sk-wins" data-tip=${winsTip}>wins over ${wins.length}</span>`}
    </div>
    <span class="sk-scope"><${Scope} scope=${item.scope} /></span>
    <span class="sk-tok tokens" data-tip=${listTip}>≈ ${fmtTokens(item.tokens ?? 0)} tok</span>
    <span class="sk-used faint" data-tip=${bodyTip}>${fmtTokens(item.bodyTokens)} when used</span>
  </div>`;
}
