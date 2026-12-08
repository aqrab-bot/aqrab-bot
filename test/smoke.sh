#!/usr/bin/env bash
set -u
cd "$(dirname "$0")/.."
export PORT=${PORT:-8791}
export WA_VERIFY_TOKEN=${WA_VERIFY_TOKEN:-change-me}
LOG=/tmp/assistant-smoke.log
: > "$LOG"
node src/server.js > "$LOG" 2>&1 &
PID=$!
trap 'kill $PID 2>/dev/null' EXIT
for _ in $(seq 1 40); do curl -sf "http://127.0.0.1:$PORT/health" >/dev/null 2>&1 && break; sleep 0.5; done

post() { curl -s -m 60 -X POST "http://127.0.0.1:$PORT/api/chat" -H 'Content-Type: application/json' -d "$1"; echo; }

echo "=== 1. health"
curl -s "http://127.0.0.1:$PORT/health"; echo
echo "=== 2. meta webhook verification handshake"
curl -s "http://127.0.0.1:$PORT/webhook?hub.mode=subscribe&hub.verify_token=$WA_VERIFY_TOKEN&hub.challenge=CHALLENGE_123"; echo
echo "=== 3. webhook rejects a wrong token"
curl -s -o /dev/null -w '%{http_code}\n' "http://127.0.0.1:$PORT/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=x"
echo "=== 4. chat: intro"
post '{"userId":"smoke","text":"السلام عليكم. أنا عبدو، مهندس من القاهرة وبحب القهوة السادة."}'
echo "=== 5. chat: memory recall"
post '{"userId":"smoke","text":"فاكر اسمي؟ وانا بحب اشرب ايه؟"}'
echo "=== 6. chat: live search needed"
post '{"userId":"smoke","text":"مين رئيس وزراء مصر دلوقتي؟"}'
echo "=== 7. whatsapp webhook delivers a reply (simulated send)"
curl -s -m 5 -X POST "http://127.0.0.1:$PORT/webhook" -H 'Content-Type: application/json' -d '{"object":"whatsapp_business_account","entry":[{"id":"1","changes":[{"field":"messages","value":{"messaging_product":"whatsapp","metadata":{"phone_number_id":"0"},"messages":[{"from":"201000000000","id":"wamid.TEST1","timestamp":"1","type":"text","text":{"body":"انت مين في سطر واحد؟"}}]}}]}]}'; echo
sleep 12
echo "=== server log"
cat "$LOG"
