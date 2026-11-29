// Open a file in the user's own editor.
//
// Order: $CONTEXTMAP_EDITOR, then VS Code (`code`) or Cursor if on the PATH,
// then the system default for text files. Terminal editors from $EDITOR are
// skipped on purpose: there is no terminal for them to run in.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

function onPath(cmd) {
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    try {
      fs.accessSync(path.join(dir, cmd), fs.constants.X_OK);
      return true;
    } catch {
      /* keep looking */
    }
  }
  return false;
}

function pickEditor() {
  const custom = process.env.CONTEXTMAP_EDITOR;
  if (custom) {
    const [cmd, ...args] = custom.split(' ').filter(Boolean);
    return { cmd, args };
  }
  for (const cmd of ['code', 'cursor']) if (onPath(cmd)) return { cmd, args: [] };
  if (process.platform === 'darwin') return { cmd: 'open', args: ['-t'] };
  return { cmd: 'xdg-open', args: [] };
}

export function openInEditor(file) {
  const { cmd, args } = pickEditor();
  return new Promise((resolve) => {
    // No shell: the path is passed as one argument and can't inject commands.
    const child = spawn(cmd, [...args, file], { stdio: 'ignore', detached: true });
    child.on('error', (e) => resolve({ ok: false, editor: cmd, error: e.message }));
    child.on('spawn', () => {
      child.unref();
      resolve({ ok: true, editor: cmd });
    });
  });
}
