#!/usr/bin/env bash
# Deploy the bot to a free Hugging Face Docker Space.
# usage: bash scripts/deploy-hf.sh <HF_WRITE_TOKEN>
set -euo pipefail
TOKEN="${1:?token required}"
API=https://huggingface.co/api
WHO=$(curl -s -H "Authorization: Bearer $TOKEN" "$API/whoami-v2" | jq -r '.name // empty')
[ -n "$WHO" ] || { echo "token rejected by whoami"; exit 1; }
echo "hf user: $WHO"
SPACE=aqrab-assistant

curl -s -X POST "$API/repos/create" -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d "{\"name\":\"$SPACE\",\"type\":\"space\",\"sdk\":\"docker\",\"private\":false}" | head -c 400; echo

cd /tmp && rm -rf hfspace
git clone "https://user:${TOKEN}@huggingface.co/spaces/${WHO}/${SPACE}" hfspace 2>&1 | tail -2
cd hfspace
tar -C /downloads/assistant --exclude=node_modules --exclude=data --exclude=.git -cf - . | tar -xf -
git add -A
git -c user.email=agent@instinct.com -c user.name=agent commit -m "aqrab assistant bot" 2>&1 | tail -2
git push 2>&1 | tail -3

for kv in "TRANSPORT=whatsapp-web" "WA_PAIRING_PHONE=48450464263" \
          "ALLOWED_NUMBERS=201025652373,48450464263" "WA_AUTH_DIR=/tmp/wa-auth" \
          "LLM_BASE_URL=https://text.pollinations.ai/openai" "LLM_MODEL=openai"; do
  k=${kv%%=*}; v=${kv#*=}
  echo -n "secret $k: "
  curl -s -o /dev/null -w '%{http_code}\n' -X POST "$API/spaces/${WHO}/${SPACE}/secrets" \
    -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
    -d "$(jq -nc --arg k "$k" --arg v "$v" '{key:$k,value:$v,description:"aqrab bot"}')"
done
echo "space: https://huggingface.co/spaces/${WHO}/${SPACE}"
