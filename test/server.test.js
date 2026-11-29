import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createServer } from '../src/server.js';
import { copyFixture, opts } from './helpers.js';

/** Raw request, so we can send a forged Host header (fetch won't let us). */
function request(port, path, headers = {}, method = 'GET', body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

test('server: loopback only, token required, host checked', async () => {
  const fx = copyFixture('multi');
  const app = createServer({ ...opts(fx), quiet: true });
  try {
    const { port, url } = await app.listen(0);
    assert.equal(app.server.address().address, '127.0.0.1');
    const host = { Host: `127.0.0.1:${port}` };

    assert.equal((await request(port, '/', host)).status, 403, 'page without token');
    const page = await request(port, `/?token=${app.token}`, host);
    assert.equal(page.status, 200);
    assert.match(page.headers['content-security-policy'], /default-src 'self'/);
    assert.ok(url.includes(app.token));

    assert.equal((await request(port, '/api/overview', host)).status, 401, 'api without token');
    assert.equal((await request(port, '/api/overview', { ...host, 'X-Contextmap-Token': 'wrong' })).status, 401);
    assert.equal((await request(port, '/api/overview', { Host: `evil.example:${port}`, 'X-Contextmap-Token': app.token })).status, 403, 'DNS rebinding guard');

    const ok = await request(port, '/api/overview', { ...host, 'X-Contextmap-Token': app.token });
    assert.equal(ok.status, 200);
    assert.equal(JSON.parse(ok.body).repos.length, 5);

    // File reads are limited to ~/.claude, the repos, and files discovery found.
    const auth = { ...host, 'X-Contextmap-Token': app.token };
    const enc = encodeURIComponent;
    const inside = await request(port, `/api/file?path=${enc(`${fx.home}/.claude/settings.json`)}`, auth);
    assert.equal(inside.status, 200);
    assert.match(JSON.parse(inside.body).content, /attribution/);
    assert.equal((await request(port, `/api/file?path=${enc(`${fx.root}/CLAUDE.md`)}`, auth)).status, 200, 'parent CLAUDE.md was discovered, so it may be read');
    assert.equal((await request(port, `/api/file?path=${enc('/etc/passwd')}`, auth)).status, 403);
    assert.equal((await request(port, `/api/file?path=${enc(`${fx.home}/.claude/../../../etc/passwd`)}`, auth)).status, 403);
    assert.equal((await request(port, `/api/file?path=relative.md`, auth)).status, 403);

    assert.equal((await request(port, '/app/../package.json', host)).status, 404);
    assert.equal((await request(port, '/app/..%2Fpackage.json', host)).status, 404);
    assert.equal((await request(port, '/vendor/../../package.json', host)).status, 404);
    assert.equal((await request(port, '/vendor/dagre.js', host)).status, 200);
    assert.equal((await request(port, '/vendor/preact-htm.js', host)).status, 200);
  } finally {
    await app.close();
    fx.cleanup();
  }
});
