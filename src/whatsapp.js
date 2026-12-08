'use strict';
const GRAPH = process.env.WA_GRAPH_VERSION || 'v21.0';
const PHONE_ID = process.env.WA_PHONE_NUMBER_ID || '';
const TOKEN = process.env.WA_TOKEN || '';

function configured() { return Boolean(PHONE_ID && TOKEN); }

function chunk(text, size = 3500) {
  const out = [];
  let s = String(text);
  while (s.length > size) {
    let cut = s.lastIndexOf('\n', size);
    if (cut < size * 0.5) cut = s.lastIndexOf(' ', size);
    if (cut < size * 0.5) cut = size;
    out.push(s.slice(0, cut));
    s = s.slice(cut);
  }
  if (s.trim()) out.push(s);
  return out;
}

async function sendText(to, text) {
  const parts = chunk(text);
  if (!configured()) {
    for (const p of parts) console.log('[would-send]', to, '::', p.replace(/\n/g, ' / '));
    return { simulated: true, parts: parts.length };
  }
  for (const p of parts) {
    const res = await fetch(`https://graph.facebook.com/${GRAPH}/${PHONE_ID}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + TOKEN },
      body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'text', text: { preview_url: false, body: p } }),
    });
    if (!res.ok) console.error('[wa-error]', res.status, (await res.text()).slice(0, 300));
    await new Promise(r => setTimeout(r, 300));
  }
  return { simulated: false, parts: parts.length };
}

module.exports = { sendText, configured, chunk };
