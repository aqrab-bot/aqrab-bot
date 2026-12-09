'use strict';
const http = require('node:http');
const { reply, endpoint, MODEL } = require('./brain');
const transport = require('./transport');

const PORT = Number(process.env.PORT || 8787);
const VERIFY_TOKEN = process.env.WA_VERIFY_TOKEN || 'change-me';
// The line answers anyone who messages it. Owner IDs are only used to decide how
// much personal context the bot may use - not to gate replies.
const OWNER_IDS = (process.env.OWNER_IDS || '254360932110591,201025652373').split(',').map((s) => s.replace(/\D/g, '')).filter(Boolean);

function isOwner(id, replyTo) {
  const digits = String(id || '').replace(/\D/g, '');
  const alt = String(replyTo || '').replace(/\D/g, '');
  return OWNER_IDS.some((a) => (digits && (digits.endsWith(a) || a.endsWith(digits))) || (alt && (alt.endsWith(a) || a.endsWith(alt))));
}

// Keep it sane with strangers: cap replies per sender and drop repeated text
// (WhatsApp retries the same event after a slow ack).
// The public path stays closed until guest isolation is proven: with PUBLIC_OPEN
// unset only the owner gets a reply. Nothing about Abdo is shared with guests
// either way - this is the gate, not the isolation.
const PUBLIC_OPEN = String(process.env.PUBLIC_OPEN || 'false').toLowerCase() === 'true';
const RATE_MAX = Number(process.env.RATE_MAX || 8);
const RATE_WINDOW_MS = 60 * 1000;
const seen = new Map(); // sender -> { times: number[], lastText: string, lastAt: number }

function throttled(id, text) {
  const now = Date.now();
  const rec = seen.get(id) || { times: [], lastText: '', lastAt: 0 };
  if (rec.lastText === text && now - rec.lastAt < 15000) {
    console.log('[skip] duplicate within 15s:', id);
    return true;
  }
  rec.times = rec.times.filter((t) => now - t < RATE_WINDOW_MS);
  if (rec.times.length >= RATE_MAX) {
    console.log('[skip] rate limit:', id, rec.times.length + ' in last minute');
    rec.lastText = text; rec.lastAt = now;
    seen.set(id, rec);
    return true;
  }
  rec.times.push(now); rec.lastText = text; rec.lastAt = now;
  if (seen.size > 5000) seen.clear();
  seen.set(id, rec);
  return false;
}

async function onIncoming(from, text, replyTo, opts) {
  if (!text || !text.trim()) return { skipped: 'empty' };
  const guest = !isOwner(from, replyTo);
  if (guest && !PUBLIC_OPEN) {
    console.log('[gate] public path closed, ignoring', from);
    return { skipped: 'gate' };
  }
  if (throttled(from, text)) return { skipped: 'throttled' };
  console.log('[in]', from, guest ? '(guest)' : '(owner)', '::', text.replace(/\n/g, ' / ').slice(0, 200));
  const t0 = Date.now();
  try {
    const answer = await reply(from, text, { guest });
    const ms = Date.now() - t0;
    console.log('[out]', from, guest ? '(guest)' : '(owner)', '(' + ms + 'ms)', '::', answer.replace(/\n/g, ' / ').slice(0, 300));
    if (!(opts && opts.dry)) await transport.send(replyTo || from, answer);
    return { answer, ms, guest };
  } catch (e) {
    console.error('[error]', e && e.message);
    if (!(opts && opts.dry)) { try { await transport.send(from, 'حصلت مشكلة عندي، جرب تاني بعد شوية.'); } catch {} }
    return { error: e && e.message };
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
        const answer = await reply(userId, text, { guest: body.guest === true });
        return sendJson(res, 200, { reply: answer });
      } catch (e) {
        return sendJson(res, 502, { error: e.message });
      }
    }

    if (req.method === 'POST' && url.pathname === '/api/re-pair') {
      const simToken = process.env.SIM_TOKEN || '';
      const raw = await readBody(req);
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { return sendJson(res, 400, { error: 'bad json' }); }
      if (!simToken || body.token !== simToken) return sendJson(res, 404, { error: 'not found' });
      if (typeof transport.restart !== 'function') return sendJson(res, 400, { error: 'transport cannot restart' });
      const st = await transport.restart();
      return sendJson(res, 200, { restarted: true, wa: st });
    }

    // Test-only: run the real inbound path with a sender id that cannot receive
    // anything (the reply target is a dead JID), so the guest path can be proven
    // without messaging a real person. Disabled unless SIM_TOKEN is set.
    if (req.method === 'POST' && url.pathname === '/api/simulate-inbound') {
      const simToken = process.env.SIM_TOKEN || '';
      const raw = await readBody(req);
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { return sendJson(res, 400, { error: 'bad json' }); }
      if (!simToken || body.token !== simToken) return sendJson(res, 404, { error: 'not found' });
      const from = String(body.from || '999999999999');
      const deadJid = from.replace(/\D/g, '') + '@s.whatsapp.net';
      // dry by default: nothing is ever sent to a real number from here.
      const out = await onIncoming(from, String(body.text || ''), deadJid, { dry: body.dry !== false });
      return sendJson(res, 200, { simulated: true, from: from, publicOpen: PUBLIC_OPEN, owner: isOwner(from, deadJid), out: out || null });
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
