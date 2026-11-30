// Everything contextmap knows about how Claude Code finds and combines its
// configuration lives in this file. When Claude Code changes where it reads
// something, or how layers are merged, this is the one file to update.
//
// Source: the Claude Code docs at code.claude.com/docs (pages: Settings,
// Settings reference, Managed settings, Memory, Permissions, Skills,
// Subagents, Slash commands, Hooks, MCP, Plugins reference). Checked on
// 2026-11-29 against the docs build "Last updated 2026-11-28", which cites
// Claude Code features up to v2.1.331.
//
// Where the docs were silent we made a choice and say so in a comment
// starting with "Not in the docs".

import path from 'node:path';

export const DOCS_CHECKED = {
  date: '2026-11-29',
  docsBuild: '2026-11-28',
  claudeCodeVersion: '2.1.331',
  pages: [
    'https://code.claude.com/docs/en/settings',
    'https://code.claude.com/docs/en/settings-reference',
    'https://code.claude.com/docs/en/managed-settings',
    'https://code.claude.com/docs/en/memory',
    'https://code.claude.com/docs/en/permissions',
    'https://code.claude.com/docs/en/skills',
    'https://code.claude.com/docs/en/sub-agents',
    'https://code.claude.com/docs/en/slash-commands',
    'https://code.claude.com/docs/en/hooks',
    'https://code.claude.com/docs/en/mcp',
    'https://code.claude.com/docs/en/plugins-reference',
  ],
};

// ---------------------------------------------------------------------------
// Scopes
// ---------------------------------------------------------------------------

/**
 * The places configuration can come from. `rank` is the settings precedence:
 * a higher rank wins when the same setting is set in two places.
 * `parent` and `plugin` don't take part in settings precedence.
 */
export const SCOPES = {
  managed: {
    label: 'Managed',
    long: 'Managed by your organisation',
    explain: 'Set by an administrator for everyone in the organisation. Always wins. Read-only here.',
    committed: null,
    rank: 4,
  },
  local: {
    label: 'Only me, this repo',
    long: 'Project, personal',
    explain: 'Only you, only in this repo. Not committed to git.',
    committed: false,
    rank: 3,
  },
  project: {
    label: 'This repo, shared',
    long: 'Project, shared',
    explain: 'Everyone working on this repo. Committed to git.',
    committed: true,
    rank: 2,
  },
  user: {
    label: 'Everywhere',
    long: 'Global (you)',
    explain: 'You, in every repo on this machine. Lives in ~/.claude.',
    committed: false,
    rank: 1,
  },
  parent: {
    label: 'Parent folder',
    long: 'Parent folder',
    explain: 'A CLAUDE.md in a folder above the repo. Loaded for every repo below that folder.',
    committed: null,
    rank: 0,
  },
  plugin: {
    label: 'Plugin',
    long: 'Plugin',
    explain: 'Comes from an installed and enabled plugin.',
    committed: null,
    rank: 0,
  },
};

/** The scopes a user can choose when adding something new. */
export const WRITABLE_SCOPES = ['user', 'project', 'local'];

// ---------------------------------------------------------------------------
// File locations
// ---------------------------------------------------------------------------

export function userPaths(home) {
  const dir = path.join(home, '.claude');
  return {
    dir,
    settings: path.join(dir, 'settings.json'),
    // Claude Code treats ~/.claude/settings.local.json as the *local project*
    // settings of a session started in the home folder. It does not apply to
    // other repos, so we show it separately.
    homeLocalSettings: path.join(dir, 'settings.local.json'),
    claudeMd: path.join(dir, 'CLAUDE.md'),
    rulesDir: path.join(dir, 'rules'),
    skillsDir: path.join(dir, 'skills'),
    commandsDir: path.join(dir, 'commands'),
    agentsDir: path.join(dir, 'agents'),
    pluginsFile: path.join(dir, 'plugins', 'installed_plugins.json'),
    // Not inside ~/.claude, but this is where Claude Code keeps user and
    // local scope MCP servers. contextmap only reads it, never writes it.
    claudeJson: path.join(home, '.claude.json'),
  };
}

