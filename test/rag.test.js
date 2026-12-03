import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { splitText, sanitizeHistory, friendlyError, createRag, embed, NOT_FOUND, MAX_QUESTION_CHARS } from '../lib/rag.js';

function mockAi({ texts = ['rewritten q', 'final answer'], embedding = [0.1, 0.2] } = {}) {
  const calls = { generate: [], embed: [] };
  let i = 0;
  return {
    calls,
    models: {
      async generateContent(req) {
        calls.generate.push(req);
        const t = texts[i++];
        if (t instanceof Error) throw t;
        return { text: t };
      },
      async embedContent(req) {
        calls.embed.push(req);
        return { embeddings: [{ values: embedding }] };
      },
    },
  };
}
const mockIndex = (matches) => ({ calls: [], async query(q) { this.calls.push(q); return { matches }; } });

describe('splitText', () => {
  test('returns a single chunk for short text', () => {
    assert.deepEqual(splitText('hello world', { chunkSize: 100, chunkOverlap: 10 }), ['hello world']);
  });
  test('respects chunkSize and keeps all content', () => {
    const text = Array.from({ length: 200 }, (_, i) => `word${i}`).join(' ');
    const chunks = splitText(text, { chunkSize: 100, chunkOverlap: 20 });
    assert.ok(chunks.length > 5);
    for (const c of chunks) assert.ok(c.length <= 100, `chunk too long: ${c.length}`);
    for (let i = 0; i < 200; i++) assert.ok(chunks.some((c) => c.split(' ').includes(`word${i}`)), `missing word${i}`);
  });
  test('consecutive chunks overlap', () => {
    const text = Array.from({ length: 100 }, (_, i) => `w${i}`).join(' ');
    const [a, b] = splitText(text, { chunkSize: 60, chunkOverlap: 20 });
    const lastWordOfA = a.split(' ').at(-1);
    assert.ok(b.split(' ').includes(lastWordOfA));
  });
  test('splits a long unbroken string by characters', () => {
    const chunks = splitText('x'.repeat(250), { chunkSize: 100, chunkOverlap: 0 });
    assert.ok(chunks.every((c) => c.length <= 100));
    assert.equal(chunks.join('').length, 250);
  });
  test('rejects overlap >= size', () => {
    assert.throws(() => splitText('abc', { chunkSize: 10, chunkOverlap: 10 }));
  });
});

describe('sanitizeHistory', () => {
  test('drops malformed entries and trailing unanswered user turns', () => {
    const h = sanitizeHistory([
      { role: 'user', text: 'q1' },
      { role: 'model', text: 'a1' },
      { role: 'system', text: 'evil' },
      null,
      { role: 'user', text: '' },
      { role: 'user', text: 'failed q' },
    ]);
    assert.deepEqual(h, [{ role: 'user', text: 'q1' }, { role: 'model', text: 'a1' }]);
  });
  test('caps history length', () => {
    const long = Array.from({ length: 50 }, (_, i) => ({ role: i % 2 ? 'model' : 'user', text: `m${i}` }));
    const h = sanitizeHistory(long, 3);
    assert.equal(h.length, 6);
    assert.equal(h.at(-1).text, 'm49');
  });
  test('non-array input yields empty history', () => {
    assert.deepEqual(sanitizeHistory('nope'), []);
  });
});

describe('friendlyError', () => {
  test('maps auth, rate-limit, network and unknown errors', () => {
    assert.equal(friendlyError({ status: 403 }).status, 502);
    assert.match(friendlyError(new Error('API key not valid')).message, /API key/);
    assert.equal(friendlyError({ status: 429 }).status, 429);
    assert.equal(friendlyError(new Error('fetch failed')).status, 503);
    const unknown = friendlyError(new Error('secret internal detail'));
    assert.equal(unknown.status, 500);
    assert.doesNotMatch(unknown.message, /secret/);
  });
});

describe('embed', () => {
  test('throws on empty embedding', async () => {
    const ai = { models: { embedContent: async () => ({ embeddings: [] }) } };
    await assert.rejects(embed(ai, 'x'), /Embedding failed/);
  });
});

describe('createRag.ask', () => {
  const matches = [
    { metadata: { text: 'Binary search is O(log n).', page: 12 } },
    { metadata: { text: 'It needs a sorted array.', page: 3 } },
    { metadata: { text: 'dup page', page: 12 } },
    { metadata: {} },
  ];

  test('first question skips rewrite and answers from context', async () => {
    const ai = mockAi({ texts: ['Binary search runs in O(log n).'] });
    const index = mockIndex(matches);
    const out = await createRag({ ai, index, topK: 4 }).ask('  binary search complexity? ');
    assert.equal(out.answer, 'Binary search runs in O(log n).');
    assert.equal(out.rewritten, 'binary search complexity?');
    assert.deepEqual(out.sources, [3, 12]);
    assert.equal(ai.calls.generate.length, 1);
    assert.equal(index.calls[0].topK, 4);
    assert.deepEqual(index.calls[0].vector, [0.1, 0.2]);
    assert.match(ai.calls.generate[0].config.systemInstruction, /Binary search is O\(log n\)/);
  });

  test('follow-up question is rewritten using history and does not mutate it', async () => {
    const ai = mockAi({ texts: ['What is the space complexity of binary search?', 'O(1).'] });
    const history = [{ role: 'user', text: 'binary search?' }, { role: 'model', text: 'It halves the range.' }];
    const snapshot = structuredClone(history);
    const out = await createRag({ ai, index: mockIndex(matches) }).ask('and its space?', history);
    assert.equal(out.rewritten, 'What is the space complexity of binary search?');
    assert.equal(ai.calls.embed[0].contents, out.rewritten);
    const rewriteReq = ai.calls.generate[0];
    assert.equal(rewriteReq.contents.length, 3);
    assert.match(rewriteReq.contents[2].parts[0].text, /Follow Up user Question: and its space\?/);
    assert.equal(ai.calls.generate[1].contents.at(-1).parts[0].text, 'and its space?');
    assert.deepEqual(history, snapshot);
  });

  test('returns NOT_FOUND without calling the model when nothing is retrieved', async () => {
    const ai = mockAi();
    const out = await createRag({ ai, index: mockIndex([]) }).ask('quantum sorting?');
    assert.equal(out.answer, NOT_FOUND);
    assert.equal(ai.calls.generate.length, 0);
  });

  test('validates question input', async () => {
    const rag = createRag({ ai: mockAi(), index: mockIndex(matches) });
    await assert.rejects(rag.ask('   '), (e) => e.userError === true);
    await assert.rejects(rag.ask('x'.repeat(MAX_QUESTION_CHARS + 1)), /too long/);
  });

  test('propagates API errors', async () => {
    const err = Object.assign(new Error('quota'), { status: 429 });
    const ai = mockAi({ texts: [err] });
    await assert.rejects(createRag({ ai, index: mockIndex(matches) }).ask('q'), (e) => e.status === 429);
  });
});
