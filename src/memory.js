'use strict';
// Per-user memory: short rolling history + durable notes the model chooses to keep.
const fs = require('node:fs');
const path = require('node:path');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const USERS_DIR = path.join(DATA_DIR, 'users');
const MAX_MESSAGES = Number(process.env.MEMORY_MAX_MESSAGES || 24);

function safeId(id) {
  return String(id).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120) || 'unknown';
}
function fileFor(id) {
  return path.join(USERS_DIR, safeId(id) + '.json');
}
function get(id) {
  const f = fileFor(id);
  try {
    const raw = fs.readFileSync(f, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      notes: Array.isArray(parsed.notes) ? parsed.notes : [],
      messages: Array.isArray(parsed.messages) ? parsed.messages : [],
      name: parsed.name || null,
    };
  } catch {
    return { notes: [], messages: [], name: null };
  }
}
function save(id, mem) {
  fs.mkdirSync(USERS_DIR, { recursive: true });
  const trimmed = {
    notes: (mem.notes || []).slice(-60),
    messages: (mem.messages || []).slice(-MAX_MESSAGES),
    name: mem.name || null,
    updatedAt: new Date().toISOString(),
  };
  const tmp = fileFor(id) + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(trimmed, null, 2));
  fs.renameSync(tmp, fileFor(id));
}
function addNote(id, note) {
  const mem = get(id);
  const clean = String(note).trim();
  if (!clean) return false;
  const exists = mem.notes.some(n => n.toLowerCase() === clean.toLowerCase());
  if (!exists) mem.notes.push(clean);
  save(id, mem);
  return !exists;
}
function appendTurn(id, userText, assistantText) {
  const mem = get(id);
  mem.messages.push({ role: 'user', content: userText, ts: Date.now() });
  mem.messages.push({ role: 'assistant', content: assistantText, ts: Date.now() });
  save(id, mem);
}
module.exports = { get, save, addNote, appendTurn, USERS_DIR };
