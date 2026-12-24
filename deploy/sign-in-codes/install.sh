#!/usr/bin/env bash
# Turns on email sign-in codes for the TRITORC sign-in service (it guards both the SEO and the Social dashboard).
# Passwords keep working; the sign-in page gains "Email me a sign-in code".
#   sudo bash /opt/tritorc/deploy/sign-in-codes/install.sh
# Safe to re-run (also how to update otp.mjs later). What it does:
#   1. gives the sign-in service the Brevo key from the social dashboard's env file (copied, never printed)
#   2. copies otp.mjs next to the sign-in service and wires it into server.mjs with add-otp.mjs
#      (only seven small anchored edits; refuses to change anything if the file does not look as expected)
#   3. restarts the service and checks the sign-in page shows the new button; if not, the old files go back
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
AUTH=/opt/tritorc/auth
ENV_FILE=/etc/tritorc/auth.env
SOCIAL_ENV=/etc/tritorc/social.env
SERVICE=tritorc-auth

[ "$(id -u)" -eq 0 ] || { echo "Run it with sudo."; exit 1; }
[ -f "$AUTH/server.mjs" ] && [ -f "$ENV_FILE" ] || { echo "No sign-in service found at $AUTH (or no $ENV_FILE)."; exit 1; }
PORT="$(grep -E '^AUTH_PORT=' "$ENV_FILE" | head -1 | cut -d= -f2- || true)"; PORT="${PORT:-8791}"

# 1. Brevo key (and the report sender address, if the social dashboard has one)
copy_key() {
  grep -q "^$1=" "$ENV_FILE" && return 0
  local v; v="$(grep -E "^$1=" "$SOCIAL_ENV" 2>/dev/null | head -1 | cut -d= -f2- || true)"
  [ -n "$v" ] || return 0
  printf '%s=%s\n' "$1" "$v" >> "$ENV_FILE"
  echo "added $1 to $ENV_FILE"
}
copy_key BREVO_API_KEY
copy_key REPORT_SENDER_EMAIL
grep -qE '^BREVO_API_KEY=.+' "$ENV_FILE" || { echo "No BREVO_API_KEY in $SOCIAL_ENV or $ENV_FILE. Add it to $ENV_FILE, then run this again."; exit 1; }

# 2. files (copies of the current ones are kept for the roll-back)
BK="/root/tritorc-auth-before-otp-$(date +%Y%m%d%H%M%S)"
mkdir -p "$BK" && chmod 700 "$BK"
cp -a "$AUTH/server.mjs" "$AUTH/views.mjs" "$BK/"
[ -f "$AUTH/otp.mjs" ] && cp -a "$AUTH/otp.mjs" "$BK/"
OWNER="$(stat -c %U:%G "$AUTH/server.mjs")"
install -m 644 "$HERE/otp.mjs" "$AUTH/otp.mjs"
install -m 644 "$HERE/add-otp.mjs" "$AUTH/add-otp.mjs"
node "$AUTH/add-otp.mjs" "$AUTH/server.mjs"
node "$HERE/add-email.mjs" "$AUTH"   # the Email ID box on the Users page
chown "$OWNER" "$AUTH/server.mjs" "$AUTH/views.mjs" "$AUTH/otp.mjs" "$AUTH/add-otp.mjs"

# 3. restart and check; roll back if the sign-in page does not come back with the button
systemctl restart "$SERVICE"
ok=0
for _ in $(seq 1 20); do
  sleep 1
  if curl -fsS "http://127.0.0.1:$PORT/login" 2>/dev/null | grep -q 'Email me a sign-in code'; then ok=1; break; fi
done
if [ "$ok" = 1 ] && systemctl is-active --quiet "$SERVICE"; then
  echo "Done. https://social.tritorc.com/auth/login and https://seodashboard.tritorc.com/auth/login now offer 'Email me a sign-in code'."
  echo "Previous files kept in $BK"
  exit 0
fi
echo "The sign-in service did not come back with the new button. Putting the previous files back."
journalctl -u "$SERVICE" -n 25 --no-pager | sed -E 's/[A-Za-z0-9_-]{40,}/[hidden]/g' || true
cp -a "$BK/server.mjs" "$AUTH/server.mjs"
cp -a "$BK/views.mjs" "$AUTH/views.mjs"
if [ -f "$BK/otp.mjs" ]; then cp -a "$BK/otp.mjs" "$AUTH/otp.mjs"; else rm -f "$AUTH/otp.mjs"; fi
systemctl restart "$SERVICE"
sleep 3
systemctl is-active "$SERVICE" || true
exit 1
