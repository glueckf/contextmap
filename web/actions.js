// Edit buttons on groups and rows of the repo view.

import { html } from '/vendor/preact-htm.js';
import { openEditor, InstructionsDialog, PermissionDialog, SettingDialog, CreateDialog, MoveDialog, QuickDialog } from './editor.js';

const EDITABLE_SCOPES = new Set(['user', 'project', 'local']);
const close = (ctx) => () => ctx.openDialog(null);

function open(ctx, Dialog, props = {}) {
  ctx.openDialog(html`<${Dialog} ctx=${ctx} onClose=${close(ctx)} ...${props} />`);
}

export function groupActions(group, ctx) {
  const btn = (label, fn, title) => html`<button class="small" title=${title ?? ''} onClick=${fn}>${label}</button>`;
  switch (group.key) {
    case 'header':
      return html`${btn('Set a setting', () => open(ctx, SettingDialog), 'Set any settings key at a scope you choose')}`;
    case 'instructions':
      return btn('Edit instructions', () => open(ctx, InstructionsDialog));
    case 'skills':
      return btn('+ New skill', () => open(ctx, CreateDialog, { kind: 'skill' }));
    case 'agents':
      return btn('+ New subagent', () => open(ctx, CreateDialog, { kind: 'agent' }));
    case 'permissions':
      return btn('+ Add rule', () => open(ctx, PermissionDialog));
    case 'settings':
    case 'env':
      return btn('+ Set', () => open(ctx, SettingDialog, group.key === 'env' ? { initialKey: 'env.' } : {}));
    default:
      return null;
  }
}

/** The settings file an item came from can be edited as JSON. */
function jsonButton(ctx, path) {
  return html`<button class="small ghost" title="Edit this settings file as JSON" onClick=${() => openEditor(ctx, path)}>JSON</button>`;
}

export function rowActions(item, ctx) {
  if (!EDITABLE_SCOPES.has(item.scope) || item.readOnly || item.plugin) return null;
  // In the all-repos view the item's own repo is the one that matters.
  if (item.repo) ctx = { ...ctx, repo: item.repo };
  const small = (label, fn, cls = '') => html`<button class="small ghost ${cls}" onClick=${fn}>${label}</button>`;
  // Bodies in "loaded on demand" repeat the rows above. Edit buttons only on the first.
  const isBody = String(item.id).startsWith('body:');
  switch (item.kind) {
    case 'memory':
      return small('Edit', () => openEditor(ctx, item.path));
    case 'skill':
    case 'agent':
    case 'command':
      if (isBody || item.status === 'on-demand') return null;
      return html`<span class="row-gap" style="flex-wrap:nowrap">
        ${small('Edit', () => openEditor(ctx, item.path))}
        ${item.kind !== 'command' && small('Move', () => open(ctx, MoveDialog, { item }))}
        ${small('Delete', () => open(ctx, QuickDialog, { title: `Delete ${item.kind} ${item.name}`, op: { type: 'delete', path: item.path }, children: html`<p style="margin:0">This deletes ${item.kind === 'skill' ? 'the skill folder with all its files' : 'the file'}. A backup is kept and you can undo it.</p>` }), 'danger')}
      </span>`;
    case 'permission':
      return html`<span class="row-gap" style="flex-wrap:nowrap">
        ${small('Remove', () => open(ctx, QuickDialog, { title: `Remove ${item.list} rule`, op: { type: 'permission', action: 'remove', list: item.list, rule: item.rule, path: item.path }, children: html`<p style="margin:0">Removes <code>${item.rule}</code> from ${item.display}.</p>` }), 'danger')}
        ${jsonButton(ctx, item.path)}
      </span>`;
    case 'setting':
    case 'env':
      return html`<span class="row-gap" style="flex-wrap:nowrap">
        ${small('Change', () =>
          open(ctx, SettingDialog, {
            initialKey: item.kind === 'env' ? `env.${item.name}` : item.key,
            // Never put a secret into a plain text field.
            initialValue: item.secret ? undefined : item.effective,
            // Start at the file the winning value comes from.
            initialScope: EDITABLE_SCOPES.has(item.scope) ? item.scope : null,
            initialRepoId: item.repo?.id ?? ctx.repo?.id ?? null,
          }),
        )}
        ${jsonButton(ctx, item.path)}
      </span>`;
    case 'hook':
    case 'plugin':
      // ~/.claude.json is never edited here, it holds account data.
      return item.path?.endsWith('.json') && !item.path.endsWith('.claude.json') ? jsonButton(ctx, item.path) : null;
    default:
      return null;
  }
}
