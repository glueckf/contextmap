// Planning: turn an edit request from the page into concrete file changes,
// each with a before/after and a diff. Nothing is written here. The page
// shows the diff, and only after the user confirms does journal.js apply it.

import path from 'node:path';
import fsp from 'node:fs/promises';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { structuredPatch } from 'diff';
import { userPaths, projectPaths, WRITABLE_SCOPES, PERMISSION_LISTS, SECRET_NAME } from '../claude-code.js';
import { sha, displayPath, exists, listDir } from '../fsx.js';
import { buildFrontmatterFile, parseFrontmatter } from '../frontmatter.js';
import { HttpError } from '../errors.js';
import { validateSettings } from './validate.js';

/** Skill and agent names: lowercase letters, digits and hyphens. */
const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;

// ---------------------------------------------------------------------------
// Where things go for a given scope
// ---------------------------------------------------------------------------

function repoOf(model, repoId) {
  const repo = model.repos.find((r) => r.id === repoId);
  if (!repo) throw new HttpError(400, 'Pick a repo for this scope.');
  return repo;
}

/**
 * The file or folder a new thing goes into.
 * kind: 'claudeMd' | 'settings' | 'skillsDir' | 'agentsDir'
 */
export function targetPath(model, { kind, scope, repoId }) {
  if (!WRITABLE_SCOPES.includes(scope)) throw new HttpError(400, `Can't write to scope "${scope}".`);
  const u = userPaths(model.home);
  if (scope === 'user') {
    return { claudeMd: u.claudeMd, settings: u.settings, skillsDir: u.skillsDir, agentsDir: u.agentsDir }[kind];
  }
  const repo = repoOf(model, repoId);
  const p = projectPaths(repo.path);
  if (scope === 'project') {
    if (kind === 'claudeMd') return repo.project.claudeMd[0]?.path ?? p.claudeMd[0];
    return { settings: p.settings, skillsDir: p.skillsDir, agentsDir: p.agentsDir }[kind];
  }
  // scope === 'local'
  if (kind === 'claudeMd') return p.localClaudeMd;
  if (kind === 'settings') return p.localSettings;
  throw new HttpError(400, 'Claude Code has no personal, per-repo place for skills or agents. Pick "this repo, shared" or "everywhere".');
}

// ---------------------------------------------------------------------------
// Reading current state
// ---------------------------------------------------------------------------

async function current(file) {
  try {
    const buf = await fsp.readFile(file);
    return { exists: true, buf, text: buf.includes(0) ? null : buf.toString('utf8') };
  } catch {
    return { exists: false, buf: null, text: null };
  }
}