export function projectPaths(repo) {
  const dir = path.join(repo, '.claude');
  return {
    dir,
    // Both locations are valid for the shared project CLAUDE.md.
    claudeMd: [path.join(repo, 'CLAUDE.md'), path.join(dir, 'CLAUDE.md')],
    localClaudeMd: path.join(repo, 'CLAUDE.local.md'),
    settings: path.join(dir, 'settings.json'),
    localSettings: path.join(dir, 'settings.local.json'),
    rulesDir: path.join(dir, 'rules'),
    skillsDir: path.join(dir, 'skills'),
    commandsDir: path.join(dir, 'commands'),
    agentsDir: path.join(dir, 'agents'),
    mcpJson: path.join(repo, '.mcp.json'),
  };
}

export function managedPaths(platform = process.platform) {
  let dir = null;
  if (platform === 'darwin') dir = path.join('/', 'Library', 'Application Support', 'ClaudeCode');
  else if (platform === 'linux') dir = path.join('/', 'etc', 'claude-code');
  else if (platform === 'win32') dir = path.join('C:', 'Program Files', 'ClaudeCode');
  if (!dir) return null;
  return {
    dir,
    settings: path.join(dir, 'managed-settings.json'),
    // Drop-ins: every *.json here is merged after managed-settings.json,
    // in alphabetical order. Hidden files are ignored.
    dropInDir: path.join(dir, 'managed-settings.d'),
    claudeMd: path.join(dir, 'CLAUDE.md'),
    mcpJson: path.join(dir, 'managed-mcp.json'),
    skillsDir: path.join(dir, '.claude', 'skills'),
    agentsDir: path.join(dir, '.claude', 'agents'),
  };
  // Managed settings can also come from MDM profiles, the Windows registry
  // or the claude.ai admin console. contextmap can't see those.
}

/** File names that make a folder count as "has Claude Code configuration". */
export const PROJECT_MARKERS = ['CLAUDE.md', 'CLAUDE.local.md', '.mcp.json', path.join('.claude', 'settings.json'), path.join('.claude', 'settings.local.json'), path.join('.claude', 'CLAUDE.md'), path.join('.claude', 'skills'), path.join('.claude', 'agents'), path.join('.claude', 'commands'), path.join('.claude', 'rules')];

/** Instruction file names Claude Code looks for in parent and child folders. */
export const MEMORY_FILE_NAMES = ['CLAUDE.md', 'CLAUDE.local.md'];

// ---------------------------------------------------------------------------
// CLAUDE.md imports
// ---------------------------------------------------------------------------

/** `@path/to/file` inside a CLAUDE.md pulls that file in. Imports nest up to four hops. */
export const MAX_IMPORT_DEPTH = 4;

/**
 * Find `@path` imports in a CLAUDE.md. Imports inside code spans and code
 * blocks are ignored, as Claude Code does.
 */
export function findImports(text) {
  return findImportSpans(text).map((s) => s.ref);
}

/**
 * Like findImports, but also says where each import is: `index` is the
 * offset of the `@` and `line` is its 0-based line. Code is blanked out
 * instead of removed, so the offsets match the original text.
 */
export function findImportSpans(text) {
  const masked = maskCode(String(text ?? ''));
  const out = [];
  const re = /(^|\s)@((?:~[\\/]|\.{1,2}[\\/]|[\\/])?[^\s`'"()<>]+)/g;
  let m;
  while ((m = re.exec(masked))) {
    const ref = m[2].replace(/[.,;:!?]+$/, '');
    if (ref.includes('@')) continue; // an email address, not an import
    const index = m.index + m[1].length;
    out.push({ ref, index, line: masked.slice(0, index).split('\n').length - 1 });
  }
  return out;
}

/**
 * Blank out Markdown code with spaces, keeping newlines, so offsets stay
 * the same. Follows CommonMark for the cases that matter here: a fence of
 * three or more backticks or tildes closes only with a fence of the same
 * character that is at least as long, an unclosed fence runs to the end,
 * and a code span closes with a backtick run of the same length.
 * Not in the docs: whether Claude Code also skips four-space indented code
 * blocks. contextmap treats them as text.
 */
export function maskCode(text) {
  const blank = (s) => s.replace(/[^\n]/g, ' ');
  const lines = text.split('\n');
  let fence = null;
  const out = lines.map((line) => {
    const m = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (fence) {
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length && !line.slice(m[0].length).trim()) fence = null;
      return blank(line);
    }
    if (m && !(m[1][0] === '`' && line.slice(m[0].length).includes('`'))) {
      fence = m[1];
      return blank(line);
    }
    return line;
  });
  return maskCodeSpans(out.join('\n'), blank);
}

/**
 * Code spans in one linear pass. A run of N backticks opens a span that the
 * next run of exactly N backticks closes. A span can't cross a blank line.
 * A regex with backreferences did the same, but took minutes on a long run
 * of backticks.
 */
function maskCodeSpans(text, blank) {
  const runs = [];
  for (const m of text.matchAll(/`+/g)) runs.push({ at: m.index, len: m[0].length });
  // For each run, the index of the next run with the same length.
  const next = new Array(runs.length).fill(-1);
  const lastOfLen = new Map();
  for (let i = runs.length - 1; i >= 0; i--) {
    next[i] = lastOfLen.get(runs[i].len) ?? -1;
    lastOfLen.set(runs[i].len, i);
  }
  // Blank lines, so "does this span cross one" is a lookup, not a scan.
  const breaks = [...text.matchAll(/\n[ \t]*\n/g)].map((m) => m.index);
  const crossesBreak = (from, to) => {
    let lo = 0;
    let hi = breaks.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (breaks[mid] < from) lo = mid + 1;
      else hi = mid;
    }
    return lo < breaks.length && breaks[lo] < to;
  };
  let out = '';
  let pos = 0;
  let i = 0;
  while (i < runs.length) {
    const open = runs[i];
    const j = next[i];
    const end = j === -1 ? -1 : runs[j].at + runs[j].len;
    if (j === -1 || crossesBreak(open.at, end)) {
      i += 1;
      continue;
    }
    out += text.slice(pos, open.at) + blank(text.slice(open.at, end));
    pos = end;
    i = j + 1;
  }
  return out + text.slice(pos);
}

