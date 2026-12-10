#!/bin/zsh
# Paste a fresh Meta WhatsApp access token; MatchPoint uses it within a minute, no redeploy.
read -rs "T?Paste Meta token: "; echo
curl -s -X POST https://asia-south1-gdg-hackathon-2f351.cloudfunctions.net/setWhatsAppToken \
  -H "x-matchpoint-key: $(cat ~/Claude/matchpoint/matchpoint-api-key.txt)" --data-urlencode "token=$T"; echo