function detectIndent(text) {
  const m = text?.match(/^([ \t]+)"/m);
  return m ? m[1] : '  ';
}

async function readSettingsForEdit(file) {
  const cur = await current(file);
  if (!cur.exists || cur.text.trim() === '') return { cur, data: {}, indent: '  ' };
  try {
    const data = JSON.parse(cur.text);
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('not an object');
    return { cur, data, indent: detectIndent(cur.text) };
  } catch (e) {
    throw new HttpError(422, `${file} is not valid JSON (${e.message}). Fix it in the JSON editor first.`);
  }
}

// ---------------------------------------------------------------------------
// Building changes
// ---------------------------------------------------------------------------

function makeDiff(before, after, name) {
  if (before === null && after === null) return [];
  const p = structuredPatch(name, name, before ?? '', after ?? '', '', '', { context: 3 });
  if (!name.endsWith('.json')) return p.hunks;
  return p.hunks.map((h) => ({ ...h, lines: h.lines.map(maskSecretLine) }));
}

/**
 * The diff is only for reading. What gets written is the planned content,
 * so secret values can be hidden here: a JSON line like
 * `"GITHUB_TOKEN": "ghp_..."` shows as `"GITHUB_TOKEN": "••••••"`.
 */
function maskSecretLine(line) {
  return line.replace(/^([+\- ]\s*"([^"]+)"\s*:\s*)"(?:[^"\\]|\\.)*"/, (m, head, key) => (SECRET_NAME.test(key) ? `${head}"••••••"` : m));
}

/** Settings files get the settings checks. Other JSON (like .mcp.json) only has to parse. */
function isSettingsFile(file) {
  return /^(settings(\.local)?|managed-settings)\.json$/.test(path.basename(file)) || /[\\/]managed-settings\.d[\\/]/.test(file);
}

function validateJsonFile(file, content) {
  if (isSettingsFile(file)) return validateSettings(content);
  try {
    const v = JSON.parse(content);
    if (path.basename(file) === '.mcp.json') {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return { error: '.mcp.json must be a JSON object.', warnings: [] };
      if (v.mcpServers !== undefined && (typeof v.mcpServers !== 'object' || v.mcpServers === null || Array.isArray(v.mcpServers))) return { error: 'mcpServers must be an object of named servers.', warnings: [] };
    }
    return { error: null, warnings: [] };
  } catch (e) {
    return { error: `Invalid JSON: ${e.message}`, warnings: [] };
  }
}

/** One file change. `after` null means delete. */
async function change(model, file, after, extra = {}) {
  const cur = await current(file);
  const action = after === null ? 'delete' : cur.exists ? 'modify' : 'create';
  if (action === 'delete' && !cur.exists) throw new HttpError(404, `${displayPath(file, model.home)} doesn't exist.`);
  const binary = (cur.exists && cur.text === null) || (after && typeof after === 'object');
  const info = model.files[file];
  return {
    path: file,
    display: displayPath(file, model.home),
    scope: info?.scope ?? extra.scope ?? null,
    action,
    beforeHash: cur.exists ? sha(cur.buf) : null,
    after,
    binary,
    diff: binary ? [] : makeDiff(cur.text, after, path.basename(file)),
    ...extra,
  };
}

function settingsText(data, indent) {
  return JSON.stringify(data, null, indent) + '\n';
}

function setIn(obj, keys, value) {
  let cur = obj;
  for (const k of keys.slice(0, -1)) {
    if (!cur[k] || typeof cur[k] !== 'object' || Array.isArray(cur[k])) cur[k] = {};
    cur = cur[k];
  }
  if (value === undefined) delete cur[keys[keys.length - 1]];
  else cur[keys[keys.length - 1]] = value;
}

/** Remove empty objects left behind after deleting a key. */
function prune(obj, keys) {
  for (let i = keys.length - 1; i > 0; i--) {
    const parent = keys.slice(0, i).reduce((o, k) => o?.[k], obj);
    if (parent && typeof parent === 'object' && !Array.isArray(parent) && Object.keys(parent).length === 0) {
      setIn(obj, keys.slice(0, i), undefined);
    }
  }
}

function keyPath(key) {
  const keys = Array.isArray(key) ? key.map(String) : String(key ?? '').split('.');
  if (!keys.length || keys.some((k) => k === '')) throw new HttpError(400, 'The setting name is empty or malformed.');
  if (keys.some((k) => k === '__proto__' || k === 'constructor' || k === 'prototype')) throw new HttpError(400, 'Invalid setting name.');
  return keys;
}

/** Files of a skill folder, as [absolute path, relative path]. */
async function skillFiles(dir) {
  const out = [];
  async function walk(d) {
    for (const e of await listDir(d)) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.isFile()) out.push(p);
    }
  }
  await walk(dir);
  return out;
}

function gitIgnoreNote(model, file, scope) {
  if (scope !== 'local') return null;
  const repo = model.repos.find((r) => file.startsWith(r.path + path.sep));
  if (!repo?.isGit) return null;
  const r = spawnSync('git', ['check-ignore', '-q', file], { cwd: repo.path, timeout: 3000 });
  // 0 = ignored, 1 = not ignored, anything else = git couldn't tell us.
  if (r.status !== 1) return null;
  return `${path.basename(file)} is personal, but git doesn't ignore it in this repo. Add it to .gitignore so it isn't committed by accident.`;
}

// ---------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------

