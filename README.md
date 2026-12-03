# DSA Tutor

Ask data-structures & algorithms questions and get answers grounded in `Dsa.pdf`
(retrieval-augmented generation with Gemini embeddings + Pinecone, answers by Gemini 2.5 Flash).
Use it from a web chat UI or the terminal.

## Setup

```bash
npm install
cp .env.example .env     # add GEMINI_API_KEY and PINECONE_API_KEY
npm run index            # one-time: chunk + embed Dsa.pdf into Pinecone (recreates the index)
```

## Run

```bash
npm start                # web chat at http://127.0.0.1:3000  (PORT=... to change)
npm run cli              # terminal chat ("exit" to quit, "clear" to reset)
DSA_AI_DEMO=1 npm start  # UI with canned answers, no API keys needed
```

Web UI: persistent chat history, code blocks with copy buttons, page references,
retry on errors, stop with <kbd>Esc</kbd>, <kbd>↑</kbd> to recall questions,
<kbd>/</kbd> to focus, <kbd>?</kbd> for all shortcuts, light/dark themes, mobile layout.

## Develop

```bash
npm test                 # node:test, AI + Pinecone are mocked
npm run lint             # syntax check + committed-secret scan
```

Layout: `lib/rag.js` (splitting, retrieval, prompting, error mapping), `server.js`
(HTTP API + static files), `public/` (chat UI), `index.js` (indexer), `query.js` (CLI).
