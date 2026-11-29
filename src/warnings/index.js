// Warnings. They only explain: what was found, why it matters, which files
// are involved, and what you could do. There is no automatic fix, changes
// go through the normal editor and its diff.

import { SCOPES, PERMISSION_EXPLAIN } from '../claude-code.js';
import { resolveRepo, settingsLayers, mergeSettings } from '../resolve.js';
import { estimateTokens } from '../tokens.js';
import { BLOATED, REPEATED_MIN_REPOS, RISKY_RULES, RISKY_MODES, INSTRUCTION_PATTERNS, IGNORE_REPEATED_KEYS } from './config.js';

const label = (scope) => SCOPES[scope]?.label ?? scope;
const fileRef = (x, note) => ({ path: x.path, display: x.display, scope: x.scope, ...(note ? { note } : {}) });
const fmt = (n) => n.toLocaleString('en-GB');
const show = (v) => JSON.stringify(v);

/** The biggest ## sections of a Markdown text, by estimated tokens. */
function bigSections(text, n) {
  const parts = [];
  let cur = { title: '(top of file)', text: '' };
  for (const line of String(text).split('\n')) {
    const m = line.match(/^#{1,3}\s+(.+)/);
    if (m) {
      parts.push(cur);
      cur = { title: m[1].trim(), text: '' };
    }
    cur.text += line + '\n';
  }
  parts.push(cur);
  return parts
    .map((p) => ({ title: p.title, tokens: estimateTokens(p.text) }))
    .filter((p) => p.tokens > 0)
    .sort((a, b) => b.tokens - a.tokens)
    .slice(0, n);
}

// ---------------------------------------------------------------------------
// 1. Bloated CLAUDE.md
// ---------------------------------------------------------------------------

function bloated(mem, repo) {
  const t = BLOATED[mem.scope];
  if (!t || mem.totalTokens < t.warn) return null;
  const everywhere = mem.scope === 'user' || mem.scope === 'managed';
  const sections = bigSections([mem.text, ...mem.imports.filter((i) => i.text).map((i) => i.text)].join('\n'), BLOATED.topSections);
  return {
    type: 'bloated',
    severity: mem.totalTokens >= t.high ? 'high' : 'medium',
    repo,
    title: `${mem.display} costs ≈ ${fmt(mem.totalTokens)} tokens in every session${everywhere ? ', in every repo' : ''}`,
    what: `This instruction file${mem.imports.length ? ' and what it imports add' : ' adds'} up to about ${fmt(mem.totalTokens)} tokens. The biggest parts: ${sections.map((s) => `"${s.title}" (≈ ${fmt(s.tokens)})`).join(', ')}.`,
    why: `CLAUDE.md is loaded in full at the start of ${everywhere ? 'every session in every repo' : 'every session here'}, whether or not it is relevant. Long instructions also make it more likely that some are ignored.`,
    files: [fileRef(mem), ...mem.imports.filter((i) => i.exists && !i.duplicate).map((i) => fileRef({ ...i, display: i.path, scope: mem.scope }, `imported, ≈ ${fmt(i.tokens)} tokens`))],
    suggestion: 'Move step-by-step procedures into skills. A skill costs only its one-line description until it is used. Keep CLAUDE.md for short rules that apply to almost every task.',
  };
}

// ---------------------------------------------------------------------------
// 2. Duplicate or conflicting rules within one repo
// ---------------------------------------------------------------------------

function conflicts(model, repo, view, coveredKeys = new Set()) {
  const out = [];
  const repoScopes = new Set(['project', 'local']);
  const perms = view.buckets.access.find((g) => g.key === 'permissions').items;

  // Same rule in the same list, in more than one file.
  const seen = new Set();
  for (const p of perms) {
    const same = perms.filter((o) => o.rule === p.rule && o.list === p.list);
    const key = `${p.list}:${p.rule}`;
    if (same.length < 2 || seen.has(key)) continue;
    seen.add(key);
    if (repo && !same.some((s) => repoScopes.has(s.scope))) continue;
    if (!repo && same.some((s) => repoScopes.has(s.scope))) continue;
    out.push({
      type: 'conflict',
      severity: 'info',
      repo,
      title: `"${p.rule}" is in ${p.list} ${same.length} times`,
      what: `The same ${p.list} rule is in ${same.map((s) => label(s.scope).toLowerCase()).join(' and ')}.`,
      why: 'Rules from all scopes add up, so the copies change nothing. They make it harder to see where a rule really comes from, and removing one copy does not remove the rule.',
      files: same.map((s) => fileRef(s)),
      suggestion: same.some((s) => s.scope === 'user') ? 'Keep the global copy and remove the others, unless the repo needs it for teammates too.' : 'Keep one copy.',
    });
  }

  // Allowed in one place, denied in another.
  for (const p of perms.filter((x) => x.beatenBy && (x.list === 'allow' || x.list === 'ask'))) {
    const involvesRepo = repoScopes.has(p.scope) || repoScopes.has(p.beatenBy.scope);
    if (Boolean(repo) !== involvesRepo) continue;
    out.push({
      type: 'conflict',
      severity: 'medium',
      repo,
      title: p.beatenBy.list === 'deny' ? `"${p.rule}" is allowed and denied at the same time` : `"${p.rule}" is both allowed and set to ask`,
      what: `${label(p.scope)} has it under ${p.list}. ${label(p.beatenBy.scope)} has "${p.beatenBy.rule}" under ${p.beatenBy.list}.`,
      why: `${p.statusNote} The ${p.list} rule never takes effect.`,
      files: [fileRef(p, `${p.list}: ${p.rule}`), fileRef(p.beatenBy, `wins: ${p.beatenBy.rule}`)],
      suggestion: `Decide which one you want. If the block is intended, remove the ${p.list} rule so nobody thinks it works.`,
    });
  }

  // Skills, agents, commands with the same name.
  const named = [...view.buckets.always.find((g) => g.key === 'skills').items, ...view.buckets.always.find((g) => g.key === 'agents').items, ...view.buckets.always.find((g) => g.key === 'commands').items];
  for (const loser of named.filter((i) => i.status === 'shadowed')) {
    const involvesRepo = repoScopes.has(loser.scope) || repoScopes.has(loser.beatenBy.scope);
    if (Boolean(repo) !== involvesRepo) continue;
    out.push({
      type: 'conflict',
      severity: 'medium',
      repo,
      title: `Two ${loser.kind}s called "${loser.name}"`,
      what: `There is a ${loser.kind} "${loser.name}" in ${label(loser.scope).toLowerCase()} and one in ${label(loser.beatenBy.scope).toLowerCase()}.`,
      why: `${loser.statusNote} The other one is never used here, which is easy to miss when you edit it.`,
      files: [fileRef(loser.beatenBy, 'wins'), fileRef(loser, 'ignored here')],
      suggestion: 'Rename one, or delete the one you no longer need.',
    });
  }

  // A repo setting that repeats the global value.
  if (repo) {
    for (const row of view.buckets.access.find((g) => g.key === 'settings').items.concat(view.buckets.access.find((g) => g.key === 'env').items)) {
      const user = row.values?.find((v) => v.scope === 'user' && v.sameAsWinner);
      // Repeated in several repos: the cross-repo warning already lists this copy.
      if (!user || coveredKeys.has(row.key)) continue;
      const winner = row.values.find((v) => v.status === 'wins');
      out.push({
        type: 'conflict',
        severity: 'info',
        repo,
        title: `${row.key} is set to the same value globally and in this repo`,
        what: `Both ${label('user').toLowerCase()} and ${label(winner.scope).toLowerCase()} set ${row.key} to ${show(row.effective)}.`,
        why: `The repo copy wins, so if you later change the global value, this repo silently keeps the old one.`,
        files: [fileRef(user), fileRef(winner, 'wins')],
        suggestion: winner.scope === 'project' ? 'Remove the repo copy, unless teammates need this setting too. The shared file is committed, so it applies to them.' : 'Remove the repo copy and rely on the global one.',
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 3. Same setting repeated across repos
// ---------------------------------------------------------------------------

function repeated(model) {
  const out = [];
  const globalSettings = model.global.settings?.data ?? {};
  const globalView = mergeSettings(settingsLayers(model, null));
  const copies = new Map();
  for (const repo of model.repos) {
    for (const file of [repo.project.settings, repo.local.settings]) {
      if (!file?.exists || !file.data || file.error) continue;
      const { rows } = mergeSettings([file]);
      for (const row of rows) {
        if (IGNORE_REPEATED_KEYS.has(row.key)) continue;
        if (row.merge === 'concat') {
          for (const v of row.effective) {
            const k = `item:${row.key}:${show(v)}`;
            if (!copies.has(k)) copies.set(k, { key: row.key, value: v, list: true, at: [] });
            copies.get(k).at.push({ repo, file });
          }
        } else {
          const k = `value:${row.key}:${show(row.effective)}`;
          if (!copies.has(k)) copies.set(k, { key: row.key, value: row.effective, list: false, at: [] });
          copies.get(k).at.push({ repo, file });
        }
      }
    }
  }
  for (const c of copies.values()) {
    const repos = new Set(c.at.map((a) => a.repo.id));
    if (repos.size < REPEATED_MIN_REPOS) continue;
    const globalRow = globalView.rows.find((r) => r.key === c.key);
    const alreadyGlobal = c.list ? (globalRow?.effective ?? []).some((v) => show(v) === show(c.value)) : globalRow && show(globalRow.effective) === show(c.value);
    const shared = c.at.filter((a) => a.file.scope === 'project');
    const what = c.list ? `${show(c.value)} is in ${c.key}` : `${c.key} is set to ${show(c.value)}`;
    out.push({
      type: 'repeated',
      severity: c.at.length >= 4 ? 'medium' : 'info',
      repo: null,
      key: c.list ? null : c.key,
      title: `${what} in ${repos.size} repos`,
      what: `The same ${c.list ? 'entry' : 'value'} appears in ${c.at.length} repo settings files${alreadyGlobal ? ', and it is already set globally' : ''}.`,
      why: alreadyGlobal
        ? 'The global setting already covers every repo, so these copies only make it harder to change later.'
        : 'If you want this everywhere, setting it once globally is simpler, and new repos get it too.',
      files: c.at.map((a) => fileRef(a.file, `${a.repo.name}${a.file.scope === 'project' ? ', shared with teammates' : ''}`)),
      suggestion:
        (alreadyGlobal ? 'Remove the repo copies.' : `Set ${c.key} once in ~/.claude/settings.json (scope "Everywhere"), then remove the repo copies.`) +
        (shared.length
          ? ` ${shared.length === 1 ? 'One copy is' : `${shared.length} copies are`} in the shared .claude/settings.json. Removing ${shared.length === 1 ? 'it' : 'them'} there also removes the setting for teammates, who may not have it globally.`
          : ''),
    });
  }
  // Most widespread first.
  return out.sort((a, b) => b.files.length - a.files.length);
}

// ---------------------------------------------------------------------------
// 4. Risky permissions
// ---------------------------------------------------------------------------

function risky(items, repo) {
  const out = [];
  for (const p of items) {
    if (p.list !== 'allow' || p.status !== 'active') continue;
    const hit = RISKY_RULES.find((r) => r.match.test(p.rule));
    if (!hit) continue;
    out.push({
      type: 'risky',
      severity: hit.severity,
      repo,
      title: `Broad allow rule: ${p.rule}`,
      what: `${label(p.scope)} allows "${p.rule}". ${PERMISSION_EXPLAIN.allow}`,
      why: hit.why,
      files: [fileRef(p)],
      suggestion: 'Allow narrower commands instead, like Bash(npm run test *), or move the rule to "ask" so Claude checks with you first.',
    });
  }
  return out;
}

function riskyMode(row, repo) {
  if (!row) return null;
  const hit = RISKY_MODES[row.effective];
  if (!hit) return null;
  return {
    type: 'risky',
    severity: hit.severity,
    repo,
    title: `Sessions start in "${row.effective}" mode`,
    what: `permissions.defaultMode is "${row.effective}", set in ${label(row.scope).toLowerCase()}.`,
    why: hit.why,
    files: [fileRef(row)],
    suggestion: 'Use this mode for single sessions (Shift+Tab or a flag) rather than as the default.',
  };
}

// ---------------------------------------------------------------------------
// 5. Instruction that should be a setting or hook
// ---------------------------------------------------------------------------

function instructions(mems, effective, repo) {
  const out = [];
  for (const mem of mems) {
    const sources = [{ path: mem.path, display: mem.display, text: mem.text }, ...mem.imports.filter((i) => i.text).map((i) => ({ path: i.path, display: i.path, text: i.text }))];
    for (const src of sources) {
      const lines = String(src.text).split('\n');
      let inCode = false;
      lines.forEach((line, i) => {
        if (/^\s*(```|~~~)/.test(line)) inCode = !inCode;
        if (inCode) return;
        for (const p of INSTRUCTION_PATTERNS) {
          if (!p.pattern.test(line)) continue;
          const enforced = p.isEnforced(effective);
          out.push({
            type: 'instruction',
            severity: 'info',
            repo,
            title: enforced ? `A CLAUDE.md line repeats what ${p.instead} already enforces` : `A CLAUDE.md line could be ${p.instead}`,
            what: `Line ${i + 1} of ${src.display}: "${line.trim().slice(0, 160)}"`,
            why: enforced
              ? 'The setting already applies, so this line only costs tokens in every session.'
              : `Instructions are followed most of the time. ${p.kind === 'hook' ? 'A hook runs every time' : 'A setting always applies'}, no matter what the model decides.`,
            files: [{ path: src.path, display: src.display, scope: mem.scope, note: `line ${i + 1}` }],
            suggestion: enforced ? 'Remove the line.' : `Use ${p.instead} instead, for example ${p.example}. Then remove the line.`,
          });
          break;
        }
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------

/**
 * All warnings for the model. Each has a stable id, a type, a severity
 * (high, medium, info), the repo it belongs to (null for global ones), and
 * what/why/files/suggestion texts.
 */
export function computeWarnings(model) {
  const out = [];
  const globalView = resolveRepo(model, null);
  const globalPerms = globalView.buckets.access.find((g) => g.key === 'permissions').items;
  const globalSettingRows = globalView.buckets.access.find((g) => g.key === 'settings').items;

  for (const mem of [...(model.managed?.claudeMd ?? []), ...model.global.claudeMd, ...model.global.rules]) {
    const w = bloated(mem, null);
    if (w) out.push(w);
  }
  out.push(...conflicts(model, null, globalView));
  const rep = repeated(model);
  out.push(...rep);
  const coveredKeys = new Set(rep.map((w) => w.key));
  out.push(...risky(globalPerms, null));
  const gm = riskyMode(globalSettingRows.find((r) => r.key === 'permissions.defaultMode'), null);
  if (gm) out.push(gm);
  out.push(...instructions([...model.global.claudeMd, ...model.global.rules], globalView.effective, null));

  const seenParents = new Set();
  for (const repo of model.repos) {
    const view = resolveRepo(model, repo);
    const ref = { id: repo.id, name: repo.name };
    for (const mem of [...repo.parents.filter((p) => !seenParents.has(p.path)), ...repo.project.claudeMd, ...repo.project.rules, ...repo.local.claudeMd]) {
      if (mem.scope === 'parent') seenParents.add(mem.path);
      const w = bloated(mem, mem.scope === 'parent' ? null : ref);
      if (w) out.push(w);
    }
    out.push(...conflicts(model, ref, view, coveredKeys));
    const perms = view.buckets.access.find((g) => g.key === 'permissions').items.filter((p) => p.scope === 'project' || p.scope === 'local');
    out.push(...risky(perms, ref));
    const mode = view.buckets.access.find((g) => g.key === 'settings').items.find((r) => r.key === 'permissions.defaultMode');
    if (mode && (mode.scope === 'project' || mode.scope === 'local')) {
      const w = riskyMode(mode, ref);
      if (w) out.push(w);
    }
    out.push(...instructions([...repo.project.claudeMd, ...repo.project.rules, ...repo.local.claudeMd], view.effective, ref));
  }

  const order = { high: 0, medium: 1, info: 2 };
  return out
    .map((w) => ({ ...w, id: `${w.type}:${w.repo?.id ?? 'global'}:${w.title}` }))
    .sort((a, b) => order[a.severity] - order[b.severity]);
}
