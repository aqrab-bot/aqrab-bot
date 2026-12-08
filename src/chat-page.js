'use strict';
module.exports = `<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>عقرب</title>
<style>
 :root{color-scheme:dark}
 body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",Tahoma,sans-serif;background:#0b141a;color:#e9edef;height:100dvh;display:flex;flex-direction:column}
 header{padding:12px 16px;background:#1a1208;font-weight:700;font-size:17px;color:#e3b341;display:flex;align-items:center;gap:10px}
 #log{flex:1;overflow-y:auto;padding:12px;display:flex;flex-direction:column;gap:8px}
 .m{max-width:80%;padding:8px 12px;border-radius:12px;white-space:pre-wrap;line-height:1.5;font-size:15px}
 .u{align-self:flex-start;background:#005c4b}
 .b{align-self:flex-end;background:#202c33}
 .s{align-self:center;color:#8696a0;font-size:12px}
 form{display:flex;gap:8px;padding:10px;background:#202c33}
 input{flex:1;padding:12px;border-radius:20px;border:0;background:#2a3942;color:#e9edef;font-size:15px}
 button{padding:0 18px;border-radius:20px;border:0;background:#e3b341;color:#0b141a;font-weight:700;font-size:15px}
</style></head><body>
<header>عقرب</header>
<div id="log"><div class="s">اكتب رسالتك</div></div>
<form id="f"><input id="q" placeholder="اكتب هنا..." autocomplete="off"><button>ابعت</button></form>
<script>
const log = document.getElementById('log');
let uid = localStorage.getItem('uid');
if (!uid) { uid = 'web-' + Math.random().toString(36).slice(2, 10); localStorage.setItem('uid', uid); }
function add(text, cls) { const d = document.createElement('div'); d.className = 'm ' + cls; d.textContent = text; log.appendChild(d); log.scrollTop = log.scrollHeight; return d; }
document.getElementById('f').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = document.getElementById('q');
  const text = input.value.trim(); if (!text) return;
  input.value = ''; add(text, 'u');
  const wait = add('...', 'b');
  try {
    const r = await fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ userId: uid, text }) });
    const j = await r.json();
    wait.textContent = j.reply || ('خطأ: ' + (j.error || r.status));
  } catch (err) { wait.textContent = 'الشبكة وقعت، جرب تاني.'; }
  log.scrollTop = log.scrollHeight;
});
</script></body></html>`;
