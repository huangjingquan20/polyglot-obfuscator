import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('web pages, HTTP API and SQLite usage logging', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'po-api-'));
  process.env.DB_PATH = path.join(dir, 'test.db');
  process.env.NODE_ENV = 'production';
  process.env.LOG_LEVEL = 'silent';
  process.env.PO_NO_PYTHON_RUNTIME = '1';
  const { fastify } = await import('../src/app.js');
  const { default: db } = await import('../src/db/index.js');
  t.after(async () => {
    await fastify.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await fastify.listen({ host: '127.0.0.1', port: 0 });
  for (const url of ['/', '/docs', '/api/v1/health', '/api/v1/languages']) {
    const res = await fastify.inject(url);
    assert.equal(res.statusCode, 200, url);
    if (url.startsWith('/api/')) assert.ok(res.json().requestId);
  }
  for (const removed of ['/pricing', '/about']) {
    const res = await fastify.inject(removed);
    assert.equal(res.statusCode, 404, removed);
  }
  const post = payload => fastify.inject({ url: '/api/v1/obfuscate', method: 'POST', payload });
  const health = (await fastify.inject('/api/v1/health')).json();
  const metaBody = (await fastify.inject('/api/v1/languages')).json();
  const meta = metaBody.data.languages;
  assert.equal(health.data.maxCodeBytes, 200 * 1024);
  assert.equal(metaBody.data.maxCodeBytes, 200 * 1024);
  const python = meta.find(lang => lang.id === 'python');
  assert.ok(python.armor.modes.some(mode => mode.id === 'none'));
  assert.ok(!python.armor.modes.some(mode => mode.id.includes('bytecode') || mode.id === 'full'));
  const malformed = await fastify.inject({
    url: '/api/v1/obfuscate', method: 'POST', headers: { 'content-type': 'application/json' }, payload: '{',
  });
  assert.equal(malformed.statusCode, 400);
  assert.equal(malformed.json().error.code, 'INVALID_REQUEST');
  for (const [language, code] of [['python','print(42)'], ['shell','echo 42'], ['javascript','console.log(42)']]) {
    const res = await post({ language, code });
    assert.equal(res.statusCode, 200, res.body);
    const body = res.json();
    assert.ok(body.requestId && body.data.code);
    assert.equal(body.data.stats.originalSize, Buffer.byteLength(code));
  }
  assert.equal((await post({ language: 'python', code: 'x = (' })).statusCode, 422);
  assert.equal((await post({ language: 'invalid', code: 'x' })).statusCode, 400);

  // Code under 200KB (150,002 bytes) whose JSON-escaped body exceeds 300KB must succeed
  const escapedCode = "const s = '" + '"'.repeat(149989) + "';";
  assert.equal(Buffer.byteLength(escapedCode, 'utf8'), 150002);
  const escapedJsonSize = Buffer.byteLength(JSON.stringify({ language: 'javascript', level: 'light', code: escapedCode }), 'utf8');
  assert.ok(escapedJsonSize > 300000, `expected JSON size > 300000, got ${escapedJsonSize}`);
  const escapedRes = await post({ language: 'javascript', level: 'light', code: escapedCode });
  assert.equal(escapedRes.statusCode, 200, escapedRes.body);

  // Code exceeding 200KB (204,801 bytes) must still be rejected with 413 CODE_TOO_LARGE
  const tooLargeCode = '//' + 'a'.repeat(204799);
  assert.equal(Buffer.byteLength(tooLargeCode, 'utf8'), 204801);
  const tooLargeRes = await post({ language: 'javascript', level: 'light', code: tooLargeCode });
  assert.equal(tooLargeRes.statusCode, 413);
  assert.equal(tooLargeRes.json().error.code, 'CODE_TOO_LARGE');

  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM usage_logs').get().n, 5);
});

test('HTTP error mapping separates client input, quota, capacity and internal failures', async t => {
  const { default: Fastify } = await import('fastify');
  const { ObfuscationError } = await import('../src/core/errors.js');
  const { registerErrorHandler } = await import('../src/middleware/errorHandler.js');
  const app = Fastify();
  t.after(() => app.close());
  registerErrorHandler(app);
  app.get('/:code', async req => { throw new ObfuscationError(req.params.code, 'internal path'); });
  for (const [code, status] of Object.entries({
    INVALID_REQUEST: 400, INVALID_SYNTAX: 422, QUOTA_EXCEEDED: 429, PYTHON_UNAVAILABLE: 503,
    WORKER_FAILED: 503, BUSY: 503, TASK_TIMEOUT: 504, UNKNOWN: 500,
  })) {
    const res = await app.inject('/' + code);
    assert.equal(res.statusCode, status);
    assert.equal(res.json().error.code, code);
    if (status >= 500) assert.ok(!res.body.includes('internal path'));
  }
});
