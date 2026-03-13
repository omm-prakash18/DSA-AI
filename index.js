import * as dotenv from 'dotenv';
dotenv.config();

import { PDFLoader } from '@langchain/community/document_loaders/fs/pdf';
import { RecursiveCharacterTextSplitter } from '@langchain/textsplitters';
import { Pinecone } from '@pinecone-database/pinecone';

async function getEmbedding(text, apiKey) {
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:embedContent?key=${apiKey}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'models/gemini-embedding-001',
        content: { parts: [{ text }] }
      })
    }
  );
  const data = await response.json();
  if (!data.embedding) throw new Error(`Embedding failed: ${JSON.stringify(data)}`);
  return data.embedding.values;
}

async function indexDocument() {
  const PDF_PATH = 'C:\\Users\\omm prakash\\OneDrive\\Desktop\\RAG\\RAG\\Dsa.pdf';

  if (!process.env.GEMINI_API_KEY) throw new Error('Missing GEMINI_API_KEY in .env');
  if (!process.env.PINECONE_API_KEY) throw new Error('Missing PINECONE_API_KEY in .env');

  const GEMINI_API_KEY = process.env.GEMINI_API_KEY;

  console.log('Loading PDF...');
  const pdfLoader = new PDFLoader(PDF_PATH);
  const rawDocs = await pdfLoader.load();
  console.log(`Loaded ${rawDocs.length} pages.`);

  const textSplitter = new RecursiveCharacterTextSplitter({
    chunkSize: 1000,
    chunkOverlap: 200,
  });

  const chunkedDocs = await textSplitter.splitDocuments(rawDocs);
  console.log(`Split into ${chunkedDocs.length} chunks.`);

  const pinecone = new Pinecone({ apiKey: process.env.PINECONE_API_KEY });
  const indexName = 'project';

  const existingIndexes = await pinecone.listIndexes();
  const indexNames = existingIndexes.indexes?.map((i) => i.name) ?? [];

  if (indexNames.includes(indexName)) {
    console.log(`Deleting old index "${indexName}"...`);
    await pinecone.deleteIndex(indexName);
    await new Promise((r) => setTimeout(r, 10000));
    console.log('Old index deleted.');
  }

  console.log('Creating new index with dimension 3072...');
  await pinecone.createIndex({
    name: indexName,
    dimension: 3072,
    metric: 'cosine',
    spec: { serverless: { cloud: 'aws', region: 'us-east-1' } },
  });

  console.log('Waiting 60s for index to be ready...');
  await new Promise((r) => setTimeout(r, 60000));

  const index = pinecone.Index(indexName);

  console.log('Embedding and uploading vectors...');
  const batchSize = 5; // ✅ smaller batch to stay under rate limit

  for (let i = 0; i < chunkedDocs.length; i += batchSize) {
    const batch = chunkedDocs.slice(i, i + batchSize);

    const vectors = await Promise.all(
      batch.map(async (doc, j) => {
        const embedding = await getEmbedding(doc.pageContent, GEMINI_API_KEY);
        return {
          id: `doc-${i + j}`,
          values: embedding,
          metadata: {
            text: doc.pageContent,
            page: doc.metadata?.page ?? 0,
            source: String(doc.metadata?.source ?? ''),
          },
        };
      })
    );

    await index.upsert(vectors);
    console.log(`Uploaded ${Math.min(i + batchSize, chunkedDocs.length)}/${chunkedDocs.length} chunks...`);

    // ✅ Wait 10 seconds every batch to avoid Gemini rate limit (100 req/min)
    await new Promise((r) => setTimeout(r, 10000));
  }

  console.log('✅ Data successfully stored in Pinecone!');
}

indexDocument().catch(console.error);