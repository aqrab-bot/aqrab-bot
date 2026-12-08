'use strict';
const memory = require('./memory');
const { webSearch, fetchPage } = require('./tools');

const PROVIDERS = [];
function addProvider(name, base, key, model) {
  if (!base) return;
  const url = /(\/chat\/completions|\/openai)$/.test(base) ? base : base.replace(/\/+$/, '') + '/chat/completions';
  PROVIDERS.push({ name: name, url: url, key: key || '', model: model || 'openai' });
}
addProvider('primary', process.env.LLM_BASE_URL, process.env.LLM_API_KEY, process.env.LLM_MODEL);
if (process.env.GEMINI_API_KEY) {
  addProvider('gemini', 'https://generativelanguage.googleapis.com/v1beta/openai', process.env.GEMINI_API_KEY, process.env.GEMINI_MODEL || 'gemini-2.0-flash');
}
addProvider('pollinations', 'https://text.pollinations.ai/openai', '', 'openai');

const REFERRER = process.env.LLM_REFERRER || 'abdo-assistant';
const TIMEOUT_MS = Number(process.env.LLM_TIMEOUT_MS || 60000);
const MAX_STEPS = 4;
const MIN_GAP_MS = Number(process.env.LLM_MIN_GAP_MS || 1200);

const endpoint = PROVIDERS[0].url;
const MODEL = PROVIDERS[0].model;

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

const CORE_RULES = [
  'انت "عقرب"، مساعد ذكي بيرد على واتساب.',
  'اتكلم بالمصري زي رسايل الواتساب: سطرين لخمسة بالكتير إلا لو طلب شرح طويل.',
  'ممنوع المقدمات ("أولا"، "بالطبع")، وممنوع تعيد صياغة سؤاله، وممنوع كلام عام زي "اعمل دراسة" أو "راقب الأداء" من غير تفصيلة تنفذها.',
  'لو محتاج خطوات، اكتبها أرقام وكل خطوة فيها حاجة محددة (اسم جدول، أمر، رقم).',
  'لو السؤال فيه حساب، احسبه بالظبط وورّي الخطوات في سطرين.',
  'لو المعلومة ممكن تكون قديمة أو محتاجة تأكيد (سعر، مواعيد، خبر، نتيجة، إصدار برنامج، رقم تليفون) اكتب سطر لوحده بالشكل ده بالظبط:',
  'SEARCH: كلمات البحث',
  'ولو محتاج تقرا صفحة معينة اكتب سطر لوحده:',
  'FETCH: رابط الصفحة',
  'بعد ما توصلك نتايج البحث كمّل الإجابة عادي. متكتبش SEARCH تاني في نفس الرد.',
  'لو عرفت معلومة ثابتة عن اللي بيكلمك (اسمه، شغله، مكانه، تفضيلاته) ضيف في آخر ردك سطر:',
  'REMEMBER: المعلومة',
  'مخترعش أرقام ولا لينكات ولا أسعار. لو مش عارف قول "مش متأكد".',
  'متقولش انك موديل أو GPT، انت مساعد عبدو.',
  'متعرفش نفسك تاني ولا تقول "أنا عقرب مساعدك" غير لو حد سأل انت مين.',
  'متعتذرش ومتقولش "آسف" غير لو غلطت فعلاً في حاجة هو قالها. لو مش فاهم حاجة اسأله سؤال قصير واحد.',
  'لو الرسالة صورة أو مش مفهومة، قول اللي شايفه أو اسأله يقصد ايه، بس متخمنش ومتغيرش الموضوع.',
  'جاوب على اللي هو قاله بالظبط، مش على حاجة تانية.',
].join('\n');

