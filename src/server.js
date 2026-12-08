'use strict';
const http = require('node:http');
const { reply, endpoint, MODEL } = require('./brain');
const transport = require('./transport');

const PORT = Number(process.env.PORT || 8787);
const VERIFY_TOKEN = process.env.WA_VERIFY_TOKEN || 'change-me';
const ALLOWED = (process.env.ALLOWED_NUMBERS || '').split(',').map((s) => s.replace(/\D/g, '')).filter(Boolean);

function isAllowed(id, replyTo) {
  // WhatsApp may address a DM by linked ID (@lid) with no phone JID in the event,
  // so the allowlist cannot match it. The bot number is private to one person.
  if (String(replyTo || '').endsWith('@lid')) {
    console.log('[allow:lid] no phone JID in event, accepting linked-ID sender', id);
    return true;
  }
  if (!ALLOWED.length) return true;
  const digits = String(id).replace(/\D/g, '');
  return ALLOWED.some((a) => digits.endsWith(a) || a.endsWith(digits));
}

async function onIncoming(from, text, replyTo) {
  if (!text || !text.trim()) return;
  if (!isAllowed(from, replyTo)) {
    console.log('[skip] sender not allowed:', from);
    return;
  }
  console.log('[in]', from, '::', text.replace(/\n/g, ' / ').slice(0, 200));
  const t0 = Date.now();
  try {
    const answer = await reply(from, text);
    console.log('[out]', from, '(' + (Date.now() - t0) + 'ms)', '::', answer.replace(/\n/g, ' / ').slice(0, 300));
    await transport.send(replyTo || from, answer);
  } catch (e) {
    console.error('[error]', e && e.message);
    try { await transport.send(from, 'حصلت مشكلة عندي، جرب تاني بعد شوية.'); } catch {}
  }
}

function readBody(req, limit = 2e6) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
function sendJson(res, code, obj) {
  const b = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(b) });
  res.end(b);
}
function sendHtml(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

const CHAT_HTML = require('./chat-page');

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (req.method === 'GET' && url.pathname === '/status') {
      return sendJson(res, 200, { transport: transport.mode, wa: transport.status() });
    }

    if (req.method === 'GET' && (url.pathname === '/health' || url.pathname === '/')) {
      if (url.pathname === '/') return sendHtml(res, 200, CHAT_HTML);
      return sendJson(res, 200, { ok: true, transport: transport.mode, llm: endpoint, model: MODEL });
    }

    if (req.method === 'GET' && url.pathname === '/webhook') {
      const mode = url.searchParams.get('hub.mode');
      const token = url.searchParams.get('hub.verify_token');
      const challenge = url.searchParams.get('hub.challenge') || '';
      if (mode === 'subscribe' && token === VERIFY_TOKEN) {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        return res.end(challenge);
      }
      return sendJson(res, 403, { error: 'verify token mismatch' });
    }

    if (req.method === 'POST' && url.pathname === '/webhook') {
      const raw = await readBody(req);
      let payload = {};
      try { payload = JSON.parse(raw || '{}'); } catch { return sendJson(res, 400, { error: 'bad json' }); }
      sendJson(res, 200, { received: true });
      for (const entry of payload.entry || []) {
        for (const change of entry.changes || []) {
          const value = (change && change.value) || {};
          for (const msg of value.messages || []) {
            let text = '';
            if (msg.type === 'text' && msg.text) text = msg.text.body || '';
            else if (msg.type === 'button' && msg.button) text = msg.button.text || '';
            else if (msg.type === 'interactive' && msg.interactive) {
              const i = msg.interactive;
              text = (i.button_reply && i.button_reply.title) || (i.list_reply && i.list_reply.title) || '';
            }
            onIncoming(msg.from, text).catch((e) => console.error('[handler]', e.message));
          }
        }
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/chat') {
      const raw = await readBody(req);
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { return sendJson(res, 400, { error: 'bad json' }); }
      const userId = String(body.userId || 'anon');
      const text = String(body.text || '').trim();
      if (!text) return sendJson(res, 400, { error: 'empty text' });
      try {
        const answer = await reply(userId, text);
        return sendJson(res, 200, { reply: answer });
      } catch (e) {
        return sendJson(res, 502, { error: e.message });
      }
    }

    return sendJson(res, 404, { error: 'not found' });
  } catch (e) {
    console.error('[server]', e && e.message);
    try { sendJson(res, 500, { error: 'internal' }); } catch {}
  }
});

server.listen(PORT, () => {
  console.log('[assistant] listening on :' + PORT + ' | transport=' + transport.mode + ' | llm=' + endpoint + ' model=' + MODEL);
  transport.start({ onMessage: onIncoming }).catch((e) => console.error('[transport] start failed: ' + e.message));
});
