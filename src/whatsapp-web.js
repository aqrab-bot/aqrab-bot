'use strict';
// Unofficial transport: links the bot to a phone as a WhatsApp "linked device".
// Auth state lives only inside the deployment (WA_AUTH_DIR) and is never exported.
const path = require('node:path');
const fs = require('node:fs');
const { chunk } = require('./whatsapp');
const authStore = require('./wa-auth-store');

const AUTH_DIR = process.env.WA_AUTH_DIR || path.join(__dirname, '..', 'data', 'wa-auth');
const PHONE = (process.env.WA_PAIRING_PHONE || '').replace(/\D/g, '');

const PAIR_MAX = Number(process.env.PAIR_MAX_ATTEMPTS || 1);
// Pairing is off on boot by default: a deploy must never spend a link attempt.
// POST /api/re-pair turns it on for exactly one attempt.
const PAIR_ON_BOOT = String(process.env.PAIR_ON_BOOT || 'false').toLowerCase() === 'true';
let forcePair = false;
let pairAttempts = 0;
const INSTANCE_ID = process.env.INSTANCE_ID || ('i-' + Math.random().toString(36).slice(2, 10));
let lockTimer = null;
let connectFn = null;
let sock = null;
let handlers = {};
let connecting = false;
let retryTimer = null;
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
  let authState;
  let saveCreds;
  if (authStore.enabled()) {
    const remote = await authStore.useRemoteAuthState();
    authState = remote.state;
    saveCreds = remote.saveCreds;
  } else {
    fs.mkdirSync(AUTH_DIR, { recursive: true });
    const local = await useMultiFileAuthState(AUTH_DIR);
    authState = local.state;
    saveCreds = local.saveCreds;
    console.log('[wa-web] no remote auth store configured, using local files');
  }

  const connect = async () => {
    if (connecting) return;
    connecting = true;
    if (authStore.enabled()) {
      const got = await authStore.acquireLock(INSTANCE_ID, 90);
      if (!got) {
        connecting = false;
        console.log('[wa-lock] another instance holds the socket; retrying in 20s');
        setTimeout(() => { connect().catch((e) => console.error('[wa-lock] retry failed: ' + e.message)); }, 20000);
        return;
      }
      // The lock belongs to the process, not the socket: whoever holds it is the
      // only instance allowed to open a socket. SIGTERM releases it; the 90 s TTL
      // frees it if the process dies without cleaning up.
      if (lockTimer) clearInterval(lockTimer);
      lockTimer = setInterval(() => { authStore.refreshLock(INSTANCE_ID, 90).catch(() => {}); }, 30000);
    }
    if (sock) {
      try { sock.ev.removeAllListeners(); } catch {}
      try { sock.end(undefined); } catch {}
      sock = null;
    }
    sock = makeWASocket({
      auth: authState,
      browser: (Browsers && Browsers.ubuntu) ? Browsers.ubuntu('Chrome') : ['Ubuntu', 'Chrome', '22.04'],
      markOnlineOnConnect: false,
      syncFullHistory: false,
      printQRInTerminal: false,
      keepAliveIntervalMs: 15000,
      connectTimeoutMs: 60000,
      defaultQueryTimeoutMs: 60000,
      retryRequestDelayMs: 2000,
      emitOwnEvents: false,
    });
    sock.ev.on('creds.update', saveCreds);

    if (PHONE && !sock.authState.creds.registered) {
      setTimeout(async () => {
        // One code per process, by design. Asking again on every reconnect is what
        // gets a number rate-limited while pairing is already failing. A new
        // attempt needs POST /api/re-pair (which restarts the transport).
        if (!PAIR_ON_BOOT && !forcePair) {
          console.log('[pairing-code] pairing off on boot; waiting for /api/re-pair');
          return;
        }
        if (pairAttempts >= PAIR_MAX) {
          console.log('[pairing-code] attempts exhausted (' + pairAttempts + '), waiting for /api/re-pair');
          return;
        }
        pairAttempts++;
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
        connecting = false;
        state.connected = true;
        state.user = (sock.user && sock.user.id) || null;
        console.log('[wa] connected as ' + state.user);
      }
      if (connection === 'close') {
        const code = lastDisconnect && lastDisconnect.error && lastDisconnect.error.output
          ? lastDisconnect.error.output.statusCode : 'unknown';
        state.connected = false;
        connecting = false;
        state.lastError = 'closed code=' + code;
        // Keep the lock across reconnects: only SIGTERM or the TTL releases it.
        // Releasing here let two instances take turns knocking each other off.
        console.log('[wa] connection closed, code=' + code);
        const registered = sock.authState && sock.authState.creds && sock.authState.creds.registered;
        if ((code === DisconnectReason.loggedOut || code === 401) && registered) {
          console.error('[wa] logged out - a new pairing is needed');
          return;
        }
        const wait = registered ? 10000 : 60000;
        console.log('[wa] retrying in ' + (wait / 1000) + 's (registered=' + Boolean(registered) + ')');
        if (!retryTimer) {
          retryTimer = setTimeout(() => {
            retryTimer = null;
            connect().catch((e) => console.error('[wa] reconnect failed: ' + e.message));
          }, wait);
        }
      }
    });

    sock.ev.on('messages.upsert', async (ev) => {
      for (const m of ev.messages || []) {
        const k = m.key || {};
        if (k.fromMe) continue;
        const jid = k.remoteJid || '';
        if (jid.endsWith('@g.us') || jid.endsWith('@broadcast') || jid.endsWith('@newsletter') || jid === 'status@broadcast') continue;
        console.log('[upsert] type=' + ev.type + ' jid=' + jid + ' alt=' + (k.remoteJidAlt || '') + ' pn=' + (k.senderPn || ''));
        if (ev.type !== 'notify') continue;
        try {
          if (!m.message) continue;
          const body = m.message;
          const text = body.conversation
            || (body.extendedTextMessage && body.extendedTextMessage.text)
            || (body.imageMessage && body.imageMessage.caption)
            || (body.videoMessage && body.videoMessage.caption)
            || '';
          if (!text.trim()) continue;
          // WhatsApp may address a DM by linked-ID (@lid); the phone-number JID rides along.
          const pnJid = k.remoteJidAlt || k.senderPn || '';
          const replyJid = pnJid || jid;
          const from = String(replyJid).split('@')[0].split(':')[0];
          state.lastIn = { at: new Date().toISOString(), from: from, via: jid.endsWith('@lid') ? 'lid' : 'pn', text: text.slice(0, 120) };
          if (handlers.onMessage) await handlers.onMessage(from, text, replyJid);
        } catch (e) { console.error('[wa-web] message error: ' + e.message); }
      }
    });
  };

  connectFn = connect;
  try { await connect(); } finally { connecting = false; }

  // Watchdog: a free instance can be throttled long enough for the socket to die
  // without the close handler firing. Reconnect from the stored creds.
  setInterval(() => {
    if (state.connected || connecting || retryTimer) return;
    console.log('[wa] watchdog: socket down, reconnecting');
    connect().catch((e) => console.error('[wa] watchdog reconnect failed: ' + e.message));
  }, 60000);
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
  state.lastOut = { at: new Date().toISOString(), to: jid, chars: String(text).length };
  return { simulated: false };
}

async function restart() {
  // Used after a device removal: clear the dead creds so a pairing code is requested.
  if (authStore.enabled()) await authStore.reset();
  if (sock) { try { sock.ev.removeAllListeners(); } catch {} try { sock.end(undefined); } catch {} sock = null; }
  state.connected = false;
  state.lastError = null;
  state.pairingCode = null;
  pairAttempts = 0;
  forcePair = true;
  connecting = false;
  if (connectFn) await connectFn();
  return status();
}

process.on('SIGTERM', async () => {
  if (authStore.enabled()) { try { await authStore.releaseLock(INSTANCE_ID); } catch {} }
  process.exit(0);
});

module.exports = { start, sendText, configured, status, restart };
