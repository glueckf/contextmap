// Settings tab: plain settings keys, environment variables and plugins.
// Permission keys live on the Permissions tab, so they are left out here.
// Repo rows say whether they override the global value or only repeat it,
// because repeated global values are one of the main things to clean up.

import { html, useState, useEffect } from '/vendor/preact-htm.js';
import { api } from '../api.js';
import { ErrorBox } from '../ui.js';
import { useSections, matchesScope } from '../data.js';
import { SettingDialog, QuickDialog, openEditor } from '../editor.js';
import { SectionHead, Source, ValuesList, RepoGroups, Paged, Scope, Value, Status } from './common.js';

const REPO_SCOPES = new Set(['project', 'local']);
const EDITABLE = new Set(['user', 'project', 'local']);

/** The settings key behind a row, as SettingDialog and setSetting expect it. */
function keyOf(item) {
  if (item.kind === 'env') return `env.${item.name}`;
  if (item.kind === 'plugin') return `enabledPlugins.${item.name}`;
  return item.key;
}

/**
 * How a repo's value relates to the global one.
 * Returns null when the row isn't set both globally and in the repo, or
 * when a managed value wins over both.
 * Returns { kind, winner, other } with kind one of:
 * - 'same': a pure repeat. Removing the winning repo value leaves the
 *   effective value unchanged, because every other repo value is the same.
 * - 'restores': the winner equals the global value, but another repo file
 *   (`other`) sets a different one. The winner undoes that, so it is needed.
 * - 'overrides': the repo's value differs from the global one.
 */
export function globalRelation(item) {
  const vals = item.values ?? [];
  if (item.merge === 'concat') return null;
  const user = vals.find((v) => v.scope === 'user');
  const winner = vals.find((v) => v.status === 'wins');
  if (!user || !winner || !REPO_SCOPES.has(winner.scope)) return null;
  if (!user.sameAsWinner) return { kind: 'overrides', winner };
  const other = vals.find((v) => REPO_SCOPES.has(v.scope) && v !== winner && !v.sameAsWinner);
  return other ? { kind: 'restores', winner, other } : { kind: 'same', winner };
}

function RelationTag({ rel }) {
  if (!rel) return null;
  if (rel.kind === 'same') {
    return html`<span class="set-rel same" data-tip="The repo sets the same value as your global settings. It changes nothing, so it can go.">same as global</span>`;
  }
  if (rel.kind === 'restores') {
    return html`<span class="set-rel restores" data-tip=${`Same value as your global settings, but ${rel.other.display} sets a different one. This value wins over it, so removing this one would change the result.`}>back to global</span>`;
  }
  return html`<span class="set-rel overrides" data-tip="The repo sets a different value than your global settings, and the repo's value wins here.">overrides global</span>`;
}

/** Dialogs act on the item's own repo, which matters in the all-repos view. */
const forItem = (ctx, item) => (item.repo ? { ...ctx, repo: item.repo } : ctx);

function openDialog(ctx, Dialog, props) {
  ctx.openDialog(html`<${Dialog} ctx=${ctx} onClose=${() => ctx.openDialog(null)} ...${props} />`);
}

/** "Remove repeat": drops the repo's copy of a value that only repeats the global one. */
function RemoveRepeat({ item, rel, ctx }) {
  if (rel?.kind !== 'same') return null;
  const key = keyOf(item);
  const run = () =>
    openDialog(forItem(ctx, item), QuickDialog, {
      title: `Remove repeated ${key}`,
      op: { type: 'setSetting', key, unset: true, path: rel.winner.path },
      children: html`<p style="margin:0">Removes <code>${key}</code> from ${rel.winner.display}. Your global value is the same, so nothing changes for Claude.</p>`,
    });
  return html`<button class="small ghost" title="Remove the repo's copy. The global value still applies." onClick=${run}>Remove repeat</button>`;
}

function JsonButton({ ctx, path }) {
  return html`<button class="small ghost" title="Edit this settings file as JSON" onClick=${() => openEditor(ctx, path)}>JSON</button>`;
}

/**
 * Change (or Turn on/off for a plugin) and JSON buttons. The dialog starts
 * at the file the winning value comes from. A secret is never copied into
 * the dialog as the starting value.
 */
