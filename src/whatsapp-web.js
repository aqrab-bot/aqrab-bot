'use strict';
// Unofficial transport: links the bot to a phone as a WhatsApp "linked device".
// Auth state lives only inside the deployment (WA_AUTH_DIR) and is never exported.
const path = require('node:path');
const fs = require('node:fs');
const { chunk } = require('./whatsapp');

const AUTH_DIR = process.env.WA_AUTH_DIR || path.join(__dirname, '..', 'data', 'wa-auth');
const PHONE = (process.env.WA_PAIRING_PHONE || '').replace(/\D/g, '');

let sock = null;
let handlers = {};

function configured() { return true; }

async function start(h) {
  handlers = h || {};
  let baileys;
  try {
    baileys = require('baileys');
  } catch (e) {
    console.error('[wa-web] baileys is not installed:', e.message);
    return;
  }
  const makeWASocket = baileys.default || baileys.makeWASocket;
  const { useMultiFileAuthState, DisconnectReason, Browsers } = baileys;
  fs.mkdirSync(AUTH_DIR, { recursive: true });
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);

  const connect = async () => {
    sock = makeWASocket({
      auth: state,
      browser: (Browsers && Browsers.ubuntu) ? Browsers.ubuntu('Chrome') : ['Ubuntu', 'Chrome', '22.04'],
      markOnlineOnConnect: false,
      syncFullHistory: false,
      printQRInTerminal: false,
    });
    sock.ev.on('creds.update', saveCreds);

    if (PHONE && !sock.authState.creds.registered) {
      setTimeout(async () => {
        try {
          const code = await sock.requestPairingCode(PHONE);
          console.log('[pairing-code] ' + code + ' at ' + new Date().toISOString());
        } catch (e) {
          console.error('[pairing-code] failed: ' + e.message);
        }
      }, 4000);
    }

    sock.ev.on('connection.update', (u) => {
      const { connection, lastDisconnect, qr } = u;
      if (qr) console.log('[qr] new QR ready (scan from the dedicated phone)');
      if (connection === 'open') console.log('[wa] connected as ' + (sock.user && sock.user.id));
      if (connection === 'close') {
        const code = lastDisconnect && lastDisconnect.error && lastDisconnect.error.output
          ? lastDisconnect.error.output.statusCode : 'unknown';
        console.log('[wa] connection closed, code=' + code);
        const registered = sock.authState && sock.authState.creds && sock.authState.creds.registered;
        if ((code === DisconnectReason.loggedOut || code === 401) && registered) {
          console.error('[wa] logged out - a new pairing is needed');
          return;
        }
        console.log('[wa] retrying in 10s (registered=' + Boolean(registered) + ')');
        setTimeout(() => { connect().catch((e) => console.error('[wa] reconnect failed: ' + e.message)); }, 10000);
      }
    });

    sock.ev.on('messages.upsert', async (ev) => {
      if (ev.type !== 'notify') return;
      for (const m of ev.messages || []) {
        try {
          if (!m.message || m.key.fromMe) continue;
          const jid = m.key.remoteJid || '';
          if (!jid.endsWith('@s.whatsapp.net')) continue;
          const text = m.message.conversation
            || (m.message.extendedTextMessage && m.message.extendedTextMessage.text)
            || '';
          if (!text.trim()) continue;
          if (handlers.onMessage) await handlers.onMessage(jid.split('@')[0], text);
        } catch (e) { console.error('[wa-web] message error: ' + e.message); }
      }
    });
  };

  await connect();
}

async function sendText(to, text) {
  const jid = String(to).includes('@') ? String(to) : String(to).replace(/\D/g, '') + '@s.whatsapp.net';
  if (!sock) {
    console.log('[would-send:no-socket]', jid, '::', String(text).replace(/\n/g, ' / '));
    return { simulated: true };
  }
  for (const part of chunk(text)) {
    await sock.sendMessage(jid, { text: part });
  }
  return { simulated: false };
}

module.exports = { start, sendText, configured };
