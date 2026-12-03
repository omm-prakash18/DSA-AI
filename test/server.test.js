import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, demoRag } from '../server.js';

let server;
let base;
let rag;
const silent = { error() {} };

before(async () => {
  server = createServer({ getRag: async () => rag, logger: silent });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise((r) => server.close(r)));

const post = (body, headers = { 'Content-Type': 'application/json' }) =>
  fetch(`${base}/api/ask`, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });

describe('POST /api/ask', () => {
  test('returns the RAG answer and passes history through', async () => {
    let seen;
    rag = { ask: async (q, h) => ((seen = { q, h }), { answer: 'A', rewritten: q, sources: [1] }) };
    const res = await post({ question: 'What is a heap?', history: [{ role: 'user', text: 'hi' }] });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { answer: 'A', rewritten: 'What is a heap?', sources: [1] });
    assert.deepEqual(seen.h, [{ role: 'user', text: 'hi' }]);
  });

  test('rejects empty questions, bad JSON and wrong content type', async () => {
    assert.equal((await post({ question: '  ' })).status, 400);
    assert.equal((await post('{not json')).status, 400);
    assert.equal((await post({ question: 'q' }, { 'Content-Type': 'text/plain' })).status, 415);
    assert.equal((await post({ question: 'x'.repeat(2001) })).status, 400);
  });

  test('rejects oversized bodies', async () => {
    const res = await post({ question: 'q', history: [{ role: 'user', text: 'x'.repeat(300 * 1024) }] });
    assert.equal(res.status, 413);
  });

  test('maps upstream errors to safe messages', async () => {
    rag = { ask: async () => { throw Object.assign(new Error('internal key=abc123'), { status: 429 }); } };
    const res = await post({ question: 'q' });
    assert.equal(res.status, 429);
    const body = await res.json();
    assert.match(body.error, /Rate limit/);
    assert.doesNotMatch(body.error, /abc123/);
  });

  test('returns 503 when the server is not configured', async () => {
    const s = createServer({ getRag: async () => { throw new Error('Missing GEMINI_API_KEY in .env'); }, logger: silent });
    await new Promise((r) => s.listen(0, '127.0.0.1', r));
    const res = await fetch(`http://127.0.0.1:${s.address().port}/api/ask`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question: 'q' }),
    });
    assert.equal(res.status, 503);
    assert.match((await res.json()).error, /GEMINI_API_KEY/);
    await new Promise((r) => s.close(r));
  });

  test('GET is not allowed', async () => {
    assert.equal((await fetch(`${base}/api/ask`)).status, 405);
  });
});

describe('static files', () => {
  test('serves the chat page with security headers', async () => {
    const res = await fetch(`${base}/`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/html/);
    assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
    assert.match(await res.text(), /DSA Tutor/);
  });
  test('blocks path traversal and unknown files', async () => {
    for (const p of ['/..%2fpackage.json', '/%2e%2e/.env', '/nope.js']) {
      const res = await fetch(`${base}${p}`);
      assert.ok([403, 404].includes(res.status), `${p} -> ${res.status}`);
    }
  });
  test('health endpoint', async () => {
    assert.deepEqual(await (await fetch(`${base}/api/health`)).json(), { ok: true });
  });
});

test('demo rag returns markdown with a code block', async () => {
  const out = await demoRag.ask('binary search');
  assert.match(out.answer, /```js/);
});
