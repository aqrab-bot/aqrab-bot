---
title: Aqrab Assistant
emoji: 🦂
colorFrom: yellow
colorTo: gray
sdk: docker
app_port: 7860
pinned: false
---

# عقرب — personal assistant bot

Node service. Two WhatsApp transports behind one module (`src/transport.js`):

- `TRANSPORT=meta` — official WhatsApp Cloud API webhook (`/webhook`).
- `TRANSPORT=whatsapp-web` — unofficial linked-device client (QR or pairing code).
- `TRANSPORT=none` — local testing, replies printed to the log.

## Environment

| var | what |
| --- | --- |
| `TRANSPORT` | `whatsapp-web` for the linked-device route |
| `WA_PAIRING_PHONE` | the dedicated number in international format, digits only |
| `WA_AUTH_DIR` | where the linked-device credentials live (inside the container only) |
| `ALLOWED_NUMBERS` | comma-separated numbers allowed to talk to the bot |
| `LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL` | any OpenAI-compatible endpoint; defaults to a keyless free one |
| `WA_TOKEN` / `WA_PHONE_NUMBER_ID` / `WA_VERIFY_TOKEN` | only for the official Meta route |

## Local run

```
npm install
TRANSPORT=none PORT=8787 node src/server.js
bash test/smoke.sh
```