function Actions({ item, rel, ctx }) {
  let base = null;
  if (EDITABLE.has(item.scope) && item.path && !item.readOnly) {
    const c = forItem(ctx, item);
    const where = { initialKey: keyOf(item), initialScope: item.scope, initialRepoId: item.repo?.id ?? ctx.repo?.id ?? null };
    let change;
    if (item.kind === 'plugin') {
      const on = item.values.find((v) => v.status === 'wins')?.value === true;
      change = html`<button class="small ghost" onClick=${() => openDialog(c, SettingDialog, { ...where, initialValue: !on })}>${on ? 'Turn off' : 'Turn on'}</button>`;
    } else {
      const initialValue = item.secret ? undefined : item.effective;
      change = html`<button class="small ghost" onClick=${() => openDialog(c, SettingDialog, { ...where, initialValue })}>Change</button>`;
    }
    base = html`${change}<${JsonButton} ctx=${c} path=${item.path} />`;
  }
  return html`<span class="row-gap set-actions">
    <${RemoveRepeat} item=${item} rel=${rel} ctx=${ctx} />
    ${base}
  </span>`;
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "Brings 2 skills · 1 MCP server" for a plugin. */
function pluginCounts(c) {
  const parts = [];
  if (c.skills) parts.push(plural(c.skills, 'skill'));
  if (c.agents) parts.push(plural(c.agents, 'agent'));
  if (c.commands) parts.push(plural(c.commands, 'command'));
  if (c.mcp) parts.push(plural(c.mcp, 'MCP server'));
  if (c.hooks) parts.push('hooks');
  return parts.length ? `Brings ${parts.join(' · ')}` : 'No skills, agents, commands, hooks or MCP servers. It may bring other things, such as a language server.';
}

function PluginState({ item }) {
  if (item.status === 'active') return html`<span class="set-on" data-tip="Enabled and installed, so it is loaded.">on</span>`;
  return html`<${Status} status=${item.status} note=${item.statusNote} />`;
}

function SettingRow({ item, ctx }) {
  const rel = globalRelation(item);
  const inactive = item.status && item.status !== 'active';
  let line;
  let detail = null;
  if (item.kind === 'setting') {
    line = html`<span class="row-name mono" data-tip=${item.help || null} tabindex=${item.help ? 0 : null}>${item.key}</span>
      <${Value} value=${item.effective} />`;
  } else if (item.kind === 'env') {
    line = html`<span class="row-name mono">${item.name}</span>
      <${Value} value=${item.effective} secret=${item.secret} />`;
  } else {
    line = html`<span class="row-name">${item.name}</span> <${PluginState} item=${item} />`;
    detail = html`${item.description && html`<div class="row-desc">${item.description}</div>`}
      ${item.counts && html`<div class="set-counts">${pluginCounts(item.counts)}</div>`}`;
  }
  return html`<div class="row ${inactive ? 'inactive' : ''} ${item.merge === 'concat' ? 'set-concat' : ''}" key=${item.id}>
    <div class="row-main">
      <div class="row-line">
        ${line}
        <${Scope} scope=${item.scope} />
        ${item.kind !== 'plugin' && html`<${Status} status=${item.status} note=${item.statusNote} />`}
        <${RelationTag} rel=${rel} />
      </div>
      ${detail}
      ${item.statusNote && html`<div class="row-note">${item.statusNote}</div>`}
      <${ValuesList} item=${item} ctx=${ctx} />
      ${(item.values?.length ?? 0) < 2 && html`<${Source} path=${item.path} display=${item.display} ctx=${ctx} />`}
    </div>
    <div class="row-side"><${Actions} item=${item} rel=${rel} ctx=${ctx} /></div>
  </div>`;
}

function Group({ id, title, explain, items, ctx, empty }) {
  return html`<div class="set-group" id=${id}>
    <${SectionHead} level=${3} title=${title} explain=${explain} count=${items.length} />
    <${RepoGroups}
      items=${items}
      all=${ctx.all}
      empty=${empty}
      render=${(list) => html`<div class="group set-box"><${Paged} items=${list} render=${(item) => html`<${SettingRow} key=${item.id} item=${item} ctx=${ctx} />`} /></div>`}
    />
  </div>`;
}

const FILE_ORDER = ['user', 'project', 'local', 'managed'];

/**
 * Settings files that exist but were left out of `files` because they are
 * not valid JSON. The server only lists files it could parse, so we look up
 * where each missing scope's file would be and read it.
 * Returns [{ scope, path, display, error }].
 */
function useBrokenFiles(target, files) {
  const [broken, setBroken] = useState([]);
  const isRepo = target !== 'global' && target !== 'all';
  const have = files.map((f) => f.scope).join(',');
  useEffect(() => {
    let live = true;
    const scopes = (isRepo ? ['user', 'project', 'local'] : ['user']).filter((s) => !have.split(',').includes(s));
    const probe = async (scope) => {
      const q = new URLSearchParams({ kind: 'settings', scope, ...(isRepo ? { repoId: target } : {}) });
      const where = await api.get(`/api/target?${q}`);
      const file = await api.get(`/api/file?${new URLSearchParams({ path: where.path })}`);
      if (!file.exists) return null;
      try {
        if (JSON.parse(file.content) !== null) return null;
      } catch (e) {
        return { scope, path: file.path, display: file.display, error: e.message };
      }
      return { scope, path: file.path, display: file.display, error: 'The file only contains null.' };
    };
    Promise.all(scopes.map((s) => probe(s).catch(() => null))).then((found) => live && setBroken(found.filter(Boolean)));
    return () => {
      live = false;
    };
  }, [target, have, files]);
  return broken;
}

/** The settings files that apply in this view, each with an Edit button. */
function SettingsFiles({ files, ctx, target }) {
  const broken = useBrokenFiles(target, files);
  const isRepo = target !== 'global' && target !== 'all';
  const rows = [...files, ...broken].sort((a, b) => FILE_ORDER.indexOf(a.scope) - FILE_ORDER.indexOf(b.scope));
  const scopes = new Set(rows.map((f) => f.scope));
  const missing = isRepo && !scopes.has('project') && !scopes.has('local');
  return html`<div class="group set-files">
    <div class="set-files-head">Settings files that apply ${isRepo ? 'in this repo' : 'everywhere'}, lowest priority first</div>
    ${rows.map(
      (f) => html`<div class="set-file ${f.error ? 'broken' : ''}" key=${f.path}>
        <${Scope} scope=${f.scope} />
        <span class="set-file-name">
          <button class="link mono" title="View this file" onClick=${() => ctx.onView(f.path)}>${f.display}</button>
          ${f.error && html`<span class="set-file-error">Not valid JSON, so none of its settings are used. Edit it to fix it. <span class="faint">${f.error}</span></span>`}
        </span>
        ${EDITABLE.has(f.scope) ? html`<button class="small ghost" onClick=${() => ctx.onView(f.path, { editing: true })}>Edit</button>` : html`<span class="faint set-file-ro">read-only</span>`}
      </div>`,
    )}
    ${rows.length === 0 && html`<div class="set-file faint">No settings files yet.</div>`}
    ${missing && html`<div class="set-file faint">This repo has no settings file of its own yet. "Set a setting" creates one.</div>`}
  </div>`;
}

export function SettingsSection({ target, scope, ctx, embedded }) {
  const { data, error } = useSections(target);
  const [onlyRepeats, setOnlyRepeats] = useState(false);
  const head = (count, extra) => html`<${SectionHead}
    title="Settings"
    count=${count}
    explain="Keys from settings.json files. For each key the most specific file wins: Only me, this repo beats This repo, shared, and both beat Everywhere. Managed beats everything. Permission rules are on the Permissions tab."
    actions=${embedded ? null : html`<button class="small" title="Set any settings key at a scope you choose" onClick=${() => openDialog(ctx, SettingDialog, {})}>Set a setting</button>`}
  />${extra}`;

  if (error) return head(undefined, html`<${ErrorBox} error=${error} />`);
  if (!data) return head(undefined, html`<div class="loading">Loading…</div>`);

  const s = data.sections;
  const pick = (items) =>
    items.filter((i) => matchesScope(i, scope)).filter((i) => !onlyRepeats || globalRelation(i)?.kind === 'same');
  const settings = pick(s.settings.filter((i) => !i.key.startsWith('permissions.')));
  const env = pick(s.env);
  const plugins = pick(s.plugins);

  const all = [...s.settings.filter((i) => !i.key.startsWith('permissions.')), ...s.env, ...s.plugins].filter((i) => matchesScope(i, scope));
  const repeats = all.filter((i) => globalRelation(i)?.kind === 'same').length;
  const overrides = all.filter((i) => globalRelation(i)?.kind === 'overrides').length;
  const none = onlyRepeats ? 'No repeated global values here.' : scope === 'all' ? null : 'Nothing in this scope.';
  const idp = embedded ? 'set-embedded' : 'set';

  return html`<div class="settings-section">
    ${head(settings.length + env.length + plugins.length)}
    ${data.settingsFiles && html`<${SettingsFiles} files=${data.settingsFiles} ctx=${ctx} target=${target} />`}
    ${(repeats > 0 || onlyRepeats) &&
    html`<div class="callout set-repeats ${repeats === 0 ? 'none' : ''}">
      <span>
        ${repeats === 0
          ? `No values ${ctx.all ? 'in your repos' : 'in this repo'} repeat the global value${scope === 'all' ? '' : ' in this scope'}.`
          : `${repeats === 1 ? '1 value' : `${repeats} values`} ${ctx.all ? (repeats === 1 ? 'in a repo' : 'in repos') : 'in this repo'} ${repeats === 1 ? 'repeats' : 'repeat'} the global value. ${repeats === 1 ? 'It changes' : 'They change'} nothing, so you can remove ${repeats === 1 ? 'it' : 'them'} and keep one place to maintain.`}
        ${repeats > 0 && overrides > 0 && html` ${overrides === 1 ? '1 other overrides' : `${overrides} others override`} the global value on purpose.`}
      </span>
      <button class="small" aria-pressed=${onlyRepeats} onClick=${() => setOnlyRepeats(!onlyRepeats)}>${onlyRepeats ? 'Show everything' : 'Show only repeats'}</button>
    </div>`}
    <${Group}
      id=${`${idp}-general`}
      title="General"
      explain="One row per key. Hover a key to see what it does."
      items=${settings}
      ctx=${ctx}
      empty=${none ?? 'No settings set.'}
    />
    <${Group}
      id=${`${idp}-env`}
      title="Environment variables"
      explain="Set for every session. Values that look like secrets stay hidden until you click them."
      items=${env}
      ctx=${ctx}
      empty=${none ?? 'No environment variables set.'}
    />
    <${Group}
      id=${`${idp}-plugins`}
      title="Plugins"
      explain="Bundles of skills, agents, hooks and MCP servers, switched on or off in enabledPlugins."
      items=${plugins}
      ctx=${ctx}
      empty=${none ?? 'No plugins enabled or disabled.'}
    />
  </div>`;
}
