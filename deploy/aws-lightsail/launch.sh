#!/bin/bash
# TRITORC SEO dashboard on one Lightsail server (Ubuntu 22.04 / 24.04).
# Paste this into "Launch script" when creating the instance (or run it once with sudo). It contains NO secrets.
# Result: nginx serves the dashboard behind a password and proxies /api to the Node API on 127.0.0.1:8790.
# Afterwards you add the secrets yourself (see README.md in this folder).
set -euxo pipefail
export DEBIAN_FRONTEND=noninteractive

apt-get update -y
apt-get install -y nginx apache2-utils git curl ca-certificates certbot python3-certbot-nginx
curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
apt-get install -y nodejs

id tritorc >/dev/null 2>&1 || useradd -r -m -d /opt/tritorc-home -s /usr/sbin/nologin tritorc
if [ -d /opt/tritorc/.git ]; then git -C /opt/tritorc pull --ff-only; else git clone https://github.com/tritorc-ai/SEO-Analysis.git /opt/tritorc; fi
chown -R tritorc:tritorc /opt/tritorc
(cd /opt/tritorc/backend && sudo -u tritorc npm ci --omit=dev)

# Secrets file: root-owned, readable only by the service. Left blank on purpose.
install -d -m 750 -o root -g tritorc /etc/tritorc
if [ ! -f /etc/tritorc/api.env ]; then
cat > /etc/tritorc/api.env <<'EOF'
# Fill these in (see README.md), then run: sudo systemctl restart tritorc-api
MONGODB_URI=
MONGODB_DB=tritorc_seo
SITE_ID=tritorc
SITE_URL=https://www.tritorc.com
PORT=8790
GA4_PROPERTY_ID=
GSC_PROPERTY=
GOOGLE_API_KEY=
EOF
fi
chown root:tritorc /etc/tritorc/api.env && chmod 640 /etc/tritorc/api.env

cat > /etc/systemd/system/tritorc-api.service <<'EOF'
[Unit]
Description=TRITORC SEO API
After=network-online.target
Wants=network-online.target

[Service]
User=tritorc
WorkingDirectory=/opt/tritorc/backend
EnvironmentFile=/etc/tritorc/api.env
ExecStart=/usr/bin/node src/server.js
Restart=always
RestartSec=5
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
EOF

# Password file starts EMPTY, so nobody can open the site until you create the shared password (README step 3).
touch /etc/nginx/.htpasswd && chmod 640 /etc/nginx/.htpasswd && chown root:www-data /etc/nginx/.htpasswd

cat > /etc/nginx/sites-available/tritorc <<'EOF'
server {
    listen 80 default_server;
    listen [::]:80 default_server;
    server_name _;
    server_tokens off;
    auth_basic "TRITORC SEO dashboard";
    auth_basic_user_file /etc/nginx/.htpasswd;
    add_header X-Robots-Tag "noindex, nofollow" always;
    add_header X-Frame-Options DENY always;
    add_header X-Content-Type-Options nosniff always;

    # Only the dashboard page and the API are reachable; everything else is 404.
    location = / {
        root /opt/tritorc/dashboard;
        try_files /TRITORC_Website_SEO_Dashboard.html =404;
        add_header Cache-Control "private, no-store" always;
    }
    location /api/ {
        proxy_pass http://127.0.0.1:8790;
        proxy_read_timeout 60s;
        proxy_set_header Host $host;
        add_header Cache-Control "private, no-store" always;
    }
    location / { return 404; }
}
EOF
rm -f /etc/nginx/sites-enabled/default
ln -sf /etc/nginx/sites-available/tritorc /etc/nginx/sites-enabled/tritorc
nginx -t

systemctl daemon-reload
systemctl enable --now nginx
systemctl enable tritorc-api
systemctl restart nginx
# The API needs MONGODB_URI before it can start; it is enabled now and started in README step 2.
echo "TRITORC setup finished $(date -u)" > /var/log/tritorc-setup.done
