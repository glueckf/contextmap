// Discovery: find repos below a folder and read every configuration layer
// into one plain model. The facts about *where* Claude Code looks come from
// claude-code.js. This file only does the reading.

import path from 'node:path';
import os from 'node:os';
import {
  userPaths,
  projectPaths,
  managedPaths,
  PROJECT_MARKERS,
  MEMORY_FILE_NAMES,
  MAX_IMPORT_DEPTH,
  findImports,
  resolveImport,
} from './claude-code.js';
import { readText, readJson, exists, isDir, isFile, listDir, sha, displayPath, isInside } from './fsx.js';
import { parseFrontmatter } from './frontmatter.js';
import { estimateTokens } from './tokens.js';

/** Folders we never descend into while looking for repos or subfolder CLAUDE.md files. */
const SKIP_DIRS = new Set([
  'node_modules', 'bower_components', 'vendor', 'venv', '.venv', 'env', '__pycache__', 'dist', 'build',
  'out', 'target', 'coverage', 'Library', 'Applications', 'site-packages', 'Pods', 'DerivedData',
]);

function skipDir(name) {
  return name.startsWith('.') || SKIP_DIRS.has(name);
}

/**
 * Build the full model.
 *
 * Args:
 *   options.root: folder to scan for repos (default: cwd).
 *   options.home: home folder (default: os.homedir()). Tests point this at a fixture.
 *   options.managedDir: override the managed settings folder. null disables it.
 *   options.depth: how many folder levels below root to search (default 4).
 *   options.all: also include git repos that have no Claude Code configuration.
 *
 * Returns { root, home, global, managed, repos, files, docs }.
 */
export async function discover(options = {}) {
  const home = path.resolve(options.home ?? os.homedir());
  const root = path.resolve(options.root ?? process.cwd());
  const depth = options.depth ?? 4;
  const ctx = { home, files: new Map(), pluginCache: new Map() };

  const managed = await readManaged(ctx, options.managedDir);
  const claudeJson = await readClaudeJson(ctx);
  const plugins = await readInstalledPlugins(ctx);
  const global = await readUserLayer(ctx, claudeJson);
  global.plugins = plugins;
  for (const install of plugins.installs) {
    if (install.installPath && (await isDir(install.installPath))) await readPluginComponents(ctx, install);
  }

  const repoDirs = await findRepos(root, { depth, all: !!options.all, home, claudeJson });
  const repos = await Promise.all(repoDirs.map((dir) => readRepo(ctx, dir, { claudeJson, root })));
  repos.sort((a, b) => a.name.localeCompare(b.name));

  return {
    root,
    rootDisplay: displayPath(root, home),
    home,
    global,
    managed,
    repos,
    files: Object.fromEntries(ctx.files),
    pluginComponents: Object.fromEntries(ctx.pluginCache),
  };
}

// ---------------------------------------------------------------------------
// Finding repos
// ---------------------------------------------------------------------------

async function hasClaudeConfig(dir, claudeJson) {
  for (const marker of PROJECT_MARKERS) {
    if (await exists(path.join(dir, marker))) return true;
  }
  const local = claudeJson?.data?.projects?.[dir];
  if (local && local.mcpServers && Object.keys(local.mcpServers).length > 0) return true;
  return false;
}

/**
 * Find project folders below root.
 *
 * A git repo is a project. A folder that isn't a repo but has Claude Code
 * config (a CLAUDE.md, a .claude/ folder, ...) is also a project, because
 * that's what Claude Code uses when you start it there. We stop descending
 * into a git repo, because anything below it belongs to that repo.
 * If root itself is a git repo, we only show root.
 */
