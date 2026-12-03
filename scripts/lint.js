// Dependency-free lint: syntax-check every JS file and flag obvious committed secrets.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const skip = new Set(['node_modules', '.git']);
const files = [];
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    if (skip.has(name)) continue;
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(m?js|json|html|css|md)$|^\.env/.test(name)) files.push(p);
  }
})('.');

let failed = 0;
const secret = /(AIza[0-9A-Za-z_-]{35}|pcsk_[0-9A-Za-z_]{20,}|sk-[A-Za-z0-9]{32,})/;
for (const f of files) {
  if (/\.m?js$/.test(f)) {
    try { execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' }); }
    catch (e) { failed++; console.error(`${f}: ${e.stderr}`); }
  }
  if (path.basename(f) !== '.env' && secret.test(readFileSync(f, 'utf8'))) { failed++; console.error(`${f}: looks like a committed API key`); }
}
console.log(failed ? `lint: ${failed} problem(s)` : `lint: ${files.length} files OK`);
process.exitCode = failed ? 1 : 0;
