// Hooks & MCP: commands that run on events, and connections to external
// tool servers. Hooks are grouped by event. An MCP server that loses to one
// with the same name in a more specific scope says what it loses to.

import { html, useState } from '/vendor/preact-htm.js';
import { useSections, matchesScope } from '../data.js';
import { ErrorBox, toast, openFile } from '../ui.js';
import { rowActions } from '../actions.js';
import { openEditor } from '../editor.js';
import { SectionHead, RepoGroups, RepoTag, Paged, Scope, Value, Status } from './common.js';

/** Hook events in the order they happen in a session. Unknown events go last. */
const EVENTS = {
  SessionStart: 'When a session starts or resumes.',
  UserPromptSubmit: 'When you send a prompt, before Claude sees it.',
  PreToolUse: 'Before Claude uses a tool. Can block the call.',
  PermissionRequest: 'When Claude Code asks you for permission.',
  PostToolUse: 'After a tool call succeeds.',
  Notification: 'When Claude Code sends you a notification.',
  SubagentStop: 'When a subagent finishes.',
  Stop: 'When Claude finishes its answer.',
  PreCompact: 'Before the conversation is compacted.',
  SessionEnd: 'When a session ends.',
};
const TOOL_EVENTS = new Set(['PreToolUse', 'PostToolUse', 'PermissionRequest']);
const EDITABLE = new Set(['user', 'project', 'local']);

const isClaudeJson = (p) => /(^|[\\/])\.claude\.json$/.test(p ?? '');
const CLAUDE_JSON_TIP = 'Not shown here, because this file holds secrets and other state. Use ↗ to open it in your editor.';

/**
 * ~/.claude.json holds secrets and a lot of other state, so the file panel
 * never shows it. PathRef already renders it as plain text, this is only the
 * safety net for anything that still calls onView with it.
 */
function safeCtx(ctx) {
  return {
    ...ctx,
    onView: (path, opts) => (isClaudeJson(path) ? toast('contextmap does not show ~/.claude.json, because it holds secrets and other state. Open it in your editor instead.') : ctx.onView(path, opts)),
  };
}

/** Work out the home folder from any item whose display path starts with "~/". */
function homeOf(items) {
  for (const i of items) {
    if (i.path && i.display?.startsWith('~/') && i.path.endsWith(i.display.slice(1))) return i.path.slice(0, i.path.length - i.display.length + 1);
  }
  return null;
}

/** Shorten a full path under the home folder to "~/...". Plugin hooks come with full paths. */
function tidy(display, home) {
  if (home && display?.startsWith(home + '/')) return '~' + display.slice(home.length);
  return display;
}

/**
 * A file path that opens in the side panel. ~/.claude.json is plain text with
 * a ↗ next to it instead, because the panel never shows that file.
 * `open` adds the ↗ for every file, like the row's own Source line.
 */
function PathRef({ path, display, ctx, home, open = false }) {
  if (!path) return null;
  const shown = tidy(display ?? path, home);
  const hidden = isClaudeJson(path);
  return html`${hidden
      ? html`<span class="mono hm-src-plain" tabindex="0" data-tip=${CLAUDE_JSON_TIP}>${shown}</span>`
      : html`<button class="link mono hm-path" title="View this file" onClick=${() => ctx.onView(path)}>${shown}</button>`}
    ${(open || hidden) && html`<button class="link" title="Open in your editor" aria-label=${`Open ${shown} in your editor`} onClick=${() => openFile(path)}>↗</button>`}`;
}

function HmSource({ item, ctx, home }) {
  if (!item.path) return null;
  return html`<span class="row-src"><${PathRef} path=${item.path} display=${item.display} ctx=${ctx} home=${home} open=${true} /></span>`;
}

function PluginTag({ plugin }) {
  if (!plugin) return null;
  return html`<span class="tag hm-plugin" tabindex="0" data-tip=${`Comes from the plugin ${plugin}. Switch the plugin off to remove it.`}>${plugin.split('@')[0]}</span>`;
}

