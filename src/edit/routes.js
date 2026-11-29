// Editing endpoints. Every save is two steps: /api/plan returns the diff,
// /api/apply writes it after the user confirmed. /api/undo reverts the
// newest saved change.

import path from 'node:path';
import { planOperation } from './plan.js';
import { Journal } from './journal.js';
import { assertWrite } from '../guard.js';
import { HttpError } from '../errors.js';

const PLAN_TTL_MS = 30 * 60 * 1000;

export function editRoutes(state) {
  const plans = new Map();
  let journal = null;
  const getJournal = async () => {
    if (!journal) {
      const model = await state.get();
      journal = new Journal(state.options.stateDir ?? path.join(model.home, '.claude', 'contextmap'));
    }
    return journal;
  };
  const sweep = () => {
    for (const [id, p] of plans) if (Date.now() - p.createdAt > PLAN_TTL_MS) plans.delete(id);
  };

  return [
    {
      method: 'POST',
      pattern: /^\/api\/plan$/,
      handler: async ({ body }) => {
        sweep();
        // Always plan against fresh files, never a cached scan.
        const model = await state.get(true);
        const plan = await planOperation(model, body, (file) => assertWrite(model, file));
        plans.set(plan.id, plan);
        return {
          id: plan.id,
          summary: plan.summary,
          notes: plan.notes,
          changes: plan.changes.map(({ after, beforeHash, ...c }) => c),
        };
      },
    },
    {
      method: 'POST',
      pattern: /^\/api\/apply$/,
      handler: async ({ body }) => {
        const plan = plans.get(body.id);
        if (!plan) throw new HttpError(404, 'This change expired. Please make it again.');
        plans.delete(body.id);
        const model = await state.get(true);
        const entry = await (await getJournal()).apply(plan, (file) => assertWrite(model, file));
        state.invalidate();
        return { id: entry.id, summary: entry.summary, files: entry.changes.map((c) => c.display) };
      },
    },
    {
      method: 'POST',
      pattern: /^\/api\/undo$/,
      handler: async () => {
        const model = await state.get(true);
        const entry = await (await getJournal()).undoLast((file) => assertWrite(model, file));
        state.invalidate();
        return { id: entry.id, summary: entry.summary, files: entry.changes.map((c) => c.display) };
      },
    },
    {
      method: 'GET',
      pattern: /^\/api\/history$/,
      handler: async () => ({ entries: (await (await getJournal()).history()).slice(0, 20) }),
    },
  ];
}
