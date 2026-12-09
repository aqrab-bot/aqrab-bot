# عقرب bot — state as of 2026-12-08 18:12 EET

## Public path: gated, proven, then opened (2026-12-09 06:56)
PUBLIC_OPEN controls it. Unset = owner only, every other sender dropped before the
model ("[gate] public path closed"). Proven first: guest message returned
{"skipped":"gate"}. Guests get CORE_RULES + GUEST_PROMPT only: no city, no work, no
projects, no numbers, no memory notes, no account access. Probes answered with "ده رقم
خاص بعبدو، مش هقدر أتكلم عنه" (1351 ms); a normal guest question still gets a real
answer (1346 ms); the owner's own number still gets the personalised answer (1131 ms).
Then PUBLIC_OPEN=true was set and redeployed.

/api/simulate-inbound (SIM_TOKEN, dry by default) runs the real inbound path and returns
the answer without sending anything.

## Meta Cloud API, verified 2026-12-09
- Charged per delivered message, business to user only; user-to-business is not charged.
- 1,000 delivered service messages per month per number free, no rollover.
- No payment method: Meta delivers inside the free tier and stops after it, no billing.
  No monthly platform fee.
- A number already in use on WhatsApp cannot be registered unless deleted from the app
  first (deletes that WhatsApp account and its chats). Needs a business portfolio,
  a two-step verification PIN, and SMS/voice verification.

## Pairing attempts: one per process (2026-12-09 06:40)
Confirmed with a clean store and a single instance: the noise handshake succeeds
("connected to WA"), the pairing code is issued, and WhatsApp closes the socket 1 s
later with `[wa] connection closed, code=401`. The first clean attempt at 06:36 held
63 s, the next at 06:38 held 1 s, so it is degrading: code requests are being throttled.
Pairing is off on boot now (PAIR_ON_BOOT default false): a deploy must never spend an
attempt, and /api/re-pair turns it on for exactly one. So the bot asks for one code per
process (PAIR_MAX_ATTEMPTS, default 1) and
waits 60 s between reconnects while unregistered. A new attempt needs POST /api/re-pair.
Next attempt should be a single shot with the phone in hand, code entered within seconds;
if that fails the linked-device route is likely blocked for this number and the official
Meta route is the fallback.

## Where it stands (2026-12-08 23:33): line unlinked, pairing blocked
Number changed to +964 789 007 6836 (WA_PAIRING_PHONE). All old session keys wiped
(851 keys). Fresh, single instance, empty store, still fails the same way every time:
"logging in..." -> 401 Connection Failure -> a new pairing code -> repeat. So codes are
issued but the socket dies before they can be used. Clean store and single instance rule
out our side; suspect the number itself (no active WhatsApp account, or link attempts
blocked after the earlier device removal). Next step is on the phone: confirm the account
works and that Linked devices opens. Then call /api/re-pair once and read the code from
/status within seconds.

Bot behaviour is done and unverified live: answers any DM (no allowlist), groups and
broadcasts skipped, own messages skipped, duplicate text <15 s dropped, 8 replies per
sender per minute, guests get no personal detail about Abdo.

## 401 device_removed on deploy (2026-12-08 23:13)
While deploying the open-to-everyone build the socket died with
`conflict / type=device_removed` (401): the old Render instance and the new one
both held the socket on the same creds, so WhatsApp unlinked the device. Fixes
now in the code: an Upstash lock (`aqrab:wa:lock`, 90 s TTL, refreshed every 30 s,
released on SIGTERM) so only one instance opens the socket, and
`POST /api/re-pair` (needs SIM_TOKEN) which clears the dead creds and requests a
fresh pairing code. Recovering from a removal: call /api/re-pair, read the code
from /status, enter it on the bot's phone (Linked devices > Link with phone number).

## Open to everyone (2026-12-08 23:15)
Abdo asked the line to answer anyone, not just him. The sender allowlist is gone.
Guards that stay: groups/broadcast/newsletter/status skipped, `fromMe` skipped (no
self-loops), duplicate text within 15 s dropped, 8 replies per sender per minute.
Guest mode: a sender who is not in OWNER_IDS (default lid 254360932110591 + his phone)
gets the same persona but no personal context and is told plainly when a request is
beyond it. `POST /api/simulate-inbound` (needs SIM_TOKEN, replies to a dead JID)
exercises the real inbound path without messaging a person.

