// The local web server. It listens on 127.0.0.1 only and every API call
// needs a random token, so other websites open in the browser can't read or
// change your configuration.

import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import fsp from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { discover } from './discovery.js';
import { buildOverview } from './overview.js';
import { resolveRepo } from './resolve.js';
import { SCOPES, DOCS_CHECKED } from './claude-code.js';
import { HttpError } from './errors.js';
import { assertRead, readOnlyReason } from './guard.js';
import { sectionsFor, sectionsAll, instructionDocs } from './sections.js';
import { targetPath } from './edit/plan.js';
import { computeWarnings } from './warnings/index.js';
import { openInEditor } from './open-editor.js';
import { readText, displayPath } from './fsx.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.join(here, '..', 'web');
const require = createRequire(import.meta.url);

/** Browser libraries we serve straight from node_modules. Nothing else from there is reachable. */
const VENDOR = {
  // htm's package exports have no "require" entry for this file, so resolve it the ESM way.
  'preact-htm.js': () => fileURLToPath(import.meta.resolve('htm/preact/standalone')),
  'dagre.js': () => path.join(path.dirname(require.resolve('@dagrejs/dagre/package.json')), 'dist', 'dagre.min.js'),
  'marked.js': () => path.join(path.dirname(require.resolve('marked/package.json')), 'lib', 'marked.esm.js'),
};

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json' };

const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cache-Control': 'no-store',
};

export { HttpError };

/**
 * Holds the current model. We rescan when asked, after every write, and when
 * the model is older than a few seconds, so edits made outside the page
 * show up without restarting.
 */
export class State {
  constructor(options) {
    this.options = options;
    this.model = null;
    this.scannedAt = 0;
    this.maxAgeMs = options.maxAgeMs ?? 3000;
  }

  async get(force = false) {
    if (force || !this.model || Date.now() - this.scannedAt > this.maxAgeMs) {
      this.model = await discover(this.options);
      this.scannedAt = Date.now();
    }
    return this.model;
  }

  invalidate() {
    this.model = null;
  }

  async repo(id) {
    const model = await this.get();
    const repo = model.repos.find((r) => r.id === id);
    if (!repo) throw new HttpError(404, 'No repo with that id. It may have been removed. Try reloading.');
    return { model, repo };
  }
}

function send(res, status, body, headers = {}) {
  const isBuf = Buffer.isBuffer(body) || typeof body === 'string';
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': isBuf ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8',
    ...headers,
  });
  res.end(isBuf ? body : JSON.stringify(body));
}

async function readBody(req, limit = 5 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'Request too large');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, 'Request body is not valid JSON');
  }
}

function tokenOk(given, token) {
  if (typeof given !== 'string' || given.length !== token.length) return false;
  return crypto.timingSafeEqual(Buffer.from(given), Buffer.from(token));
}

/**
 * Create the server. Routes are added by the caller through `routes`, so
 * editing endpoints can live in their own module.
 *
 * Returns { server, token, state, listen(port) }.
 */
