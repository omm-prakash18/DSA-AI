// Minimal web server for the chat UI (no framework).
//   npm start                 -> real Gemini + Pinecone (needs .env)
//   DSA_AI_DEMO=1 npm start   -> canned answers, no API keys needed (UI development)
import 'dotenv/config';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createRagFromEnv, friendlyError, MAX_QUESTION_CHARS } from './lib/rag.js';

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const MAX_BODY_BYTES = 256 * 1024;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'",
};

export const demoRag = {
  async ask(question) {
    await new Promise((r) => setTimeout(r, 600));
    return {
      rewritten: question,
      sources: [12, 13],
      answer: `**Demo mode** — no AI call was made. You asked: _${question.replace(/[*_`]/g, '')}_\n\nA **binary search** halves the search range each step, so it runs in \`O(log n)\` time:\n\n\`\`\`js\nfunction binarySearch(arr, target) {\n  let lo = 0, hi = arr.length - 1;\n  while (lo <= hi) {\n    const mid = (lo + hi) >> 1;\n    if (arr[mid] === target) return mid;\n    arr[mid] < target ? (lo = mid + 1) : (hi = mid - 1);\n  }\n  return -1;\n}\n\`\`\`\n\n- Requires a **sorted** array\n- Space: \`O(1)\``,
    };
  },
};

function send(res, status, body, headers = {}) {
  const isJson = typeof body !== 'string' && !Buffer.isBuffer(body);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': isJson ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
    ...headers,
  });
  res.end(isJson ? JSON.stringify(body) : body);
}

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw Object.assign(new Error('Request body too large'), { httpStatus: 413 });
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    throw Object.assign(new Error('Invalid JSON body'), { httpStatus: 400 });
  }
}

/** @param {{getRag: () => Promise<{ask: Function}>, logger?: Console}} opts */
export function createServer({ getRag, logger = console }) {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname === '/api/health' && req.method === 'GET') return send(res, 200, { ok: true });

      if (url.pathname === '/api/ask') {
        if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' }, { Allow: 'POST' });
        if (!/application\/json/i.test(req.headers['content-type'] || ''))
          return send(res, 415, { error: 'Content-Type must be application/json' });
        const { question, history } = await readJson(req);
        if (typeof question !== 'string' || !question.trim()) return send(res, 400, { error: 'Please enter a question.' });
        if (question.length > MAX_QUESTION_CHARS)
          return send(res, 400, { error: `Question is too long (max ${MAX_QUESTION_CHARS} characters).` });
        let rag;
        try {
          rag = await getRag();
        } catch (err) {
          return send(res, 503, { error: `Server is not configured: ${err.message}` });
        }
        const result = await rag.ask(question, history);
        return send(res, 200, result);
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
      const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
      const file = path.resolve(PUBLIC_DIR, rel);
      if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 403, 'Forbidden');
      const type = TYPES[path.extname(file)];
      if (!type) return send(res, 404, 'Not found');
      const data = await readFile(file).catch(() => null);
      if (!data) return send(res, 404, 'Not found');
      return send(res, 200, data, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
    } catch (err) {
      if (err.httpStatus) return send(res, err.httpStatus, { error: err.message });
      if (err.userError) return send(res, 400, { error: err.message });
      const { status, message } = friendlyError(err);
      logger.error?.(`[api] ${err.message}`);
      return send(res, status, { error: message });
    }
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const demo = process.env.DSA_AI_DEMO === '1';
  let ragPromise;
  const getRag = () => {
    if (demo) return Promise.resolve(demoRag);
    ragPromise ??= createRagFromEnv().catch((e) => ((ragPromise = undefined), Promise.reject(e)));
    return ragPromise;
  };
  const port = Number(process.env.PORT) || 3000;
  const host = process.env.HOST || '127.0.0.1';
  createServer({ getRag }).listen(port, host, () =>
    console.log(`DSA assistant running at http://${host === '0.0.0.0' ? 'localhost' : host}:${port}${demo ? ' (demo mode)' : ''}`),
  );
}
