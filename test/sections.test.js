import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { discover } from '../src/discovery.js';
import { findImports, findImportSpans } from '../src/claude-code.js';
import { buildSegments, instructionDocs, sectionsAll } from '../src/sections.js';
import { createServer } from '../src/server.js';
import { copyFixture, writeClaudeJson, opts } from './helpers.js';

/** Write a file into a fixture copy, creating its folders. */
function put(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

/** Add keys to a JSON file in a fixture copy. */
function patchJson(file, extra) {
  const data = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  put(file, JSON.stringify({ ...data, ...extra }, null, 2));
}

const imports = (segments) => segments.filter((s) => s.type === 'import');

// ---------------------------------------------------------------------------
// findImportSpans
// ---------------------------------------------------------------------------

test('findImportSpans: offsets and lines, code and emails skipped', () => {
  const text = [
    'Intro @a.md', // 0
    '', // 1
    '```', // 2
    '@in/fence.md', // 3
    '```', // 4
    'See `@in/span.md` and @b/c.md.', // 5
    'Mail finn@example.com or @x@example.com', // 6
    '~~~', // 7
    '@tilde.md', // 8
    '~~~', // 9
    '  @~/home.md', // 10
  ].join('\n');

  const spans = findImportSpans(text);
  assert.deepEqual(
    spans.map((s) => [s.ref, s.line]),
    [
      ['a.md', 0],
      ['b/c.md', 5],
      ['~/home.md', 10],
    ],
  );
  // `index` points at the `@` in the original text, so the ref follows it.
  for (const s of spans) assert.ok(text.slice(s.index).startsWith(`@${s.ref}`), `index of ${s.ref}`);
  assert.equal(spans[0].index, text.indexOf('@a.md'));
  assert.equal(spans[1].index, text.indexOf('@b/c.md'));

  // findImports is the same list, refs only.
  assert.deepEqual(findImports(text), ['a.md', 'b/c.md', '~/home.md']);
  assert.deepEqual(findImportSpans(''), []);
  assert.deepEqual(findImportSpans(undefined), []);
});

test('findImportSpans: two imports on one line come in order, on that line', () => {
  const text = 'Top\n@a.md and @b.md\n';
  assert.deepEqual(findImportSpans(text), [
    { ref: 'a.md', index: 4, line: 1 },
    { ref: 'b.md', index: 14, line: 1 },
  ]);
});

// These are code in Markdown, so Claude Code doesn't read the import.
test('findImportSpans: an import in a double-backtick code span is ignored', () => {
  assert.deepEqual(findImports('Use ``@in/span.md`` here, and @real.md'), ['real.md']);
});

test('findImportSpans: a long run of backticks is fast', () => {
  // A regex with backreferences took minutes on input like this.
  const started = performance.now();
  findImports('x' + '`'.repeat(20000) + ' @a.md ' + '``'.repeat(5000));
  assert.ok(performance.now() - started < 200);
});

test('findImportSpans: an import in an unclosed fence is ignored', () => {
  assert.deepEqual(findImports('Intro @a.md\n```\n@in/fence.md\n'), ['a.md']);
});

test('findImportSpans: an import in a four-backtick fence around a ``` line is ignored', () => {
  assert.deepEqual(findImports('````\n```\n@inner.md\n```\n````\n@after.md'), ['after.md']);
});

test('findImportSpans: the one-repo CLAUDE.md gives the same refs as before', () => {
  const fx = copyFixture('one-repo');
  try {
    const text = fs.readFileSync(path.join(fx.root, 'app', 'CLAUDE.md'), 'utf8');
    assert.deepEqual(findImports(text), ['docs/style.md']);
    const [span] = findImportSpans(text);
    assert.equal(span.line, 2);
    const lineStart = text.lastIndexOf('\n', span.index - 1) + 1;
    assert.equal(text.split('\n')[span.line].slice(span.index - lineStart), '@docs/style.md');
  } finally {
    fx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// buildSegments
// ---------------------------------------------------------------------------

test('buildSegments: imports sit after their line, nest, and duplicates and missing files are flagged', async () => {
  const fx = copyFixture('one-repo');
  try {
    writeClaudeJson(fx.home, {});
    const claudeMd = path.join(fx.root, 'app', 'CLAUDE.md');
    put(
      claudeMd,
      [
        '# App',
        '',
        'Follow @docs/style.md for style.',
        'Ask @Sergi about it.',
        'Old notes: @docs/gone.md',
        '',
        'Again: @docs/style.md',
        'End.',
      ].join('\n'),
    );
    const model = await discover(opts(fx));
    const mem = model.repos[0].project.claudeMd[0];
    const segs = buildSegments(model, mem.path, mem.text, mem.imports);

    assert.deepEqual(
      segs.map((s) => (s.type === 'text' ? `text:${s.text}` : `import:${s.ref}`)),
      [
        'text:# App\n\nFollow @docs/style.md for style.',
        'import:docs/style.md',
        'text:Ask @Sergi about it.\nOld notes: @docs/gone.md',
        'import:docs/gone.md',
        'text:\nAgain: @docs/style.md',
        'import:docs/style.md',
        'text:End.',
      ],
    );

    const [style, gone, again] = imports(segs);

    // The first import is real and carries the file it pulls in, which nests @./more.md.
    assert.equal(style.exists, true);
    assert.equal(style.duplicate, false);
    assert.equal(style.path, path.join(fx.root, 'app', 'docs', 'style.md'));
    assert.equal(style.level, 1);
    assert.equal(style.editable, true);
    assert.deepEqual(
      style.segments.map((s) => s.type),
      ['text', 'import'],
    );
    assert.equal(style.segments[0].text, '# Style\n\nUse tabs. See also @./more.md');
    const more = style.segments[1];
    assert.equal(more.ref, './more.md');
    assert.equal(more.level, 2);
    assert.equal(more.path, path.join(fx.root, 'app', 'docs', 'more.md'));
    assert.deepEqual(more.segments, [{ type: 'text', text: 'More style rules.\n' }]);

    // Tokens per import, and the total includes nested imports.
    assert.ok(style.tokens > 0 && more.tokens > 0);
    assert.equal(more.totalTokens, more.tokens);
    assert.equal(style.totalTokens, style.tokens + more.totalTokens);

    // "@docs/gone.md" looks like a path but isn't there.
    assert.equal(gone.exists, false);
    assert.equal(gone.editable, false);
    assert.deepEqual(gone.segments, []);

    // The second @docs/style.md is a duplicate, flagged where it occurs, with nothing inside.
    assert.equal(again.duplicate, true);
    assert.equal(again.exists, true);
    assert.equal(again.tokens, 0);
    assert.equal(again.totalTokens, 0);
    assert.deepEqual(again.segments, []);

    // "@Sergi" is a mention, not an import: no segment for it.
    assert.ok(!imports(segs).some((s) => s.ref === 'Sergi'));
  } finally {
    fx.cleanup();
  }
});

test('buildSegments: an import nested in a file that is imported is flagged as duplicate there', async () => {
  const fx = copyFixture('one-repo');
  try {
    writeClaudeJson(fx.home, {});
    // CLAUDE.md pulls in more.md first, then style.md, which also imports more.md.
    put(path.join(fx.root, 'app', 'CLAUDE.md'), 'One @docs/more.md\nTwo @docs/style.md\n');
    const model = await discover(opts(fx));
    const mem = model.repos[0].project.claudeMd[0];
    const segs = buildSegments(model, mem.path, mem.text, mem.imports);
    const [more, style] = imports(segs);
    assert.equal(more.duplicate, false);
    assert.equal(style.duplicate, false);
    const nested = imports(style.segments);
    assert.equal(nested.length, 1);
    assert.equal(nested[0].ref, './more.md');
    assert.equal(nested[0].duplicate, true);
    assert.equal(style.totalTokens, style.tokens);
  } finally {
    fx.cleanup();
  }
});

test('buildSegments: two imports on one line both follow it, in order', async () => {
  const fx = copyFixture('one-repo');
  try {
    writeClaudeJson(fx.home, {});
    put(path.join(fx.root, 'app', 'CLAUDE.md'), 'Read @docs/more.md and @docs/style.md now.\nEnd.');
    const model = await discover(opts(fx));
    const mem = model.repos[0].project.claudeMd[0];
    const segs = buildSegments(model, mem.path, mem.text, mem.imports);
    assert.deepEqual(
      segs.map((s) => (s.type === 'text' ? `text:${s.text}` : `import:${s.ref}`)),
      ['text:Read @docs/more.md and @docs/style.md now.', 'import:docs/more.md', 'import:docs/style.md', 'text:End.'],
    );
  } finally {
    fx.cleanup();
  }
});

test('buildSegments: a file that imports itself is flagged as a duplicate', async () => {
  const fx = copyFixture('one-repo');
  try {
    writeClaudeJson(fx.home, {});
    put(path.join(fx.root, 'app', 'CLAUDE.md'), 'Self: @CLAUDE.md');
    const model = await discover(opts(fx));
    const mem = model.repos[0].project.claudeMd[0];
    const [self] = imports(buildSegments(model, mem.path, mem.text, mem.imports));
    assert.equal(self.path, mem.path);
    assert.equal(self.duplicate, true);
    assert.deepEqual(self.segments, []);
  } finally {
    fx.cleanup();
  }
});

test('buildSegments: imports past the depth limit stay plain text', async () => {
  const fx = copyFixture('one-repo');
  try {
    writeClaudeJson(fx.home, {});
    const app = path.join(fx.root, 'app');
    put(path.join(app, 'CLAUDE.md'), 'Deep: @d1.md');
    put(path.join(app, 'd1.md'), 'one @d2.md');
    put(path.join(app, 'd2.md'), 'two @d3.md');
    put(path.join(app, 'd3.md'), 'three @d4.md');
    put(path.join(app, 'd4.md'), 'four @d5.md');
    put(path.join(app, 'd5.md'), 'five');
    const model = await discover(opts(fx));
    const mem = model.repos[0].project.claudeMd[0];
    let seg = imports(buildSegments(model, mem.path, mem.text, mem.imports))[0];
    const chain = [];
    while (seg) {
      chain.push([seg.ref, seg.level]);
      const inner = imports(seg.segments);
      if (!inner.length) break;
      seg = inner[0];
    }
    // MAX_IMPORT_DEPTH is 4, so d4.md is the last file pulled in.
    assert.deepEqual(chain, [
      ['d1.md', 1],
      ['d2.md', 2],
      ['d3.md', 3],
      ['d4.md', 4],
    ]);
    assert.deepEqual(seg.segments, [{ type: 'text', text: 'four @d5.md' }]);
    assert.equal(seg.totalTokens, seg.tokens);
  } finally {
    fx.cleanup();
  }
});

test('buildSegments: plain text without imports is one text segment, empty text is none', async () => {
  const fx = copyFixture('one-repo');
  try {
    writeClaudeJson(fx.home, {});
    const model = await discover(opts(fx));
    assert.deepEqual(buildSegments(model, '/x/CLAUDE.md', 'Just text.\n@Sergi says hi.', []), [{ type: 'text', text: 'Just text.\n@Sergi says hi.' }]);
    assert.deepEqual(buildSegments(model, '/x/CLAUDE.md', '', []), []);
  } finally {
    fx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// instructionDocs
// ---------------------------------------------------------------------------

/**
 * one-repo plus a managed CLAUDE.md, a parent CLAUDE.md above code/, a
 * global CLAUDE.md and a global rule. Returns { fx, managedDir }.
 */
function fullLoadOrderFixture() {
  const fx = copyFixture('one-repo');
  try {
    writeClaudeJson(fx.home, {});
    const managedDir = path.join(fx.dir, 'managed');
    put(path.join(managedDir, 'CLAUDE.md'), 'Managed rules.');
    put(path.join(fx.dir, 'CLAUDE.md'), 'Parent rules.');
    put(path.join(fx.home, '.claude', 'CLAUDE.md'), 'Global rules.');
    put(path.join(fx.home, '.claude', 'rules', 'tone.md'), 'Be brief.');
    return { fx, managedDir };
  } catch (err) {
    fx.cleanup();
    throw err;
  }
}

test('instructionDocs: one repo comes in load order', async () => {
  const { fx, managedDir } = fullLoadOrderFixture();
  try {
    const model = await discover(opts(fx, { managedDir }));
    const repo = model.repos[0];
    const out = instructionDocs(model, repo);
    assert.equal(out.repo.id, repo.id);
    const app = path.join(fx.root, 'app');
    assert.deepEqual(
      out.docs.map((d) => [d.scope, d.status, d.path]),
      [
        ['managed', 'active', path.join(managedDir, 'CLAUDE.md')],
        ['user', 'active', path.join(fx.home, '.claude', 'CLAUDE.md')],
        ['user', 'active', path.join(fx.home, '.claude', 'rules', 'tone.md')],
        ['parent', 'active', path.join(fx.dir, 'CLAUDE.md')],
        ['project', 'active', path.join(app, 'CLAUDE.md')],
        ['project', 'active', path.join(app, '.claude', 'rules', 'general.md')],
        ['local', 'active', path.join(app, 'CLAUDE.local.md')],
        ['project', 'conditional', path.join(app, '.claude', 'rules', 'testing.md')],
        ['project', 'on-demand', path.join(app, 'src', 'CLAUDE.md')],
      ],
    );
    for (const d of out.docs) assert.equal(d.repo.id, repo.id);
    assert.equal(new Set(out.docs.map((d) => d.id)).size, out.docs.length);

    // Managed and parent files can't be edited here, the repo's own can.
    const by = (scope) => out.docs.find((d) => d.scope === scope);
    assert.equal(by('managed').editable, false);
    assert.equal(by('parent').editable, false);
    assert.equal(by('local').editable, true);

    // The project CLAUDE.md carries its import, with tokens per file.
    const project = out.docs[4];
    assert.equal(imports(project.segments)[0].ref, 'docs/style.md');
    assert.ok(project.ownTokens > 0);
    assert.ok(project.totalTokens > project.ownTokens);
  } finally {
    fx.cleanup();
  }
});

test('instructionDocs: a file skipped by claudeMdExcludes keeps its place in the load order', async () => {
  const { fx, managedDir } = fullLoadOrderFixture();
  try {
    // The managed file matches too, but managed files can't be excluded.
    patchJson(path.join(fx.home, '.claude', 'settings.json'), { claudeMdExcludes: ['**/rules/general.md', '**/managed/CLAUDE.md'] });
    const model = await discover(opts(fx, { managedDir }));
    const out = instructionDocs(model, model.repos[0]);
    assert.deepEqual(
      out.docs.map((d) => [d.scope, d.status, path.basename(d.path)]),
      [
        ['managed', 'active', 'CLAUDE.md'],
        ['user', 'active', 'CLAUDE.md'],
        ['user', 'active', 'tone.md'],
        ['parent', 'active', 'CLAUDE.md'],
        ['project', 'active', 'CLAUDE.md'],
        ['project', 'disabled', 'general.md'],
        ['local', 'active', 'CLAUDE.local.md'],
        ['project', 'conditional', 'testing.md'],
        ['project', 'on-demand', 'CLAUDE.md'],
      ],
    );
    assert.match(out.docs[5].statusNote, /claudeMdExcludes "\*\*\/rules\/general\.md"/);
  } finally {
    fx.cleanup();
  }
});

test('instructionDocs: an excluded file does not count as an earlier import', async () => {
  const fx = copyFixture('one-repo');
  try {
    writeClaudeJson(fx.home, {});
    put(path.join(fx.home, '.claude', 'shared.md'), 'Shared rules.');
    put(path.join(fx.home, '.claude', 'CLAUDE.md'), 'Global. @~/.claude/shared.md');
    put(path.join(fx.root, 'app', 'CLAUDE.md'), 'Project. @~/.claude/shared.md');
    patchJson(path.join(fx.home, '.claude', 'settings.json'), { claudeMdExcludes: [path.join(fx.home, '.claude', 'CLAUDE.md')] });
    const model = await discover(opts(fx));
    const out = instructionDocs(model, model.repos[0]);
    assert.equal(out.docs.find((d) => d.scope === 'user').status, 'disabled');
    const project = out.docs.find((d) => d.scope === 'project' && d.path.endsWith('CLAUDE.md'));
    assert.equal(imports(project.segments)[0].alsoImportedBy, undefined);
  } finally {
    fx.cleanup();
  }
});

test('instructionDocs: the global layer on its own has only managed and global files', async () => {
  const { fx, managedDir } = fullLoadOrderFixture();
  try {
    const model = await discover(opts(fx, { managedDir }));
    const out = instructionDocs(model, null);
    assert.equal(out.repo, null);
    assert.deepEqual(
      out.docs.map((d) => d.scope),
      ['managed', 'user', 'user'],
    );
    for (const d of out.docs) assert.equal(d.repo, null);
  } finally {
    fx.cleanup();
  }
});

test('instructionDocs: a file imported by an earlier file in the load order is marked', async () => {
  const fx = copyFixture('one-repo');
  try {
    writeClaudeJson(fx.home, {});
    put(path.join(fx.home, '.claude', 'shared.md'), 'Shared rules.');
    put(path.join(fx.home, '.claude', 'CLAUDE.md'), 'Global. @~/.claude/shared.md');
    put(path.join(fx.root, 'app', 'CLAUDE.md'), 'Project. @~/.claude/shared.md');
    const model = await discover(opts(fx));
    const out = instructionDocs(model, model.repos[0]);
    const global = out.docs.find((d) => d.scope === 'user');
    const project = out.docs.find((d) => d.scope === 'project' && d.path.endsWith('CLAUDE.md'));
    assert.equal(imports(global.segments)[0].alsoImportedBy, undefined);
    // Each file is read on its own, so this isn't a duplicate inside the file.
    const repeat = imports(project.segments)[0];
    assert.equal(repeat.duplicate, false);
    assert.equal(repeat.alsoImportedBy, global.display);
  } finally {
    fx.cleanup();
  }
});

test('instructionDocs: all repos lists global files once and parents once', async () => {
  const fx = copyFixture('multi');
  try {
    writeClaudeJson(fx.home, {});
    const model = await discover(opts(fx));
    const out = instructionDocs(model, 'all');
    assert.equal(out.all, true);
    assert.equal(out.repos.length, model.repos.length);

    const globalMd = path.join(fx.home, '.claude', 'CLAUDE.md');
    const parentMd = path.join(fx.root, 'CLAUDE.md');
    const globals = out.docs.filter((d) => d.path === globalMd);
    assert.equal(globals.length, 1);
    assert.equal(globals[0].repo, null);
    assert.equal(out.docs[0].path, globalMd, 'global files come first');

    // Every repo in multi has code/CLAUDE.md above it. It is listed once.
    assert.ok(model.repos.length > 1);
    const parents = out.docs.filter((d) => d.path === parentMd);
    assert.equal(parents.length, 1);
    assert.equal(parents[0].scope, 'parent');
    assert.ok(parents[0].repo);

    // Each repo's own CLAUDE.md is tagged with that repo.
    for (const name of ['beta', 'gamma', 'notes', 'deep/group/delta']) {
      const repo = model.repos.find((r) => r.name === name);
      const own = out.docs.filter((d) => d.repo?.id === repo.id && d.scope === 'project');
      assert.equal(own.length, 1, name);
      assert.equal(own[0].path, path.join(repo.path, 'CLAUDE.md'));
      assert.deepEqual(own[0].repo, { id: repo.id, name: repo.name, display: repo.display });
    }
    assert.ok(!out.docs.some((d) => d.repo && (d.scope === 'user' || d.scope === 'managed')));
    assert.equal(new Set(out.docs.map((d) => d.id)).size, out.docs.length);
  } finally {
    fx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// sectionsAll
// ---------------------------------------------------------------------------

/**
 * multi plus a synced skill, a plugin enabled everywhere and a plugin
 * enabled only in alpha and gamma.
 */
function pluginFixture() {
  const fx = copyFixture('multi');
  try {
    writeClaudeJson(fx.home, {});
    const claude = path.join(fx.home, '.claude');
    put(path.join(claude, 'skills', 'synced', 'abc123', 'notes', 'SKILL.md'), '---\nname: notes\ndescription: Synced notes skill.\n---\n\nTake notes.');
    const everywhere = path.join(claude, 'plugins', 'cache', 'tools');
    const someRepos = path.join(claude, 'plugins', 'cache', 'extras');
    put(path.join(everywhere, 'skills', 'lint', 'SKILL.md'), '---\nname: lint\ndescription: Lint the code.\n---\n\nLint.');
    put(path.join(everywhere, 'agents', 'helper.md'), '---\nname: helper\ndescription: Plugin helper.\n---\n\nHelp.');
    put(path.join(someRepos, 'skills', 'docs', 'SKILL.md'), '---\nname: docs\ndescription: Write docs.\n---\n\nDocs.');
    put(
      path.join(claude, 'plugins', 'installed_plugins.json'),
      JSON.stringify({
        plugins: {
          'tools@market': [{ scope: 'user', installPath: everywhere }],
          'extras@market': [{ scope: 'user', installPath: someRepos }],
        },
      }),
    );
    patchJson(path.join(claude, 'settings.json'), { enabledPlugins: { 'tools@market': true } });
    patchJson(path.join(fx.root, 'alpha', '.claude', 'settings.local.json'), { enabledPlugins: { 'extras@market': true } });
    patchJson(path.join(fx.root, 'gamma', '.claude', 'settings.local.json'), { enabledPlugins: { 'extras@market': true } });
    return fx;
  } catch (err) {
    fx.cleanup();
    throw err;
  }
}

test('sectionsAll: global items once, repo items tagged, ids unique', async () => {
  const fx = pluginFixture();
  try {
    const model = await discover(opts(fx));
    const out = sectionsAll(model);
    const alpha = model.repos.find((r) => r.name === 'alpha');
    const beta = model.repos.find((r) => r.name === 'beta');
    const gamma = model.repos.find((r) => r.name === 'gamma');
    const all = Object.values(out.sections).flat();

    // Ids are unique across every section of the result.
    const ids = all.map((i) => i.id);
    assert.equal(new Set(ids).size, ids.length, `duplicate ids: ${ids.filter((id, n) => ids.indexOf(id) !== n).join(', ')}`);
    // Every item that belongs to a repo has an id that starts with that repo's id.
    assert.ok(all.some((i) => i.repo));
    for (const item of all) if (item.repo) assert.ok(item.id.startsWith(`${item.repo.id}:`), item.id);

    // code/CLAUDE.md sits above every repo in multi. It is listed once.
    const parentMd = out.sections.instructions.filter((i) => i.path === path.join(fx.root, 'CLAUDE.md'));
    assert.equal(parentMd.length, 1);
    assert.equal(parentMd[0].scope, 'parent');

    // The global skill and agent are listed once, without a repo.
    const globalFmt = path.join(fx.home, '.claude', 'skills', 'fmt', 'SKILL.md');
    assert.deepEqual(
      out.sections.skills.filter((s) => s.path === globalFmt).map((s) => s.repo),
      [null],
    );
    const globalReviewer = out.sections.agents.filter((a) => a.path === path.join(fx.home, '.claude', 'agents', 'reviewer.md'));
    assert.equal(globalReviewer.length, 1);
    assert.equal(globalReviewer[0].repo, null);

    // Repo items carry their repo and a prefixed id.
    const gammaFmt = out.sections.skills.find((s) => s.path === path.join(gamma.path, '.claude', 'skills', 'fmt', 'SKILL.md'));
    assert.equal(gammaFmt.repo.id, gamma.id);
    assert.ok(gammaFmt.id.startsWith(`${gamma.id}:`));
    const alphaReviewer = out.sections.agents.find((a) => a.repo?.id === alpha.id);
    assert.equal(alphaReviewer.path, path.join(alpha.path, '.claude', 'agents', 'reviewer.md'));
    const betaDeny = out.sections.permissions.find((p) => p.repo?.id === beta.id);
    assert.equal(betaDeny.rule, 'Bash(npm test *)');
    assert.equal(betaDeny.list, 'deny');

    // Global permissions appear once, not once per repo.
    const globalAllow = out.sections.permissions.filter((p) => p.rule === 'Bash(*)');
    assert.equal(globalAllow.length, 1);
    assert.equal(globalAllow[0].repo, null);

    // A setting alpha sets itself appears under alpha with every value.
    const globalModel = out.sections.settings.filter((s) => s.key === 'model' && s.repo === null);
    assert.equal(globalModel.length, 1);
    const alphaModel = out.sections.settings.find((s) => s.key === 'model' && s.repo?.id === alpha.id);
    assert.equal(alphaModel.effective, 'sonnet');
    assert.deepEqual(
      alphaModel.values.map((v) => [v.scope, v.value, v.status]),
      [
        ['user', 'opus', 'overridden'],
        ['local', 'sonnet', 'wins'],
      ],
    );
    // Beta doesn't set model, so it has no model row of its own.
    assert.ok(!out.sections.settings.some((s) => s.key === 'model' && s.repo?.id === beta.id));
    assert.deepEqual(
      out.repos.map((r) => r.id),
      model.repos.map((r) => r.id),
    );
  } finally {
    fx.cleanup();
  }
});

test('sectionsAll: origin is yours, plugin or synced, and plugin items are listed once', async () => {
  const fx = pluginFixture();
  try {
    const model = await discover(opts(fx));
    const out = sectionsAll(model);
    const alpha = model.repos.find((r) => r.name === 'alpha');
    const origin = (items, name) => items.filter((i) => i.name === name).map((i) => [i.origin, i.repo?.name ?? null]);

    assert.deepEqual(origin(out.sections.skills, 'fmt'), [
      ['yours', null],
      ['yours', 'gamma'],
    ]);
    assert.deepEqual(origin(out.sections.skills, 'notes'), [['synced', null]]);
    assert.deepEqual(origin(out.sections.skills, 'tools:lint'), [['plugin', null]]);
    assert.deepEqual(origin(out.sections.agents, 'tools:helper'), [['plugin', null]]);
    assert.deepEqual(origin(out.sections.agents, 'reviewer'), [
      ['yours', null],
      ['yours', 'alpha'],
    ]);

    // extras is enabled in alpha and gamma. Its skill is listed once, under alpha.
    const docs = out.sections.skills.filter((s) => s.name === 'extras:docs');
    assert.equal(docs.length, 1);
    assert.equal(docs[0].origin, 'plugin');
    assert.equal(docs[0].repo.id, alpha.id);

    // Only skills, commands and agents have an origin.
    for (const p of out.sections.permissions) assert.equal(p.origin, undefined);
  } finally {
    fx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

test('server: /api/sections and /api/instructions', async () => {
  const fx = copyFixture('multi');
  let app = null;
  try {
    writeClaudeJson(fx.home, {});
    app = createServer({ ...opts(fx), quiet: true });
    const { port } = await app.listen(0);
    const get = async (p, token = app.token) => {
      const res = await fetch(`http://127.0.0.1:${port}${p}`, { headers: token ? { 'X-Contextmap-Token': token } : {} });
      return { status: res.status, body: res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text() };
    };
    const repos = (await get('/api/repos')).body;
    const alpha = repos.find((r) => r.name === 'alpha');

    for (const route of ['/api/sections', '/api/instructions']) {
      assert.equal((await get(`${route}?repo=all`, null)).status, 401, `${route} without token`);
      assert.equal((await get(`${route}?repo=all`, 'wrong')).status, 401, `${route} with a wrong token`);

      const all = await get(`${route}?repo=all`);
      assert.equal(all.status, 200);
      assert.equal(all.body.all, true);
      assert.equal(all.body.repos.length, repos.length);

      const global = await get(`${route}?repo=global`);
      assert.equal(global.status, 200);
      assert.equal(global.body.repo, null);
      assert.deepEqual((await get(route)).body, global.body, `${route} defaults to global`);

      const one = await get(`${route}?repo=${alpha.id}`);
      assert.equal(one.status, 200);
      assert.equal(one.body.repo.id, alpha.id);

      for (const bad of ['ALPHA', '../x', 'abc;rm', '']) {
        assert.equal((await get(`${route}?repo=${encodeURIComponent(bad)}`)).status, 400, `${route} repo=${bad}`);
      }
      assert.equal((await get(`${route}?repo=deadbeef00000000`)).status, 404, `${route} unknown id`);
    }

    const sections = (await get(`/api/sections?repo=${alpha.id}`)).body;
    assert.ok(sections.sections.agents.some((a) => a.repo?.id === alpha.id));
    assert.ok('homeLocalSettings' in (await get('/api/sections?repo=global')).body);
    const instructions = (await get(`/api/instructions?repo=${alpha.id}`)).body;
    assert.deepEqual(
      instructions.docs.map((d) => d.scope),
      ['user', 'parent'],
    );
  } finally {
    if (app) await app.close();
    fx.cleanup();
  }
});

test('instructionDocs: an import of ~/.claude.json is flagged, never shown', async () => {
  const fx = copyFixture('one-repo');
  try {
    writeClaudeJson(fx.home, { mcpServers: { gh: { command: 'gh-mcp', env: { GITHUB_TOKEN: 'ghp_not_real_456' } } } });
    fs.writeFileSync(path.join(fx.root, 'app', 'CLAUDE.md'), '# App\n\n@~/.claude.json\n');
    const model = await discover(opts(fx));
    const out = instructionDocs(model, model.repos[0]);
    assert.doesNotMatch(JSON.stringify(out), /ghp_not_real_456/);
    const seg = out.docs.flatMap((d) => d.segments).find((s) => s.type === 'import' && s.ref === '~/.claude.json');
    assert.ok(seg.hidden);
    assert.deepEqual(seg.segments, []);
    // Being imported doesn't relabel the file as a repo file.
    assert.equal(model.files[path.join(fx.home, '.claude.json')].kind, 'claude-json');
  } finally {
    fx.cleanup();
  }
});
