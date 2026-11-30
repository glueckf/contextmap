import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { discover } from '../src/discovery.js';
import { planOperation } from '../src/edit/plan.js';
import { Journal } from '../src/edit/journal.js';
import { assertWrite } from '../src/guard.js';
import { resolveRepo } from '../src/resolve.js';
import { copyFixture, opts, allItems } from './helpers.js';

/** Plan and apply one operation, like the page does after the user confirms. */
async function save(fx, journal, op) {
  const model = await discover(opts(fx));
  const guard = (f) => assertWrite(model, f);
  const plan = await planOperation(model, op, guard);
  const entry = await journal.apply(plan, guard);
  return { plan, entry };
}

async function undo(fx, journal) {
  const model = await discover(opts(fx));
  return journal.undoLast((f) => assertWrite(model, f));
}

function setup(name) {
  const fx = copyFixture(name);
  const journal = new Journal(path.join(fx.dir, 'state'));
  return { fx, journal };
}

const read = (f) => fs.readFileSync(f, 'utf8');

test('scenario 2: turn attribution off globally, every repo shows it from the global layer', async () => {
  const { fx, journal } = setup('one-repo');
  try {
    const file = path.join(fx.home, '.claude', 'settings.json');
    const before = read(file);
    const { plan } = await save(fx, journal, { type: 'setSetting', scope: 'user', key: 'attribution', value: { commit: '', pr: '' } });
    assert.equal(plan.changes.length, 1);
    assert.equal(plan.changes[0].action, 'modify');
    assert.ok(plan.changes[0].diff.length > 0, 'a diff is shown before saving');
    assert.deepEqual(JSON.parse(read(file)).attribution, { commit: '', pr: '' });
    assert.equal(JSON.parse(read(file)).model, 'opus', 'other keys are kept');

    const model = await discover(opts(fx));
    const row = allItems(resolveRepo(model, model.repos[0])).find((i) => i.kind === 'setting' && i.key === 'attribution');
    assert.equal(row.scope, 'user');
    assert.deepEqual(row.effective, { commit: '', pr: '' });

    await undo(fx, journal);
    assert.equal(read(file), before, 'undo restores the exact previous file');
  } finally {
    fx.cleanup();
  }
});

test('scenario 3: add a global CLAUDE.md rule, it is in context in every repo', async () => {
  const { fx, journal } = setup('multi');
  try {
    const file = path.join(fx.home, '.claude', 'CLAUDE.md');
    const text = read(file) + '\n- Commit small, focused changes.\n';
    await save(fx, journal, { type: 'writeFile', path: file, content: text });
    const model = await discover(opts(fx));
    for (const repo of model.repos) {
      const instr = resolveRepo(model, repo).buckets.always.find((g) => g.key === 'instructions').items;
      assert.ok(instr.some((i) => i.path === file && i.status === 'active'));
    }
    assert.match(read(file), /Commit small/);
  } finally {
    fx.cleanup();
  }
});

test('permissions: add and remove rules at each scope', async () => {
  const { fx, journal } = setup('one-repo');
  try {
    let model = await discover(opts(fx));
    const repoId = model.repos[0].id;
    const local = path.join(model.repos[0].path, '.claude', 'settings.local.json');

    await save(fx, journal, { type: 'permission', action: 'add', list: 'deny', rule: 'Bash(rm -rf *)', scope: 'local', repoId });
    assert.deepEqual(JSON.parse(read(local)).permissions.deny, ['Bash(rm -rf *)']);

    await assert.rejects(() => save(fx, journal, { type: 'permission', action: 'add', list: 'deny', rule: 'Bash(rm -rf *)', scope: 'local', repoId }), /already/);

    await save(fx, journal, { type: 'permission', action: 'remove', list: 'deny', rule: 'Bash(rm -rf *)', path: local });
    assert.equal(JSON.parse(read(local)).permissions, undefined, 'empty lists and objects are removed');

    // A new personal settings file is created when it doesn't exist yet.
    fs.rmSync(local);
    model = await discover(opts(fx));
    const { plan } = await save(fx, journal, { type: 'permission', action: 'add', list: 'allow', rule: 'WebFetch(domain:example.com)', scope: 'local', repoId });
    assert.equal(plan.changes[0].action, 'create');
    await undo(fx, journal);
    assert.equal(fs.existsSync(local), false, 'undo of a created file removes it');
  } finally {
    fx.cleanup();
  }
});

