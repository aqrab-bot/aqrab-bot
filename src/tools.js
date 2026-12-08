'use strict';
// Keyless web helpers: search (DuckDuckGo -> Mojeek -> Wikipedia) and page text fetch.
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

function decodeEntities(s) {
  return s
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)));
}
function stripTags(s) { return decodeEntities(s.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim(); }

async function getText(url, timeout = 20000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': UA, 'Accept-Language': 'ar,en;q=0.8', Accept: 'text/html,application/json;q=0.9,*/*;q=0.8' },
      redirect: 'follow', signal: ctrl.signal,
    });
    return { status: res.status, body: await res.text() };
  } finally { clearTimeout(timer); }
}

function unwrapDdg(href) {
  const m = href.match(/[?&]uddg=([^&]+)/);
  if (m) { try { return decodeURIComponent(m[1]); } catch { return href; } }
  return href.startsWith('//') ? 'https:' + href : href;
}

async function duckduckgo(q) {
  const { body } = await getText('https://html.duckduckgo.com/html/?q=' + encodeURIComponent(q));
  const out = [];
  const linkRe = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
  const snipRe = /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div)>/g;
  const snippets = [];
  let sm;
  while ((sm = snipRe.exec(body))) snippets.push(stripTags(sm[1]));
  let m, i = 0;
  while ((m = linkRe.exec(body)) && out.length < 5) {
    const url = unwrapDdg(decodeEntities(m[1]));
    const title = stripTags(m[2]);
    if (!title || !/^https?:/.test(url)) continue;
    out.push({ title, url, snippet: snippets[i] || '' });
    i++;
  }
  return out;
}

async function mojeek(q) {
  const { body } = await getText('https://www.mojeek.com/search?q=' + encodeURIComponent(q));
  const out = [];
  const re = /<a[^>]*class="ob"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
  let m;
  while ((m = re.exec(body)) && out.length < 5) {
    const url = decodeEntities(m[1]);
    const title = stripTags(m[2]);
    if (!title || !/^https?:/.test(url)) continue;
    out.push({ title, url, snippet: '' });
  }
  if (!out.length) {
    const re2 = /<h2><a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a><\/h2>/g;
    while ((m = re2.exec(body)) && out.length < 5) {
      out.push({ title: stripTags(m[2]), url: decodeEntities(m[1]), snippet: '' });
    }
  }
  return out;
}

async function wikipedia(q) {
  const lang = /[\u0600-\u06FF]/.test(q) ? 'ar' : 'en';
  const { body } = await getText(`https://${lang}.wikipedia.org/w/api.php?action=opensearch&limit=3&format=json&search=` + encodeURIComponent(q));
  const data = JSON.parse(body);
  const titles = data[1] || [], descs = data[2] || [], urls = data[3] || [];
  return titles.map((t, i) => ({ title: t, url: urls[i], snippet: descs[i] || '' }));
}

async function webSearch(query) {
  const providers = [duckduckgo, mojeek, wikipedia];
  const errors = [];
  for (const p of providers) {
    try {
      const results = await p(query);
      if (results && results.length) {
        return results.map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}${r.snippet ? '\n   ' + r.snippet.slice(0, 300) : ''}`).join('\n');
      }
    } catch (e) { errors.push(p.name + ': ' + e.message); }
  }
  return 'مفيش نتايج بحث (' + (errors.join(' | ') || 'empty') + ')';
}

async function fetchPage(url) {
  const { status, body } = await getText(url, 25000);
  const cleaned = body
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ');
  const text = stripTags(cleaned);
  return `(HTTP ${status}) ` + text.slice(0, 6000);
}

module.exports = { webSearch, fetchPage, getText, stripTags };
