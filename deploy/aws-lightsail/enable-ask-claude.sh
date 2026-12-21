#!/usr/bin/env bash
# Turns on Ask Claude on the Lightsail server (run once after the new code is on the server; safe to re-run):
#   sudo bash /opt/tritorc/deploy/aws-lightsail/enable-ask-claude.sh
# It does not pull, reset or touch git: bring the code in first (docs/ASK_CLAUDE.md, Deployment), so local edits such as the sign-in code files in auth/ are never in its way.
# It (1) makes a private shared secret and stores it in /etc/tritorc/api.env, (2) adds the `location /api/ask` block to the SEO nginx site
# (its secret goes in /etc/nginx/snippets/tritorc-ask-proxy.conf, mode 640 root:www-data, not in the site file) so the API learns who is signed in, (3) reloads nginx and restarts the API. It does NOT contain or ask for the Anthropic key:
# an administrator pastes that into the dashboard (Connections, Ask Claude), or you add ANTHROPIC_API_KEY to api.env yourself.
set -euo pipefail
API_ENV=/etc/tritorc/api.env
SITE=${SEO_NGINX_SITE:-/etc/nginx/sites-available/tritorc}
HERE=$(dirname "$(readlink -f "$0")")

[ -f "$API_ENV" ] || { echo "$API_ENV not found" >&2; exit 1; }
[ -f "$HERE/../../backend/src/ask.js" ] || { echo "backend/src/ask.js is not on disk yet: fast-forward /opt/tritorc to the Ask Claude branch first (see docs/ASK_CLAUDE.md, Deployment)" >&2; exit 1; }
grep -q '/_auth' "$SITE" || { echo "$SITE does not use the sign-in service yet (run auth/install.sh first)" >&2; exit 1; }
if ! grep -qE '^ASK_PROXY_SECRET=.+' "$API_ENV"; then
  [ -z "$(tail -c1 "$API_ENV")" ] || echo >> "$API_ENV"
  echo "ASK_PROXY_SECRET=$(openssl rand -hex 24)" >> "$API_ENV"
  echo "Created ASK_PROXY_SECRET in $API_ENV"
fi
SECRET=$(grep -E '^ASK_PROXY_SECRET=' "$API_ENV" | tail -1 | cut -d= -f2-)

ASK_SECRET="$SECRET" python3 "$HERE/patch-nginx-ask.py" "$SITE"
nginx -t && systemctl reload nginx
systemctl restart tritorc-api
sleep 3
systemctl is-active tritorc-api
echo -n "Ask Claude status (no sign-in, so shared view): "; curl -s localhost:8790/api/ask/status || true; echo
echo "Done. Sign in to the dashboard as an administrator, open Connections, and add the Anthropic API key under Ask Claude."