export function resolveImport(ref, fromFile, home) {
  if (ref.startsWith('~/') || ref.startsWith('~\\')) return path.join(home, ref.slice(2));
  if (path.isAbsolute(ref)) return ref;
  return path.resolve(path.dirname(fromFile), ref);
}

// ---------------------------------------------------------------------------
// Settings merge rules
// ---------------------------------------------------------------------------

/**
 * Settings precedence, lowest first. `--settings` on the command line sits
 * between local and managed, but contextmap can't see it.
 */
export const SETTINGS_ORDER = ['user', 'project', 'local', 'managed'];

/**
 * Keys whose whole value comes from the highest scope, even though they
 * are lists or objects ("Settings" page, exceptions to list merging).
 */
export const WHOLE_VALUE_KEYS = new Set(['fallbackModel', 'modelPicker', 'availableModels', 'extraKnownMarketplaces', 'managedMcpServers', 'statusLine', 'attribution']);

/**
 * How a settings value is combined across scopes.
 * - Lists (permissions.allow, permissions.deny, ...) are combined:
 *   "Claude Code combines the lists instead of picking one".
 * - Plain values (model, a single env var) come from the highest scope:
 *   "a key set at a higher level overrides the same key set lower down".
 * - Objects (env, permissions, hooks, enabledPlugins) are merged key by key.
 *   Not in the docs for normal settings files, but it is what the docs say
 *   for managed drop-ins, and the only reading under which lists inside
 *   objects (permissions.allow) can be combined.
 * - `attribution` and `statusLine` are treated as one value. Not in the
 *   docs either. We chose this because `attribution` can be `false` or an
 *   object, and mixing those key by key would be meaningless.
 */
export function mergeKind(value, keyPath = '') {
  if (WHOLE_VALUE_KEYS.has(keyPath)) return 'override';
  if (keyPath.startsWith('modelSettings.') && keyPath.split('.').length === 2) return 'override';
  if (Array.isArray(value)) return 'concat';
  if (value && typeof value === 'object') return 'merge';
  return 'override';
}

/**
 * Hook events. Hook entries from every scope add up, nothing is replaced:
 * "user, project, and local settings add their own hooks without removing
 * managed ones". Plugins (hooks/hooks.json), skills and subagents
 * (frontmatter `hooks`) can bring hooks too.
 */
export const HOOK_EVENTS = [
  'SessionStart', 'Setup', 'UserPromptSubmit', 'UserPromptExpansion', 'PreSkillShellCommand',
  'PreToolUse', 'PermissionRequest', 'PermissionDenied', 'PostToolUse', 'PostToolUseFailure',
  'PostToolBatch', 'Notification', 'MessageDisplay', 'SubagentStart', 'SubagentStop',
  'TaskCreated', 'TaskCompleted', 'Stop', 'StopFailure', 'TeammateIdle', 'InstructionsLoaded',
  'ConfigChange', 'CwdChanged', 'DirectoryAdded', 'FileChanged', 'WorktreeCreate',
  'WorktreeRemove', 'PreCompact', 'PostCompact', 'PreModelSwitch', 'PostModelSwitch',
  'Elicitation', 'ElicitationResult', 'SessionEnd',
];

