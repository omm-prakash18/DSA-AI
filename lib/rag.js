// Core RAG logic, written with injected clients so it can be unit-tested
// without network access (see test/).

export const CHAT_MODEL = process.env.GEMINI_CHAT_MODEL || 'gemini-2.5-flash';
export const EMBED_MODEL = process.env.GEMINI_EMBED_MODEL || 'gemini-embedding-001';
export const MAX_HISTORY_TURNS = 10; // user+model pairs kept as context
export const MAX_QUESTION_CHARS = 2000;
export const NOT_FOUND = 'I could not find the answer in the provided document.';

const REWRITE_PROMPT = `You are a query rewriting expert. Based on the provided chat history, rephrase the "Follow Up user Question" into a complete, standalone question that can be understood without the chat history.
Only output the rewritten question and nothing else.`;

const answerPrompt = (context) => `You have to behave like a Data Structure and Algorithm Expert.
You will be given a context of relevant information and a user question.
Your task is to answer the user's question based ONLY on the provided context.
If the answer is not in the context, you must say "${NOT_FOUND}"
Keep your answers clear, concise, and educational. Use Markdown, and fenced code blocks with a language tag for code.

Context: ${context}`;

/** Recursive character splitter (paragraph -> line -> sentence -> word -> char). */
export function splitText(text, { chunkSize = 1000, chunkOverlap = 200 } = {}) {
  if (chunkOverlap >= chunkSize) throw new Error('chunkOverlap must be smaller than chunkSize');
  const separators = ['\n\n', '\n', '. ', ' ', ''];

  const pieces = (str, seps) => {
    if (str.length <= chunkSize) return [str];
    const [sep, ...rest] = seps;
    const parts = sep === '' ? [...str] : str.split(sep).map((p, i, a) => (i < a.length - 1 ? p + sep : p));
    return parts.flatMap((p) => (p.length > chunkSize ? pieces(p, rest) : [p]));
  };

  const chunks = [];
  let current = '';
  for (const piece of pieces(text, separators)) {
    if (current.length + piece.length > chunkSize && current) {
      chunks.push(current.trim());
      current = current.slice(Math.max(0, current.length - chunkOverlap));
      // keep overlap starting on a word boundary when possible
      const sp = current.indexOf(' ');
      if (sp > 0 && sp < current.length - 1) current = current.slice(sp + 1);
    }
    current += piece;
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks.filter(Boolean);
}

/** Keep only well-formed, alternating user/model turns, newest last. */
export function sanitizeHistory(history, maxTurns = MAX_HISTORY_TURNS) {
  if (!Array.isArray(history)) return [];
  const clean = history
    .filter((m) => m && (m.role === 'user' || m.role === 'model') && typeof m.text === 'string' && m.text.trim())
    .map((m) => ({ role: m.role, text: m.text.slice(0, 8000) }));
  // Drop a trailing unanswered user message (e.g. a request that failed).
  while (clean.length && clean[clean.length - 1].role === 'user') clean.pop();
  return clean.slice(-maxTurns * 2);
}

const toContents = (history) => history.map((m) => ({ role: m.role, parts: [{ text: m.text }] }));

/** Map SDK/network errors to a safe, user-facing message + HTTP status. */
export function friendlyError(err) {
  const status = Number(err?.status ?? err?.code ?? err?.response?.status) || 0;
  const msg = String(err?.message || '');
  if (status === 401 || status === 403 || /API key not valid|PERMISSION_DENIED|unauthori[sz]ed/i.test(msg))
    return { status: 502, message: 'The AI service rejected the API key. Check GEMINI_API_KEY / PINECONE_API_KEY.' };
  if (status === 429 || /RESOURCE_EXHAUSTED|rate limit|quota/i.test(msg))
    return { status: 429, message: 'Rate limit reached. Please wait a moment and try again.' };
  if (status === 404 || /not found/i.test(msg))
    return { status: 502, message: 'A configured resource (model or Pinecone index) was not found.' };
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|network/i.test(msg))
    return { status: 503, message: 'Could not reach the AI service. Check your internet connection.' };
  return { status: 500, message: 'Something went wrong while generating the answer.' };
}

export async function embed(ai, text) {
  const res = await ai.models.embedContent({ model: EMBED_MODEL, contents: text });
  const values = res?.embeddings?.[0]?.values;
  if (!Array.isArray(values) || !values.length) throw new Error('Embedding failed: empty response');
  return values;
}

/**
 * @param {{ai: object, index: object, topK?: number}} deps
 *   ai: a GoogleGenAI instance (or mock with models.generateContent / embedContent)
 *   index: a Pinecone index (or mock with query())
 */
export function createRag({ ai, index, topK = 10 }) {
  async function rewriteQuery(history, question) {
    if (!history.length) return question; // nothing to resolve; saves one API call
    const res = await ai.models.generateContent({
      model: CHAT_MODEL,
      contents: [...toContents(history), { role: 'user', parts: [{ text: `Follow Up user Question: ${question}` }] }],
      config: { systemInstruction: REWRITE_PROMPT },
    });
    return (res?.text || '').trim() || question;
  }

  async function ask(question, rawHistory = []) {
    const q = String(question ?? '').trim();
    if (!q) throw Object.assign(new Error('Question is empty'), { userError: true });
    if (q.length > MAX_QUESTION_CHARS)
      throw Object.assign(new Error(`Question is too long (max ${MAX_QUESTION_CHARS} characters)`), { userError: true });

    const history = sanitizeHistory(rawHistory);
    const rewritten = await rewriteQuery(history, q);
    const vector = await embed(ai, rewritten);
    const results = await index.query({ topK, vector, includeMetadata: true });
    const matches = (results?.matches || []).filter((m) => m?.metadata?.text);
    const context = matches.map((m) => m.metadata.text).join('\n\n---\n\n');

    if (!context) return { answer: NOT_FOUND, rewritten, sources: [] };

    const res = await ai.models.generateContent({
      model: CHAT_MODEL,
      contents: [...toContents(history), { role: 'user', parts: [{ text: q }] }],
      config: { systemInstruction: answerPrompt(context) },
    });
    const answer = (res?.text || '').trim() || NOT_FOUND;
    const sources = [...new Set(matches.map((m) => m.metadata.page).filter((p) => p !== undefined && p !== null))]
      .slice(0, 5)
      .map(Number)
      .sort((a, b) => a - b);
    return { answer, rewritten, sources };
  }

  return { ask, rewriteQuery };
}

export function missingEnv(names = ['GEMINI_API_KEY', 'PINECONE_API_KEY']) {
  return names.filter((n) => !process.env[n]);
}

export const INDEX_NAME = () => process.env.PINECONE_INDEX_NAME || 'project';

/** Build real clients lazily so tests and the demo mode never need keys. */
export async function createRagFromEnv() {
  const missing = missingEnv();
  if (missing.length) throw Object.assign(new Error(`Missing ${missing.join(', ')} in .env`), { config: true });
  const { GoogleGenAI } = await import('@google/genai');
  const { Pinecone } = await import('@pinecone-database/pinecone');
  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  const index = new Pinecone({ apiKey: process.env.PINECONE_API_KEY }).index(INDEX_NAME());
  return createRag({ ai, index });
}
