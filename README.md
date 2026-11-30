# contextmap

See and edit everything Claude Code loads, per repo.

Claude Code reads its configuration from many places at once: `~/.claude/`, files inside each repo, personal files that are never committed, and sometimes your organisation. Once you have a few repos, simple questions get hard. Why does Claude behave differently in this repo? Where do I set something so it applies everywhere?

A common result: you want Claude to stop adding attribution to commits, so you put `"attribution": false` into one repo's local settings. Then the next repo, and the next. Seven copies later, it would have been one line in `~/.claude/settings.json`.

contextmap shows the whole picture in one local web page, and lets you fix it there.

![The overview graph: the global layer in the middle, what flows into it on the left, the repos and what each adds on the right](docs/screenshots/overview.png)

## Quick start

Run it in a folder that contains your repos:

```sh
cd ~/code
npx contextmap
```

It finds every repo below that folder with Claude Code configuration, reads your global `~/.claude/` layer, and opens a page in your browser. Running it inside a single repo works too, and shows just that repo plus the global layer.

You need Node 20 or newer. Options:

```
contextmap [folder] [--port <n>] [--depth <n>] [--all] [--no-open]
```

`--all` also lists git repos that have no Claude Code configuration. `--depth` sets how many folder levels to search (default 4).

## Scopes, in one minute

Every piece of configuration lives at one of these levels. The page labels each item with its scope, so you can see where it comes from.

| Scope | Where | Who it affects | Committed? |
|---|---|---|---|
| Everywhere | `~/.claude/` | You, in every repo | No |
| This repo, shared | `CLAUDE.md`, `.claude/settings.json`, `.claude/skills/` | Everyone on the repo | Yes |
| Only me, this repo | `CLAUDE.local.md`, `.claude/settings.local.json` | Only you, in this repo | No |
| Managed | Set by your organisation | Everyone in it | No |

Two rules explain most surprises:

- Instructions (CLAUDE.md) add up. Every level is loaded, including CLAUDE.md files in folders above the repo.
- Settings override. The more specific scope wins: local beats shared, shared beats global, managed beats everything. Lists like permission rules are combined instead, and a deny rule from any scope beats an allow rule from any other.

## What you see

**The overview** is a graph of the global layer and every repo. Big groups (like 15 skills) collapse into one node you can open. An orange edge means the repo overrides something global. "repeats" means it sets the same value again.

**The tabs** each show one kind of configuration: Instructions, Skills, Agents, Permissions, Settings, and Hooks & MCP. By default a tab lists the global layer once, then what each repo adds. A repo picker narrows it to one repo, and a scope filter narrows it to "Everywhere", "This repo, shared" or "Only me, this repo".

*Instructions* shows every CLAUDE.md rendered as Markdown. Imports are expanded where they are imported, labelled with their file, and every file and import has a token estimate. If a file imports the same thing twice, the second import is flagged right there. Pick a repo and switch to *What Claude reads* to see every instruction file Claude loads in that repo, in load order, as one document.

*Skills* and *Agents* show one line per item, grouped into your own, those from plugins, and those synced from claude.ai. Click one to read it and edit it.

**The repo page** shows the same sections for one repo, with an estimate of what every session there starts with ("≈ 4,200 tokens of configuration"). When a setting is set in more than one place, you see every value and which one wins.

![A setting set globally and in the repo, with the winning value marked](docs/screenshots/who-wins.png)

**Warnings** point out five things: a CLAUDE.md that costs a lot of tokens, duplicate or conflicting rules within a repo, the same setting repeated across repos, risky permissions such as allowing every shell command, and CLAUDE.md lines that a setting or hook would enforce better. Warnings only explain. They never change anything themselves.

## Editing

You can edit CLAUDE.md files (Markdown with a preview), permission rules, any settings key, and skills and subagents. Skills and subagents can also be created, deleted, and moved between global and a repo. Every settings file can be edited as JSON.

When you add something, you choose the scope. Nothing is preselected, and each choice says in one line who it affects, because picking the wrong scope is the problem this tool exists to solve.

![The scope picker when adding a permission rule](docs/screenshots/scope-picker.png)

Every save works the same way:

1. You see a diff of each file that will change.
2. You confirm.
3. contextmap backs up the old file, writes the new one to a temp file and renames it, so a crash can't leave a half-written file. Invalid JSON is never written.
4. You can undo from the top bar. Undo refuses if the file was changed by hand afterwards, so it never throws away someone else's edit.

Backups and the undo history are in `~/.claude/contextmap/`.

## Security

- The server listens on `127.0.0.1` only.
- The link it prints contains a random token. Every API call needs it, and requests addressed to another host name are rejected. Other websites in your browser can't read or change your configuration.
- Values that look like secrets (API keys in `env`, MCP server credentials) are blurred until you click them.
- It writes only inside `~/.claude/` and the repos it found. It reads a few files outside those, because Claude Code reads them too: `~/.claude.json` (for MCP servers), CLAUDE.md files in parent folders, and managed settings. Those are never written.

## What it can't see

contextmap reads files. A few things that affect Claude Code aren't files it can read: command-line flags like `--settings`, managed settings delivered through MDM or the admin console, and connectors from your claude.ai account. MCP tool lists aren't counted in the token estimate, because that would mean starting the servers.

Everything contextmap knows about where Claude Code looks and how it merges layers is in [`src/claude-code.js`](src/claude-code.js), with the documentation pages and the date they were checked. If Claude Code changes, that's the file to update.

## Development

```sh
npm install
npm test
node bin/contextmap.js ~/code
```

To try it on a copy of a setup without touching your own, point it at another home folder:

```sh
CONTEXTMAP_HOME=/tmp/demo/home CONTEXTMAP_MANAGED_DIR=none node bin/contextmap.js /tmp/demo/home/code
```

The tests run against small fixture setups in `test/fixtures`.

## Not affiliated

contextmap is an independent open-source tool for Claude Code. It is not made or endorsed by Anthropic.

## License

MIT
