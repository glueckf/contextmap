// Sections: the same configuration resolve.js works out, regrouped by type
// for the type tabs (Instructions, Skills, Agents, Permissions, Settings,
// Hooks & MCP). Each view can be one repo, the global layer on its own, or
// all repos at once.
//
// In the "all repos" view every repo contributes only what it adds itself
// (its shared and personal files, its parent folders, plugins it enables).
// Global items appear once, not once per repo. Statuses like "overridden"
// are still worked out per repo, so they mean the same as in the repo view.

import path from 'node:path';
import { resolveRepo, instructionFiles } from './resolve.js';
import { findImportSpans } from './claude-code.js';
import { readOnlyReason } from './guard.js';

export const SECTION_KEYS = ['instructions', 'skills', 'commands', 'agents', 'permissions', 'hooks', 'mcp', 'env', 'settings', 'plugins'];

/** Where a skill, command or agent comes from, for the Yours / From plugins / Synced grouping. */
export function originOf(item) {
  if (item.plugin || item.scope === 'plugin') return 'plugin';
  if (item.readOnly && /[\\/]skills[\\/]synced[\\/]/.test(item.path ?? '')) return 'synced';
  return 'yours';
}

const repoRef = (repo) => (repo ? { id: repo.id, name: repo.name, display: repo.display } : null);

/**
 * Resolve one repo (or the global layer, repo = null) and regroup by type.
 * Returns { repo, totals, sections, settingsFiles }.
 */
export function sectionsFor(model, repo) {
  const view = resolveRepo(model, repo);
  const g = (bucket, key) => view.buckets[bucket].find((x) => x.key === key)?.items ?? [];
  const tag = (items) => items.map((i) => ({ ...i, repo: repoRef(repo), origin: ['skill', 'command', 'agent'].includes(i.kind) ? originOf(i) : undefined }));

  const nested = g('onDemand', 'skillBodies').filter((s) => s.status === 'on-demand');
  const sections = {
    instructions: tag([...g('always', 'instructions'), ...g('onDemand', 'conditional'), ...g('onDemand', 'subfolders')]),
    skills: tag([...g('always', 'skills'), ...nested]),
    commands: tag(g('always', 'commands')),
    agents: tag(g('always', 'agents')),
    permissions: tag(g('access', 'permissions')),
    hooks: tag(g('access', 'hooks')),
    mcp: tag(g('access', 'mcpServers')),
    env: tag(g('access', 'env')),
    settings: tag(g('access', 'settings')),
    plugins: tag(g('access', 'plugins')),
  };
  return { repo: repoRef(repo), totals: view.totals, sections, settingsFiles: view.settingsFiles };
}

/** True if an item (or one of its values) comes from the repo itself, not from the global layer. */
function addedByRepo(item) {
  const own = (s) => s === 'project' || s === 'local';
  if (own(item.scope)) return true;
  return (item.values ?? []).some((v) => own(v.scope));
}

/** Is an item in effect (or will be, later in the session)? */
const isLive = (item) => ['active', 'on-demand', 'conditional'].includes(item.status);

/**
 * Keeps one copy of an item that several repos share. The first copy that
 * is in effect wins, so a parent CLAUDE.md that one repo excludes still
 * shows as loaded under a repo where it does load.
 */
class SharedPlacement {
  constructor() {
    this.at = new Map();
  }
  note(key, list, index, locked = false) {
    this.at.set(key, { list, index, locked });
  }
  place(arr, key, list, item) {
    const prev = this.at.get(key);
    if (!prev) {
      this.note(key, list, arr.length);
      arr.push(item);
    } else if (!prev.locked && !isLive(arr[prev.index]) && isLive(item)) {
      arr[prev.index] = item;
    }
  }
}

/**
 * Every repo at once. Global items come first (repo: null), then what each
 * repo adds. Item ids are prefixed with the repo id, because the same
 * setting key can show up in several repos.
 */
export function sectionsAll(model) {
  const global = sectionsFor(model, null);
  const sections = Object.fromEntries(SECTION_KEYS.map((k) => [k, [...global.sections[k]]]));
  const shared = new SharedPlacement();
  for (const k of SECTION_KEYS) global.sections[k].forEach((i, n) => shared.note(`${k}:${i.path}:${i.id}`, k, n, true));
  for (const repo of model.repos) {
    const s = sectionsFor(model, repo);
    for (const k of SECTION_KEYS) {
      for (const item of s.sections[k]) {
        const isShared = item.scope === 'parent' || item.scope === 'plugin';
        if (!addedByRepo(item) && !isShared) continue;
        const tagged = { ...item, id: `${repo.id}:${item.id}` };
        // A parent CLAUDE.md or a plugin's skill can apply to many repos.
        // List it once, under the first repo where it is in effect.
        if (isShared) shared.place(sections[k], `${k}:${item.path}:${item.id}`, k, tagged);
        else sections[k].push(tagged);
      }
    }
  }
  return { repo: null, all: true, sections, repos: model.repos.map(repoRef) };
}

// ---------------------------------------------------------------------------
// Instructions with their imports expanded
// ---------------------------------------------------------------------------

