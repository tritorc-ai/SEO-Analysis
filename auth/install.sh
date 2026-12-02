#!/usr/bin/env bash
# Installs the TRITORC sign-in service on the Lightsail server and switches both dashboards to it.
#   sudo bash /opt/tritorc/auth/install.sh
# Safe to re-run. Secrets are copied from /etc/tritorc/api.env; nothing is typed or committed.
set -euo pipefail
APP=/opt/tritorc/auth
ENV_FILE=/etc/tritorc/auth.env
API_ENV=/etc/tritorc/api.env
get() { grep -E "^$1=" "$API_ENV" | head -1 | cut -d= -f2- || true; }

sudo -u tritorc bash -c "cd $APP && npm ci --omit=dev --no-audit --no-fund"

if [ ! -f "$ENV_FILE" ]; then
  {
    echo "MONGODB_URI=$(get MONGODB_URI)"
    echo "AUTH_DB=tritorc_auth"
    echo "AUTH_PORT=8791"
    echo "COOKIE_DOMAIN=.tritorc.com"
    echo "SESSION_HOURS=24"
  } > "$ENV_FILE"
  chown root:tritorc "$ENV_FILE"; chmod 640 "$ENV_FILE"
fi

cat > /etc/systemd/system/tritorc-auth.service <<UNIT
[Unit]
Description=TRITORC sign-in service
After=network.target

[Service]
User=tritorc
WorkingDirectory=$APP
EnvironmentFile=$ENV_FILE
ExecStart=$(command -v node) server.mjs
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable tritorc-auth >/dev/null
systemctl restart tritorc-auth
sleep 3
systemctl is-active tritorc-auth

# first administrator (only if there is none yet): the temporary password is printed once, below
if sudo -u tritorc node --env-file="$ENV_FILE" -e "
import('mongodb').then(async m=>{const c=new m.MongoClient(process.env.MONGODB_URI);await c.connect();const n=await c.db(process.env.AUTH_DB).collection('users').countDocuments({role:'admin'});await c.close();process.exit(n?0:1)})" 2>/dev/null; then
  echo "An administrator already exists; not creating another."
else
  (cd $APP && sudo -u tritorc node --env-file="$ENV_FILE" create-admin.mjs admin)
fi

python3 $APP/patch-nginx.py /etc/nginx/sites-available/tritorc seo
python3 $APP/patch-nginx.py /etc/nginx/sites-available/tritorc-social social
nginx -t && systemctl reload nginx
echo "Done. Sign-in is now required through https://seodashboard.tritorc.com/auth/login and https://social.tritorc.com/auth/login"
