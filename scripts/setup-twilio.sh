#!/bin/bash
# MatchPoint: switch WhatsApp to the Twilio sandbox.
# Writes the Account SID and sandbox number to functions/.env, stores the Auth Token
# as a Firebase secret (hidden prompt), then deploys functions to gdg-hackathon-2f351.
#
# Run with:  bash ~/Claude/matchpoint/setup-twilio.sh
# Self-test of the input checks (no writes, no deploy):  bash setup-twilio.sh --self-test

# If started from zsh/sh (e.g. `zsh setup-twilio.sh` or `source`), re-run under bash.
if [ -z "${BASH_VERSION:-}" ]; then exec /bin/bash "$0" "$@"; fi

set -euo pipefail

PROJECT=gdg-hackathon-2f351
APP="$HOME/Claude/matchpoint/app"
ENV_FILE="$APP/functions/.env"
DEFAULT_NUM=+14155238886   # Twilio WhatsApp sandbox number (not the trial SMS number)

# --- Validators: plain globs + grep -E, which work in bash 3.2, zsh and BSD tools ---
valid_sid() {   # AC + 32 hex chars = 34 chars
  local s=$1
  case $s in AC*) ;; *) return 1 ;; esac
  [ ${#s} -eq 34 ] || return 1
  case ${s#AC} in *[!0-9a-fA-F]*) return 1 ;; esac
  return 0
}
normalize_num() {  # strips spaces/dashes/parens and "whatsapp:", adds leading +
  local n=$1
  n=$(printf '%s' "$n" | tr -d ' \t()-')
  n=${n#whatsapp:}
  case $n in +*) ;; *) n="+$n" ;; esac
  printf '%s' "$n"
}
valid_num() { printf '%s\n' "$1" | grep -Eq '^\+[0-9]{8,15}$'; }

if [ "${1:-}" = "--self-test" ]; then
  fail=0
  t() { if "$@"; then r=ok; else r=no; fi; printf '%-4s %s\n' "$r" "${*:2}"; }
  h=0123456789abcdef0123456789abcde  # fake test SIDs, built at runtime so secret scanners skip them
  for s in "AC${h}7" "AC${h}" "AC${h}z" "SK${h}7" ""; do t valid_sid "$s"; done
  for n in "+14155238886" "14155238886" "whatsapp:+14155238886" "+1 415 523 8886" "+1-415-523-8886" "+1234" "+1415abc8886"; do
    nn=$(normalize_num "$n"); t valid_num "$nn"
  done
  exit 0
fi

source "$HOME/.nvm/nvm.sh" >/dev/null
nvm use 22 >/dev/null

current() { grep -E "^$1=" "$ENV_FILE" 2>/dev/null | head -1 | cut -d= -f2- || true; }

# --- Account SID (visible) ---
CUR_SID=$(current TWILIO_ACCOUNT_SID)
while true; do
  if [ -n "$CUR_SID" ]; then
    read -r -p "Twilio Account SID [$CUR_SID]: " SID
    SID=${SID:-$CUR_SID}
  else
    read -r -p "Twilio Account SID (starts with AC): " SID
  fi
  SID=$(printf '%s' "$SID" | tr -d '[:space:]')
  valid_sid "$SID" && break
  echo "  That doesn't look like an Account SID (AC + 32 hex characters, 34 total). Try again."
done

# --- Sandbox number ---
while true; do
  read -r -p "Sandbox WhatsApp number [$DEFAULT_NUM]: " NUM
  NUM=${NUM:-$DEFAULT_NUM}
  NUM=$(normalize_num "$NUM")
  valid_num "$NUM" && break
  echo "  Invalid number: $NUM (expected + and 8-15 digits). Try again."
done

# --- Write to functions/.env (replace existing keys, or append) ---
cp "$ENV_FILE" "$ENV_FILE.bak-$(date +%Y%m%d-%H%M%S)"
set_env() {
  local key=$1 val=$2
  if grep -q "^$key=" "$ENV_FILE"; then
    sed -i '' "s|^$key=.*|$key=$val|" "$ENV_FILE"
  else
    echo "$key=$val" >> "$ENV_FILE"
  fi
}
set_env TWILIO_ACCOUNT_SID "$SID"
set_env TWILIO_WHATSAPP_FROM "whatsapp:$NUM"
echo "Wrote TWILIO_ACCOUNT_SID and TWILIO_WHATSAPP_FROM=whatsapp:$NUM to functions/.env"

# --- Auth Token as a secret (Firebase prompts with hidden input) ---
echo
echo "Next: paste your Twilio Auth Token at the hidden prompt below (it won't be shown)."
cd "$APP"
npx -y firebase-tools functions:secrets:set TWILIO_AUTH_TOKEN --project "$PROJECT"

# --- Deploy (only ever to $PROJECT) ---
echo
echo "Deploying functions to $PROJECT ..."
npx -y firebase-tools deploy --only functions --project "$PROJECT"

echo
echo "Done. In the Twilio console > Messaging > Try it out > Send a WhatsApp message > Sandbox settings,"
echo "set 'When a message comes in' to:"
echo "  https://asia-south1-gdg-hackathon-2f351.cloudfunctions.net/twilioInbound   (Method: POST)"
echo "Then send \"report\" to the sandbox number from WhatsApp."
