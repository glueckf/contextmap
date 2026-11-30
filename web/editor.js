// Editing UI: the save flow (diff, confirm, undo), the scope picker, and
// the editor dialogs. Every dialog ends in the same review step, so every
// save shows its diff first.

import { html, useState, useEffect } from '/vendor/preact-htm.js';
import { api } from './api.js';
import { toast, configChanged, Scope } from './ui.js';
import { renderMarkdown } from './markdown.js';

// ---------------------------------------------------------------------------
// Saving
// ---------------------------------------------------------------------------

export async function undoLast() {
  try {
    const r = await api.post('/api/undo');
    toast(`Undone: ${r.summary}`);
    configChanged();
  } catch (e) {
    toast(e.message, { error: true, ms: 12000 });
  }
}

export function DiffView({ changes }) {
  return html`<div style="display:flex;flex-direction:column;gap:10px">
    ${changes.map(
      (c) => html`<div class="diff">
        <div class="diff-file">
          <span class="tag ${c.action === 'delete' ? 'deny' : c.action === 'create' ? 'allow' : ''}">${c.action === 'create' ? 'new file' : c.action === 'delete' ? 'deleted' : 'changed'}</span>
          <span class="mono">${c.display}</span>
          ${c.scope && html`<${Scope} scope=${c.scope} />`}
        </div>
        ${c.binary && html`<div class="diff-line hunk">Binary file, ${c.action === 'delete' ? 'deleted' : 'copied as is'}.</div>`}
        ${c.diff.map(
          (h) => html`<div class="diff-line hunk"><span class="ln"></span>@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@</div>
            ${diffLines(h).map((l) => html`<div class="diff-line ${l.cls}"><span class="ln">${l.n ?? ''}</span>${l.text || ' '}</div>`)}`,
        )}
      </div>`,
    )}
  </div>`;
}

function diffLines(hunk) {
  let oldN = hunk.oldStart;
  let newN = hunk.newStart;
  return hunk.lines
    .filter((l) => !l.startsWith('\\'))
    .map((l) => {
      const sign = l[0];
      if (sign === '+') return { cls: 'add', n: newN++, text: l };
      if (sign === '-') return { cls: 'del', n: oldN++, text: l };
      oldN++;
      return { cls: '', n: newN++, text: l };
    });
}

/**
 * A modal shell with a two-step body: edit, then review the diff.
 * `buildOp` returns the operation to plan, or throws a message.
 */
