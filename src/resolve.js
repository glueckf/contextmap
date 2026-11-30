// Resolve: given the discovered model and one repo, work out what a Claude
// started in that repo actually gets, where each piece comes from, and what
// was overridden. The merge and precedence rules come from claude-code.js.

import {
  SCOPES,
  SETTINGS_ORDER,
  mergeKind,
  SKILL_PRECEDENCE,
  AGENT_PRECEDENCE,
  COMMAND_PRECEDENCE,
  MCP_PRECEDENCE,
  SKILL_DESCRIPTION_MAX_CHARS,
  MODES_IGNORED_IN_PROJECT,
  SETTING_HELP,
  SECRET_NAME,
  projectMcpApproval,
} from './claude-code.js';
import { estimateTokens } from './tokens.js';
import { displayPath } from './fsx.js';

// ---------------------------------------------------------------------------
// Settings merging
// ---------------------------------------------------------------------------

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function mergeValue(a, b, keyPath) {
  const kind = mergeKind(b, keyPath);
  if (kind === 'concat' && Array.isArray(a)) {
    const out = [...a];
    for (const v of b) if (!out.some((x) => same(x, v))) out.push(v);
    return out;
  }
  if (kind === 'merge' && isObj(a)) {
    const out = { ...a };
    for (const [k, v] of Object.entries(b)) {
      const sub = keyPath ? `${keyPath}.${k}` : k;
      out[k] = k in out ? mergeValue(out[k], v, sub) : v;
    }
    return out;
  }
  return b;
}

/** Leaves of a settings object: plain values and whole lists, with their dotted key path. */
function leaves(obj, prefix = '', out = []) {
  for (const [k, v] of Object.entries(obj ?? {})) {
    const keyPath = prefix ? `${prefix}.${k}` : k;
    if (mergeKind(v, keyPath) === 'merge') leaves(v, keyPath, out);
    else out.push({ key: keyPath, value: v });
  }
  return out;
}

function getPath(obj, keyPath) {
  let cur = obj;
  for (const part of keyPath.split('.')) {
    if (!isObj(cur) || !(part in cur)) return undefined;
    cur = cur[part];
  }
  return cur;
}

/**
 * The settings layers that apply in a repo, lowest precedence first.
 * Managed drop-ins come after managed-settings.json, as Claude Code merges them.
 */
export function settingsLayers(model, repo) {
  const layers = [];
  const add = (file) => {
    if (file?.exists && file.data && !file.error) layers.push(file);
  };
  add(model.global.settings);
  if (repo) {
    add(repo.project.settings);
    add(repo.local.settings);
  }
  for (const m of model.managed?.settings ?? []) add(m);
  layers.sort((a, b) => SETTINGS_ORDER.indexOf(a.scope) - SETTINGS_ORDER.indexOf(b.scope));
  return layers;
}

/**
 * Merge settings layers.
 * Returns { effective, rows }. Each row is one setting key with every value
 * that was set for it, and which one wins.
 */
export function mergeSettings(layers) {
  let effective = {};
  for (const layer of layers) effective = mergeValue(effective, layer.data, '');

  const byKey = new Map();
  for (const layer of layers) {
    for (const { key, value } of leaves(layer.data)) {
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push({ scope: layer.scope, path: layer.path, display: layer.display, value });
    }
  }
  const rows = [];
  for (const [key, values] of byKey) {
    const eff = getPath(effective, key);
    const kind = Array.isArray(eff) && mergeKind(eff, key) === 'concat' ? 'concat' : 'override';
    let winnerIndex = -1;
    if (kind === 'override') {
      for (let i = values.length - 1; i >= 0; i--) {
        if (same(values[i].value, eff)) {
          winnerIndex = i;
          break;
        }
      }
    }
    rows.push({
      key,
      effective: eff,
      merge: kind,
      values: values.map((v, i) => ({
        ...v,
        status: kind === 'concat' ? 'combined' : i === winnerIndex ? 'wins' : 'overridden',
        // Overridden by an identical value: harmless, but a repeat.
        sameAsWinner: kind !== 'concat' && i !== winnerIndex && same(v.value, eff),
      })),
    });
  }
  return { effective, rows };
}

// ---------------------------------------------------------------------------
// Permissions
// ---------------------------------------------------------------------------