test('invalid JSON is never written', async () => {
  const { fx, journal } = setup('global-only');
  try {
    const file = path.join(fx.home, '.claude', 'settings.json');
    const before = read(file);
    await assert.rejects(() => save(fx, journal, { type: 'writeFile', path: file, content: '{ "model": "opus", }' }), /not valid JSON/);
    await assert.rejects(() => save(fx, journal, { type: 'writeFile', path: file, content: '{ "permissions": { "allow": "Bash" } }' }), /list of strings/);
    assert.equal(read(file), before);
  } finally {
    fx.cleanup();
  }
});

test('a file changed after the diff was made is not overwritten', async () => {
  const { fx, journal } = setup('global-only');
  try {
    const model = await discover(opts(fx));
    const guard = (f) => assertWrite(model, f);
    const file = path.join(fx.home, '.claude', 'CLAUDE.md');
    const plan = await planOperation(model, { type: 'writeFile', path: file, content: 'mine\n' }, guard);
    fs.writeFileSync(file, 'someone else\n');
    await assert.rejects(() => journal.apply(plan, guard), /changed since/);
    assert.equal(read(file), 'someone else\n');
  } finally {
    fx.cleanup();
  }
});

test('undo refuses when the file changed after saving', async () => {
  const { fx, journal } = setup('global-only');
  try {
    const file = path.join(fx.home, '.claude', 'CLAUDE.md');
    await save(fx, journal, { type: 'writeFile', path: file, content: 'v2\n' });
    fs.writeFileSync(file, 'v3 by hand\n');
    await assert.rejects(() => undo(fx, journal), /changed after contextmap saved it/);
    assert.equal(read(file), 'v3 by hand\n');
  } finally {
    fx.cleanup();
  }
});

test('skills and agents: create, move between global and a repo, delete, undo', async () => {
  const { fx, journal } = setup('multi');
  try {
    let model = await discover(opts(fx));
    const alpha = model.repos.find((r) => r.name === 'alpha');

    await save(fx, journal, { type: 'createSkill', scope: 'project', repoId: alpha.id, name: 'release-notes', description: 'Write release notes.' });
    const projectSkill = path.join(alpha.path, '.claude', 'skills', 'release-notes', 'SKILL.md');
    assert.match(read(projectSkill), /description: Write release notes\./);
    fs.writeFileSync(path.join(path.dirname(projectSkill), 'template.md'), 'A supporting file.\n');

    await save(fx, journal, { type: 'move', path: projectSkill, toScope: 'user' });
    const userSkill = path.join(fx.home, '.claude', 'skills', 'release-notes');
    assert.ok(fs.existsSync(path.join(userSkill, 'SKILL.md')));
    assert.ok(fs.existsSync(path.join(userSkill, 'template.md')), 'supporting files move with the skill');
    assert.equal(fs.existsSync(path.dirname(projectSkill)), false, 'the old folder is gone');

    await undo(fx, journal);
    assert.ok(fs.existsSync(projectSkill), 'undo moves it back');
    assert.equal(fs.existsSync(userSkill), false);

    await assert.rejects(() => save(fx, journal, { type: 'createAgent', scope: 'user', name: 'Bad Name', description: 'x' }), /lowercase/);
    await assert.rejects(() => save(fx, journal, { type: 'createAgent', scope: 'local', repoId: alpha.id, name: 'x', description: 'x' }), /no personal/);

    const agent = path.join(fx.home, '.claude', 'agents', 'reviewer.md');
    const text = read(agent);
    await save(fx, journal, { type: 'delete', path: agent });
    assert.equal(fs.existsSync(agent), false);
    await undo(fx, journal);
    assert.equal(read(agent), text);
  } finally {
    fx.cleanup();
  }
});