export async function findRepos(root, { depth = 4, all = false, home, claudeJson } = {}) {
  const isGit = async (dir) => exists(path.join(dir, '.git'));
  const isProject = async (dir) => (await hasClaudeConfig(dir, claudeJson)) && dir !== home;

  if (await isGit(root)) return [root];
  const found = [];
  if (await isProject(root)) found.push(root);

  async function walk(dir, level) {
    if (level > depth) return;
    const entries = await listDir(dir);
    await Promise.all(
      entries.map(async (e) => {
        if (!e.isDirectory() || skipDir(e.name)) return;
        const child = path.join(dir, e.name);
        if (await isGit(child)) {
          if (all || (await hasClaudeConfig(child, claudeJson))) found.push(child);
          return;
        }
        if (await isProject(child)) found.push(child);
        await walk(child, level + 1);
      }),
    );
  }
  await walk(root, 1);
  // A non-git folder with config that contains repos (like ~/code with a
  // CLAUDE.md) acts as a parent for those repos. Showing it as a project of
  // its own would only add noise.
  const unique = [...new Set(found)];
  const gitDirs = new Set();
  for (const d of unique) if (await isGit(d)) gitDirs.add(d);
  return unique.filter((d) => gitDirs.has(d) || !unique.some((other) => other !== d && isInside(other, d)));
}

// ---------------------------------------------------------------------------
// Files and the file registry
// ---------------------------------------------------------------------------

/** Remember every file we looked at, so the server knows what may be opened or edited. */
function registerFile(ctx, filePath, info) {
  const prev = ctx.files.get(filePath);
  // Being imported from a CLAUDE.md doesn't change what a file is. Without
  // this, importing ~/.claude.json from a repo would relabel it as a repo
  // file. Repos are read in parallel, so this holds in either order.
  if (prev && info.kind === 'memory-import' && prev.kind !== 'memory-import') return;
  ctx.files.set(filePath, {
    path: filePath,
    display: displayPath(filePath, ctx.home),
    ...prev,
    ...info,
  });
}

// ---------------------------------------------------------------------------
// CLAUDE.md and rules
// ---------------------------------------------------------------------------

/**
 * Read one instruction file plus everything it imports.
 * Returns null if the file does not exist.
 */
async function readMemory(ctx, filePath, scope, extra = {}) {
  const text = await readText(filePath);
  if (text === null) return null;
  registerFile(ctx, filePath, { scope, kind: 'memory', exists: true, hash: sha(text), editable: scope !== 'managed' && scope !== 'plugin' });
  const imports = [];
  const seen = new Set([filePath]);
  async function follow(file, content, depthLeft, level) {
    for (const ref of findImports(content)) {
      const target = resolveImport(ref, file, ctx.home);
      const duplicate = seen.has(target);
      const body = duplicate ? null : await readText(target);
      if (body === null && !duplicate) {
        // Not a file: probably an @mention, not an import. Only report it
        // if it looks like a path, so "@Sergi" doesn't show up as broken.
        if (/[\\/.]/.test(ref)) imports.push({ ref, path: target, display: displayPath(target, ctx.home), from: file, level, exists: false, tokens: 0 });
        continue;
      }
      if (duplicate) {
        imports.push({ ref, path: target, display: displayPath(target, ctx.home), from: file, level, exists: true, duplicate: true, tokens: 0 });
        continue;
      }
      seen.add(target);
      registerFile(ctx, target, { scope, kind: 'memory-import', exists: true, hash: sha(body), editable: isInside(target, path.join(ctx.home, '.claude')) });
      imports.push({ ref, path: target, display: displayPath(target, ctx.home), from: file, level, exists: true, duplicate: false, tokens: estimateTokens(body), text: body });
      if (depthLeft > 1) await follow(target, body, depthLeft - 1, level + 1);
    }
  }
  await follow(filePath, text, MAX_IMPORT_DEPTH, 1);
  return {
    kind: 'memory',
    scope,
    path: filePath,
    display: displayPath(filePath, ctx.home),
    text,
    tokens: estimateTokens(text),
    imports,
    totalTokens: estimateTokens(text) + imports.reduce((n, i) => n + i.tokens, 0),
    ...extra,
  };
}