// ---------------------------------------------------------------------------
// Permissions
// ---------------------------------------------------------------------------

/** Permission rule lists. A deny rule always beats ask and allow, in any scope. */
export const PERMISSION_LISTS = ['deny', 'ask', 'allow'];

/**
 * `auto` and `bypassPermissions` are ignored when they come from project or
 * local settings. Only user, managed or --settings can turn them on.
 */
export const MODES_IGNORED_IN_PROJECT = new Set(['auto', 'bypassPermissions']);

export const PERMISSION_EXPLAIN = {
  allow: 'Claude may do this without asking.',
  ask: 'Claude must ask you first.',
  deny: 'Claude may never do this. A deny rule wins over allow rules from any scope.',
};

// ---------------------------------------------------------------------------
// Skills, commands, agents
// ---------------------------------------------------------------------------

/**
 * When two skills have the same name, the higher one wins: "Enterprise over
 * personal, and personal over project". Plugin skills are namespaced as
 * `plugin:skill` and never collide. A skill also beats a legacy command
 * with the same name.
 */
export const SKILL_PRECEDENCE = ['managed', 'user', 'project'];

/** Only the description is in context until the skill is used. Longer text is cut. */
export const SKILL_DESCRIPTION_MAX_CHARS = 1536;

/** When two subagents share a name: managed, then project, then user, then plugin. */
export const AGENT_PRECEDENCE = ['managed', 'project', 'user', 'plugin'];

/**
 * Legacy slash commands (.claude/commands/*.md) still work and are listed
 * like skills. Not in the docs: the precedence between user and project
 * commands. We assume the skill rule.
 */
export const COMMAND_PRECEDENCE = ['managed', 'user', 'project'];

// ---------------------------------------------------------------------------
// MCP servers
// ---------------------------------------------------------------------------

/**
 * When two MCP servers have the same name: local beats project beats user.
 * If managed-mcp.json exists it takes exclusive control, and servers from
 * other scopes are not loaded. Plugin servers are namespaced and don't collide.
 */
export const MCP_PRECEDENCE = ['local', 'project', 'user'];

/**
 * Servers in a repo's .mcp.json need your approval before they run. These
 * settings decide which ones are approved.
 */
export function projectMcpApproval(name, effectiveSettings) {
  const s = effectiveSettings ?? {};
  if (Array.isArray(s.disabledMcpjsonServers) && s.disabledMcpjsonServers.includes(name)) return 'disabled';
  if (s.enableAllProjectMcpServers === true) return 'approved';
  if (Array.isArray(s.enabledMcpjsonServers) && s.enabledMcpjsonServers.includes(name)) return 'approved';
  return 'needs-approval';
}

// ---------------------------------------------------------------------------
// Short explanations of common settings, shown as tooltips.
// ---------------------------------------------------------------------------

export const SETTING_HELP = {
  model: 'Default model for new sessions.',
  attribution: 'What Claude adds to commits and pull requests. false hides all of it. An empty string for "commit" or "pr" hides that one.',
  includeCoAuthoredBy: 'Deprecated since v2.0.62. Still read, but "attribution" replaced it.',
  claudeMdExcludes: 'CLAUDE.md files to skip, as glob patterns.',
  effortLevel: 'Default reasoning effort.',
  fallbackModel: 'Model to use when the main one is unavailable.',
  env: 'Environment variables set for every session.',
  permissions: 'What Claude may do without asking, must ask about, or may never do.',
  'permissions.defaultMode': 'The permission mode a session starts in.',
  'permissions.additionalDirectories': 'Extra folders Claude may read and edit outside the repo.',
  hooks: 'Commands that run automatically on events.',
  enabledPlugins: 'Plugins that are switched on.',
  outputStyle: 'Output style used for responses.',
  statusLine: 'Custom status line command.',
  cleanupPeriodDays: 'How long chat transcripts are kept.',
  enableAllProjectMcpServers: 'Approve every MCP server in a repo\'s .mcp.json automatically.',
  enabledMcpjsonServers: 'MCP servers from .mcp.json that you approved.',
  disabledMcpjsonServers: 'MCP servers from .mcp.json that you rejected.',
  alwaysThinkingEnabled: 'Extended thinking on by default.',
  disableAllHooks: 'Switch off all hooks.',
  apiKeyHelper: 'Script that prints an API key.',
  forceLoginMethod: 'Restrict which login method can be used.',
};

