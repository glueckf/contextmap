#!/usr/bin/env node
// contextmap: see and edit everything Claude Code loads, per repo.

import { spawn } from 'node:child_process';
import path from 'node:path';
import { createServer } from '../src/server.js';
import { editRoutes } from '../src/edit/routes.js';

const HELP = `contextmap: see and edit everything Claude Code loads, per repo.

Usage: contextmap [folder] [options]

Scans the folder (default: the current one) for repos with Claude Code
configuration, reads your global ~/.claude layer, and opens a local page.

Options:
  --port <n>     Port to listen on (default: a free port)
  --depth <n>    How many folder levels to search for repos (default: 4)
  --all          Also show git repos without any Claude Code configuration
  --no-open      Don't open the browser, just print the link
  -h, --help     Show this help
`;

function parseArgs(argv) {
  const opts = { root: process.cwd(), port: 0, depth: 4, all: false, open: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') opts.help = true;
    else if (a === '--port') opts.port = Number(argv[++i]);
    else if (a === '--depth') opts.depth = Number(argv[++i]);
    else if (a === '--all') opts.all = true;
    else if (a === '--no-open') opts.open = false;
    else if (a.startsWith('-')) throw new Error(`Unknown option ${a}`);
    else opts.root = path.resolve(a);
  }
  if (!Number.isInteger(opts.port) || opts.port < 0) throw new Error('--port needs a number');
  if (!Number.isInteger(opts.depth) || opts.depth < 0) throw new Error('--depth needs a number');
  return opts;
}

function openBrowser(url) {
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
  try {
    const child = spawn(cmd, [url], { stdio: 'ignore', detached: true });
    child.on('error', () => {});
    child.unref();
  } catch {
    /* the link is printed anyway */
  }
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`contextmap: ${e.message}\n\n${HELP}`);
    process.exit(2);
  }
  if (opts.help) {
    process.stdout.write(HELP);
    return;
  }
  // For trying contextmap on a copy of a setup without touching your own:
  // CONTEXTMAP_HOME replaces the home folder, CONTEXTMAP_MANAGED_DIR the
  // managed settings folder ("none" switches managed settings off).
  const managed = process.env.CONTEXTMAP_MANAGED_DIR;
  const app = createServer({
    root: opts.root,
    depth: opts.depth,
    all: opts.all,
    home: process.env.CONTEXTMAP_HOME || undefined,
    managedDir: managed === 'none' ? null : managed || undefined,
    routes: [editRoutes],
  });
  const started = Date.now();
  const model = await app.state.get(true);
  const { url } = await app.listen(opts.port);
  const n = model.repos.length;
  console.log(`contextmap: found ${n} repo${n === 1 ? '' : 's'} with Claude Code configuration below ${model.rootDisplay} (${Date.now() - started} ms)`);
  console.log(`\n  ${url}\n`);
  console.log('Only this link works, because it carries an access token. Press Ctrl+C to stop.');
  if (opts.open) openBrowser(url);
}

main().catch((e) => {
  console.error(`contextmap: ${e.message}`);
  process.exit(1);
});