export function EditDialog({ title, subtitle, onClose, buildOp, canSave = true, wide, children, saveLabel = 'Review changes' }) {
  const [plan, setPlan] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const review = async () => {
    setError(null);
    setBusy(true);
    try {
      const op = buildOp();
      setPlan(await api.post('/api/plan', op));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api.post('/api/apply', { id: plan.id });
      onClose();
      toast(`Saved: ${r.summary}`, { action: { label: 'Undo', run: undoLast }, ms: 10000 });
      configChanged();
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  };

  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return html`<div class="backdrop center" onMouseDown=${(e) => e.target === e.currentTarget && onClose()}>
    <div class="modal ${wide || plan ? 'wide' : ''}" role="dialog" aria-label=${title}>
      <div class="dhead">
        <div style="min-width:0"><h2>${plan ? `Review: ${plan.summary}` : title}</h2>${!plan && subtitle && html`<div class="sub">${subtitle}</div>`}</div>
        <div class="spacer"></div>
        <button class="small ghost" onClick=${onClose} aria-label="Close">✕</button>
      </div>
      <div class="dbody">
        ${plan
          ? html`<p class="muted" style="margin:0">This is exactly what will be written. A backup of every file is kept, and you can undo afterwards.</p>
              ${plan.notes?.map((n) => html`<div class="callout warn">${n}</div>`)}
              <${DiffView} changes=${plan.changes} />`
          : children}
      </div>
      <div class="dfoot">
        ${error && html`<span class="err">${error}</span>`}
        <div class="spacer"></div>
        ${plan
          ? html`<button onClick=${() => setPlan(null)} disabled=${busy}>Back</button>
              <button class="primary" onClick=${confirm} disabled=${busy}>${busy ? 'Saving…' : 'Confirm and save'}</button>`
          : html`<button onClick=${onClose}>Cancel</button>
              <button class="primary" onClick=${review} disabled=${busy || !canSave}>${busy ? 'Checking…' : saveLabel}</button>`}
      </div>
    </div>
  </div>`;
}

// ---------------------------------------------------------------------------
// Scope picker
// ---------------------------------------------------------------------------

const FILES = {
  settings: { user: '~/.claude/settings.json', project: '.claude/settings.json', local: '.claude/settings.local.json' },
  claudeMd: { user: '~/.claude/CLAUDE.md', project: 'CLAUDE.md', local: 'CLAUDE.local.md' },
  skill: { user: '~/.claude/skills/<name>/SKILL.md', project: '.claude/skills/<name>/SKILL.md' },
  agent: { user: '~/.claude/agents/<name>.md', project: '.claude/agents/<name>.md' },
};

const CHOICES = {
  user: { title: 'Everywhere', explain: 'You, in every repo on this machine. Not committed.' },
  project: { title: 'This repo, shared', explain: 'Everyone who works on this repo. Committed to git.' },
  local: { title: 'Only me, this repo', explain: 'Only you, only in this repo. Not committed.' },
};

let reposCache = null;
function useRepos() {
  const [repos, setRepos] = useState(reposCache);
  useEffect(() => {
    if (!reposCache) api.get('/api/repos').then((r) => setRepos((reposCache = r)));
  }, []);
  return repos ?? [];
}

/**
 * Pick where something goes. Nothing is preselected on purpose: choosing
 * the scope is the decision this tool exists to make visible.
 * value: { scope, repoId }.
 */
export function ScopePicker({ kind, value, onChange, repo, allowed = ['user', 'project', 'local'], exclude = null }) {
  const repos = useRepos();
  const files = FILES[kind];
  const needsRepo = value.scope === 'project' || value.scope === 'local';
  return html`<div class="scope-picker" role="radiogroup" aria-label="Where should this go?">
    <div class="muted" style="font-size:12px">Where should this go?</div>
    ${['user', 'project', 'local'].map((s) => {
      const ok = allowed.includes(s) && files[s];
      const isExcluded = exclude && exclude.scope === s && (s === 'user' || exclude.repoId === (value.repoId ?? repo?.id));
      const disabled = !ok || isExcluded;
      const reason = !files[s] ? 'Claude Code has no personal, per-repo place for this.' : isExcluded ? 'That is where it is now.' : null;
      return html`<label class="scope-option ${value.scope === s ? 'on' : ''}" style=${disabled ? 'opacity:.5;cursor:default' : ''}>
        <input type="radio" name="scope" checked=${value.scope === s} disabled=${disabled} onChange=${() => onChange({ scope: s, repoId: s === 'user' ? null : value.repoId ?? repo?.id ?? null })} />
        <div>
          <div class="t">${CHOICES[s].title}</div>
          <div class="e">${reason ?? CHOICES[s].explain}</div>
          ${files[s] && html`<div class="f">${files[s]}</div>`}
        </div>
      </label>`;
    })}
    ${needsRepo &&
    (!repo || exclude) &&
    html`<label class="field">Which repo?
      <select value=${value.repoId ?? ''} onChange=${(e) => onChange({ ...value, repoId: e.target.value || null })}>
        <option value="">Choose a repo</option>
        ${repos.map((r) => html`<option value=${r.id}>${r.name}</option>`)}
      </select>
    </label>`}
  </div>`;
}

const scopeReady = (v) => v.scope === 'user' || ((v.scope === 'project' || v.scope === 'local') && v.repoId);

// ---------------------------------------------------------------------------
// Editors
// ---------------------------------------------------------------------------

/** Markdown editor with live preview, for CLAUDE.md, skills, agents and commands. */
export function MarkdownEditorDialog({ path, display, initial, onClose, isNew }) {
  const [text, setText] = useState(initial ?? '');
  const [view, setView] = useState('split');
  return html`<${EditDialog}
    title=${isNew ? 'New file' : 'Edit'}
    subtitle=${display ?? path}
    wide=${true}
    onClose=${onClose}
    canSave=${text !== initial || isNew}
    buildOp=${() => ({ type: 'writeFile', path, content: text })}
  >
    <div class="tabs">
      ${['split', 'source', 'preview'].map((v) => html`<button class=${view === v ? 'on' : ''} onClick=${() => setView(v)}>${v[0].toUpperCase() + v.slice(1)}</button>`)}
    </div>
    <div class=${view === 'split' ? 'split' : ''}>
      ${view !== 'preview' && html`<textarea class="editor-area" spellcheck="false" value=${text} onInput=${(e) => setText(e.target.value)} aria-label="Markdown source"></textarea>`}
      ${view !== 'source' && html`<div class="preview" style="min-height:420px" dangerouslySetInnerHTML=${{ __html: renderMarkdown(text) }}></div>`}
    </div>
  </${EditDialog}>`;
}

/** JSON editor for one settings file, validated as you type. */
export function JsonEditorDialog({ path, display, initial, onClose }) {
  const [text, setText] = useState(initial || '{\n}\n');
  let parseError = null;
  try {
    const v = JSON.parse(text);
    if (!v || typeof v !== 'object' || Array.isArray(v)) parseError = 'A settings file must be a JSON object.';
  } catch (e) {
    parseError = e.message;
  }
  return html`<${EditDialog}
    title=${path.endsWith('.mcp.json') ? 'Edit MCP servers JSON' : 'Edit settings JSON'}
    subtitle=${display ?? path}
    wide=${true}
    onClose=${onClose}
    canSave=${!parseError && text !== initial}
    buildOp=${() => ({ type: 'writeFile', path, content: text.endsWith('\n') ? text : text + '\n' })}
  >
    <div class="callout">This shows the raw file, including any secrets in it. Invalid JSON can't be saved.</div>
    <textarea class="editor-area" spellcheck="false" value=${text} onInput=${(e) => setText(e.target.value)} aria-label="Settings JSON"></textarea>
    <div class=${parseError ? 'err' : 'muted'} style="font-size:12.5px;color:${parseError ? 'var(--bad)' : ''}">${parseError ? `Invalid JSON: ${parseError}` : 'Valid JSON.'}</div>
  </${EditDialog}>`;
}

/** Load a file, then open the right editor for it. */
export async function openEditor(ctx, path) {
  try {
    const f = await api.get(`/api/file?path=${encodeURIComponent(path)}`);
    if (!f.editable) return toast(f.readOnlyReason ?? 'This file is read-only here.', { error: true });
    const close = () => ctx.openDialog(null);
    if (path.endsWith('.json')) ctx.openDialog(html`<${JsonEditorDialog} path=${path} display=${f.display} initial=${f.content} onClose=${close} />`);
    else ctx.openDialog(html`<${MarkdownEditorDialog} path=${path} display=${f.display} initial=${f.content} isNew=${!f.exists} onClose=${close} />`);
  } catch (e) {
    toast(e.message, { error: true });
  }
}

/** Choose a scope, then edit (or create) the CLAUDE.md there. */
export function InstructionsDialog({ ctx, onClose, open = openEditor }) {
  const [where, setWhere] = useState({ scope: null, repoId: null });
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      const q = new URLSearchParams({ kind: 'claudeMd', scope: where.scope, ...(where.repoId ? { repoId: where.repoId } : {}) });
      const t = await api.get(`/api/target?${q}`);
      onClose();
      open(ctx, t.path);
    } catch (e) {
      toast(e.message, { error: true });
      setBusy(false);
    }
  };
  return html`<div class="backdrop center" onMouseDown=${(e) => e.target === e.currentTarget && onClose()}>
    <div class="modal" role="dialog" aria-label="Edit instructions">
      <div class="dhead"><h2>Edit instructions</h2><div class="spacer"></div><button class="small ghost" onClick=${onClose}>✕</button></div>
      <div class="dbody">
        <p class="muted" style="margin:0">Instructions in CLAUDE.md are loaded in full into every session at that scope. Claude follows them most of the time. For things that must always hold, a setting or hook is stronger.</p>
        <${ScopePicker} kind="claudeMd" value=${where} onChange=${setWhere} repo=${ctx.repo} />
      </div>
      <div class="dfoot"><div class="spacer"></div><button onClick=${onClose}>Cancel</button><button class="primary" disabled=${!scopeReady(where) || busy} onClick=${go}>Open editor</button></div>
    </div>
  </div>`;
}