export function createServer(options = {}) {
  const token = options.token ?? crypto.randomBytes(24).toString('base64url');
  const state = options.state ?? new State(options);
  const routes = [...baseRoutes(state), ...(options.routes ?? []).flatMap((make) => make(state))];
  let port = null;

  const server = http.createServer(async (req, res) => {
    try {
      // DNS rebinding guard: only accept requests addressed to our loopback name.
      const host = req.headers.host ?? '';
      if (port !== null && host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) throw new HttpError(403, 'Bad host');

      const url = new URL(req.url, `http://${host || '127.0.0.1'}`);
      const p = url.pathname;

      if (p === '/' || p === '/index.html') {
        if (!tokenOk(url.searchParams.get('token') ?? '', token)) {
          return send(res, 403, 'contextmap: open the link printed in your terminal. It contains the access token.');
        }
        const html = await fsp.readFile(path.join(WEB_DIR, 'index.html'));
        return send(res, 200, html, { 'Content-Type': TYPES['.html'] });
      }
      if (p.startsWith('/vendor/')) {
        const make = VENDOR[p.slice('/vendor/'.length)];
        if (!make) throw new HttpError(404, 'Not found');
        return send(res, 200, await fsp.readFile(make()), { 'Content-Type': TYPES['.js'], 'Cache-Control': 'max-age=3600' });
      }
      if (p.startsWith('/app/')) {
        const rel = path.normalize(p.slice('/app/'.length));
        if (rel.startsWith('..') || path.isAbsolute(rel)) throw new HttpError(404, 'Not found');
        const file = path.join(WEB_DIR, rel);
        let body;
        try {
          body = await fsp.readFile(file);
        } catch {
          throw new HttpError(404, 'Not found');
        }
        return send(res, 200, body, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
      }
      if (p.startsWith('/api/')) {
        if (!tokenOk(req.headers['x-contextmap-token'], token)) throw new HttpError(401, 'Missing or wrong access token');
        if (req.method !== 'GET' && !String(req.headers['content-type'] ?? '').startsWith('application/json')) {
          throw new HttpError(415, 'Expected application/json');
        }
        for (const route of routes) {
          if (route.method !== req.method) continue;
          const m = p.match(route.pattern);
          if (!m) continue;
          const body = req.method === 'GET' ? {} : await readBody(req);
          const result = await route.handler({ params: m.groups ?? {}, query: url.searchParams, body, req });
          return send(res, 200, result ?? { ok: true });
        }
        throw new HttpError(404, 'Unknown API route');
      }
      throw new HttpError(404, 'Not found');
    } catch (e) {
      const status = e.status ?? 500;
      if (status === 500 && !options.quiet) console.error(e);
      send(res, status, { error: e.message, ...(e.extra ?? {}) });
    }
  });

  return {
    server,
    token,
    state,
    listen(wantPort = 0) {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(wantPort, '127.0.0.1', () => {
          port = server.address().port;
          resolve({ port, url: `http://127.0.0.1:${port}/?token=${token}` });
        });
      });
    },
    close() {
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

/** ?repo=all, ?repo=global (or missing) or ?repo=<id>. */
async function viewTarget(state, query) {
  const want = query.get('repo') ?? 'global';
  if (want === 'all') return { model: await state.get(), target: 'all' };
  if (want === 'global') return { model: await state.get(), target: null };
  if (!/^[a-f0-9]+$/.test(want)) throw new HttpError(400, 'repo must be all, global or a repo id');
  const { model, repo } = await state.repo(want);
  return { model, target: repo };
}

function baseRoutes(state) {
  return [
    {
      method: 'GET',
      pattern: /^\/api\/meta$/,
      handler: async () => {
        const model = await state.get();
        return { root: model.root, rootDisplay: model.rootDisplay, home: model.home, scopes: SCOPES, docs: DOCS_CHECKED, repoCount: model.repos.length };
      },
    },
    {
      method: 'GET',
      pattern: /^\/api\/overview$/,
      handler: async ({ query }) => buildOverview(await state.get(query.get('refresh') === '1')),
    },
    {
      method: 'GET',
      pattern: /^\/api\/repos\/(?<id>[a-f0-9]+)$/,
      handler: async ({ params }) => {
        const { model, repo } = await state.repo(params.id);
        const view = resolveRepo(model, repo);
        return {
          repo: { id: repo.id, name: repo.name, path: repo.path, display: repo.display, isGit: repo.isGit, subfoldersTruncated: repo.subfolders.truncated },
          ...view,
        };
      },
    },
    {
      method: 'GET',
      pattern: /^\/api\/file$/,
      handler: async ({ query }) => {
        const model = await state.get();
        const file = query.get('path');
        assertRead(model, file);
        const content = await readText(file);
        const info = model.files[path.resolve(file)] ?? {};
        const reason = readOnlyReason(model, file);
        const base = { path: file, display: displayPath(file, model.home), exists: content !== null, scope: info.scope ?? null, kind: info.kind ?? null, editable: reason === null, readOnlyReason: reason };
        // ~/.claude.json holds account data and MCP credentials. The page
        // shows its MCP servers with secrets blurred, never the raw file.
        if (info.kind === 'claude-json' || path.basename(file) === '.claude.json') {
          return { ...base, content: '', hidden: 'This file holds your account data and MCP credentials, so contextmap does not show it here. Its MCP servers are listed under Hooks & MCP, with secrets hidden. Use "Open in editor" if you need the file itself.' };
        }
        return { ...base, content: content ?? '' };
      },
    },
    {
      method: 'GET',
      pattern: /^\/api\/target$/,
      handler: async ({ query }) => {
        const model = await state.get();
        const file = targetPath(model, { kind: query.get('kind'), scope: query.get('scope'), repoId: query.get('repoId') });
        return { path: file, display: displayPath(file, model.home) };
      },
    },
    {
      method: 'GET',
      pattern: /^\/api\/warnings$/,
      handler: async () => {
        const warnings = computeWarnings(await state.get());
        const counts = { total: warnings.length, high: 0, medium: 0, info: 0 };
        for (const w of warnings) counts[w.severity] += 1;
        return { warnings, counts };
      },
    },
    {
      method: 'GET',
      pattern: /^\/api\/repos$/,
      handler: async () => (await state.get()).repos.map((r) => ({ id: r.id, name: r.name, display: r.display })),
    },
    {
      method: 'POST',
      pattern: /^\/api\/open$/,
      handler: async ({ body }) => {
        const model = await state.get();
        assertRead(model, body.path);
        return openInEditor(body.path);
      },
    },
    {
      // Configuration grouped by type. ?repo=<id>, ?repo=global or ?repo=all.
      method: 'GET',
      pattern: /^\/api\/sections$/,
      handler: async ({ query }) => {
        const { model, target } = await viewTarget(state, query);
        if (target === 'all') return sectionsAll(model);
        const out = sectionsFor(model, target);
        if (target === null) {
          const h = model.global.homeLocalSettings;
          out.homeLocalSettings = h ? { path: h.path, display: h.display } : null;
        }
        return out;
      },
    },
    {
      // Instruction files with their imports expanded. Same ?repo= values.
      method: 'GET',
      pattern: /^\/api\/instructions$/,
      handler: async ({ query }) => {
        const { model, target } = await viewTarget(state, query);
        return instructionDocs(model, target);
      },
    },
    {
      method: 'GET',
      pattern: /^\/api\/global$/,
      handler: async () => {
        const model = await state.get();
        return { repo: null, homeLocalSettings: model.global.homeLocalSettings ? { path: model.global.homeLocalSettings.path, display: model.global.homeLocalSettings.display } : null, ...resolveRepo(model, null) };
      },
    },
  ];
}
