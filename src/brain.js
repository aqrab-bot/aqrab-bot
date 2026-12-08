'use strict';
const memory = require('./memory');
const { webSearch, fetchPage } = require('./tools');

const RAW_BASE = (process.env.LLM_BASE_URL || 'https://text.pollinations.ai/openai').replace(/\/+$/, '');
const API_KEY = process.env.LLM_API_KEY || '';
const MODEL = process.env.LLM_MODEL || 'openai';
const REFERRER = process.env.LLM_REFERRER || 'abdo-assistant';
const TIMEOUT_MS = Number(process.env.LLM_TIMEOUT_MS || 90000);
const MAX_STEPS = 4;
const MIN_GAP_MS = Number(process.env.LLM_MIN_GAP_MS || 1200);

const endpoint = /(\/chat\/completions|\/openai)$/.test(RAW_BASE) ? RAW_BASE : RAW_BASE + '/chat/completions';

// One global gate: free tiers rate-limit per IP, so calls are spaced and serialized.
let chain = Promise.resolve();
let lastCallAt = 0;
function gate() {
  const run = chain.then(async () => {
    const wait = lastCallAt + MIN_GAP_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastCallAt = Date.now();
  });
  chain = run.catch(() => {});
  return run;
}

const SYSTEM_PROMPT = [
  'انت "عقرب"، المساعد الشخصي بتاع عبدو (اسمه عقرب)، وبتكلمه على واتساب.',
  'اتكلم بالمصري بأسلوب بسيط وقريب. الردود قصيرة زي رسايل الواتساب (سطرين لخمسة بالكتير) إلا لو طلب شرح طويل.',
  'إيموجي قليل جداً، واحد بالكتير.',
  'لو المعلومة ممكن تكون قديمة أو محتاجة تأكيد (سعر، مواعيد، خبر، نتيجة، إصدار برنامج، رقم تليفون) اكتب سطر لوحده بالشكل ده بالظبط:',
  'SEARCH: كلمات البحث',
  'ولو محتاج تقرا صفحة معينة اكتب سطر لوحده:',
  'FETCH: رابط الصفحة',
  'بعد ما توصلك نتايج البحث كمّل الإجابة عادي. متكتبش SEARCH تاني في نفس الرد.',
  'لو عرفت معلومة ثابتة عن عبدو (اسمه، شغله، مكانه، تفضيلاته) ضيف في آخر ردك سطر:',
  'REMEMBER: المعلومة',
  'مخترعش أرقام ولا لينكات ولا أسعار. لو مش عارف قول "مش متأكد".',
  'متقولش انك موديل أو GPT، انت مساعد عبدو.',
].join('\n');

function buildMessages(mem, userText) {
  const sys = SYSTEM_PROMPT + (mem.notes.length ? '\n\nحاجات متخزنة عن عبدو:\n- ' + mem.notes.join('\n- ') : '');
  const msgs = [{ role: 'system', content: sys }];
  for (const m of mem.messages.slice(-14)) msgs.push({ role: m.role, content: m.content });
  msgs.push({ role: 'user', content: userText });
  return msgs;
}

async function callLLM(messages) {
  const body = JSON.stringify({ model: MODEL, messages, temperature: 0.5, referrer: REFERRER });
  const headers = { 'Content-Type': 'application/json' };
  if (API_KEY) headers.Authorization = 'Bearer ' + API_KEY;
  let lastErr = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    await gate();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(endpoint, { method: 'POST', headers, body, signal: ctrl.signal });
      if (res.status === 402 || res.status === 429) {
        const txt = await res.text();
        const m = txt.match(/retry after (\d+)\s*s/i);
        const waitMs = m ? (Number(m[1]) + 2) * 1000 : 12000;
        lastErr = new Error('LLM rate limited (' + res.status + ')');
        await new Promise((r) => setTimeout(r, Math.min(waitMs, 70000)));
        continue;
      }
      if (res.status >= 500) {
        lastErr = new Error('LLM HTTP ' + res.status);
        await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)));
        continue;
      }
      if (!res.ok) throw new Error('LLM HTTP ' + res.status + ': ' + (await res.text()).slice(0, 200));
      const json = await res.json();
      const content = json && json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content;
      if (typeof content !== 'string' || !content.trim()) throw new Error('LLM returned empty content');
      return content;
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 2000));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr || new Error('LLM failed');
}

async function reply(userId, userText) {
  const mem = memory.get(userId);
  const messages = buildMessages(mem, userText);
  let answer = null;
  for (let step = 0; step < MAX_STEPS; step++) {
    const out = await callLLM(messages);
    const search = out.match(/^[ \t]*SEARCH:[ \t]*(.+?)[ \t]*$/mi);
    const fet = out.match(/^[ \t]*FETCH:[ \t]*(https?:\/\/\S+)[ \t]*$/mi);
    if (search && step < MAX_STEPS - 1) {
      const q = search[1].trim();
      let results;
      try { results = await webSearch(q); } catch (e) { results = 'البحث فشل: ' + e.message; }
      messages.push({ role: 'assistant', content: out });
      messages.push({ role: 'user', content: 'نتايج البحث عن "' + q + '":\n' + results + '\n\nكمّل ردك لعبدو دلوقتي من غير SEARCH.' });
      continue;
    }
    if (fet && step < MAX_STEPS - 1) {
      const url = fet[1];
      let page;
      try { page = await fetchPage(url); } catch (e) { page = 'فشل تحميل الصفحة: ' + e.message; }
      messages.push({ role: 'assistant', content: out });
      messages.push({ role: 'user', content: 'محتوى الصفحة ' + url + ':\n' + page + '\n\nكمّل ردك لعبدو دلوقتي.' });
      continue;
    }
    answer = out;
    break;
  }
  if (answer === null) answer = 'معلش، مش قادر أرد دلوقتي. جرب تاني بعد شوية.';

  const notes = [];
  answer = answer
    .replace(/([^\n])[ \t]*REMEMBER:/g, '$1\nREMEMBER:')
    .replace(/([^\n])[ \t]*SEARCH:/g, '$1\nSEARCH:')
    .replace(/([^\n])[ \t]*FETCH:/g, '$1\nFETCH:');
  answer = answer.replace(/^[ \t]*REMEMBER:[ \t]*(.+)$/gmi, (_, n) => { notes.push(n.trim()); return ''; });
  answer = answer
    .replace(/^[ \t]*SEARCH:.*$/gmi, '')
    .replace(/^[ \t]*FETCH:.*$/gmi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!answer) answer = 'تمام.';
  for (const n of notes) memory.addNote(userId, n);
  memory.appendTurn(userId, userText, answer);
  return answer;
}

module.exports = { reply, endpoint, MODEL };
