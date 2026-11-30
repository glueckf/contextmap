// Hash routing. The type tabs keep the repo and scope filter in the URL,
// like #/skills?repo=all&scope=project, so a reload or a shared link shows
// the same view, and switching tabs keeps the filter.

import { useState, useEffect } from '/vendor/preact-htm.js';

/** The type tabs, in nav order. `key` is the hash path. */
export const TYPE_TABS = [
  { key: 'instructions', label: 'Instructions' },
  { key: 'skills', label: 'Skills' },
  { key: 'agents', label: 'Agents' },
  { key: 'permissions', label: 'Permissions' },
  { key: 'settings', label: 'Settings' },
  { key: 'hooks', label: 'Hooks & MCP' },
];

export const DEFAULT_FILTER = { repo: 'all', scope: 'all' };

export function parseHash(hash = location.hash) {
  const raw = hash.replace(/^#\/?/, '');
  const [pathPart, queryPart = ''] = raw.split('?');
  const [page, id] = pathPart.split('/');
  const q = new URLSearchParams(queryPart);
  const filter = { repo: q.get('repo') || DEFAULT_FILTER.repo, scope: q.get('scope') || DEFAULT_FILTER.scope };
  if (page === 'repo' && id) return { page: 'repo', id, filter: { ...filter, repo: id } };
  if (page === 'global') return { page: 'repo', id: null, filter: { ...filter, repo: 'global' } };
  if (page === 'warnings') return { page: 'warnings', filter };
  if (TYPE_TABS.some((t) => t.key === page)) return { page, filter };
  return { page: 'overview', filter };
}

/** Hash for a type tab with a filter. Defaults are left out to keep URLs short. */
export function tabHref(page, filter = DEFAULT_FILTER) {
  const q = new URLSearchParams();
  if (filter.repo && filter.repo !== DEFAULT_FILTER.repo) q.set('repo', filter.repo);
  if (filter.scope && filter.scope !== DEFAULT_FILTER.scope) q.set('scope', filter.scope);
  const qs = q.toString();
  return `#/${page}${qs ? '?' + qs : ''}`;
}

/** Hash for the repo page of `repo` ('global' or an id), keeping the scope filter. */
export function repoHref(repo, scope = 'all') {
  const base = repo === 'global' || repo === null ? '#/global' : `#/repo/${repo}`;
  return scope && scope !== 'all' ? `${base}?scope=${encodeURIComponent(scope)}` : base;
}

export function useRoute() {
  const [route, setRoute] = useState(parseHash());
  useEffect(() => {
    const on = () => setRoute(parseHash());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}

/**
 * The filter the user last picked on a type tab. The nav uses it so that
 * going from Skills to Agents keeps "repo: kickbase, scope: only me".
 */
let lastFilter = { ...DEFAULT_FILTER };
export function rememberFilter(filter) {
  lastFilter = { repo: filter.repo, scope: filter.scope };
}
export function currentFilter() {
  return lastFilter;
}
