import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { discover, findRepos } from '../src/discovery.js';
import { findImports } from '../src/claude-code.js';
import { copyFixture, writeClaudeJson, opts } from './helpers.js';

test('global only: reads ~/.claude and finds no repos without config', async () => {
  const fx = copyFixture('global-only');
  try {
    const model = await discover(opts(fx));
    assert.equal(model.repos.length, 0, 'a git repo without Claude config is not listed');
    assert.equal(model.global.claudeMd.length, 1);
    assert.equal(model.global.settings.data.model, 'opus');
    assert.deepEqual(model.global.skills.map((s) => s.name), ['review']);
    assert.deepEqual(model.global.agents.map((a) => a.name), ['helper']);
    assert.equal(model.managed, null);

    const all = await discover(opts(fx, { all: true }));
    assert.deepEqual(all.repos.map((r) => r.name), ['plain'], '--all includes repos without config');
  } finally {
    fx.cleanup();
  }
});

test('one repo: reads every project and personal layer', async () => {
  const fx = copyFixture('one-repo');
  try {
    const app = path.join(fx.root, 'app');
    writeClaudeJson(fx.home, {
      mcpServers: { search: { command: 'search-mcp' } },
      projects: { [app]: { mcpServers: { notes: { command: 'notes-mcp' } } } },
    });
    const model = await discover(opts(fx));
    assert.equal(model.repos.length, 1);
    const repo = model.repos[0];
    assert.equal(repo.name, 'app');
    assert.equal(repo.isGit, true);

    // CLAUDE.md with a nested import. The email and the code span are not imports.
    const md = repo.project.claudeMd[0];
    assert.deepEqual(
      md.imports.map((i) => path.basename(i.path)),
      ['style.md', 'more.md'],
    );
    assert.ok(md.totalTokens > md.tokens);
    assert.equal(repo.local.claudeMd.length, 1);

    assert.equal(repo.project.settings.data.model, 'sonnet');
    assert.deepEqual(repo.local.settings.data.env, { LOG_LEVEL: 'debug' });
    assert.deepEqual(repo.project.skills.map((s) => s.name), ['deploy']);
    assert.deepEqual(repo.project.commands.map((c) => c.name), ['ship']);
    assert.deepEqual(repo.project.mcpServers.map((m) => m.name).sort(), ['browser', 'db']);
    assert.deepEqual(repo.local.mcpServers.map((m) => m.name), ['notes']);
    assert.deepEqual(model.global.mcpServers.map((m) => m.name), ['search']);

    const rules = repo.project.rules;
    assert.equal(rules.length, 2);
    assert.deepEqual(rules.find((r) => r.path.endsWith('testing.md')).conditionalPaths, ['src/**/*.test.ts']);
    assert.equal(rules.find((r) => r.path.endsWith('general.md')).conditionalPaths, null);

    // Subfolder CLAUDE.md is found, the one in node_modules is not.
    assert.deepEqual(repo.subfolders.memories.map((m) => m.subfolder), ['src']);
  } finally {
    fx.cleanup();
  }
});

test('several repos: nested repos, parents, and skipped folders', async () => {
  const fx = copyFixture('multi');
  try {
    const model = await discover(opts(fx));
    const names = model.repos.map((r) => r.name).sort();
    assert.deepEqual(names, ['alpha', 'beta', 'deep/group/delta', 'gamma', 'notes']);
    const alpha = model.repos.find((r) => r.name === 'alpha');
    assert.deepEqual(
      alpha.parents.map((p) => path.relative(fx.dir, p.path)),
      [path.join('code', 'CLAUDE.md')],
      'the CLAUDE.md in the scanned folder is a parent of every repo below it',
    );
  } finally {
    fx.cleanup();
  }
});

test('running inside a single repo shows only that repo', async () => {
  const fx = copyFixture('multi');
  try {
    const repos = await findRepos(path.join(fx.root, 'alpha'), { home: fx.home });
    assert.deepEqual(repos, [path.join(fx.root, 'alpha')]);
    const model = await discover(opts(fx, { root: path.join(fx.root, 'alpha') }));
    assert.equal(model.repos.length, 1);
    assert.equal(model.repos[0].name, 'alpha');
  } finally {
    fx.cleanup();
  }
});

test('broken JSON is reported, not thrown', async () => {
  const fx = copyFixture('global-only');
  try {
    fs.writeFileSync(path.join(fx.home, '.claude', 'settings.json'), '{ "model": ');
    const model = await discover(opts(fx));
    assert.ok(model.global.settings.error);
    assert.equal(model.global.settings.data, null);
  } finally {
    fx.cleanup();
  }
});

test('managed settings are read when present', async () => {
  const fx = copyFixture('global-only');
  try {
    const managedDir = path.join(fx.dir, 'managed');
    fs.mkdirSync(path.join(managedDir, 'managed-settings.d'), { recursive: true });
    fs.writeFileSync(path.join(managedDir, 'managed-settings.json'), JSON.stringify({ model: 'haiku' }));
    fs.writeFileSync(path.join(managedDir, 'managed-settings.d', '10-extra.json'), JSON.stringify({ permissions: { deny: ['WebFetch'] } }));
    const model = await discover({ ...opts(fx), managedDir });
    assert.equal(model.managed.settings.length, 2);
    assert.equal(model.managed.settings[0].data.model, 'haiku');
  } finally {
    fx.cleanup();
  }
});

test('findImports ignores code and emails', () => {
  const text = 'See @a.md and @~/x/y.md.\n```\n@inside.md\n```\nmail a@b.com, `@span.md`';
  assert.deepEqual(findImports(text), ['a.md', '~/x/y.md']);
});
