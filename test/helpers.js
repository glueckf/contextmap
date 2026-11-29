// Test helpers. Each test works on a fresh copy of a fixture in a temp
// folder, so tests that write files can't affect each other.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');

/** Copy a fixture to a temp folder. `_git` folders become `.git`. Returns { dir, home, root }. */
export function copyFixture(name) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `contextmap-${name}-`)));
  const copy = (src, dst) => {
    fs.mkdirSync(dst, { recursive: true });
    for (const e of fs.readdirSync(src, { withFileTypes: true })) {
      const target = path.join(dst, e.name === '_git' ? '.git' : e.name);
      if (e.isDirectory()) copy(path.join(src, e.name), target);
      else fs.copyFileSync(path.join(src, e.name), target);
    }
  };
  copy(path.join(FIXTURES, name), dir);
  return { dir, home: path.join(dir, 'home'), root: path.join(dir, 'code'), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

/** Write ~/.claude.json for a fixture. It holds absolute paths, so it can't be a static file. */
export function writeClaudeJson(home, data) {
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify(data, null, 2));
}

/** Discovery options for a fixture: no managed settings from the real machine. */
export function opts(fx, extra = {}) {
  return { home: fx.home, root: fx.root, managedDir: null, ...extra };
}

export const find = (items, pred) => items.find(pred);

/** All items of a resolved view, flattened, with the group key attached. */
export function allItems(view) {
  return Object.values(view.buckets).flatMap((groups) => groups.flatMap((g) => g.items.map((i) => ({ ...i, group: g.key }))));
}
