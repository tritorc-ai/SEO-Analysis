#!/usr/bin/env bash
# Saves the Brevo API key for the "Cost of medium" page. Run on the server: sudo bash /opt/tritorc/deploy/aws-lightsail/set-brevo-key.sh
# The key is typed or pasted hidden, tried once against Brevo (read only), and only then saved in the backend's settings file.
set -euo pipefail
ENV_FILE="${ENV_FILE:-/etc/tritorc/api.env}"; BREVO_URL="${BREVO_URL:-https://api.brevo.com/v3}"; RESTART="${RESTART:-systemctl restart tritorc-api}"
[ -w "$ENV_FILE" ] || { echo "Cannot write $ENV_FILE. Run this with sudo."; exit 1; }
read -rsp "Brevo API key (stays hidden), then Enter: " KEY || true; echo
KEY="$(printf %s "$KEY" | sed 's/\x1b\[20[01]~//g' | tr -d '[:space:]"'"'")"
[[ "$KEY" =~ ^[A-Za-z0-9_-]{20,200}$ ]] || { echo "That does not look like a Brevo API key (it starts with xkeysib-). Nothing was changed."; exit 1; }
# -4: Brevo knows this server by its IPv4 address and blocks keys used from others
# the key goes in through standard input, so it never shows in the process list
CODE="$(printf 'header = "api-key: %s"\n' "$KEY" | curl -4 -s -o /dev/null -w '%{http_code}' --max-time 20 -K - "$BREVO_URL/emailCampaigns?limit=1&status=sent" || true)"
if [ "$CODE" != 200 ]; then
  echo "Brevo did not accept it (answer $CODE). Nothing was changed."
  [ "$CODE" = 401 ] && echo "Check the key. If Brevo limits which addresses may use it (Security > Authorised IPs), add this server's address there."
  exit 1
fi
umask 077; TMP="$(mktemp "$ENV_FILE.XXXXXX")"; trap 'rm -f "$TMP"' EXIT
{ grep -v '^BREVO_API_KEY=' "$ENV_FILE" | sed -e '$a\' || true; printf 'BREVO_API_KEY=%s\n' "$KEY"; } > "$TMP"
cat "$TMP" > "$ENV_FILE"   # keeps the file's owner and permissions
$RESTART
echo "Saved. Brevo accepted the key and the dashboard was restarted. Open Cost of medium and reload the page."
