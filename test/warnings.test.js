import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { discover } from '../src/discovery.js';
import { computeWarnings } from '../src/warnings/index.js';
import { copyFixture, opts } from './helpers.js';

async function warningsFor(fx) {
  return computeWarnings(await discover(opts(fx)));
}

test('3: the same setting in several repos, with the files and a teammates note', async () => {
  const fx = copyFixture('multi');
  try {
    const ws = await warningsFor(fx);
    const w = ws.find((x) => x.type === 'repeated' && x.title.startsWith('attribution'));
    assert.ok(w, 'attribution repeated across repos');
    assert.equal(w.files.length, 3);
    assert.ok(w.files.some((f) => f.path.endsWith(path.join('beta', '.claude', 'settings.json')) && /shared with teammates/.test(f.note)));
    assert.match(w.what, /already set globally/);
    assert.match(w.suggestion, /also removes the setting for teammates/);
    // The per-repo "same as global" notes are folded into this one warning.
    assert.equal(ws.filter((x) => x.type === 'conflict' && x.title.startsWith('attribution')).length, 0);
  } finally {
    fx.cleanup();
  }
});

test('2: allowed globally and denied in a repo shows which one wins', async () => {
  const fx = copyFixture('multi');
  try {
    const ws = await warningsFor(fx);
    const w = ws.find((x) => x.type === 'conflict' && x.repo?.name === 'beta' && x.title.includes('Bash(npm test *)'));
    assert.ok(w);
    assert.match(w.why, /Deny rules win/);
    assert.equal(w.files.find((f) => /wins/.test(f.note)).scope, 'project');

    const shadow = ws.find((x) => x.type === 'conflict' && x.repo?.name === 'alpha' && x.title.includes('"reviewer"'));
    assert.ok(shadow, 'the agent name collision is reported');
  } finally {
    fx.cleanup();
  }
});

test('4: risky permissions', async () => {
  const fx = copyFixture('multi');
  try {
    const ws = await warningsFor(fx);
    const w = ws.find((x) => x.type === 'risky' && x.title.includes('Bash(*)'));
    assert.ok(w);
    assert.equal(w.severity, 'high');
    assert.equal(w.repo, null);
    assert.ok(!ws.some((x) => x.type === 'risky' && x.title.includes('npm test')), 'a narrow rule is not risky');
  } finally {
    fx.cleanup();
  }
});

test('5: instruction that a setting enforces, or could enforce', async () => {
  const fx = copyFixture('multi');
  try {
    const ws = await warningsFor(fx);
    const att = ws.find((x) => x.type === 'instruction' && x.repo?.name === 'gamma');
    assert.ok(att);
    assert.match(att.title, /already enforces/, 'attribution is already off globally');
    const env = ws.filter((x) => x.type === 'instruction' && x.repo?.name === 'beta');
    assert.equal(env.length, 1, 'the line inside a code block is ignored');
    assert.match(env[0].suggestion, /Read\(\.\/\.env\)/);
  } finally {
    fx.cleanup();
  }
});

test('1: bloated CLAUDE.md, with a lower bar for the global one', async () => {
  const fx = copyFixture('multi');
  try {
    const big = Array.from({ length: 40 }, (_, i) => `## Procedure ${i}\n\n${'Do this step carefully and check the result. '.repeat(8)}\n`).join('\n');
    fs.writeFileSync(path.join(fx.home, '.claude', 'CLAUDE.md'), big);
    const ws = await warningsFor(fx);
    const w = ws.find((x) => x.type === 'bloated' && x.repo === null);
    assert.ok(w);
    assert.match(w.title, /in every repo/);
    assert.match(w.suggestion, /skills/);
    assert.match(w.what, /Procedure/);
  } finally {
    fx.cleanup();
  }
});

test('warnings only explain: no fix actions in the data', async () => {
  const fx = copyFixture('multi');
  try {
    for (const w of await warningsFor(fx)) {
      assert.ok(w.what && w.why && w.suggestion && Array.isArray(w.files) && w.files.length > 0, w.title);
      assert.equal(w.fix, undefined);
    }
  } finally {
    fx.cleanup();
  }
});
