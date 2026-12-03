import { renderMarkdown, escapeHtml } from './markdown.js';

const STORE_KEY = 'dsa-ai:chat:v1';
const $ = (s) => document.querySelector(s);
const log = $('#log');
const main = $('#main');
const empty = $('#empty');
const form = $('#composer');
const input = $('#question');
const sendBtn = $('#send');
const stopBtn = $('#stop');
const count = $('#count');
const toastEl = $('#toast');
const dialog = $('#shortcuts');

/** @type {{role:'user'|'model', text:string, sources?:number[]}[]} */
let messages = load();
let controller = null;
let recallIndex = -1;

function load() {
  try {
    const v = JSON.parse(localStorage.getItem(STORE_KEY) || '[]');
    return Array.isArray(v) ? v.filter((m) => m && typeof m.text === 'string') : [];
  } catch {
    return [];
  }
}
function save() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(messages.slice(-100)));
  } catch {
    /* storage full or blocked: history just won't persist */
  }
}

function toast(text) {
  toastEl.textContent = text;
  toastEl.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => toastEl.classList.remove('show'), 1800);
}

function scrollToEnd() {
  main.scrollTop = main.scrollHeight;
}

function addMessage({ role, text, sources }, { animate = true } = {}) {
  empty.hidden = true;
  const el = document.createElement('article');
  el.className = `msg ${role}`;
  if (!animate) el.style.animation = 'none';
  el.setAttribute('aria-label', role === 'user' ? 'You' : 'Tutor');
  const bubble = document.createElement('div');
  bubble.className = 'bubble';
  if (role === 'user') bubble.textContent = text;
  else bubble.innerHTML = renderMarkdown(text);
  el.append(bubble);
  if (role === 'model') {
    const meta = document.createElement('div');
    meta.className = 'meta';
    if (sources?.length) meta.insertAdjacentHTML('beforeend', `<span>Pages ${sources.map((p) => escapeHtml(p)).join(', ')}</span>`);
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.textContent = 'Copy answer';
    copy.addEventListener('click', () => copyText(text));
    meta.append(copy);
    el.append(meta);
  }
  log.append(el);
  return el;
}

function addPending() {
  const el = document.createElement('article');
  el.className = 'msg model pending';
  el.setAttribute('aria-label', 'Tutor is thinking');
  el.innerHTML = '<div class="bubble"><span class="typing" role="img" aria-label="Thinking"><span></span><span></span><span></span></span></div>';
  log.append(el);
  scrollToEnd();
  return el;
}

function addError(message, question) {
  const el = document.createElement('article');
  el.className = 'msg model error';
  el.setAttribute('role', 'alert');
  el.innerHTML = `<div class="bubble"><strong>Couldn't get an answer.</strong> ${escapeHtml(message)}</div>`;
  const meta = document.createElement('div');
  meta.className = 'meta';
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.textContent = 'Retry';
  retry.addEventListener('click', () => {
    el.remove();
    // drop the unanswered user message; ask() re-adds it
    if (messages.at(-1)?.role === 'user') {
      messages.pop();
      removeLastUserBubble();
    }
    ask(question);
  });
  meta.append(retry);
  el.append(meta);
  log.append(el);
  scrollToEnd();
}

function removeLastUserBubble() {
  const users = log.querySelectorAll('.msg.user');
  users[users.length - 1]?.remove();
}

async function copyText(text, btn) {
  try {
    // Some embedded browsers leave the permission promise pending; don't wait forever.
    await Promise.race([
      navigator.clipboard.writeText(text),
      new Promise((_, reject) => setTimeout(() => reject(new Error('clipboard timeout')), 800)),
    ]);
  } catch {
    const ta = Object.assign(document.createElement('textarea'), { value: text });
    document.body.append(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  if (btn) {
    btn.textContent = 'Copied!';
    setTimeout(() => (btn.textContent = 'Copy'), 1500);
  }
  toast('Copied to clipboard');
}

function setBusy(busy) {
  sendBtn.hidden = busy;
  stopBtn.hidden = !busy;
  log.setAttribute('aria-busy', String(busy));
  updateSend();
}

function updateSend() {
  count.textContent = input.value.length;
  sendBtn.disabled = !input.value.trim() || !!controller;
}

function autosize() {
  input.style.height = 'auto';
  input.style.height = `${input.scrollHeight}px`;
}

async function ask(question) {
  question = question.trim();
  if (!question || controller) return;
  const history = messages.filter((m) => m.role === 'user' || m.role === 'model').map(({ role, text }) => ({ role, text }));
  messages.push({ role: 'user', text: question });
  save();
  addMessage({ role: 'user', text: question });
  const pending = addPending();
  controller = new AbortController();
  setBusy(true);
  try {
    const res = await fetch('/api/ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question, history }),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    const msg = { role: 'model', text: String(data.answer || ''), sources: Array.isArray(data.sources) ? data.sources : [] };
    messages.push(msg);
    save();
    pending.remove();
    addMessage(msg);
  } catch (err) {
    pending.remove();
    if (err.name === 'AbortError') {
      messages.pop();
      save();
      removeLastUserBubble();
      if (!messages.length) empty.hidden = false;
      input.value = question;
      autosize();
      toast('Stopped');
    } else {
      addError(err instanceof TypeError ? 'Network error — is the server running?' : err.message, question);
    }
  } finally {
    controller = null;
    setBusy(false);
    scrollToEnd();
    input.focus();
  }
}

function newChat() {
  controller?.abort();
  messages = [];
  save();
  log.querySelectorAll('.msg').forEach((m) => m.remove());
  empty.hidden = false;
  input.value = '';
  autosize();
  updateSend();
  input.focus();
}

// --- events ---
form.addEventListener('submit', (e) => {
  e.preventDefault();
  const q = input.value;
  if (!q.trim()) return;
  input.value = '';
  recallIndex = -1;
  autosize();
  ask(q);
});
stopBtn.addEventListener('click', () => controller?.abort());
$('#new-chat').addEventListener('click', newChat);
$('#shortcuts-btn').addEventListener('click', () => dialog.showModal());
empty.addEventListener('click', (e) => {
  const chip = e.target.closest('.chip');
  if (chip) ask(chip.textContent);
});
log.addEventListener('click', (e) => {
  const btn = e.target.closest('.copy-btn');
  if (btn) copyText(btn.closest('.code-block').querySelector('code').textContent, btn);
});
input.addEventListener('input', () => {
  autosize();
  updateSend();
});
input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    form.requestSubmit();
    return;
  }
  const asked = messages.filter((m) => m.role === 'user').map((m) => m.text);
  if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && asked.length && (!input.value || recallIndex >= 0)) {
    if (e.key === 'ArrowUp') recallIndex = Math.min(recallIndex + 1, asked.length - 1);
    else recallIndex = Math.max(recallIndex - 1, -1);
    e.preventDefault();
    input.value = recallIndex >= 0 ? asked[asked.length - 1 - recallIndex] : '';
    autosize();
    updateSend();
  }
});
document.addEventListener('keydown', (e) => {
  const typing = e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement;
  if (e.key === 'Escape' && controller) controller.abort();
  else if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'o') {
    e.preventDefault();
    newChat();
  } else if (!typing && e.key === '/') {
    e.preventDefault();
    input.focus();
  } else if (!typing && e.key === '?') {
    dialog.showModal();
  }
});

// --- init ---
messages.forEach((m) => addMessage(m, { animate: false }));
updateSend();
scrollToEnd();
input.focus();