const ops = {
  /** Replace a file's content. Used by the CLAUDE.md, skill, agent and JSON editors. */
  async writeFile(model, op) {
    const file = op.path ?? targetPath(model, op.target);
    const content = String(op.content ?? '');
    const notes = [];
    if (file.endsWith('.json')) {
      const v = validateJsonFile(file, content);
      if (v.error) throw new HttpError(422, v.error);
      notes.push(...v.warnings);
    }
    const scope = model.files[file]?.scope ?? op.target?.scope;
    const ign = gitIgnoreNote(model, file, scope);
    if (ign) notes.push(ign);
    return { changes: [await change(model, file, content, { scope })], notes, summary: op.summary ?? `Edit ${path.basename(file)}` };
  },

  /** Add or remove one permission rule in one settings file. */
  async permission(model, op) {
    const file = op.path ?? targetPath(model, { kind: 'settings', scope: op.scope, repoId: op.repoId });
    if (!PERMISSION_LISTS.includes(op.list)) throw new HttpError(400, 'list must be allow, ask or deny.');
    const rule = String(op.rule ?? '').trim();
    if (!rule) throw new HttpError(400, 'The rule is empty.');
    if (!/^[A-Za-z_][\w-]*(\(.*\))?$/.test(rule) && !rule.startsWith('mcp__')) {
      throw new HttpError(400, `"${rule}" doesn't look like a permission rule. Examples: Bash(npm run test *), Read(./.env), WebFetch(domain:example.com), mcp__github.`);
    }
    const { data, indent } = await readSettingsForEdit(file);
    const list = Array.isArray(data.permissions?.[op.list]) ? [...data.permissions[op.list]] : [];
    if (op.action === 'add') {
      if (list.includes(rule)) throw new HttpError(409, `"${rule}" is already in ${op.list} in this file.`);
      list.push(rule);
      setIn(data, ['permissions', op.list], list);
    } else if (op.action === 'remove') {
      const i = list.indexOf(rule);
      if (i === -1) throw new HttpError(404, `"${rule}" is not in ${op.list} in this file.`);
      list.splice(i, 1);
      setIn(data, ['permissions', op.list], list.length ? list : undefined);
      prune(data, ['permissions', op.list]);
    } else throw new HttpError(400, 'action must be add or remove.');
    const scope = model.files[file]?.scope ?? op.scope;
    const notes = [gitIgnoreNote(model, file, scope)].filter(Boolean);
    return {
      changes: [await change(model, file, settingsText(data, indent), { scope })],
      notes,
      summary: `${op.action === 'add' ? 'Add' : 'Remove'} ${op.list} rule ${rule}`,
    };
  },

  /** Set or remove one key in one settings file. value is any JSON value. */
  async setSetting(model, op) {
    const file = op.path ?? targetPath(model, { kind: 'settings', scope: op.scope, repoId: op.repoId });
    const keys = keyPath(op.key);
    const { data, indent } = await readSettingsForEdit(file);
    if (op.unset) {
      setIn(data, keys, undefined);
      prune(data, keys);
    } else {
      if (op.value === undefined) throw new HttpError(400, 'Missing value.');
      setIn(data, keys, op.value);
    }
    const text = settingsText(data, indent);
    const v = validateSettings(text);
    if (v.error) throw new HttpError(422, v.error);
    const scope = model.files[file]?.scope ?? op.scope;
    const notes = [...v.warnings, gitIgnoreNote(model, file, scope)].filter(Boolean);
    return {
      changes: [await change(model, file, text, { scope })],
      notes,
      summary: op.unset ? `Remove ${keys.join('.')}` : `Set ${keys.join('.')}`,
    };
  },

  /** New skill: <skills>/<name>/SKILL.md. */
  async createSkill(model, op) {
    const name = String(op.name ?? '').trim();
    if (!NAME.test(name)) throw new HttpError(400, 'Skill names use lowercase letters, digits and hyphens, like "release-notes".');
    const dir = path.join(targetPath(model, { kind: 'skillsDir', scope: op.scope, repoId: op.repoId }), name);
    if (await exists(dir)) throw new HttpError(409, `A skill called "${name}" already exists there.`);
    if (!String(op.description ?? '').trim()) throw new HttpError(400, 'A description is needed. It is what Claude reads to decide when to use the skill.');
    const content = buildFrontmatterFile({ name, description: String(op.description).trim() }, op.body ?? `# ${name}\n\nDescribe the steps here.\n`);
    return { changes: [await change(model, path.join(dir, 'SKILL.md'), content, { scope: op.scope })], notes: [], summary: `Create skill ${name}` };
  },

  /** New subagent: <agents>/<name>.md. */
  async createAgent(model, op) {
    const name = String(op.name ?? '').trim();
    if (!NAME.test(name)) throw new HttpError(400, 'Agent names use lowercase letters, digits and hyphens, like "code-reviewer".');
    const file = path.join(targetPath(model, { kind: 'agentsDir', scope: op.scope, repoId: op.repoId }), `${name}.md`);
    if (await exists(file)) throw new HttpError(409, `An agent called "${name}" already exists there.`);
    if (!String(op.description ?? '').trim()) throw new HttpError(400, 'A description is needed. Claude Code skips agents without one.');
    const fm = { name, description: String(op.description).trim() };
    if (op.model) fm.model = String(op.model);
    if (op.tools) fm.tools = String(op.tools);
    const content = buildFrontmatterFile(fm, op.body ?? `You are ${name}. Describe what this agent does and how.\n`);
    return { changes: [await change(model, file, content, { scope: op.scope })], notes: [], summary: `Create agent ${name}` };
  },

  /** Delete a skill (its whole folder) or an agent or command file. */
  async delete(model, op) {
    const file = op.path;
    const info = model.files[file];
    if (!info || !['skill', 'agent', 'command'].includes(info.kind)) throw new HttpError(400, 'Only skills, agents and commands can be deleted here.');
    if (info.kind === 'skill') {
      const dir = path.dirname(file);
      const files = await skillFiles(dir);
      const changes = [];
      for (const f of files) changes.push(await change(model, f, null, { stopAt: path.dirname(dir), scope: info.scope }));
      return { changes, notes: files.length > 1 ? [`The skill folder has ${files.length} files. All of them are deleted.`] : [], summary: `Delete skill ${path.basename(dir)}` };
    }
    return { changes: [await change(model, file, null, { scope: info.scope })], notes: [], summary: `Delete ${info.kind} ${path.basename(file, '.md')}` };
  },

  /** Move a skill or agent between global and a repo (or between repos). */
  async move(model, op) {
    const file = op.path;
    const info = model.files[file];
    if (!info || !['skill', 'agent'].includes(info.kind)) throw new HttpError(400, 'Only skills and agents can be moved.');
    if (op.toScope === 'local') throw new HttpError(400, 'Claude Code has no personal, per-repo place for skills or agents.');
    if (info.kind === 'agent') {
      const dest = path.join(targetPath(model, { kind: 'agentsDir', scope: op.toScope, repoId: op.toRepoId }), path.basename(file));
      if (dest === file) throw new HttpError(400, 'It is already there.');
      if (await exists(dest)) throw new HttpError(409, `${displayPath(dest, model.home)} already exists.`);
      const text = (await current(file)).text;
      return {
        changes: [await change(model, dest, text, { scope: op.toScope }), await change(model, file, null, { scope: info.scope })],
        notes: [],
        summary: `Move agent ${path.basename(file, '.md')} to ${op.toScope === 'user' ? 'global' : 'a repo'}`,
      };
    }
    const dir = path.dirname(file);
    const name = path.basename(dir);
    const destDir = path.join(targetPath(model, { kind: 'skillsDir', scope: op.toScope, repoId: op.toRepoId }), name);
    if (destDir === dir) throw new HttpError(400, 'It is already there.');
    if (await exists(destDir)) throw new HttpError(409, `${displayPath(destDir, model.home)} already exists.`);
    const changes = [];
    for (const f of await skillFiles(dir)) {
      const cur = await current(f);
      const content = cur.text ?? { base64: cur.buf.toString('base64') };
      changes.push(await change(model, path.join(destDir, path.relative(dir, f)), content, { scope: op.toScope, stopAt: path.dirname(destDir) }));
    }
    for (const f of await skillFiles(dir)) changes.push(await change(model, f, null, { scope: info.scope, stopAt: path.dirname(dir) }));
    return { changes, notes: [], summary: `Move skill ${name} to ${op.toScope === 'user' ? 'global' : 'a repo'}` };
  },
};

/**
 * Build a plan for one operation.
 * Returns { id, summary, notes, changes } where each change has a diff.
 */
export async function planOperation(model, op, guard) {
  const fn = ops[op?.type];
  if (!fn) throw new HttpError(400, `Unknown operation "${op?.type}".`);
  const result = await fn(model, op);
  for (const c of result.changes) guard(c.path);
  if (result.changes.every((c) => c.action === 'modify' && c.diff.length === 0)) {
    throw new HttpError(409, 'Nothing changed. The file already looks like that.');
  }
  return { id: crypto.randomBytes(8).toString('hex'), createdAt: Date.now(), ...result };
}

/** Frontmatter helpers for the editor: read name/description from text. */
export function describe(text) {
  const fm = parseFrontmatter(text);
  return { data: fm.data, error: fm.error };
}