const RULE_EXAMPLES = ['Bash(npm run test *)', 'Bash(git push *)', 'Read(./.env)', 'Edit(./src/**)', 'WebFetch(domain:example.com)', 'mcp__github'];

export function PermissionDialog({ ctx, onClose }) {
  const [list, setList] = useState('allow');
  const [rule, setRule] = useState('');
  const [where, setWhere] = useState({ scope: null, repoId: null });
  const explain = {
    allow: 'Claude may do this without asking.',
    ask: 'Claude must ask you every time.',
    deny: 'Claude may never do this. Deny wins over allow rules from every scope.',
  };
  return html`<${EditDialog}
    title="Add a permission rule"
    onClose=${onClose}
    canSave=${rule.trim() && scopeReady(where)}
    buildOp=${() => ({ type: 'permission', action: 'add', list, rule: rule.trim(), scope: where.scope, repoId: where.repoId })}
  >
    <div class="row-gap">
      ${['allow', 'ask', 'deny'].map((l) => html`<label class="scope-option ${list === l ? 'on' : ''}" style="flex:1"><input type="radio" name="list" checked=${list === l} onChange=${() => setList(l)} /><div><div class="t">${l}</div><div class="e">${explain[l]}</div></div></label>`)}
    </div>
    <label class="field">Rule
      <input type="text" class="mono" value=${rule} onInput=${(e) => setRule(e.target.value)} placeholder="Bash(npm run test *)" />
    </label>
    <div class="row-gap faint" style="font-size:12px">Examples: ${RULE_EXAMPLES.map((r) => html`<button class="link mono" style="font-size:12px" onClick=${() => setRule(r)}>${r}</button>`)}</div>
    <${ScopePicker} kind="settings" value=${where} onChange=${setWhere} repo=${ctx.repo} />
  </${EditDialog}>`;
}