export function parseRule(rule) {
  const m = String(rule).match(/^([^(]+?)(?:\((.*)\))?$/);
  if (!m) return { tool: String(rule), spec: null };
  return { tool: m[1].trim(), spec: m[2] ?? null };
}

/** Does deny rule `d` block everything that rule `r` would allow? Simple cases only. */
export function denyCovers(d, r) {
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

function permissionItems(layers) {
  const items = [];
  for (const layer of layers) {
    const perms = layer.data.permissions ?? {};
    for (const list of ['deny', 'ask', 'allow']) {
      for (const rule of Array.isArray(perms[list]) ? perms[list] : []) {
        items.push({ kind: 'permission', list, rule: String(rule), name: String(rule), scope: layer.scope, path: layer.path, display: layer.display });
      }
    }
  }
  for (const item of items) {
    const sameRule = items.filter((o) => o !== item && o.rule === item.rule);
    item.duplicates = sameRule.filter((o) => o.list === item.list).map((o) => ({ scope: o.scope, path: o.path, display: o.display }));
    if (item.list === 'allow' || item.list === 'ask') {
      const blocker = items.find((o) => o.list === 'deny' && denyCovers(o.rule, item.rule));
      if (blocker) {
        item.status = 'overridden';
        item.statusNote = `Blocked by the deny rule "${blocker.rule}" (${SCOPES[blocker.scope].label}). Deny rules win over allow rules from any scope.`;
        item.beatenBy = { rule: blocker.rule, list: 'deny', scope: blocker.scope, path: blocker.path, display: blocker.display };
      }
    }
    if (item.list === 'allow' && !item.status) {
      const asker = items.find((o) => o.list === 'ask' && o.rule === item.rule);
      if (asker) {
        item.status = 'overridden';
        item.statusNote = `Also listed under "ask" (${SCOPES[asker.scope].label}). Ask is checked before allow, so Claude will still ask.`;
        item.beatenBy = { rule: asker.rule, list: 'ask', scope: asker.scope, path: asker.path, display: asker.display };
      }
    }
    if (!item.status) item.status = 'active';
    if (item.list === 'allow' && item.scope === 'project' && item.status === 'active') {
      item.statusNote = 'Applies once you have accepted the workspace trust dialog for this repo.';
    }
  }
  return items;
}

// ---------------------------------------------------------------------------
// Hooks
// ---------------------------------------------------------------------------

function hookEntries(hooks, scope, path, display, extra = {}) {
  const out = [];
  for (const [event, groups] of Object.entries(hooks ?? {})) {
    for (const group of Array.isArray(groups) ? groups : []) {
      for (const h of Array.isArray(group?.hooks) ? group.hooks : []) {
        out.push({
          kind: 'hook',
          event,
          matcher: group.matcher ?? null,
          type: h.type ?? 'command',
          command: h.command ?? h.url ?? h.prompt ?? '',
          name: `${event}${group.matcher ? ` (${group.matcher})` : ''}`,
          scope,
          path,
          display,
          ...extra,
        });
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Name collisions (skills, agents, commands, MCP servers)
// ---------------------------------------------------------------------------

/**
 * Mark items that lose a name collision. `order` lists scopes from highest
 * priority to lowest.
 */
function applyPrecedence(items, order, what) {
  const byName = new Map();
  for (const item of items) {
    if (!byName.has(item.name)) byName.set(item.name, []);
    byName.get(item.name).push(item);
  }
  for (const group of byName.values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => rankIn(order, a.scope) - rankIn(order, b.scope));
    const [winner, ...losers] = group;
    for (const l of losers) {
      l.status = 'shadowed';
      l.statusNote = `${/^[aeiouAEIOU]|^MCP/.test(what) ? 'An' : 'A'} ${what} with the same name in ${SCOPES[winner.scope].label.toLowerCase()} (${winner.display}) wins.`;
      l.beatenBy = { scope: winner.scope, path: winner.path, display: winner.display };
    }
    winner.shadows = losers.map((l) => ({ scope: l.scope, path: l.path, display: l.display }));
  }
}

function rankIn(order, scope) {
  const i = order.indexOf(scope);
  return i === -1 ? order.length : i;
}

// ---------------------------------------------------------------------------
// Glob matching for claudeMdExcludes
// ---------------------------------------------------------------------------

export function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      re += '.*';
      i++;
      if (glob[i + 1] === '/') i++;
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

function excludedBy(filePath, patterns) {
  for (const p of patterns ?? []) {
    try {
      if (globToRegExp(String(p)).test(filePath)) return String(p);
    } catch {
      /* ignore broken patterns */
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Repo view
// ---------------------------------------------------------------------------

const scopeLabel = (s) => SCOPES[s]?.label ?? s;

function memoryItem(mem, status, note) {
  return {
    kind: 'memory',
    id: `memory:${mem.path}`,
    name: mem.subfolder ? `${mem.subfolder}/${mem.path.split(/[\\/]/).pop()}` : mem.display,
    scope: mem.scope,
    path: mem.path,
    display: mem.display,
    tokens: mem.totalTokens,
    ownTokens: mem.tokens,
    imports: mem.imports.map(({ text, ...rest }) => rest),
    conditionalPaths: mem.conditionalPaths ?? null,
    status,
    statusNote: note ?? null,
  };
}

function listingTokens(name, description) {
  return estimateTokens(`- ${name}: ${String(description ?? '').slice(0, SKILL_DESCRIPTION_MAX_CHARS)}\n`);
}

/** Plugins that are switched on in this repo and installed for it. */
export function activePlugins(model, repo, effective) {
  const enabled = effective.enabledPlugins ?? {};
  const out = [];
  const installs = model.global.plugins?.installs ?? [];
  for (const [key, on] of Object.entries(enabled)) {
    const install = installs.find((i) => i.key === key && (i.scope === 'user' || !repo || i.projectPath === repo.path)) ?? null;
    const components = install?.installPath ? model.pluginComponents?.[install.installPath] ?? null : null;
    out.push({ key, enabled: on === true, install, components });
  }
  return out;
}

/**
 * Every instruction file that applies to a Claude started in `repo`, in the
 * order Claude Code loads them: managed, global CLAUDE.md and rules, parent
 * folders (outermost first), the repo's CLAUDE.md and rules, then
 * CLAUDE.local.md. Path-specific rules and subfolder CLAUDE.md files come
 * last, because they only load later in a session.
 * Not in the docs: the order was read from the Claude Code 2.1.332 binary,
 * which loads the user files, then walks folders from the outermost one
 * down to the working folder.
 *
 * Returns [{ mem, status, note }] where status is active, disabled
 * (claudeMdExcludes), conditional or on-demand. `mem` is the raw discovery
 * object, including the text of the file and its imports.
 */
export function instructionFiles(model, repo, effective = null) {
  if (!effective) effective = mergeSettings(settingsLayers(model, repo)).effective;
  const excludes = Array.isArray(effective.claudeMdExcludes) ? effective.claudeMdExcludes : [];
  const startup = [
    ...(model.managed?.claudeMd ?? []),
    ...model.global.claudeMd,
    ...model.global.rules,
    ...(repo?.parents ?? []),
    ...(repo?.project.claudeMd ?? []),
    ...(repo?.project.rules ?? []),
    ...(repo?.local.claudeMd ?? []),
  ];
  const now = [];
  const later = [];
  for (const mem of startup) {
    const ex = mem.scope !== 'managed' ? excludedBy(mem.path, excludes) : null;
    if (ex) now.push({ mem, status: 'disabled', note: `Skipped because of claudeMdExcludes "${ex}".` });
    else if (mem.conditionalPaths) later.push({ mem, status: 'conditional', note: `Loaded when Claude works with files matching ${mem.conditionalPaths.join(', ')}.` });
    else now.push({ mem, status: 'active', note: null });
  }
  for (const mem of repo?.subfolders.memories ?? []) later.push({ mem, status: 'on-demand', note: `Loaded when Claude works in ${mem.subfolder}/.` });
  return [...now, ...later];
}

/**
 * Everything that applies to a Claude started in `repo`.
 * Pass repo = null for the global layer on its own.
 *
 * Returns { buckets: { always, onDemand, access }, totals, settings, effective, overrides }.
 */
export function resolveRepo(model, repo) {
  const layers = settingsLayers(model, repo);
  const { effective, rows } = mergeSettings(layers);
  const plugins = activePlugins(model, repo, effective);
  const livePlugins = plugins.filter((p) => p.enabled && p.components);

  // --- Instructions -------------------------------------------------------
  const files = instructionFiles(model, repo, effective);
  const instructions = files.filter((f) => f.status === 'active' || f.status === 'disabled').map((f) => ({ ...memoryItem(f.mem, f.status, f.note), ...(f.status === 'disabled' ? { tokens: 0 } : {}) }));
  const conditional = files.filter((f) => f.status === 'conditional').map((f) => memoryItem(f.mem, f.status, f.note));
  const subfolderMemories = files.filter((f) => f.status === 'on-demand').map((f) => memoryItem(f.mem, f.status, f.note));

  // --- Skills, commands, agents ------------------------------------------
  const skills = [
    ...(model.managed?.skills ?? []),
    ...model.global.skills,
    ...(repo?.project.skills ?? []),
    ...livePlugins.flatMap((p) => p.components.skills),
  ].map((s) => ({ ...s, id: `skill:${s.path}`, status: 'active' }));
  applyPrecedence(skills, SKILL_PRECEDENCE, 'skill');

  const commands = [...model.global.commands, ...(repo?.project.commands ?? []), ...livePlugins.flatMap((p) => p.components.commands)].map((c) => ({
    ...c,
    id: `command:${c.path}`,
    status: 'active',
  }));
  applyPrecedence(commands, COMMAND_PRECEDENCE, 'command');
  for (const c of commands) {
    const skill = skills.find((s) => s.name === c.name && s.status === 'active');
    if (skill && c.status === 'active') {
      c.status = 'shadowed';
      c.statusNote = `A skill with the same name wins (${skill.display}).`;
      c.beatenBy = { scope: skill.scope, path: skill.path, display: skill.display };
    }
  }

  const agents = [...(model.managed?.agents ?? []), ...(repo?.project.agents ?? []), ...model.global.agents, ...livePlugins.flatMap((p) => p.components.agents)].map((a) => ({
    ...a,
    id: `agent:${a.path}`,
    status: a.invalid ? 'disabled' : 'active',
    statusNote: a.invalid,
  }));
  applyPrecedence(
    agents.filter((a) => !a.invalid),
    AGENT_PRECEDENCE,
    'subagent',
  );

  const listing = (item) => {
    const hidden = item.kind !== 'agent' && item.modelInvocable === false;
    return {
      ...item,
      tokens: item.status === 'active' && !hidden ? listingTokens(item.name, item.description) : 0,
      statusNote: hidden && item.status === 'active' ? `Not listed for Claude (disable-model-invocation). Only runs when you type /${item.name}.` : item.statusNote ?? null,
    };
  };

  // --- MCP servers --------------------------------------------------------
  const managedMcp = model.managed?.mcpServers ?? [];
  let mcp = [
    ...managedMcp,
    ...(repo?.local.mcpServers ?? []),
    ...(repo?.project.mcpServers ?? []),
    ...model.global.mcpServers,
    ...livePlugins.flatMap((p) => p.components.mcpServers),
  ].map((m) => ({ ...m, id: `mcp:${m.scope}:${m.name}:${m.path}`, status: 'active', statusNote: null }));
  applyPrecedence(
    mcp.filter((m) => m.scope !== 'managed' && m.scope !== 'plugin'),
    MCP_PRECEDENCE,
    'MCP server',
  );
  for (const m of mcp) {
    if (managedMcp.length && m.scope !== 'managed') {
      m.status = 'disabled';
      m.statusNote = 'Your organisation\'s managed-mcp.json takes exclusive control of MCP servers.';
    } else if (m.scope === 'project' && m.status === 'active') {
      const approval = projectMcpApproval(m.name, effective);
      if (approval === 'disabled') {
        m.status = 'disabled';
        m.statusNote = 'Rejected in disabledMcpjsonServers.';
      } else if (approval === 'needs-approval') {
        m.status = 'needs-approval';
        m.statusNote = 'Claude Code asks you to approve this server the first time. It is not running until you do.';
      }
    }
    m.secretKeys = secretKeysOf(m.config);
  }

  // --- Hooks ---------------------------------------------------------------
  const hooksOff = effective.disableAllHooks === true;
  const hooks = [
    ...layers.flatMap((l) => hookEntries(l.data.hooks, l.scope, l.path, l.display)),
    ...livePlugins.flatMap((p) => (p.components.hooks ? hookEntries(p.components.hooks.hooks, 'plugin', p.components.hooks.path, displayPath(p.components.hooks.path, model.home), { plugin: p.key }) : [])),
  ].map((h, i, all) => ({
    ...h,
    // Numbered within its file, so the same hook gets the same id in every repo.
    id: `hook:${h.path}:${all.slice(0, i).filter((o) => o.path === h.path).length}`,
    status: hooksOff && h.scope !== 'managed' ? 'disabled' : 'active',
    statusNote: hooksOff && h.scope !== 'managed' ? 'All hooks are switched off by disableAllHooks.' : null,
  }));

  // --- Permissions -----------------------------------------------------------
  const permissions = permissionItems(layers).map((p, i) => ({ ...p, id: `perm:${p.path}:${p.list}:${i}` }));

  // --- Plain settings, env vars, plugins -----------------------------------
  const special = (key) => /^permissions\.(allow|deny|ask)$/.test(key) || key === 'hooks' || key.startsWith('hooks.') || key.startsWith('env.') || key.startsWith('enabledPlugins.');
  const settingRows = rows
    .filter((r) => !special(r.key))
    .map((r) => {
      const row = { ...r, kind: 'setting', id: `setting:${r.key}`, name: r.key, help: SETTING_HELP[r.key] ?? null };
      let winner = r.values.find((v) => v.status === 'wins') ?? r.values[r.values.length - 1];
      if (r.key === 'permissions.defaultMode' && MODES_IGNORED_IN_PROJECT.has(r.effective) && (winner.scope === 'project' || winner.scope === 'local')) {
        // Claude Code ignores this mode from repo files and uses the next
        // value down. Mark it that way, so "wins" points at the real value.
        const ignored = (v) => (v.scope === 'project' || v.scope === 'local') && MODES_IGNORED_IN_PROJECT.has(v.value);
        const rank = (v) => SETTINGS_ORDER.indexOf(v.scope);
        const fallback = [...r.values].filter((v) => !ignored(v)).sort((a, b) => rank(b) - rank(a))[0] ?? null;
        row.values = r.values.map((v) => ({ ...v, status: ignored(v) ? 'ignored' : v === fallback ? 'wins' : 'overridden', sameAsWinner: fallback ? v !== fallback && v.value === fallback.value : false }));
        row.statusNote = `"${r.effective}" is ignored when it comes from project or local settings. ${fallback ? `Claude Code uses "${fallback.value}" from ${SCOPES[fallback.scope].label.toLowerCase()} instead.` : 'Claude Code falls back to its default mode.'}`;
        row.effective = fallback ? fallback.value : 'default';
        if (fallback) winner = fallback;
      }
      row.scope = winner.scope;
      row.path = winner.path;
      row.display = winner.display;
      row.status = 'active';
      return row;
    })
    .sort((a, b) => a.key.localeCompare(b.key));

  const env = rows
    .filter((r) => r.key.startsWith('env.'))
    .map((r) => {
      const name = r.key.slice(4);
      const winner = r.values.find((v) => v.status === 'wins') ?? r.values[r.values.length - 1];
      return { ...r, kind: 'env', id: `env:${name}`, name, secret: SECRET_NAME.test(name), scope: winner.scope, path: winner.path, display: winner.display, status: 'active' };
    });

  const pluginItems = plugins.map((p) => {
    const row = rows.find((r) => r.key === `enabledPlugins.${p.key}`);
    const winner = row?.values.find((v) => v.status === 'wins');
    return {
      kind: 'plugin',
      id: `plugin:${p.key}`,
      name: p.key,
      scope: winner?.scope ?? 'user',
      path: winner?.path ?? null,
      display: winner?.display ?? null,
      values: row?.values ?? [],
      status: !p.enabled ? 'disabled' : p.components ? 'active' : 'missing',
      statusNote: !p.enabled ? 'Switched off.' : p.components ? null : repo ? 'Enabled, but not installed for this repo, so it does nothing.' : 'Enabled, but not installed, so it does nothing.',
      counts: p.components ? { skills: p.components.skills.length, agents: p.components.agents.length, commands: p.components.commands.length, mcp: p.components.mcpServers.length, hooks: p.components.hooks ? 1 : 0 } : null,
      description: p.components?.description ?? null,
    };
  });

  // --- Buckets ---------------------------------------------------------------
  const skillListing = skills.filter((s) => !s.subfolder).map(listing);
  const commandListing = commands.map(listing);
  const agentListing = agents.map(listing);
  const nestedSkills = (repo?.subfolders.skills ?? []).map((s) => ({ ...s, id: `skill:${s.path}`, status: 'on-demand', statusNote: `Available when Claude works in ${s.subfolder}/.`, tokens: null }));

  const mcpTools = mcp.map((m) => ({
    ...m,
    id: `mcptools:${m.id}`,
    tokens: null,
    tokensNote: 'Depends on the tools the server offers. contextmap does not connect to servers, so this is not counted.',
  }));

  const always = [
    { key: 'instructions', title: 'Instructions (CLAUDE.md and rules)', explain: 'Loaded in full at the start of every session.', items: instructions },
    { key: 'skills', title: 'Skill descriptions', explain: 'Only the name and description, so Claude knows the skill exists. The body loads when the skill is used.', items: skillListing },
    { key: 'commands', title: 'Command descriptions', explain: 'Legacy slash commands in .claude/commands. Listed like skills.', items: commandListing },
    { key: 'agents', title: 'Subagent descriptions', explain: 'Name and description, so Claude knows when to delegate.', items: agentListing },
    { key: 'mcp', title: 'MCP tool lists', explain: 'Each running MCP server adds its tool names and descriptions.', items: mcpTools },
  ];
  const onDemand = [
    {
      key: 'skillBodies',
      title: 'Skill bodies',
      explain: 'The full instructions of a skill, loaded when Claude or you use it.',
      items: [...skills.filter((s) => s.status === 'active').map((s) => ({ ...s, id: `body:${s.id}`, tokens: s.bodyTokens })), ...nestedSkills],
    },
    { key: 'agentBodies', title: 'Subagents', explain: 'Their prompt runs in a separate context when Claude delegates to them.', items: agents.filter((a) => a.status === 'active').map((a) => ({ ...a, id: `body:${a.id}`, tokens: a.bodyTokens })) },
    { key: 'commandBodies', title: 'Command bodies', explain: 'Loaded when the command runs.', items: commands.filter((c) => c.status === 'active').map((c) => ({ ...c, id: `body:${c.id}`, tokens: c.bodyTokens })) },
    { key: 'subfolders', title: 'Subfolder CLAUDE.md', explain: 'Loaded once Claude reads or edits files in that folder.', items: subfolderMemories },
    { key: 'conditional', title: 'Path-specific rules', explain: 'Rules with a paths filter. Loaded when Claude works with matching files.', items: conditional },
  ];
  const access = [
    { key: 'permissions', title: 'Permissions', explain: 'Checked in the order deny, ask, allow. Rules from all scopes add up.', items: permissions },
    { key: 'hooks', title: 'Hooks', explain: 'Commands that run on events. They cost no context, and they always run.', items: hooks },
    { key: 'mcpServers', title: 'MCP servers', explain: 'Connections to external tools.', items: mcp },
    { key: 'env', title: 'Environment variables', explain: 'Set for every session. A more specific scope wins per variable.', items: env },
    { key: 'plugins', title: 'Plugins', explain: 'Bundles of skills, agents, hooks and MCP servers.', items: pluginItems },
    { key: 'settings', title: 'Other settings', explain: 'A more specific scope wins. Lists are combined.', items: settingRows },
  ];

  const sum = (groups) => groups.flatMap((g) => g.items).reduce((n, i) => n + (typeof i.tokens === 'number' && i.status !== 'shadowed' ? i.tokens : 0), 0);
  const totals = {
    alwaysTokens: sum(always),
    instructionTokens: sum([always[0]]),
    listingTokens: sum(always.slice(1, 4)),
    mcpServersRunning: mcp.filter((m) => m.status === 'active').length,
  };

  // Settings set here that override a global value with a different one,
  // and settings that repeat the global value. Used by the overview graph.
  const overrides = rows.filter((r) => r.merge === 'override' && r.values.some((v) => v.scope === 'user' && v.status === 'overridden' && !v.sameAsWinner)).map((r) => r.key);
  const repeats = rows.filter((r) => r.merge === 'override' && r.values.some((v) => v.scope === 'user' && v.sameAsWinner)).map((r) => r.key);
  const shadowedGlobal = [...skills, ...agents, ...commands].filter((i) => i.scope === 'user' && i.status === 'shadowed').map((i) => `${i.kind}:${i.name}`);

  return { buckets: { always, onDemand, access }, totals, effective, settingsFiles: layers.map((l) => ({ scope: l.scope, path: l.path, display: l.display })), overrides, repeats, shadowedGlobal };
}

function secretKeysOf(config) {
  const out = [];
  for (const block of ['env', 'headers']) {
    for (const k of Object.keys(config?.[block] ?? {})) out.push(`${block}.${k}`);
  }
  return out;
}

export { scopeLabel };
