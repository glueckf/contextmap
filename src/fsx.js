// Small file helpers. All reads are tolerant: a missing or unreadable file
// returns null instead of throwing, because most config files are optional.

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

export async function readText(file) {
  try {
    return await fsp.readFile(file, 'utf8');
  } catch {
    return null;
  }
}

/**
 * Read and parse a JSON file.
 *
 * Returns null when the file does not exist. Otherwise returns
 * { raw, data, error }, where error is a message if the JSON is invalid.
 * Invalid files are still reported, so the UI can show "this file is broken".
 */
export async function readJson(file) {
  const raw = await readText(file);
  if (raw === null) return null;
  if (raw.trim() === '') return { raw, data: {}, error: null };
  try {
    return { raw, data: JSON.parse(raw), error: null };
  } catch (e) {
    return { raw, data: null, error: e.message };
  }
}

export async function exists(p) {
  try {
    await fsp.access(p);
    return true;
  } catch {
    return false;
  }
}

export async function isDir(p) {
  try {
    return (await fsp.stat(p)).isDirectory();
  } catch {
    return false;
  }
}

export async function isFile(p) {
  try {
    return (await fsp.stat(p)).isFile();
  } catch {
    return false;
  }
}

export async function listDir(dir) {
  try {
    return await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

export function sha(text) {
  return crypto.createHash('sha256').update(text ?? '').digest('hex').slice(0, 16);
}

/**
 * Write a file so that a crash can never leave it half-written.
 *
 * We write to a temporary file in the same folder, flush it to disk, and
 * then rename it over the target. A rename within one folder is atomic on
 * macOS and Linux. The original file mode is kept when the file existed.
 */
export async function atomicWrite(file, content) {
  const dir = path.dirname(file);
  await fsp.mkdir(dir, { recursive: true });
  let mode;
  try {
    mode = (await fsp.stat(file)).mode;
  } catch {
    mode = undefined;
  }
  const tmp = path.join(dir, `.${path.basename(file)}.contextmap-tmp-${crypto.randomBytes(4).toString('hex')}`);
  const handle = await fsp.open(tmp, 'w', mode ?? 0o644);
  try {
    await handle.writeFile(content, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await fsp.rename(tmp, file);
  } catch (e) {
    await fsp.rm(tmp, { force: true });
    throw e;
  }
}

/** Remove a file and then any parent folders that became empty, up to stopAt. */
export async function removeFileAndEmptyParents(file, stopAt) {
  await fsp.rm(file, { force: true });
  let dir = path.dirname(file);
  const stop = path.resolve(stopAt);
  while (dir.startsWith(stop) && dir !== stop) {
    try {
      const entries = fs.readdirSync(dir);
      if (entries.length > 0) break;
      fs.rmdirSync(dir);
    } catch {
      break;
    }
    dir = path.dirname(dir);
  }
}

/** True if `child` is `parent` or inside it. Works on resolved paths. */
export function isInside(child, parent) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Show a path with the home folder shortened to ~, for display only. */
export function displayPath(p, home) {
  if (home && isInside(p, home)) {
    const rel = path.relative(home, p);
    return rel ? `~${path.sep}${rel}` : '~';
  }
  return p;
}