test('writes outside ~/.claude and the repos are refused', async () => {
  const { fx, journal } = setup('multi');
  try {
    const outside = path.join(fx.dir, 'outside.md');
    await assert.rejects(() => save(fx, journal, { type: 'writeFile', path: outside, content: 'x' }), /may not write/);
    await assert.rejects(() => save(fx, journal, { type: 'writeFile', path: path.join(fx.root, 'CLAUDE.md'), content: 'x' }), /may not write/, 'parent-folder CLAUDE.md is read-only');
    await assert.rejects(() => save(fx, journal, { type: 'writeFile', path: path.join(fx.home, '.claude.json'), content: '{}' }), /may not write/);
    await assert.rejects(() => save(fx, journal, { type: 'writeFile', path: path.join(fx.root, 'alpha', '.git', 'config'), content: 'x' }), /may not write/);
    assert.equal(fs.existsSync(outside), false);
  } finally {
    fx.cleanup();
  }
});

test('atomic write leaves no temp files behind', async () => {
  const { fx, journal } = setup('global-only');
  try {
    const dir = path.join(fx.home, '.claude');
    await save(fx, journal, { type: 'setSetting', scope: 'user', key: 'model', value: 'sonnet' });
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.includes('contextmap-tmp')), []);
  } finally {
    fx.cleanup();
  }
});

test('plugin files and the backup folder are never written', async () => {
  const { fx, journal } = setup('one-repo');
  try {
    const pluginFile = path.join(fx.home, '.claude', 'plugins', 'cache', 'market', 'kit', '1.0.0', 'hooks', 'hooks.json');
    fs.mkdirSync(path.dirname(pluginFile), { recursive: true });
    fs.writeFileSync(pluginFile, '{}\n');
    await assert.rejects(() => save(fx, journal, { type: 'writeFile', path: pluginFile, content: '{"hooks":{}}\n' }), /may not write/);
    const backup = path.join(fx.home, '.claude', 'contextmap', 'backups', 'x.md');
    await assert.rejects(() => save(fx, journal, { type: 'writeFile', path: backup, content: 'x' }), /may not write/);
    assert.equal(read(pluginFile), '{}\n');
  } finally {
    fx.cleanup();
  }
});

test('secret values are hidden in the diff, but written as typed', async () => {
  const { fx, journal } = setup('one-repo');
  try {
    const file = path.join(fx.home, '.claude', 'settings.json');
    const { plan } = await save(fx, journal, { type: 'setSetting', scope: 'user', key: 'env.GITHUB_TOKEN', value: 'ghp_not_real_123' });
    const lines = plan.changes[0].diff.flatMap((h) => h.lines).join('\n');
    assert.doesNotMatch(lines, /ghp_not_real_123/);
    assert.match(lines, /"GITHUB_TOKEN": "••••••"/);
    assert.equal(JSON.parse(read(file)).env.GITHUB_TOKEN, 'ghp_not_real_123');
  } finally {
    fx.cleanup();
  }
});

test('.mcp.json is checked as an MCP file, not as settings', async () => {
  const { fx, journal } = setup('one-repo');
  try {
    const file = path.join(fx.root, 'app', '.mcp.json');
    const { plan } = await save(fx, journal, { type: 'writeFile', path: file, content: '{"mcpServers":{"x":{"command":"x"}}}\n' });
    assert.deepEqual(plan.notes.filter((n) => /not a setting/.test(n)), []);
    await assert.rejects(() => save(fx, journal, { type: 'writeFile', path: file, content: '{"mcpServers":[]}\n' }), /mcpServers must be an object/);
  } finally {
    fx.cleanup();
  }
});
