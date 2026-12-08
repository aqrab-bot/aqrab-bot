'use strict';
// Durable auth state for the WhatsApp linked device.
// When WA_STORE_URL / WA_STORE_TOKEN are set (Upstash Redis REST), the session
// survives container restarts; otherwise the caller falls back to local files.
const B = require('baileys');
const { initAuthCreds, BufferJSON } = B;
const proto = B.proto || (B.default && B.default.proto);

const URL = (process.env.WA_STORE_URL || '').replace(/\/+$/, '');
const TOKEN = process.env.WA_STORE_TOKEN || '';
const PREFIX = process.env.WA_STORE_PREFIX || 'aqrab:wa';

function enabled() { return Boolean(URL && TOKEN); }

async function cmd(parts, body) {
  const res = await fetch(URL + '/' + parts.map(encodeURIComponent).join('/'), {
    method: body === undefined ? 'GET' : 'POST',
    headers: Object.assign({ Authorization: 'Bearer ' + TOKEN },
      body === undefined ? {} : { 'Content-Type': 'application/json' }),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error('auth-store ' + res.status + ' ' + (await res.text()).slice(0, 120));
  return res.json();
}

async function getJSON(key) {
  const r = await cmd(['get', key]);
  let raw = r && r.result;
  // Upstash returns the stored value; older writes wrapped it in a one-item array.
  if (Array.isArray(raw)) raw = raw[0];
  if (raw == null) return null;
  if (typeof raw !== 'string') return raw;
  try {
    let v = JSON.parse(raw, BufferJSON.reviver);
    // Older writes stored a one-item array of the JSON string; unwrap it.
    if (Array.isArray(v)) {
      const inner = v[0];
      v = typeof inner === 'string' ? JSON.parse(inner, BufferJSON.reviver) : inner;
    }
    return v;
  } catch (e) { return null; }
}

async function setJSON(key, value) {
  const res = await fetch(URL + '/set/' + encodeURIComponent(key), {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'text/plain' },
    body: JSON.stringify(value, BufferJSON.replacer),
  });
  if (!res.ok) throw new Error('auth-store set ' + res.status + ' ' + (await res.text()).slice(0, 120));
}

async function useRemoteAuthState() {
  const k = (type, id) => PREFIX + ':' + type + '-' + id;
  const creds = (await getJSON(PREFIX + ':creds')) || initAuthCreds();
  const restored = Boolean(creds.me);
  console.log('[wa-store] loaded creds from store (registered=' + restored + ')');
  return {
    restored,
    state: {
      creds,
      keys: {
        get: async (type, ids) => {
          const out = {};
          await Promise.all(ids.map(async (id) => {
            let v = await getJSON(k(type, id));
            if (type === 'app-state-sync-key' && v && proto) v = proto.Message.AppStateSyncKeyData.fromObject(v);
            out[id] = v;
          }));
          return out;
        },
        set: async (data) => {
          const jobs = [];
          for (const type of Object.keys(data)) {
            for (const id of Object.keys(data[type])) {
              const v = data[type][id];
              jobs.push(v ? setJSON(k(type, id), v) : cmd(['del', k(type, id)]));
            }
          }
          await Promise.all(jobs);
        },
      },
    },
    saveCreds: async () => { await setJSON(PREFIX + ':creds', creds); },
  };
}

async function reset() {
  // Device was removed (401 conflict) or a fresh pairing is needed: drop creds.
  await cmd(['del', PREFIX + ':creds']);
  console.log('[wa-store] creds cleared from store');
  return true;
}

// One socket per number. Render keeps the old instance alive while the new one
// starts; two sockets on the same creds make WhatsApp remove the device (401).
// Upstash REST: keep the key raw in the path (percent-encoded colons make SET
// return null and look like a lost lock) and send the value as the body.
const LOCK_KEY = PREFIX + ':lock';

async function acquireLock(id, ttlSeconds) {
  const res = await fetch(URL + '/set/' + LOCK_KEY + '?NX&EX=' + ttlSeconds, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'text/plain' },
    body: id,
  });
  if (res.ok) {
    const j = await res.json().catch(() => ({}));
    if (j && j.result === 'OK') return true;
  }
  // Already ours (restart, reconnect, or watchdog retry inside the same instance).
  try {
    const cur = await fetch(URL + '/get/' + LOCK_KEY, { headers: { Authorization: 'Bearer ' + TOKEN } });
    const j = await cur.json().catch(() => ({}));
    if (j && j.result === id) { await refreshLock(id, ttlSeconds); return true; }
  } catch {}
  return false;
}
async function refreshLock(id, ttlSeconds) {
  const res = await fetch(URL + '/set/' + LOCK_KEY + '?EX=' + ttlSeconds, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'text/plain' },
    body: id,
  });
  return res.ok;
}
async function releaseLock(id) {
  const r = await fetch(URL + '/get/' + LOCK_KEY, { headers: { Authorization: 'Bearer ' + TOKEN } });
  const j = await r.json().catch(() => ({}));
  if (j && j.result && j.result !== id) return false;
  await fetch(URL + '/del/' + LOCK_KEY, { method: 'POST', headers: { Authorization: 'Bearer ' + TOKEN } });
  return true;
}

module.exports = { enabled, useRemoteAuthState, reset, acquireLock, refreshLock, releaseLock };
