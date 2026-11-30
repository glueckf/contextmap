// Shared data for the type sections. Several sections on one page ask for
// the same view (the repo page shows all of them), so requests are shared
// per URL for a few seconds. Every cached view is dropped after a save or
// undo, and when you come back to the window, so edits made in your own
// editor show up.

import { useState, useEffect } from '/vendor/preact-htm.js';
import { api } from './api.js';
import { onConfigChanged } from './ui.js';

// Same as the server's rescan interval: older answers may be out of date.
const MAX_AGE_MS = 3000;
const cache = new Map(); // url -> { p, at }
onConfigChanged(() => cache.clear());

const refreshers = new Set();
window.addEventListener('focus', () => {
  cache.clear();
  reposPromise = null;
  for (const fn of refreshers) fn();
});

function load(url) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < MAX_AGE_MS) return hit.p;
  const p = api.get(url);
  cache.set(url, { p, at: Date.now() });
  p.catch(() => cache.delete(url));
  return p;
}

function useView(url) {
  const [state, setState] = useState({ data: null, error: null, loading: true });
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let live = true;
    setState((s) => ({ ...s, loading: true }));
    load(url)
      .then((data) => live && setState({ data, error: null, loading: false }))
      .catch((error) => live && setState({ data: null, error, loading: false }));
    return () => {
      live = false;
    };
  }, [url, nonce]);
  useEffect(() => {
    const bump = () => setNonce((n) => n + 1);
    refreshers.add(bump);
    const off = onConfigChanged(bump);
    return () => {
      refreshers.delete(bump);
      off();
    };
  }, []);
  return state;
}

/**
 * Configuration grouped by type. `repo` is 'all', 'global' or a repo id.
 * data: { repo, all?, repos?, totals?, sections: { instructions, skills,
 * commands, agents, permissions, hooks, mcp, env, settings, plugins } }
 */
export function useSections(repo) {
  return useView(`/api/sections?repo=${encodeURIComponent(repo)}`);
}

/**
 * Instruction files with imports expanded into segments.
 * data: { repo, all?, docs: [...] }. For a repo, docs are in load order.
 */
export function useInstructions(repo) {
  return useView(`/api/instructions?repo=${encodeURIComponent(repo)}`);
}

let reposPromise = null;
/** [{ id, name, display }] for the repo picker. */
export function useRepoList() {
  const [repos, setRepos] = useState([]);
  useEffect(() => {
    reposPromise ??= api.get('/api/repos').catch(() => []);
    reposPromise.then(setRepos);
  }, []);
  return repos;
}

/**
 * Does an item pass the scope filter? A setting set in several places
 * counts for every scope it has a value in, so "Only me" also shows a
 * global setting that your local file overrides.
 */
export function matchesScope(item, scope) {
  if (!scope || scope === 'all') return true;
  if (item.scope === scope) return true;
  return (item.values ?? []).some((v) => v.scope === scope);
}

/**
 * Group items by the repo they belong to, for the "all repos" view.
 * Global items (repo: null) come first. Returns [{ repo, items }].
 */
export function byRepo(items) {
  const groups = new Map();
  for (const item of items) {
    const key = item.repo?.id ?? '';
    if (!groups.has(key)) groups.set(key, { repo: item.repo ?? null, items: [] });
    groups.get(key).items.push(item);
  }
  return [...groups.values()].sort((a, b) => (a.repo ? 1 : 0) - (b.repo ? 1 : 0) || (a.repo?.name ?? '').localeCompare(b.repo?.name ?? ''));
}
