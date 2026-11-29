// Every threshold and pattern the warnings use. Tune them here.

/** 1. Bloated CLAUDE.md, in estimated tokens (imports included). */
export const BLOATED = {
  // A global file is loaded in every session in every repo, so it gets a lower bar.
  user: { warn: 1500, high: 4000 },
  managed: { warn: 3000, high: 8000 },
  parent: { warn: 1500, high: 4000 },
  project: { warn: 3000, high: 8000 },
  local: { warn: 2000, high: 6000 },
  // How many of the biggest sections to name in the warning.
  topSections: 3,
};

/** 3. A setting or rule repeated across repos is reported from this many copies on. */
export const REPEATED_MIN_REPOS = 2;

/**
 * 4. Risky permission rules. Checked against allow rules (and defaultMode).
 * `match` is tested against the full rule text.
 */
export const RISKY_RULES = [
  { match: /^Bash(\(\s*\*?\s*\))?$/, severity: 'high', why: 'Claude may run any shell command without asking, including ones that delete files or push code.' },
  { match: /^Bash\((sudo|su)\b/, severity: 'high', why: 'Claude may run commands as root without asking.' },
  // Only rm with wildcard arguments, like rm *, rm -rf *, rm:*. A rule for one specific path is fine.
  { match: /^Bash\(rm(\s+-\w+)*\s*(:?\*|\/\s*\*?\s*\)|~)/, severity: 'high', why: 'Claude may delete any file without asking.' },
  { match: /^Bash\(git push\b.*(--force|-f\b|\*)/, severity: 'medium', why: 'Claude may push, possibly with --force, without asking. That changes the remote for everyone.' },
  { match: /^Bash\((curl|wget)\b.*\*/, severity: 'medium', why: 'Claude may download from or send data to any URL without asking.' },
  { match: /^Bash\((chmod|chown)\b/, severity: 'medium', why: 'Claude may change file permissions without asking.' },
  { match: /^Bash\((docker|kubectl|terraform|aws|gcloud|az)\b/, severity: 'medium', why: 'Claude may change infrastructure or containers without asking.' },
  { match: /^(Edit|Write)(\(\s*(\*\*|\/\*\*|\/\/\*\*|~\/\*\*|\*)\s*\))?$/, severity: 'medium', why: 'Claude may edit any file without asking, not just files in the repo.' },
  { match: /^(Edit|Write)\(\/\/|^(Edit|Write)\(~/, severity: 'medium', why: 'Claude may edit files outside the repo without asking.' },
  { match: /^Read\((~\/\*\*|\/\/\*\*|~\/\.ssh|~\/\.aws)/, severity: 'medium', why: 'Claude may read your whole home folder or credential files without asking.' },
  { match: /^WebFetch(\(\s*\*?\s*\))?$/, severity: 'info', why: 'Claude may fetch any website without asking.' },
  { match: /^mcp__\*$|^mcp__.*__\*$/, severity: 'info', why: 'Every tool of this MCP server is allowed without asking, including ones that change things.' },
];

export const RISKY_MODES = {
  bypassPermissions: { severity: 'high', why: 'Claude never asks before doing anything.' },
  dontAsk: { severity: 'medium', why: 'Claude won\'t prompt you, so anything not explicitly allowed is refused silently.' },
  acceptEdits: { severity: 'info', why: 'File edits are accepted without asking.' },
};

/**
 * 5. CLAUDE.md lines asking for something a setting or hook would enforce.
 * `pattern` runs on one line at a time. `isEnforced(effective)` tells whether
 * the setting already does it, so the line only costs tokens.
 * Add new entries at the end. Keep patterns narrow: a false alarm is worse
 * than a miss here.
 */
export const INSTRUCTION_PATTERNS = [
  {
    id: 'attribution',
    pattern: /\b(never|don't|do not|no|without|avoid|remove)\b.*\b(attribution|co-?authored-?by|generated with claude|claude code (footer|signature|credit))/i,
    instead: 'the "attribution" setting',
    example: '"attribution": { "commit": "", "pr": "" }',
    kind: 'setting',
    isEnforced: (s) => s.attribution === false || (s.attribution && s.attribution.commit === '' && s.attribution.pr === ''),
  },
  {
    id: 'env-file',
    pattern: /\b(never|don't|do not)\b.*\b(read|open|cat|touch|look at)\b.*\.env\b/i,
    instead: 'a deny rule',
    example: 'permissions.deny: ["Read(./.env)", "Read(./.env.*)"]',
    kind: 'permission',
    isEnforced: (s) => (s.permissions?.deny ?? []).some((r) => /^Read\(.*\.env/.test(r)),
  },
  {
    id: 'force-push',
    pattern: /\b(never|don't|do not)\b.*\b(force[- ]push|push (-f|--force))/i,
    instead: 'a deny rule',
    example: 'permissions.deny: ["Bash(git push --force *)", "Bash(git push -f *)"]',
    kind: 'permission',
    isEnforced: (s) => (s.permissions?.deny ?? []).some((r) => /git push.*(-f|force)/.test(r)),
  },
  {
    id: 'push-main',
    pattern: /\b(never|don't|do not)\b.*\b(push|commit)\b.*\b(to )?(main|master)\b/i,
    instead: 'a deny rule or a PreToolUse hook',
    example: 'permissions.deny: ["Bash(git push * main)", "Bash(git push origin main)"]',
    kind: 'permission',
    isEnforced: (s) => (s.permissions?.deny ?? []).some((r) => /git push.*(main|master)/.test(r)),
  },
  {
    id: 'rm-rf',
    pattern: /\b(never|don't|do not)\b.*\b(rm -rf|delete (any )?files)\b/i,
    instead: 'a deny rule',
    example: 'permissions.deny: ["Bash(rm -rf *)"]',
    kind: 'permission',
    isEnforced: (s) => (s.permissions?.deny ?? []).some((r) => /^Bash\(rm/.test(r)),
  },
  {
    id: 'sudo',
    pattern: /\b(never|don't|do not)\b.*\bsudo\b/i,
    instead: 'a deny rule',
    example: 'permissions.deny: ["Bash(sudo *)"]',
    kind: 'permission',
    isEnforced: (s) => (s.permissions?.deny ?? []).some((r) => /^Bash\(sudo/.test(r)),
  },
  {
    id: 'format-after-edit',
    pattern: /\b(always|must|after (every|each)|whenever)\b.*\b(run|use|apply)\b.*\b(prettier|eslint --fix|black|ruff format|gofmt|rustfmt|the formatter|format(ter)?)\b/i,
    instead: 'a PostToolUse hook',
    example: '"hooks": { "PostToolUse": [{ "matcher": "Edit|Write", "hooks": [{ "type": "command", "command": "npx prettier --write ." }] }] }',
    kind: 'hook',
    isEnforced: (s) => Array.isArray(s.hooks?.PostToolUse) && s.hooks.PostToolUse.length > 0,
  },
  {
    id: 'tests-before-commit',
    pattern: /\b(always|must)\b.*\b(run|execute)\b.*\btests?\b.*\bbefore\b.*\b(commit|push)/i,
    instead: 'a PreToolUse hook on git commit',
    example: '"hooks": { "PreToolUse": [{ "matcher": "Bash", "hooks": [{ "type": "command", "command": "./scripts/check-commit.sh" }] }] }',
    kind: 'hook',
    isEnforced: (s) => Array.isArray(s.hooks?.PreToolUse) && s.hooks.PreToolUse.length > 0,
  },
  {
    id: 'model',
    pattern: /\b(always|only)\b.*\buse\b.*\b(opus|sonnet|haiku|fable)\b/i,
    instead: 'the "model" setting',
    example: '"model": "opus"',
    kind: 'setting',
    isEnforced: (s) => typeof s.model === 'string',
  },
];

/** Settings that are personal by nature. Repeating them across repos is still worth a note. */
export const IGNORE_REPEATED_KEYS = new Set(['$schema']);
