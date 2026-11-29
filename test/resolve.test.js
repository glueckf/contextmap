import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { discover } from '../src/discovery.js';
import { resolveRepo, mergeSettings, denyCovers, globToRegExp } from '../src/resolve.js';
import { buildOverview } from '../src/overview.js';
import { copyFixture, writeClaudeJson, opts, allItems } from './helpers.js';

test('mergeSettings: plain values override, lists combine, objects merge', () => {
  const layers = [
    { scope: 'user', path: 'u', data: { model: 'opus', permissions: { allow: ['A'] }, env: { X: '1', Y: '1' } } },
    { scope: 'project', path: 'p', data: { permissions: { allow: ['B', 'A'] }, env: { Y: '2' } } },
    { scope: 'local', path: 'l', data: { model: 'sonnet' } },
  ];
  const { effective, rows } = mergeSettings(layers);
  assert.equal(effective.model, 'sonnet');
  assert.deepEqual(effective.permissions.allow, ['A', 'B']);
  assert.deepEqual(effective.env, { X: '1', Y: '2' });
  const model = rows.find((r) => r.key === 'model');
  assert.deepEqual(model.values.map((v) => [v.scope, v.status]), [['user', 'overridden'], ['local', 'wins']]);
  assert.equal(rows.find((r) => r.key === 'permissions.allow').merge, 'concat');
});

test('mergeSettings: attribution is one value, even when one scope uses false', () => {
  const { effective } = mergeSettings([
    { scope: 'user', path: 'u', data: { attribution: { commit: '', pr: '' } } },
    { scope: 'local', path: 'l', data: { attribution: false } },
  ]);
  assert.equal(effective.attribution, false);
});

test('one repo: buckets, overrides, approvals and tokens', async () => {
  const fx = copyFixture('one-repo');
  try {
    writeClaudeJson(fx.home, {});
    const model = await discover(opts(fx));
    const view = resolveRepo(model, model.repos[0]);
    const items = allItems(view);

    // model: user says opus, project says sonnet. Project wins, both are shown.
    const modelRow = items.find((i) => i.kind === 'setting' && i.key === 'model');
    assert.equal(modelRow.effective, 'sonnet');
    assert.equal(modelRow.scope, 'project');
    assert.deepEqual(modelRow.values.map((v) => v.status), ['overridden', 'wins']);

    // env: per-variable override, secrets flagged.
    const level = items.find((i) => i.kind === 'env' && i.name === 'LOG_LEVEL');
    assert.equal(level.effective, 'debug');
    assert.equal(level.scope, 'local');
    assert.equal(items.find((i) => i.kind === 'env' && i.name === 'API_TOKEN').secret, true);

    // .mcp.json servers need approval unless approved in settings.
    const mcp = view.buckets.access.find((g) => g.key === 'mcpServers').items;
    assert.equal(mcp.find((m) => m.name === 'db').status, 'active');
    assert.equal(mcp.find((m) => m.name === 'browser').status, 'needs-approval');
    assert.deepEqual(mcp.find((m) => m.name === 'db').secretKeys, ['env.DB_PASSWORD']);

    // Instructions: project CLAUDE.md, the unconditional rule and CLAUDE.local.md at startup.
    const instr = view.buckets.always.find((g) => g.key === 'instructions').items.map((i) => path.basename(i.path));
    assert.deepEqual(instr, ['CLAUDE.md', 'general.md', 'CLAUDE.local.md']);
    const conditional = view.buckets.onDemand.find((g) => g.key === 'conditional').items;
    assert.equal(conditional.length, 1);
    assert.equal(view.buckets.onDemand.find((g) => g.key === 'subfolders').items.length, 1);

    // Hooks and permissions are listed with their source.
    assert.equal(view.buckets.access.find((g) => g.key === 'hooks').items[0].command, 'npm run lint');
    const perms = view.buckets.access.find((g) => g.key === 'permissions').items;
    assert.deepEqual(perms.map((p) => `${p.list}:${p.rule}`).sort(), ['allow:Bash(npm test *)', 'deny:Read(./.env)']);

    // The total only counts what is always in context.
    assert.ok(view.totals.alwaysTokens > 0);
    const sum = view.buckets.always.flatMap((g) => g.items).reduce((n, i) => n + (i.tokens ?? 0), 0);
    assert.equal(view.totals.alwaysTokens, sum);
  } finally {
    fx.cleanup();
  }
});

test('several repos: deny beats allow across scopes, project agent beats user agent, user skill beats project skill', async () => {
  const fx = copyFixture('multi');
  try {
    const model = await discover(opts(fx));
    const byName = Object.fromEntries(model.repos.map((r) => [r.name, r]));

    const beta = allItems(resolveRepo(model, byName.beta));
    const allow = beta.find((i) => i.kind === 'permission' && i.list === 'allow' && i.rule === 'Bash(npm test *)');
    assert.equal(allow.status, 'overridden');
    assert.equal(allow.beatenBy.scope, 'project');

    const alpha = allItems(resolveRepo(model, byName.alpha));
    const reviewers = alpha.filter((i) => i.kind === 'agent' && i.name === 'reviewer' && i.group === 'agents');
    assert.equal(reviewers.find((a) => a.scope === 'project').status, 'active');
    assert.equal(reviewers.find((a) => a.scope === 'user').status, 'shadowed');

    const gamma = allItems(resolveRepo(model, byName.gamma));
    const fmts = gamma.filter((i) => i.kind === 'skill' && i.name === 'fmt' && i.group === 'skills');
    assert.equal(fmts.find((s) => s.scope === 'user').status, 'active');
    assert.equal(fmts.find((s) => s.scope === 'project').status, 'shadowed');

    // The parent folder CLAUDE.md is in every repo's instructions.
    for (const r of model.repos) {
      const instr = resolveRepo(model, r).buckets.always.find((g) => g.key === 'instructions').items;
      assert.ok(instr.some((i) => i.scope === 'parent'), `${r.name} gets the parent CLAUDE.md`);
    }

    // Overview: alpha overrides model, and repeats attribution.
    const ov = buildOverview(model);
    const a = ov.repos.find((r) => r.name === 'alpha');
    assert.deepEqual(a.overrides, ['model']);
    assert.deepEqual(a.repeats, ['attribution']);
    assert.ok(a.shadowedGlobal.includes('agent:reviewer'));
  } finally {
    fx.cleanup();
  }
});

test('denyCovers handles bare tools, wildcards and MCP servers', () => {
  assert.ok(denyCovers('Bash', 'Bash(git push)'));
  assert.ok(denyCovers('Bash(*)', 'Bash(rm -rf)'));
  assert.ok(!denyCovers('Bash(git push)', 'Bash(git status)'));
  assert.ok(denyCovers('mcp__github', 'mcp__github__create_issue'));
  assert.ok(!denyCovers('mcp__github', 'mcp__gitlab__x'));
});

test('globToRegExp', () => {
  assert.ok(globToRegExp('**/vendor/**').test('/a/vendor/b/CLAUDE.md'));
  assert.ok(!globToRegExp('/a/*.md').test('/a/b/c.md'));
});