/** Rules: every .md file in a rules folder, recursively. `paths` frontmatter makes a rule conditional. */
async function readRules(ctx, dir, scope) {
  const out = [];
  async function walk(d) {
    for (const e of await listDir(d)) {
      const p = path.join(d, e.name);
      if (e.isDirectory() && !e.name.startsWith('.')) await walk(p);
      else if (e.isFile() && e.name.endsWith('.md')) {
        const mem = await readMemory(ctx, p, scope, { isRule: true });
        if (!mem) continue;
        const fm = parseFrontmatter(mem.text);
        const paths = fm.data.paths;
        mem.conditionalPaths = paths ? (Array.isArray(paths) ? paths.map(String) : String(paths).split(',').map((s) => s.trim())) : null;
        out.push(mem);
      }
    }
  }
  await walk(dir);
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

async function readSettings(ctx, filePath, scope, extra = {}) {
  const json = await readJson(filePath);
  registerFile(ctx, filePath, {
    scope,
    kind: 'settings',
    exists: !!json,
    hash: sha(json?.raw ?? ''),
    editable: scope === 'user' || scope === 'project' || scope === 'local',
  });
  return {
    kind: 'settings',
    scope,
    path: filePath,
    display: displayPath(filePath, ctx.home),
    exists: !!json,
    data: json?.data ?? null,
    error: json?.error ?? null,
    ...extra,
  };
}

// ---------------------------------------------------------------------------
// Skills, commands, agents
// ---------------------------------------------------------------------------

/**
 * Skills live in <dir>/<name>/SKILL.md. Some tools nest them one level
 * deeper (claude.ai synced skills use skills/synced/<id>/<name>/SKILL.md),
 * so we look up to three levels down.
 */
async function readSkills(ctx, dir, scope, extra = {}) {
  const out = [];
  async function walk(d, level) {
    if (level > 3) return;
    for (const e of await listDir(d)) {
      if (!e.isDirectory() || e.name.startsWith('.')) continue;
      const skillDir = path.join(d, e.name);
      const file = path.join(skillDir, 'SKILL.md');
      const text = await readText(file);
      if (text === null) {
        await walk(skillDir, level + 1);
        continue;
      }
      const fm = parseFrontmatter(text);
      // Skills synced from claude.ai live in skills/synced/. The sync
      // overwrites them, so editing them here would be pointless.
      const synced = path.relative(dir, file).split(path.sep)[0] === 'synced';
      registerFile(ctx, file, { scope, kind: 'skill', exists: true, hash: sha(text), editable: (scope === 'user' || scope === 'project') && !synced, readOnly: synced ? 'Synced from your claude.ai account. Change it there.' : undefined });
      const name = String(fm.data.name ?? e.name);
      const description = [fm.data.description, fm.data.when_to_use].filter(Boolean).map(String).join(' ');
      out.push({
        kind: 'skill',
        scope,
        name,
        description,
        path: file,
        dir: skillDir,
        display: displayPath(file, ctx.home),
        frontmatterError: fm.error,
        modelInvocable: fm.data['disable-model-invocation'] !== true,
        userInvocable: fm.data['user-invocable'] !== false,
        bodyTokens: estimateTokens(fm.body),
        nested: level > 1,
        readOnly: synced ? 'Synced from your claude.ai account. Change it there.' : null,
        ...extra,
      });
    }
  }
  await walk(dir, 1);
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Legacy commands: <dir>/**\/*.md. A subfolder becomes a namespace (frontend/test.md → frontend:test). */
async function readCommands(ctx, dir, scope, extra = {}) {
  const out = [];
  async function walk(d, prefix) {
    for (const e of await listDir(d)) {
      const p = path.join(d, e.name);
      if (e.isDirectory() && !e.name.startsWith('.')) await walk(p, [...prefix, e.name]);
      else if (e.isFile() && e.name.endsWith('.md')) {
        const text = await readText(p);
        if (text === null) continue;
        const fm = parseFrontmatter(text);
        registerFile(ctx, p, { scope, kind: 'command', exists: true, hash: sha(text), editable: scope === 'user' || scope === 'project' });
        const firstLine = fm.body.split('\n').find((l) => l.trim()) ?? '';
        out.push({
          kind: 'command',
          scope,
          name: [...prefix, e.name.replace(/\.md$/, '')].join(':'),
          description: String(fm.data.description ?? firstLine.replace(/^#+\s*/, '').slice(0, 200)),
          path: p,
          display: displayPath(p, ctx.home),
          frontmatterError: fm.error,
          modelInvocable: fm.data['disable-model-invocation'] !== true,
          bodyTokens: estimateTokens(fm.body),
          ...extra,
        });
      }
    }
  }
  await walk(dir, []);
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** A frontmatter value as plain text, or null. Lists are joined with commas. */
function asText(v) {
  if (v === undefined || v === null) return null;
  if (Array.isArray(v)) return v.map(String).join(', ');
  return typeof v === 'object' ? JSON.stringify(v) : String(v);
}

/** Subagents: <dir>/*.md with name and description frontmatter. Files missing either are skipped by Claude Code. */
async function readAgents(ctx, dir, scope, extra = {}) {
  const out = [];
  async function walk(d) {
    for (const e of await listDir(d)) {
      const p = path.join(d, e.name);
      if (e.isDirectory() && !e.name.startsWith('.')) await walk(p);
      else if (e.isFile() && e.name.endsWith('.md')) {
        const text = await readText(p);
        if (text === null) continue;
        const fm = parseFrontmatter(text);
        registerFile(ctx, p, { scope, kind: 'agent', exists: true, hash: sha(text), editable: scope === 'user' || scope === 'project' });
        const name = fm.data.name ? String(fm.data.name) : null;
        const description = fm.data.description ? String(fm.data.description) : '';
        out.push({
          kind: 'agent',
          scope,
          name: name ?? e.name.replace(/\.md$/, ''),
          description,
          path: p,
          display: displayPath(p, ctx.home),
          // Frontmatter can hold lists or maps. The page shows these as text.
          model: asText(fm.data.model),
          tools: asText(fm.data.tools),
          invalid: !name || !description ? 'Missing name or description in the frontmatter, so Claude Code skips this agent.' : null,
          frontmatterError: fm.error,
          bodyTokens: estimateTokens(fm.body),
          ...extra,
        });
      }
    }
  }
  await walk(dir);
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------------------
// MCP servers
// ---------------------------------------------------------------------------

function mcpList(servers, scope, file, home, extra = {}) {
  if (!servers || typeof servers !== 'object') return [];
  return Object.entries(servers).map(([name, config]) => ({
    kind: 'mcp',
    scope,
    name,
    config,
    transport: config?.type ?? (config?.url ? 'http' : 'stdio'),
    path: file,
    display: displayPath(file, home),
    ...extra,
  }));
}

async function readClaudeJson(ctx) {
  const file = userPaths(ctx.home).claudeJson;
  const json = await readJson(file);
  registerFile(ctx, file, { scope: 'user', kind: 'claude-json', exists: !!json, hash: sha(json?.raw ?? ''), editable: false });
  return json ? { path: file, data: json.data, error: json.error } : null;
}

// ---------------------------------------------------------------------------
// Plugins
// ---------------------------------------------------------------------------

async function readInstalledPlugins(ctx) {
  const file = userPaths(ctx.home).pluginsFile;
  const json = await readJson(file);
  const installs = [];
  const plugins = json?.data?.plugins ?? {};
  for (const [key, entries] of Object.entries(plugins)) {
    for (const entry of Array.isArray(entries) ? entries : [entries]) {
      installs.push({
        key,
        scope: entry.scope ?? 'user',
        projectPath: entry.projectPath ?? null,
        installPath: entry.installPath ?? null,
        version: entry.version ?? null,
      });
    }
  }
  return { file, installs };
}

/** Read the skills, commands, agents, hooks and MCP servers a plugin brings. Cached per install path. */
export async function readPluginComponents(ctx, install) {
  const dir = install.installPath;
  if (!dir) return null;
  if (ctx.pluginCache.has(dir)) return ctx.pluginCache.get(dir);
  const extra = { plugin: install.key };
  const pluginName = install.key.split('@')[0];
  const manifest = await readJson(path.join(dir, '.claude-plugin', 'plugin.json'));
  const skills = (await readSkills(ctx, path.join(dir, 'skills'), 'plugin', extra)).map((s) => ({ ...s, name: `${pluginName}:${s.name}` }));
  const commands = (await readCommands(ctx, path.join(dir, 'commands'), 'plugin', extra)).map((c) => ({ ...c, name: `${pluginName}:${c.name}` }));
  const agents = (await readAgents(ctx, path.join(dir, 'agents'), 'plugin', extra)).map((a) => ({ ...a, name: `${pluginName}:${a.name}` }));
  const hooksFile = path.join(dir, 'hooks', 'hooks.json');
  const hooksJson = await readJson(hooksFile);
  const mcpFile = path.join(dir, '.mcp.json');
  const mcpJson = await readJson(mcpFile);
  const mcpServers = [
    ...mcpList(mcpJson?.data?.mcpServers ?? (mcpJson?.data && !mcpJson.data.mcpServers ? mcpJson.data : null), 'plugin', mcpFile, ctx.home, extra),
    ...mcpList(manifest?.data?.mcpServers && typeof manifest.data.mcpServers === 'object' ? manifest.data.mcpServers : null, 'plugin', path.join(dir, '.claude-plugin', 'plugin.json'), ctx.home, extra),
  ];
  const components = {
    key: install.key,
    dir,
    description: manifest?.data?.description ?? null,
    skills,
    commands,
    agents,
    hooks: hooksJson?.data?.hooks ? { path: hooksFile, hooks: hooksJson.data.hooks } : null,
    mcpServers,
  };
  ctx.pluginCache.set(dir, components);
  return components;
}

// ---------------------------------------------------------------------------
// Layers
// ---------------------------------------------------------------------------

async function readManaged(ctx, managedDirOverride) {
  let paths;
  if (managedDirOverride === null) return null;
  if (managedDirOverride) {
    const d = path.resolve(managedDirOverride);
    paths = {
      dir: d,
      settings: path.join(d, 'managed-settings.json'),
      dropInDir: path.join(d, 'managed-settings.d'),
      claudeMd: path.join(d, 'CLAUDE.md'),
      mcpJson: path.join(d, 'managed-mcp.json'),
      skillsDir: path.join(d, '.claude', 'skills'),
      agentsDir: path.join(d, '.claude', 'agents'),
    };
  } else {
    paths = managedPaths();
  }
  if (!paths || !(await isDir(paths.dir))) return null;
  const settings = [];
  if (await isFile(paths.settings)) settings.push(await readSettings(ctx, paths.settings, 'managed'));
  const dropIns = (await listDir(paths.dropInDir))
    .filter((e) => e.isFile() && e.name.endsWith('.json') && !e.name.startsWith('.'))
    .map((e) => e.name)
    .sort();
  for (const name of dropIns) settings.push(await readSettings(ctx, path.join(paths.dropInDir, name), 'managed'));
  const mcpJson = await readJson(paths.mcpJson);
  if (mcpJson) registerFile(ctx, paths.mcpJson, { scope: 'managed', kind: 'mcp', exists: true, editable: false });
  const claudeMd = await readMemory(ctx, paths.claudeMd, 'managed');
  const layer = {
    dir: paths.dir,
    settings,
    claudeMd: claudeMd ? [claudeMd] : [],
    skills: await readSkills(ctx, paths.skillsDir, 'managed'),
    agents: await readAgents(ctx, paths.agentsDir, 'managed'),
    mcpServers: mcpList(mcpJson?.data?.mcpServers, 'managed', paths.mcpJson, ctx.home),
  };
  const empty = !layer.settings.length && !layer.claudeMd.length && !layer.skills.length && !layer.agents.length && !layer.mcpServers.length;
  return empty ? null : layer;
}

async function readUserLayer(ctx, claudeJson) {
  const p = userPaths(ctx.home);
  const claudeMd = await readMemory(ctx, p.claudeMd, 'user');
  const homeLocal = await readSettings(ctx, p.homeLocalSettings, 'local', { homeOnly: true });
  return {
    dir: p.dir,
    display: displayPath(p.dir, ctx.home),
    claudeMd: claudeMd ? [claudeMd] : [],
    claudeMdPath: p.claudeMd,
    rules: await readRules(ctx, p.rulesDir, 'user'),
    settings: await readSettings(ctx, p.settings, 'user'),
    homeLocalSettings: homeLocal.exists ? homeLocal : null,
    skills: await readSkills(ctx, p.skillsDir, 'user'),
    commands: await readCommands(ctx, p.commandsDir, 'user'),
    agents: await readAgents(ctx, p.agentsDir, 'user'),
    mcpServers: claudeJson ? mcpList(claudeJson.data?.mcpServers, 'user', claudeJson.path, ctx.home) : [],
    claudeJsonPath: p.claudeJson,
  };
}

/**
 * CLAUDE.md and CLAUDE.local.md files in folders above the repo. Claude Code
 * loads these from every folder between the filesystem root and the repo.
 * ~/.claude/CLAUDE.md is the user file and is handled separately.
 */
async function readParents(ctx, repoDir) {
  const out = [];
  let dir = path.dirname(repoDir);
  const seen = new Set();
  while (!seen.has(dir)) {
    seen.add(dir);
    for (const name of MEMORY_FILE_NAMES) {
      const mem = await readMemory(ctx, path.join(dir, name), 'parent', { folder: dir });
      if (mem) out.push(mem);
    }
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  // Root first, like Claude Code loads them.
  return out.reverse();
}

/**
 * CLAUDE.md files and .claude/skills folders in subfolders of the repo.
 * Claude Code loads these on demand, once it works with files in that folder.
 */
async function readSubfolders(ctx, repoDir) {
  const memories = [];
  const skills = [];
  let visited = 0;
  const LIMIT = 4000;
  async function walk(dir, level) {
    if (level > 6 || visited > LIMIT) return;
    for (const e of await listDir(dir)) {
      if (!e.isDirectory() || skipDir(e.name)) continue;
      visited += 1;
      const child = path.join(dir, e.name);
      if (await exists(path.join(child, '.git'))) continue; // nested repo, not ours
      for (const name of MEMORY_FILE_NAMES) {
        const mem = await readMemory(ctx, path.join(child, name), name === 'CLAUDE.local.md' ? 'local' : 'project', { folder: child, subfolder: path.relative(repoDir, child) });
        if (mem) memories.push(mem);
      }
      const nestedSkills = await readSkills(ctx, path.join(child, '.claude', 'skills'), 'project', { subfolder: path.relative(repoDir, child) });
      skills.push(...nestedSkills);
      await walk(child, level + 1);
    }
  }
  await walk(repoDir, 1);
  return { memories, skills, truncated: visited > LIMIT };
}

async function readRepo(ctx, dir, { claudeJson, root }) {
  const p = projectPaths(dir);
  const isHome = dir === ctx.home;
  const claudeMd = [];
  for (const file of p.claudeMd) {
    // In the home folder, ~/.claude/CLAUDE.md is the user file, not a project file.
    if (isHome && file === userPaths(ctx.home).claudeMd) continue;
    const mem = await readMemory(ctx, file, 'project');
    if (mem) claudeMd.push(mem);
  }
  const localClaudeMd = await readMemory(ctx, p.localClaudeMd, 'local');
  const mcpJson = await readJson(p.mcpJson);
  registerFile(ctx, p.mcpJson, { scope: 'project', kind: 'mcp', exists: !!mcpJson, hash: sha(mcpJson?.raw ?? ''), editable: true });
  const local = claudeJson?.data?.projects?.[dir];
  const sub = await readSubfolders(ctx, dir);
  const rel = path.relative(root, dir);

  return {
    id: sha(dir),
    name: rel === '' ? path.basename(dir) : rel.split(path.sep).join('/'),
    path: dir,
    display: displayPath(dir, ctx.home),
    isGit: await exists(path.join(dir, '.git')),
    parents: await readParents(ctx, dir),
    project: {
      claudeMd,
      claudeMdPaths: p.claudeMd,
      rules: isHome ? [] : await readRules(ctx, p.rulesDir, 'project'),
      settings: isHome ? null : await readSettings(ctx, p.settings, 'project'),
      skills: isHome ? [] : await readSkills(ctx, p.skillsDir, 'project'),
      commands: isHome ? [] : await readCommands(ctx, p.commandsDir, 'project'),
      agents: isHome ? [] : await readAgents(ctx, p.agentsDir, 'project'),
      mcpJson: { path: p.mcpJson, exists: !!mcpJson, error: mcpJson?.error ?? null },
      mcpServers: mcpList(mcpJson?.data?.mcpServers, 'project', p.mcpJson, ctx.home),
    },
    local: {
      claudeMd: localClaudeMd ? [localClaudeMd] : [],
      claudeMdPath: p.localClaudeMd,
      settings: await readSettings(ctx, isHome ? userPaths(ctx.home).homeLocalSettings : p.localSettings, 'local'),
      mcpServers: claudeJson ? mcpList(local?.mcpServers, 'local', claudeJson.path, ctx.home) : [],
    },
    subfolders: sub,
  };
}