## Where it runs
- Repo: github.com/aqrab-bot/aqrab-bot (public). Render service `srv-dcc240l9fdbs73d9v380`,
  https://aqrab-bot.onrender.com, Free plan, Docker. Manual deploys only (no auto-deploy).
- Transport switch: `TRANSPORT=whatsapp-web` (Baileys linked device). The Meta Cloud API
  transport (`src/whatsapp.js` + `/webhook` in `src/server.js`) is written and unused.
- Model: Cloudflare Workers AI via `LLM_BASE_URL=https://api.cloudflare.com/client/v4/accounts/<acct>/ai/v1`,
  `LLM_MODEL=@cf/meta/llama-3.1-8b-instruct`. `src/brain.js` has a provider chain:
  primary (keyed) -> gemini if GEMINI_API_KEY -> keyless pollinations fallback.
- Session store: Upstash Redis REST (`WA_STORE_URL`, `WA_STORE_TOKEN`), keys under `aqrab:wa:*`,
  implemented in `src/wa-auth-store.js`.

## Bugs found and fixed (do not re-derive)
1. `@lid` addressing. WhatsApp delivers a DM as `<id>@lid` with no phone JID (`alt`/`pn` empty).
   The old filter only accepted `@s.whatsapp.net` and dropped every message silently.
   Now: accept `@lid`, reply to the same JID, log every upsert as `[upsert]`.
2. Allowlist. It can never match a `@lid` sender. `isAllowed()` now accepts linked-ID senders
   and logs `[allow:lid]`.
3. `/status` was blind: `const { state } = await useMultiFileAuthState()` shadowed the module
   `state`. Renamed to `authState`.
4. Upstash write path: `POST /set/<key>` with a JSON array body stored the array, so reads
   returned a list instead of the session. Now writes the raw JSON string and unwraps the
   legacy array on read.
5. Zombie sockets: `connect()` created a new socket without `sock.end()` and without a single
   reconnect guard, so reconnects stacked. Fixed with a `connecting` flag, one `retryTimer`,
   and `removeAllListeners()` + `end()` before each new socket. Pushed, NOT deployed.

## Latency (solved 2026-12-08 ~22:45 EET)
- `@cf/meta/llama-3.1-8b-instruct` is DEPRECATED (since 2026-05-30) and errors instantly.
  Current model: `@cf/openai/gpt-oss-120b` with `reasoning_effort: 'low'` and `max_tokens: 300`.
- gpt-oss reasons before answering: 40 s for a one-line reply. `reasoning_effort: 'low'`
  (set in `src/brain.js` for any gpt-oss model) takes it to ~0.5 s. `max_tokens: 400`.
- Model choice (2026-12-08 ~23:05): 20B with reasoning off was fast but dumb ("عبيطة جدا").
  120B with reasoning low is both: ~1.2 s casual, ~4.2-4.4 s on hard questions. Rejected:
  llama-3.3-70b (6.4 s, generic), qwen3.8-27b (12 s), gemma-4-26b (13 s, empty answer),
  deepseek-flash (not on the free plan). The system prompt now carries his context:
  Abdo, Egyptian Arabic, short practical answers, Lamma on Supabase, this line itself.
- Earlier measurements on 20B: 739 ms, 515 ms warm; ~20-25 s first request after the
  instance was asleep (Render free cold start; the 10-minute keep-warm ping prevents it).
- The Render env `LLM_API_KEY` had been set to a Cloudflare token ID (invalid), so every
  reply silently fell back to the keyless model. Real tokens are 53 chars and verify at
  `GET https://api.cloudflare.com/client/v4/user/tokens/verify`.

## Open problem
- After a clean link the socket closes with `code=408` on every reconnect while
  `registered=true` (the store restores the session). 408 = WhatsApp closed the stream
  (handshake/keepalive timeout), not a ban (that is 401/loggedOut). Suspected: free Render
  instance (0.1 CPU, suspend on idle, ~50 s cold start) misses WhatsApp's handshake deadline,
  made worse by bug 5.
- Next run, if the linked-device route is revived: deploy the zombie-socket fix, then ONE clean
  pairing with the fixed store in place, then a restart test (deploy/restart and confirm
  `connected:true` with no new code). If 408 persists, the host is the limit: Oracle Cloud free
  tier keeps a process running, or move to the Meta route where no socket is held.

## Not built
- Vision: image messages are ignored when they have no caption and the model never sees the
  picture. Cloudflare has vision models on the same account.