/**
 * Top-level settings keys listed in the Settings reference. The JSON editor
 * warns about keys not in this list, but never blocks them, since Claude
 * Code adds settings often.
 */
export const KNOWN_SETTINGS = new Set(
  `advisorModel agent agentPushNotifEnabled allowedHttpHookUrls allowedMcpServers alwaysThinkingEnabled
  apiKeyHelper askUserQuestionTimeout appendPlugins attribution autoCompactEnabled autoCompactWindow
  autoConnectIde autoContinueAtUsageLimit autoInstallIdeExtension autoMemoryDirectory autoMemoryEnabled
  autoMode autoScrollEnabled autoUpdatesChannel availableModels awaySummaryEnabled awsAuthRefresh
  awsCredentialExport axScreenReader bashEditDiffEnabled bashOutputMaxChars blockedMarketplaces
  claudeInChromeDefaultEnabled claudeMd claudeMdExcludes cleanupPeriodDays companyAnnouncements
  copyFullResponse copyOnSelect crossSessionInbound defaultShell defaultToAgentsView deniedMcpServers
  deniedModels desktopSessionCleanupPeriodDays dialogExpiry diffTool disableAgentView disableAllHooks
  disableArtifact disableAutoMode disableBundledSkills disableClaudeAiConnectors disableCommandPluginSources
  disableDeepLinkRegistration disableDesktopLocalSessions disableDirectMcpSkills disabledMcpjsonServers
  disableMobileSimulatorTools disableRemoteControl disableSideloadFlags disableSkillShellExecution
  disableWorkflows editorMode effortLevel emojiCompletionEnabled enableAllProjectMcpServers enableArtifact
  enabledMcpjsonServers enabledPlugins enableWorkflows enforceAnthropicSignIn enforceAvailableModels env
  externalEditorContext extraKnownMarketplaces fallbackModel fastMode fastModePerSessionOptIn feedbackDrafts
  feedbackSurveyRate fileCheckpointingEnabled fileSuggestion forceLoginGatewayUrl forceLoginMethod
  forceLoginOrgUUID forceRemoteSettingsRefresh gatewayInternalNetworks gcpAuthRefresh hooks
  httpHookAllowedEnvVars idleCompaction includeCoAuthoredBy includeGitInstructions inputNeededNotifEnabled
  isolatePeerMachines keybindingFlavor language leftArrowOpensAgents managedMcpServers managedSourcesBehavior
  maxEffortLevel maxProseWidth minimumVersion model modelOverrides modelPicker modelPricing modelSettings
  otelHeadersHelper outputStyle parentSettingsBehavior permissionExplainerEnabled permissions plansDirectory
  pluginConfigs pluginSuggestionMarketplaces policyHelper preferredNotifChannel prefersReducedMotion
  prependPlugins processWrapper promptCacheTtl promptSuggestionEnabled prStatusFooterEnabled prUrlTemplate
  remoteControlAtStartup requiredMaximumVersion requiredMinimumVersion respectGitignore respondToBashCommands
  sandbox skillListingBudgetFraction skillListingMaxDescChars skillOverrides skipAutoPermissionPrompt
  skipDangerousModePermissionPrompt skipWebFetchPreflight spellcheck spinnerTipsEnabled spinnerTipsOverride
  spinnerVerbs sshConfigs sshHostAllowlist sshHostCommands statusLine strictKnownMarketplaces
  strictPluginOnlyCustomization subagentPromptCacheTtl switchModelsOnFlag syncClaudeAiPlugins
  syncClaudeAiSkills syntaxHighlightingDisabled taskOutputMaxChars teammateDefaultModel teammateMode
  terminalProgressBarEnabled terminalTitleFromRename theme timeFormat timeZone tui ultracode
  useAutoModeDuringPlan verbose viewMode voice voiceEnabled wheelScrollAccelerationEnabled
  workflowKeywordTriggerEnabled workflowSizeGuideline worktree wslInheritsWindowsSettings`.split(/\s+/).filter(Boolean),
);

/** Env var names that probably hold a secret. Values are hidden by default. */
export const SECRET_NAME = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH|COOKIE|PRIVATE)/i;
