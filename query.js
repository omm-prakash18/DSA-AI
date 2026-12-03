// Terminal chat. Type "exit" (or press Ctrl+C) to quit, "clear" to reset history.
import 'dotenv/config';
import readlineSync from 'readline-sync';
import { createRagFromEnv, friendlyError } from './lib/rag.js';

async function main() {
  let rag;
  try {
    rag = await createRagFromEnv();
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
    return;
  }

  const history = [];
  console.log('DSA assistant. Type "exit" to quit, "clear" to reset the conversation.');
  for (;;) {
    const question = readlineSync.question('\nAsk me anything --> ').trim();
    if (!question) continue;
    if (/^(exit|quit)$/i.test(question)) break;
    if (/^clear$/i.test(question)) {
      history.length = 0;
      console.log('Conversation cleared.');
      continue;
    }
    try {
      const { answer, rewritten, sources } = await rag.ask(question, history);
      if (rewritten !== question) console.log(`\nSearching for: ${rewritten}`);
      console.log(`\nAnswer:\n${answer}`);
      if (sources.length) console.log(`\n(pages: ${sources.join(', ')})`);
      history.push({ role: 'user', text: question }, { role: 'model', text: answer });
    } catch (err) {
      console.error(`\nError: ${err.userError ? err.message : friendlyError(err).message}`);
    }
  }
}

main();
