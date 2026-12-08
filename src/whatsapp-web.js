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
const state = { connected: false, user: null, lastIn: null, lastOut: null, lastError: null, pairingCode: null, pairingCodeAt: null };

function configured() { return true; }
function status() { return Object.assign({}, state); }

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
  const { state: authState, saveCreds } = await useMultiFileAuthState(AUTH_DIR);

  const connect = async () => {
    sock = makeWASocket({
      auth: authState,
      browser: (Browsers && Browsers.ubuntu) ? Browsers.ubuntu('Chrome') : ['Ubuntu', 'Chrome', '22.04'],
      markOnlineOnConnect: false,
      syncFullHistory: false,
      printQRInTerminal: false,
    });
    sock.ev.on('creds.update', saveCreds);

    if (PHONE && !sock.authState.creds.registered) {
      setTimeout(async () => {
        for (let attempt = 1; attempt <= 3; attempt++) {
          try {
            const code = await sock.requestPairingCode(PHONE);
            state.pairingCode = code;
            state.pairingCodeAt = new Date().toISOString();
            console.log('[pairing-code] ' + code + ' at ' + state.pairingCodeAt);
            return;
          } catch (e) {
            state.lastError = 'pairing failed: ' + e.message;
            console.error('[pairing-code] attempt ' + attempt + ' failed: ' + e.message);
            await new Promise((r) => setTimeout(r, 5000));
          }
        }
      }, 4000);
    }

    sock.ev.on('connection.update', (u) => {
      const { connection, lastDisconnect, qr } = u;
      if (qr) console.log('[qr] new QR ready (scan from the dedicated phone)');
      if (connection === 'open') {
        state.connected = true;
        state.user = (sock.user && sock.user.id) || null;
        console.log('[wa] connected as ' + state.user);
      }
      if (connection === 'close') {
        const code = lastDisconnect && lastDisconnect.error && lastDisconnect.error.output
          ? lastDisconnect.error.output.statusCode : 'unknown';
        state.connected = false;
        state.lastError = 'closed code=' + code;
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
          state.lastIn = { at: new Date().toISOString(), from: jid.split('@')[0], text: text.slice(0, 120) };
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

module.exports = { start, sendText, configured, status };
