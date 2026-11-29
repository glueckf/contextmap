// Applying changes, with backups and undo.
//
// Every apply writes a journal entry. It lists each file that changed, a
// backup of what was there before, and a hash of what we wrote. Undo uses
// the backup, but only if the file still looks exactly like we left it,
// so we never throw away an edit someone made after us.

import path from 'node:path';
import fsp from 'node:fs/promises';
import crypto from 'node:crypto';
import { atomicWrite, sha, removeFileAndEmptyParents } from '../fsx.js';
import { HttpError } from '../errors.js';

const MAX_ENTRIES = 50;

export class Journal {
  /** dir: where backups and journal.json live, by default ~/.claude/contextmap. */
  constructor(dir) {
    this.dir = dir;
    this.file = path.join(dir, 'journal.json');
  }

  async load() {
    try {
      const data = JSON.parse(await fsp.readFile(this.file, 'utf8'));
      return Array.isArray(data.entries) ? data.entries : [];
    } catch {
      return [];
    }
  }

  async save(entries) {
    await atomicWrite(this.file, JSON.stringify({ version: 1, entries }, null, 2) + '\n');
  }

  /** Entries newest first, without the bulky details. */
  async history() {
    const entries = await this.load();
    return entries
      .slice()
      .reverse()
      .map((e) => ({ id: e.id, at: e.at, summary: e.summary, undone: !!e.undone, files: e.changes.map((c) => ({ path: c.path, action: c.action })) }));
  }

  /**
   * Apply a plan's changes. Refuses if any file changed since the plan was made.
   * Returns the journal entry.
   */
  async apply(plan, guard) {
    for (const c of plan.changes) {
      guard(c.path);
      const current = await readMaybe(c.path);
      const currentHash = current === null ? null : sha(current);
      if (currentHash !== c.beforeHash) {
        throw new HttpError(409, `${c.display} changed since the diff was made. Close this and try again, so you see the current version.`);
      }
    }

    const id = `${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}`;
    const backupDir = path.join(this.dir, 'backups', id);
    const done = [];
    try {
      for (const [i, c] of plan.changes.entries()) {
        let backup = null;
        if (c.action !== 'create') {
          backup = path.join(backupDir, `${i}-${path.basename(c.path)}`);
          await fsp.mkdir(backupDir, { recursive: true });
          await fsp.copyFile(c.path, backup);
        }
        if (c.action === 'delete') {
          await removeFileAndEmptyParents(c.path, c.stopAt ?? path.dirname(c.path));
        } else {
          await atomicWrite(c.path, toWrite(c.after));
        }
        done.push({ path: c.path, display: c.display, action: c.action, backup, afterHash: c.action === 'delete' ? null : sha(toWrite(c.after)), stopAt: c.stopAt ?? null });
      }
    } catch (e) {
      // Put back what we already changed, newest first, then report.
      await this.revert(done).catch(() => {});
      throw new HttpError(500, `Saving failed, nothing was changed: ${e.message}`);
    }

    const entry = { id, at: new Date().toISOString(), summary: plan.summary, changes: done };
    const entries = await this.load();
    entries.push(entry);
    await this.prune(entries);
    return entry;
  }

  /** Undo the newest entry that hasn't been undone yet. */
  async undoLast(guard) {
    const entries = await this.load();
    const entry = [...entries].reverse().find((e) => !e.undone);
    if (!entry) throw new HttpError(404, 'Nothing to undo.');
    for (const c of entry.changes) {
      guard(c.path);
      const current = await readMaybe(c.path);
      const currentHash = current === null ? null : sha(current);
      if (currentHash !== c.afterHash) {
        throw new HttpError(409, `Can't undo: ${c.display} was changed after contextmap saved it. Undo would throw that change away, so contextmap leaves it alone. The backup is in ${c.backup ?? 'no backup (the file was new)'}.`);
      }
    }
    await this.revert(entry.changes);
    entry.undone = true;
    entry.undoneAt = new Date().toISOString();
    await this.save(entries);
    return entry;
  }

  async revert(changes) {
    for (const c of [...changes].reverse()) {
      if (c.action === 'create') await removeFileAndEmptyParents(c.path, c.stopAt ?? path.dirname(c.path));
      else await atomicWrite(c.path, await fsp.readFile(c.backup));
    }
  }

  /** Keep the newest MAX_ENTRIES entries and delete the backups of older ones. */
  async prune(entries) {
    const drop = entries.splice(0, Math.max(0, entries.length - MAX_ENTRIES));
    await this.save(entries);
    for (const e of drop) await fsp.rm(path.join(this.dir, 'backups', e.id), { recursive: true, force: true });
  }
}

async function readMaybe(file) {
  try {
    return await fsp.readFile(file);
  } catch {
    return null;
  }
}

/** Changes carry text, or { base64 } for binary files inside a skill folder. */
export function toWrite(content) {
  if (content && typeof content === 'object' && 'base64' in content) return Buffer.from(content.base64, 'base64');
  return content;
}
