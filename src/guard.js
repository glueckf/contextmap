// Which files contextmap may touch.
//
// Reading: any file discovery found (that includes read-only extras such
// as ~/.claude.json, parent-folder CLAUDE.md files and managed settings),
// plus anything inside ~/.claude or a discovered repo.
// Writing: only inside ~/.claude or a discovered repo, never managed files.

import path from 'node:path';
import fs from 'node:fs';
import { isInside } from './fsx.js';
import { HttpError } from './errors.js';

/** Resolve symlinks for the part of the path that exists, so a link can't point us outside. */
function realish(p) {
  let cur = path.resolve(p);
  const rest = [];
  while (true) {
    try {
      return path.join(fs.realpathSync(cur), ...rest.reverse());
    } catch {
      const up = path.dirname(cur);
      if (up === cur) return path.resolve(p);
      rest.push(path.basename(cur));
      cur = up;
    }
  }
}

export function writeRoots(model) {
  return [path.join(model.home, '.claude'), ...model.repos.map((r) => r.path)];
}

export function canRead(model, file) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) return false;
  const resolved = path.resolve(file);
  if (model.files[resolved]) return true;
  const real = realish(resolved);
  return writeRoots(model).some((root) => isInside(real, realish(root)));
}

export function canWrite(model, file) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) return false;
  const resolved = path.resolve(file);
  const known = model.files[resolved];
  if (known && (known.scope === 'managed' || known.kind === 'claude-json' || known.scope === 'parent' || known.scope === 'plugin' || known.readOnly)) return false;
  if (path.basename(resolved) === '.claude.json') return false;
  // Never write into .git or into contextmap's own backup folder.
  if (resolved.split(path.sep).includes('.git')) return false;
  if (isInside(resolved, path.join(model.home, '.claude', 'contextmap'))) return false;
  // Installed plugins live here. A plugin update would overwrite any edit.
  if (isPluginFile(model, resolved)) return false;
  const real = realish(resolved);
  return writeRoots(model).some((root) => isInside(real, realish(root)));
}

/** True for files inside ~/.claude/plugins, where installed plugins live. */
export function isPluginFile(model, file) {
  return isInside(path.resolve(file), path.join(model.home, '.claude', 'plugins'));
}

/** Why a file can't be edited here, in one sentence. Null if it can. */
export function readOnlyReason(model, file) {
  if (canWrite(model, file)) return null;
  const info = model.files[path.resolve(file)] ?? {};
  if (info.readOnly) return info.readOnly;
  if (info.scope === 'managed') return 'Managed by your organisation.';
  if (info.scope === 'parent') return 'This file is in a folder above your repos. contextmap only writes inside ~/.claude and the repos.';
  if (info.scope === 'plugin' || isPluginFile(model, path.resolve(file))) return 'Comes from an installed plugin. Plugin updates would overwrite edits.';
  return 'contextmap does not edit this file.';
}

export function assertRead(model, file) {
  if (!canRead(model, file)) throw new HttpError(403, `contextmap may not read ${file}. It only reads ~/.claude, the discovered repos and files it found while scanning.`);
}

export function assertWrite(model, file) {
  if (!canWrite(model, file)) throw new HttpError(403, `contextmap may not write ${file}. It only writes inside ~/.claude and the discovered repos, and never managed files.`);
}
