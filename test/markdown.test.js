import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown, escapeHtml } from '../public/markdown.js';

test('escapes HTML so model output cannot inject markup', () => {
  const html = renderMarkdown('<img src=x onerror=alert(1)> **hi**');
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt; <strong>hi<\/strong>/);
  assert.equal(escapeHtml(`"'&`), '&quot;&#39;&amp;');
});

test('renders fenced code with language label and copy button, escaped', () => {
  const html = renderMarkdown('Intro\n\n```python\nif a < b:\n    print("x")\n```\nAfter');
  assert.match(html, /<span>python<\/span>/);
  assert.match(html, /class="copy-btn"/);
  assert.match(html, /<code class="language-python">if a &lt; b:\n    print\(&quot;x&quot;\)<\/code>/);
  assert.match(html, /<p>After<\/p>/);
});

test('renders lists, headings, inline code and emphasis', () => {
  const html = renderMarkdown('## Steps\n1. push `x`\n2. pop\n\n- *fast*\n- _small_');
  assert.match(html, /<h4>Steps<\/h4>/);
  assert.match(html, /<ol><li>push <code>x<\/code><\/li><li>pop<\/li><\/ol>/);
  assert.match(html, /<ul><li><em>fast<\/em><\/li><li><em>small<\/em><\/li><\/ul>/);
});

test('does not apply emphasis inside inline code or snake_case words', () => {
  const html = renderMarkdown('use `a*b*c` and my_var_name');
  assert.match(html, /<code>a\*b\*c<\/code>/);
  assert.match(html, /my_var_name/);
});

test('unterminated code fence still renders the code', () => {
  assert.match(renderMarkdown('```\nint x;'), /<code>int x;<\/code>/);
});