const PRESETS = [
  { label: 'Turn off commit and PR attribution', key: 'attribution', value: { commit: '', pr: '' } },
  { label: 'Default model', key: 'model', value: 'opus' },
  { label: 'Environment variable', key: 'env.MY_VAR', value: 'value' },
  { label: 'Default permission mode', key: 'permissions.defaultMode', value: 'acceptEdits' },
];

/** Set (or remove) one settings key at a chosen scope. Works for any key. */
export function SettingDialog({ ctx, onClose, initialKey = '', initialValue, initialScope = null, initialRepoId = null }) {
  const [key, setKey] = useState(initialKey);
  const [valueText, setValueText] = useState(initialValue === undefined ? '' : JSON.stringify(initialValue, null, 2));
  const [unset, setUnset] = useState(false);
  const [where, setWhere] = useState({ scope: initialScope, repoId: initialScope === 'user' ? null : initialRepoId ?? ctx.repo?.id ?? null });
  let parsed;
  let parseError = null;
  try {
    parsed = JSON.parse(valueText);
  } catch (e) {
    parseError = valueText.trim() ? 'The value must be JSON: a string in quotes ("opus"), a number, true or false, a list [...] or an object {...}.' : 'Enter a value.';
  }
  return html`<${EditDialog}
    title="Set a setting"
    onClose=${onClose}
    canSave=${key.trim() && (unset || !parseError) && scopeReady(where)}
    buildOp=${() => ({ type: 'setSetting', key: key.trim(), value: unset ? undefined : parsed, unset, scope: where.scope, repoId: where.repoId })}
  >
    ${!initialKey && html`<div class="row-gap">${PRESETS.map((p) => html`<button class="small" onClick=${() => { setKey(p.key); setValueText(JSON.stringify(p.value, null, 2)); }}>${p.label}</button>`)}</div>`}
    <label class="field">Setting <span class="faint">Dots go into nested objects, like permissions.defaultMode or env.API_URL.</span>
      <input type="text" class="mono" value=${key} onInput=${(e) => setKey(e.target.value)} placeholder="attribution" />
    </label>
    <label class="row-gap muted" style="font-size:12.5px"><input type="checkbox" checked=${unset} onChange=${(e) => setUnset(e.target.checked)} /> Remove this key from the chosen file instead</label>
    ${!unset &&
    html`<label class="field">Value (JSON)
      <textarea rows="4" value=${valueText} onInput=${(e) => setValueText(e.target.value)}></textarea>
      ${parseError && valueText.trim() && html`<span style="color:var(--bad)">${parseError}</span>`}
    </label>`}
    <${ScopePicker} kind="settings" value=${where} onChange=${setWhere} repo=${ctx.repo} />
  </${EditDialog}>`;
}

