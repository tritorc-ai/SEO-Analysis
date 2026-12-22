#!/usr/bin/env bash
# One-time install of automatic deploys for the SEO dashboard (run on the Lightsail server):
#   sudo bash /opt/tritorc/deploy/aws-lightsail/install-auto-deploy.sh
# Every 5 minutes the server pulls new commits for the branch /opt/tritorc is on (see auto-deploy.sh).
# Check it:   systemctl list-timers tritorc-seo-deploy.timer ; tail -n 20 /var/log/tritorc-deploy.log
# Turn off:   sudo systemctl disable --now tritorc-seo-deploy.timer
set -euo pipefail
SCRIPT=/opt/tritorc/deploy/aws-lightsail/auto-deploy.sh
[ -f "$SCRIPT" ] || { echo "Missing $SCRIPT: pull the repository first (git -C /opt/tritorc pull)"; exit 1; }
touch /var/log/tritorc-deploy.log

cat > /etc/systemd/system/tritorc-seo-deploy.service <<EOF
[Unit]
Description=Deploy new commits of the TRITORC SEO dashboard
After=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/bin/env bash $SCRIPT
EOF

cat > /etc/systemd/system/tritorc-seo-deploy.timer <<EOF
[Unit]
Description=Check for new SEO dashboard commits every 5 minutes

[Timer]
OnBootSec=2min
OnUnitActiveSec=5min
Persistent=true

[Install]
WantedBy=timers.target
EOF

systemctl daemon-reload
systemctl enable --now tritorc-seo-deploy.timer
echo "Installed. Branch being deployed: $(sudo -u tritorc git -C /opt/tritorc rev-parse --abbrev-ref HEAD)"
systemctl list-timers tritorc-seo-deploy.timer --no-pager
