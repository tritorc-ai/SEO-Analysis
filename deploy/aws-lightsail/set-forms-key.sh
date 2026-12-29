#!/usr/bin/env bash
# Saves the key for the ad landing page forms (Paid advertising > Form fill-ups). Run on the server: sudo bash /opt/tritorc/deploy/aws-lightsail/set-forms-key.sh
# It is the website backend's MARKETING_API_KEY. The key is typed or pasted hidden, tried once (read only), and only then saved in the backend's settings file.
set -euo pipefail
ENV_FILE="${ENV_FILE:-/etc/tritorc/api.env}"; FORMS_URL="${FORMS_URL:-https://awrpmqzwtp.ap-south-1.awsapprunner.com/api/marketing/leads}"; RESTART="${RESTART:-systemctl restart tritorc-api}"
[ -w "$ENV_FILE" ] || { echo "Cannot write $ENV_FILE. Run this with sudo."; exit 1; }
read -rsp "MARKETING_API_KEY (stays hidden), then Enter: " KEY || true; echo
KEY="$(printf %s "$KEY" | sed 's/\x1b\[20[01]~//g' | tr -d '[:space:]"'"'")"; KEY="${KEY#MARKETING_API_KEY=}"
[[ "$KEY" =~ ^[A-Za-z0-9._~+/=-]{32,250}$ ]] || { echo "That does not look like the key: it has at least 32 letters and numbers, and no commas (if there are two keys, use one). Nothing was changed."; exit 1; }
# the key goes in through standard input, so it never shows in the process list
CODE="$(printf 'header = "Authorization: Bearer %s"\n' "$KEY" | curl -s -o /dev/null -w '%{http_code}' --max-time 20 -K - "$FORMS_URL?limit=1" || true)"
if [ "$CODE" != 200 ]; then echo "The website did not accept it (answer $CODE). Nothing was changed."; exit 1; fi
umask 077; TMP="$(mktemp "$ENV_FILE.XXXXXX")"; trap 'rm -f "$TMP"' EXIT
{ grep -v '^MARKETING_API_KEY=' "$ENV_FILE" | sed -e '$a\' || true; printf 'MARKETING_API_KEY=%s\n' "$KEY"; } > "$TMP"
cat "$TMP" > "$ENV_FILE"   # keeps the file's owner and permissions
$RESTART
echo "Saved. The website accepted the key and the dashboard was restarted. Open Paid advertising and reload the page."