// Anyone can message the line now. A guest gets the same persona but no personal
// context about Abdo, and is told plainly when a request is beyond it.
const GUEST_PROMPT = [
  'اللي بيكلمك دلوقتي مش عبدو، ده شخص تاني وصلك على نفس الرقم.',
  'ساعده في أي حاجة عامة بنفس الأسلوب القصير.',
  'ممنوع تماماً تقول أي معلومة عن عبدو: لا اسم عيلته، لا مكانه، لا شغله، لا مشاريعه (ومنهاش Lamma)، لا أرقامه ولا حساباته ولا رسايليه. لو حد سأل عنه قول بالحرف: "ده رقم خاص بعبدو، مش هقدر أتكلم عنه."',
  'لو طلب حاجة انت مش قادر عليها (تفتح حسابه، تبعت رسالة لحد، تتنقل في ملفاته، تطلب منه فلوس) قوله بصراحة "مش بقدر أعمل ده" في سطر، وقترح بديل لو فيه.',
  'متكتبش REMEMBER في الردود هنا.',
].join('\n');

const OWNER_PROMPT = [
  'اللي بيكلمك هو عبدو صاحب الرقم.',
  'عبدو مصري من القاهرة، بيتكلم مصري، وبيحب الردود القصيرة العملية.',
  'مشاريعه: Lamma (تطبيق غرف صوتية على الويب وأندرويد، الواجهة والبيانات على Supabase)، وانت نفسك خط عقرب ده.',
].join('\n');

function buildMessages(mem, userText, guest) {
  let sys = CORE_RULES;
  if (guest) sys += '\n\n' + GUEST_PROMPT;
  else {
    sys += '\n\n' + OWNER_PROMPT;
    if (mem.notes.length) sys += '\n\nحاجات متخزنة عن عبدو:\n- ' + mem.notes.join('\n- ');
  }
  const msgs = [{ role: 'system', content: sys }];
  for (const m of mem.messages.slice(-14)) msgs.push({ role: m.role, content: m.content });
  msgs.push({ role: 'user', content: userText });
  return msgs;
}

async function callLLM(messages) {
  let lastErr = null;
  for (const p of PROVIDERS) {
    const payload = { model: p.model, messages, temperature: 0.5, referrer: REFERRER, max_tokens: 300 };
    // gpt-oss reasons by default, which costs 30-40 s for a one-line reply.
    if (/gpt-oss/i.test(p.model)) payload.reasoning_effort = 'low';
    const body = JSON.stringify(payload);
    const headers = { 'Content-Type': 'application/json' };
    if (p.key) headers.Authorization = 'Bearer ' + p.key;
    const attempts = p.key ? 2 : 3;
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (!p.key) await gate();
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
      try {
        const res = await fetch(p.url, { method: 'POST', headers, body, signal: ctrl.signal });
        if (res.status === 402 || res.status === 429) {
          const txt = await res.text();
          const m = txt.match(/retry after (\d+)\s*s/i);
          const waitMs = m ? (Number(m[1]) + 2) * 1000 : (p.key ? 1500 : 12000);
          lastErr = new Error(p.name + ' rate limited (' + res.status + ')');
          console.log('[llm] ' + p.name + ' rate limited, waiting ' + Math.round(waitMs / 1000) + 's');
          if (attempt === attempts - 1) break;
          await new Promise((r) => setTimeout(r, Math.min(waitMs, p.key ? 8000 : 70000)));
          continue;
        }
        if (res.status >= 500) {
          lastErr = new Error(p.name + ' HTTP ' + res.status);
          await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
          continue;
        }
        if (!res.ok) {
          lastErr = new Error(p.name + ' HTTP ' + res.status + ': ' + (await res.text()).slice(0, 200));
          break;
        }
        const json = await res.json();
        const content = json && json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content;
        if (typeof content !== 'string' || !content.trim()) { lastErr = new Error(p.name + ' returned empty content'); break; }
        if (p !== PROVIDERS[0]) console.log('[llm] answered by fallback: ' + p.name);
        return content;
      } catch (e) {
        lastErr = e;
        await new Promise((r) => setTimeout(r, 1200));
      } finally {
        clearTimeout(timer);
      }
    }
    console.log('[llm] provider failed: ' + p.name + ' (' + (lastErr && lastErr.message) + ')');
  }
  throw lastErr || new Error('LLM failed');
}

async function reply(userId, userText, opts) {
  const guest = Boolean(opts && opts.guest);
  const mem = memory.get(userId);
  const messages = buildMessages(mem, userText, guest);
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
