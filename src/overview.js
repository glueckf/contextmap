// Overview: a compact summary of the global layer and every repo, which the
// browser turns into the overview graph.

import { resolveRepo } from './resolve.js';

const GROUPS = [
  { kind: 'instructions', label: 'Instructions' },
  { kind: 'skills', label: 'Skills' },
  { kind: 'commands', label: 'Commands' },
  { kind: 'agents', label: 'Subagents' },
  { kind: 'permissions', label: 'Permissions' },
  { kind: 'hooks', label: 'Hooks' },
  { kind: 'mcp', label: 'MCP servers' },
  { kind: 'plugins', label: 'Plugins' },
  { kind: 'settings', label: 'Settings' },
];

const pick = (i) => ({ name: i.name, path: i.path ?? null, display: i.display ?? null, scope: i.scope, status: i.status });

/** Group the items of a resolved view by kind, keeping only those from the given scopes. */
function groupsOf(view, scopes) {
  const b = Object.fromEntries([...view.buckets.always, ...view.buckets.access].map((g) => [g.key, g.items]));
  const keep = (items) => (items ?? []).filter((i) => scopes.includes(i.scope));
  const byKind = {
    instructions: keep(b.instructions),
    skills: keep(b.skills),
    commands: keep(b.commands),
    agents: keep(b.agents),
    permissions: keep(b.permissions).map((p) => ({ ...p, name: `${p.list}: ${p.rule}` })),
    hooks: keep(b.hooks),
    mcp: keep(b.mcpServers),
    plugins: keep(b.plugins),
    settings: [...keep(b.settings), ...keep(b.env).map((e) => ({ ...e, name: `env.${e.name}` }))],
  };
  return GROUPS.map((g) => ({ ...g, items: byKind[g.kind].map(pick), count: byKind[g.kind].length })).filter((g) => g.count > 0);
}

export function buildOverview(model) {
  const globalView = resolveRepo(model, null);
  const repos = model.repos.map((repo) => {
    const view = resolveRepo(model, repo);
    return {
      id: repo.id,
      name: repo.name,
      path: repo.path,
      display: repo.display,
      isGit: repo.isGit,
      alwaysTokens: view.totals.alwaysTokens,
      groups: groupsOf(view, ['project', 'local']),
      parents: repo.parents.map((p) => ({ path: p.path, display: p.display, tokens: p.totalTokens })),
      overrides: view.overrides,
      repeats: view.repeats,
      shadowedGlobal: view.shadowedGlobal,
    };
  });
  return {
    root: model.root,
    rootDisplay: model.rootDisplay,
    global: {
      display: model.global.display,
      alwaysTokens: globalView.totals.alwaysTokens,
      groups: groupsOf(globalView, ['user', 'plugin']),
      homeLocalSettings: model.global.homeLocalSettings ? { path: model.global.homeLocalSettings.path, display: model.global.homeLocalSettings.display } : null,
    },
    managed: model.managed ? { dir: model.managed.dir, groups: groupsOf(globalView, ['managed']) } : null,
    repos,
  };
}