/**
 * Split a CLAUDE.md into text and import segments. Each import is placed
 * right after the line it appears on, and carries the segments of the file
 * it pulls in. Duplicate and missing imports stay where they occur, flagged.
 *
 * `imports` is the flat list from discovery, where each entry says which
 * file it came `from`. A `@word` that isn't in that list is a mention, not
 * an import, and stays plain text.
 */
export function buildSegments(model, rootPath, rootText, imports) {
  const byFrom = new Map();
  for (const imp of imports ?? []) {
    if (!byFrom.has(imp.from)) byFrom.set(imp.from, []);
    byFrom.get(imp.from).push(imp);
  }

  function build(filePath, text) {
    const queue = [...(byFrom.get(filePath) ?? [])];
    const atLine = new Map();
    for (const span of findImportSpans(text)) {
      const i = queue.findIndex((q) => q.ref === span.ref);
      if (i === -1) continue;
      const [rec] = queue.splice(i, 1);
      if (!atLine.has(span.line)) atLine.set(span.line, []);
      atLine.get(span.line).push(rec);
    }
    const lines = String(text ?? '').split('\n');
    const out = [];
    let buf = [];
    const flush = () => {
      const t = buf.join('\n');
      if (t.trim()) out.push({ type: 'text', text: t });
      buf = [];
    };
    lines.forEach((line, n) => {
      buf.push(line);
      const recs = atLine.get(n);
      if (!recs) return;
      flush();
      for (const rec of recs) out.push(importSegment(rec));
    });
    flush();
    return out;
  }

  function importSegment(rec) {
    // ~/.claude.json holds account data and MCP credentials. Even when a
    // CLAUDE.md imports it, its content never leaves the server.
    const secret = path.basename(rec.path) === '.claude.json';
    const segments = !secret && rec.exists && !rec.duplicate && typeof rec.text === 'string' ? build(rec.path, rec.text) : [];
    const nestedTokens = segments.filter((s) => s.type === 'import').reduce((n, s) => n + s.totalTokens, 0);
    const reason = rec.exists ? readOnlyReason(model, rec.path) : null;
    return {
      type: 'import',
      ref: rec.ref,
      path: rec.path,
      display: rec.display ?? rec.path,
      level: rec.level,
      exists: rec.exists,
      duplicate: !!rec.duplicate,
      tokens: rec.tokens ?? 0,
      totalTokens: (rec.tokens ?? 0) + nestedTokens,
      editable: rec.exists && reason === null,
      readOnlyReason: reason,
      hidden: secret ? 'This file holds your account data and MCP credentials, so contextmap does not show it here.' : null,
      segments,
    };
  }

  return build(rootPath, rootText);
}

function instructionDoc(model, { mem, status, note }, repo) {
  const reason = readOnlyReason(model, mem.path);
  return {
    kind: 'memory',
    id: `${repo ? repo.id + ':' : ''}memory:${mem.path}`,
    name: mem.subfolder ? `${mem.subfolder}/${mem.path.split(/[\\/]/).pop()}` : mem.display,
    path: mem.path,
    display: mem.display,
    scope: mem.scope,
    status,
    statusNote: note,
    repo: repoRef(repo),
    subfolder: mem.subfolder ?? null,
    conditionalPaths: mem.conditionalPaths ?? null,
    ownTokens: mem.tokens,
    totalTokens: mem.totalTokens,
    text: mem.text,
    editable: reason === null,
    readOnlyReason: reason,
    segments: buildSegments(model, mem.path, mem.text, mem.imports),
  };
}

/** Flag imports that an earlier file in the same load order already pulled in. */
function markRepeatedImports(docs) {
  const firstSeen = new Map();
  const walk = (segments, owner) => {
    for (const s of segments) {
      if (s.type !== 'import' || !s.exists || s.duplicate) continue;
      const prev = firstSeen.get(s.path);
      if (prev && prev !== owner) s.alsoImportedBy = prev;
      else firstSeen.set(s.path, owner);
      walk(s.segments, owner);
    }
  };
  for (const d of docs) if (d.status === 'active') walk(d.segments, d.display);
}

/**
 * Instruction files for the Instructions tab.
 * target: a repo object, null for the global layer, or 'all'.
 * For a repo, the files are in load order, so the frontend can show them
 * concatenated as "What Claude reads".
 */
export function instructionDocs(model, target) {
  if (target !== 'all') {
    const docs = instructionFiles(model, target).map((f) => instructionDoc(model, f, target));
    markRepeatedImports(docs);
    return { repo: repoRef(target), docs };
  }
  const docs = instructionFiles(model, null).map((f) => instructionDoc(model, f, null));
  const shared = new SharedPlacement();
  for (const repo of model.repos) {
    for (const f of instructionFiles(model, repo)) {
      const s = f.mem.scope;
      if (s === 'user' || s === 'managed') continue;
      if (s === 'parent') shared.place(docs, f.mem.path, 'docs', instructionDoc(model, f, repo));
      else docs.push(instructionDoc(model, f, repo));
    }
  }
  return { repo: null, all: true, docs, repos: model.repos.map(repoRef) };
}