// ---------------------------------------------------------------------------
// Secrets
// ---------------------------------------------------------------------------

/**
 * A value hidden until clicked. It is a real button, so it also works from
 * the keyboard. `raw` text is shown as is once revealed, anything else goes
 * through Value like the other settings.
 */
function Hidden({ value, label, raw = false }) {
  const [shown, setShown] = useState(false);
  if (shown) return raw ? html`<span class="hm-revealed">${value}</span>` : html`<${Value} value=${value} />`;
  const len = raw ? String(value).length : JSON.stringify(value ?? null).length;
  return html`<button
    type="button"
    class="value-code secret hm-hidden"
    title="Hidden because it may be a secret. Click to reveal."
    aria-label=${`${label} is hidden because it may be a secret. Press to reveal.`}
    onClick=${() => setShown(true)}
  >${'•'.repeat(Math.min(12, Math.max(6, len)))}</button>`;
}

/** Names that suggest the value next to them is a secret. */
const SECRET_WORD = /(key|token|secret|passw(or)?d|pwd|credential|auth(?!or|source)|cookie|private|signature|sig$)/i;
/** "$TOKEN" or "${TOKEN}" only names a variable, so it is safe to show. */
const isReference = (v) => /^["']?\$(\{?[A-Za-z_]\w*\}?)["']?$/.test(v);

/**
 * Character ranges in a command or URL that look like secrets: the password
 * in user:password@host, query values like ?api_key=..., Bearer tokens,
 * --token value flags and TOKEN=value assignments.
 */
function secretRanges(text) {
  const out = [];
  const add = (start, value) => {
    if (value && !isReference(value)) out.push([start, start + value.length]);
  };
  const scan = (re, fn) => {
    re.lastIndex = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      fn(m);
      if (m[0] === '') re.lastIndex++;
    }
  };
  // The value is always the last group, and it ends the match.
  const tail = (m, v) => m.index + m[0].length - v.length;
  scan(/[a-z][a-z0-9+.-]*:\/\/[^\s:@/'"]+:([^\s@/'"]+)@/gi, (m) => add(tail(m, m[1] + '@'), m[1]));
  scan(/[?&]([^=&\s#'"]+)=([^&\s#'"]+)/g, (m) => SECRET_WORD.test(m[1]) && add(tail(m, m[2]), m[2]));
  scan(/\b(?:Bearer|Basic)\s+([A-Za-z0-9._~+/=-]{6,})/g, (m) => add(tail(m, m[1]), m[1]));
  scan(/(?:^|\s)--?([A-Za-z][\w-]*)(?:=|\s+)(?!-)("[^"]*"|'[^']*'|[^\s"']+)/g, (m) => SECRET_WORD.test(m[1]) && add(tail(m, m[2]), m[2]));
  scan(/(?:^|[\s;&|])([A-Za-z_]\w*)=("[^"]*"|'[^']*'|[^\s;&|"']+)/g, (m) => SECRET_WORD.test(m[1]) && add(tail(m, m[2]), m[2]));
  out.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const r of out) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([...r]);
  }
  return merged;
}

/** A command or URL with anything that looks like a secret hidden until clicked. */
function MaskedText({ text, label }) {
  const ranges = secretRanges(text);
  if (!ranges.length) return text;
  const parts = [];
  let at = 0;
  ranges.forEach(([s, e], i) => {
    if (s > at) parts.push(text.slice(at, s));
    parts.push(html`<${Hidden} key=${i} value=${text.slice(s, e)} raw=${true} label=${`A value in this ${label}`} />`);
    at = e;
  });
  if (at < text.length) parts.push(text.slice(at));
  return parts;
}

// ---------------------------------------------------------------------------
// Hooks
// ---------------------------------------------------------------------------

function HookRow({ item, ctx, home, all }) {
  const inactive = item.status && item.status !== 'active';
  const what = item.type === 'prompt' ? 'Prompt' : item.type === 'http' ? 'URL' : 'Command';
  const matcher = item.matcher
    ? html`<span class="tag mono hm-matcher" tabindex="0" data-tip="Only runs for tools whose name matches this pattern.">${item.matcher}</span>`
    : TOOL_EVENTS.has(item.event) && html`<span class="tag hm-matcher-any" tabindex="0" data-tip="No matcher, so it runs for every tool.">every tool</span>`;
  const actions = isClaudeJson(item.path) ? null : rowActions(item, ctx);
  const body = item.command || '(empty)';
  return html`<div class="row hm-row ${inactive ? 'inactive' : ''}">
    <div class="row-main">
      <div class="row-line">
        ${matcher}
        <span class="tag" tabindex="0" data-tip=${`Hook type. ${what} below is what runs.`}>${item.type}</span>
        <${Scope} scope=${item.scope} />
        <${PluginTag} plugin=${item.plugin} />
        <${Status} status=${item.status} note=${item.statusNote} />
        ${all && html`<${RepoTag} repo=${item.repo} />`}
      </div>
      <pre class="hm-code" aria-label=${what}><code>${item.type === 'prompt' ? body : html`<${MaskedText} text=${body} label=${what === 'URL' ? what : what.toLowerCase()} />`}</code></pre>
      ${item.statusNote && item.status !== 'disabled' && html`<div class="row-note">${item.statusNote}</div>`}
      <${HmSource} item=${item} ctx=${ctx} home=${home} />
    </div>
    <div class="row-side">${actions}</div>
  </div>`;
}

/** One box per event, in the order events happen. */
function EventGroups({ items, ctx, home, all }) {
  const byEvent = new Map();
  for (const h of items) {
    if (!byEvent.has(h.event)) byEvent.set(h.event, []);
    byEvent.get(h.event).push(h);
  }
  const order = Object.keys(EVENTS);
  const rank = (e) => (order.includes(e) ? order.indexOf(e) : order.length);
  const events = [...byEvent.keys()].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  return html`${events.map(
    (e) => html`<div class="group hm-event" key=${e}>
      <div class="hm-event-head">
        <span class="hm-event-name mono">${e}</span>
        <span class="n">${byEvent.get(e).length}</span>
        <span class="explain">${EVENTS[e] ?? ''}</span>
      </div>
      <div class="rows">
        <${Paged} items=${byEvent.get(e)} render=${(h) => html`<${HookRow} key=${h.id} item=${h} ctx=${ctx} home=${home} all=${all} />`} />
      </div>
    </div>`,
  )}`;
}

/** "a", "a and b", "a, b and c" */
function listOf(parts) {
  return parts.flatMap((p, i) => (i === 0 ? [p] : [i === parts.length - 1 ? ' and ' : ', ', p]));
}

/**
 * Callout for where disableAllHooks is on. The rows below only say "off",
 * so this is the one place that explains why. It only shows when some of the
 * hooks listed below are affected.
 */
function HooksOff({ settings, hooks, target, ctx, home }) {
  if (!hooks.length) return null;
  const rows = settings.filter((s) => s.key === 'disableAllHooks');
  const file = (s) => html`<${PathRef} key=${s.id} path=${s.path} display=${s.display} ctx=${ctx} home=${home} />`;
  const managed = 'Hooks your organisation manages still run.';

  if (target !== 'all') {
    const s = rows.find((r) => r.effective === true);
    if (!s) return null;
    const where = target === 'global' ? 'globally' : 'here';
    const back = target === 'global' ? ' A repo can switch them back on by setting it to false.' : '';
    return html`<div class="callout warn hm-callout">
      <b>All hooks are switched off ${where}.</b> <code>disableAllHooks</code> is <code>true</code> in ${file(s)}. The hooks below stay in their files, but they don't run. ${managed}${back}
    </div>`;
  }

  const global = rows.find((s) => !s.repo && s.effective === true);
  const repoRows = rows.filter((s) => s.repo);
  const showsGlobal = hooks.some((h) => !h.repo);
  if (global) {
    const backOn = repoRows.filter((s) => s.effective !== true);
    return html`<div class="callout warn hm-callout">
      <b>Hooks are switched off globally.</b> <code>disableAllHooks</code> is <code>true</code> in ${file(global)}. Hooks don't run in any repo, unless the repo sets it back to <code>false</code>. The hooks below stay in their files. ${managed}
      ${backOn.length > 0 &&
      html`<div class="hm-callout-more">
        Hooks run again in ${listOf(backOn.map((s) => html`<span key=${s.id}><b>${s.repo.name}</b> (set back in ${file(s)})</span>`))}.
        ${showsGlobal ? ' That includes the global hooks, even though they say off below.' : ''}
      </div>`}
    </div>`;
  }

  // Off only in some repos. Mention a repo only if a hook that it affects is listed below.
  const off = repoRows.filter((s) => s.effective === true && hooks.some((h) => !h.repo || h.repo.id === s.repo.id));
  if (!off.length) return null;
  return html`<div class="callout warn hm-callout">
    <b>Hooks are switched off in ${listOf(off.map((s) => s.repo.name))}.</b> <code>disableAllHooks</code> is <code>true</code> in ${listOf(off.map(file))}.
    ${showsGlobal ? (off.length === 1 ? ' The global hooks below don\'t run there either.' : ' The global hooks below don\'t run in those repos either.') : ''}
  </div>`;
}

function HooksBlock({ items, settings, target, scope, ctx, home, level }) {
  const all = target === 'all';
  const empty =
    scope !== 'all'
      ? 'No hooks in this scope. Pick All scopes to see the others.'
      : 'No hooks here. To add one, put a "hooks" block in a settings.json, or run /hooks in Claude Code.';
  return html`<div class="hm-block">
    <${SectionHead} level=${level} title="Hooks" count=${items.length} explain="Commands that run on events, like before Claude uses a tool. Unlike instructions, Claude cannot skip them. They cost no context." />
    <${HooksOff} settings=${settings} hooks=${items} target=${target} ctx=${ctx} home=${home} />
    <${RepoGroups} items=${items} all=${all} empty=${empty} render=${(group) => html`<${EventGroups} items=${group} ctx=${ctx} home=${home} all=${false} />`} />
  </div>`;
}

// ---------------------------------------------------------------------------
// MCP servers
// ---------------------------------------------------------------------------

/** What a server runs: its URL, or its command with arguments. */
function runTarget(config) {
  const c = config ?? {};
  if (c.url) return c.url;
  return [c.command, ...(Array.isArray(c.args) ? c.args : [])].filter((x) => x !== undefined && x !== null && x !== '').join(' ');
}

/** Value of "env.KEY" or "headers.Name" in a server's config. */
function configValue(config, key) {
  const dot = key.indexOf('.');
  return config?.[key.slice(0, dot)]?.[key.slice(dot + 1)];
}

/** The loser of a name clash says what it loses to. */
function LosesTo({ item, ctx, home }) {
  const b = item.beatenBy;
  if (!b) return null;
  return html`<div class="beaten">
    Loses to the same name in <${Scope} scope=${b.scope} />
    <${PathRef} path=${b.path} display=${b.display} ctx=${ctx} home=${home} />
  </div>`;
}

/** The winner of a name clash lists what it beats. */
function Overrides({ item, ctx, home }) {
  if (!item.shadows?.length) return null;
  return html`${item.shadows.map(
    (s, i) => html`<div class="beaten" key=${i}>
      Wins over the same name in <${Scope} scope=${s.scope} />
      <${PathRef} path=${s.path} display=${s.display} ctx=${ctx} home=${home} />
    </div>`,
  )}`;
}

function McpActions({ item, ctx }) {
  if (isClaudeJson(item.path)) {
    return html`<span class="tag hm-ro" tabindex="0" data-tip="contextmap only reads ~/.claude.json. Change these servers with claude mcp in your terminal.">read-only</span>`;
  }
  if (!EDITABLE.has(item.scope) || item.plugin || item.readOnly || !item.path?.endsWith('.json')) return null;
  const c = item.repo ? { ...ctx, repo: item.repo } : ctx;
  return html`<button class="small ghost" title="Edit this file as JSON" onClick=${() => openEditor(c, item.path)}>JSON</button>`;
}

function McpRow({ item, ctx, home, all }) {
  const inactive = item.status && item.status !== 'active';
  const c = item.config ?? {};
  const run = runTarget(c);
  return html`<div class="row hm-row ${inactive ? 'inactive' : ''}">
    <div class="row-main">
      <div class="row-line">
        <span class="row-name">${item.name}</span>
        <span class="tag mono" tabindex="0" data-tip="How Claude Code talks to the server. stdio starts a local program. http and sse connect to a URL.">${item.transport}</span>
        <${Scope} scope=${item.scope} />
        <${PluginTag} plugin=${item.plugin} />
        <${Status} status=${item.status} note=${item.statusNote} />
        ${all && html`<${RepoTag} repo=${item.repo} />`}
      </div>
      ${run && html`<pre class="hm-code"><code><${MaskedText} text=${run} label=${c.url ? 'URL' : 'command'} /></code></pre>`}
      ${item.secretKeys?.length > 0 &&
      html`<div class="hm-secrets">
        ${item.secretKeys.map(
          (k) => html`<span class="hm-secret" key=${k}><span class="mono faint">${k}</span><${Hidden} value=${configValue(c, k)} label=${k} /></span>`,
        )}
      </div>`}
      ${item.statusNote && !item.beatenBy && html`<div class="row-note">${item.statusNote}</div>`}
      <${LosesTo} item=${item} ctx=${ctx} home=${home} />
      <${Overrides} item=${item} ctx=${ctx} home=${home} />
      <${HmSource} item=${item} ctx=${ctx} home=${home} />
    </div>
    <div class="row-side"><${McpActions} item=${item} ctx=${ctx} /></div>
  </div>`;
}

function McpBlock({ items, target, scope, ctx, home, level }) {
  const all = target === 'all';
  const empty =
    scope !== 'all'
      ? 'No MCP servers in this scope. Pick All scopes to see the others.'
      : 'No MCP servers here. Add one with claude mcp add, or put a .mcp.json in a repo to share it with the team.';
  return html`<div class="hm-block">
    <${SectionHead} level=${level} title="MCP servers" count=${items.length} explain="Connections to external tools. Each running server adds its tool list to the context. That cost is not counted here." />
    <${RepoGroups}
      items=${items}
      all=${all}
      empty=${empty}
      render=${(group) => html`<div class="group"><div class="rows">
        <${Paged} items=${[...group].sort((a, b) => a.name.localeCompare(b.name))} render=${(m) => html`<${McpRow} key=${m.id} item=${m} ctx=${ctx} home=${home} all=${false} />`} />
      </div></div>`}
    />
  </div>`;
}

// ---------------------------------------------------------------------------

export function HooksMcpSection({ target, scope, ctx, embedded }) {
  const { data, error } = useSections(target);
  if (error) return html`<${ErrorBox} error=${error} />`;
  if (!data) return html`<div class="loading">Loading…</div>`;
  const s = data.sections;
  const hooks = s.hooks.filter((i) => matchesScope(i, scope));
  const mcp = s.mcp.filter((i) => matchesScope(i, scope));
  const home = homeOf([...s.mcp, ...s.settings, ...s.instructions]);
  const c = safeCtx(ctx);
  return html`<div class="hm ${embedded ? 'hm-embedded' : ''}">
    ${embedded && html`<${SectionHead} title="Hooks & MCP" count=${hooks.length + mcp.length} explain="Hooks run commands on events. MCP servers give Claude extra tools." />`}
    <${HooksBlock} items=${hooks} settings=${s.settings} target=${target} scope=${scope} ctx=${c} home=${home} level=${embedded ? 3 : 2} />
    <${McpBlock} items=${mcp} target=${target} scope=${scope} ctx=${c} home=${home} level=${embedded ? 3 : 2} />
  </div>`;
}