/** New skill or agent. */
export function CreateDialog({ ctx, kind, onClose }) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [model, setModel] = useState('');
  const [where, setWhere] = useState({ scope: null, repoId: null });
  const isSkill = kind === 'skill';
  return html`<${EditDialog}
    title=${isSkill ? 'New skill' : 'New subagent'}
    onClose=${onClose}
    canSave=${name.trim() && description.trim() && scopeReady(where)}
    buildOp=${() => ({ type: isSkill ? 'createSkill' : 'createAgent', name: name.trim(), description: description.trim(), model: model || undefined, scope: where.scope, repoId: where.repoId })}
  >
    <p class="muted" style="margin:0">${isSkill
      ? 'A skill is a reusable procedure. Only its name and description are in context until it is used, so it is the right home for long how-tos that would bloat CLAUDE.md.'
      : 'A subagent is a specialised helper with its own prompt and context. Claude delegates to it based on the description.'}</p>
    <label class="field">Name <span class="faint">Lowercase letters, digits and hyphens.</span>
      <input type="text" class="mono" value=${name} onInput=${(e) => setName(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-'))} placeholder=${isSkill ? 'release-notes' : 'code-reviewer'} />
    </label>
    <label class="field">Description <span class="faint">${isSkill ? 'When should Claude use it? This is what Claude reads.' : 'When should Claude delegate to it?'}</span>
      <textarea rows="3" style="font-family:var(--sans)" value=${description} onInput=${(e) => setDescription(e.target.value)}></textarea>
    </label>
    ${!isSkill &&
    html`<label class="field">Model <select value=${model} onChange=${(e) => setModel(e.target.value)}>
      <option value="">Same as the main session</option><option value="haiku">haiku</option><option value="sonnet">sonnet</option><option value="opus">opus</option>
    </select></label>`}
    <${ScopePicker} kind=${kind} value=${where} onChange=${setWhere} repo=${ctx.repo} allowed=${['user', 'project']} />
    <div class="faint" style="font-size:12px">You can write the full ${isSkill ? 'instructions' : 'prompt'} after creating it.</div>
  </${EditDialog}>`;
}

/** Move a skill or agent between global and a repo. */
export function MoveDialog({ ctx, item, onClose }) {
  const [where, setWhere] = useState({ scope: null, repoId: null });
  const fromRepo = item.scope === 'project' ? ctx.repo?.id ?? null : null;
  return html`<${EditDialog}
    title=${`Move ${item.kind} ${item.name}`}
    subtitle=${item.display}
    onClose=${onClose}
    canSave=${scopeReady(where)}
    buildOp=${() => ({ type: 'move', path: item.path, toScope: where.scope, toRepoId: where.repoId })}
  >
    <p class="muted" style="margin:0">${item.scope === 'user'
      ? 'Moving it into a repo means it only exists there, and teammates get it once you commit.'
      : 'Moving it to global means you get it in every repo, and teammates no longer get it from this repo.'}</p>
    <${ScopePicker} kind=${item.kind} value=${where} onChange=${setWhere} repo=${null} allowed=${['user', 'project']} exclude=${{ scope: item.scope, repoId: fromRepo }} />
  </${EditDialog}>`;
}

/** Confirm-by-diff for a single operation with no form, like delete or remove. */
export function QuickDialog({ title, op, onClose, children }) {
  return html`<${EditDialog} title=${title} onClose=${onClose} buildOp=${() => op} saveLabel="Review changes">
    ${children}
  </${EditDialog}>`;
}
