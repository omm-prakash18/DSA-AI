// Index Dsa.pdf into Pinecone: load -> split -> embed (Gemini) -> upsert.
// Usage: npm run index   (optionally PDF_PATH=... and PINECONE_INDEX_NAME=...)
import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
// Import the library entry directly: pdf-parse's index.js runs a debug
// self-test (reading a missing file) when it is not `require`d by a parent module.
import pdfParse from 'pdf-parse/lib/pdf-parse.js';
import { splitText, embed, missingEnv, INDEX_NAME } from './lib/rag.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PDF_PATH = process.env.PDF_PATH || path.join(here, 'Dsa.pdf');
const DIMENSION = 3072; // gemini-embedding-001 default output size
const BATCH_SIZE = 5;
const BATCH_DELAY_MS = 10_000; // stay under Gemini's free-tier embed rate limit
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function loadPages(file) {
  const pages = [];
  await pdfParse(await readFile(file), {
    pagerender: async (pageData) => {
      const content = await pageData.getTextContent();
      const text = content.items.map((i) => i.str).join(' ');
      pages[pageData.pageIndex] = text;
      return text;
    },
  });
  return pages.map((text, i) => ({ text: text || '', page: i + 1 }));
}

async function waitForIndex(pinecone, name, timeoutMs = 120_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const desc = await pinecone.describeIndex(name).catch(() => null);
    if (desc?.status?.ready) return;
    await sleep(3000);
  }
  throw new Error(`Index "${name}" was not ready after ${timeoutMs / 1000}s`);
}

async function indexDocument() {
  const missing = missingEnv();
  if (missing.length) throw new Error(`Missing ${missing.join(', ')} in .env (see .env.example)`);

  const { GoogleGenAI } = await import('@google/genai');
  const { Pinecone } = await import('@pinecone-database/pinecone');
  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  const pinecone = new Pinecone({ apiKey: process.env.PINECONE_API_KEY });
  const indexName = INDEX_NAME();

  console.log(`Loading ${PDF_PATH}...`);
  const pages = await loadPages(PDF_PATH);
  console.log(`Loaded ${pages.length} pages.`);

  const chunks = pages.flatMap(({ text, page }) =>
    splitText(text, { chunkSize: 1000, chunkOverlap: 200 }).map((t) => ({ text: t, page })),
  );
  console.log(`Split into ${chunks.length} chunks.`);

  const { indexes = [] } = await pinecone.listIndexes();
  if (indexes.some((i) => i.name === indexName)) {
    console.log(`Deleting old index "${indexName}"...`);
    await pinecone.deleteIndex(indexName);
    await sleep(10_000);
  }
  console.log(`Creating index "${indexName}" (dimension ${DIMENSION})...`);
  await pinecone.createIndex({
    name: indexName,
    dimension: DIMENSION,
    metric: 'cosine',
    spec: { serverless: { cloud: 'aws', region: 'us-east-1' } },
  });
  await waitForIndex(pinecone, indexName);
  const index = pinecone.index(indexName);

  for (let i = 0; i < chunks.length; i += BATCH_SIZE) {
    const batch = chunks.slice(i, i + BATCH_SIZE);
    const records = await Promise.all(
      batch.map(async (c, j) => ({
        id: `doc-${i + j}`,
        values: await embed(ai, c.text),
        metadata: { text: c.text, page: c.page, source: path.basename(PDF_PATH) },
      })),
    );
    await index.upsert(records);
    console.log(`Uploaded ${Math.min(i + BATCH_SIZE, chunks.length)}/${chunks.length} chunks...`);
    if (i + BATCH_SIZE < chunks.length) await sleep(BATCH_DELAY_MS);
  }
  console.log('Data successfully stored in Pinecone.');
}

indexDocument().catch((err) => {
  console.error(`Indexing failed: ${err.message}`);
  process.exitCode = 1;
});
