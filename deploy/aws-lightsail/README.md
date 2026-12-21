# Run the dashboard and API on one AWS Lightsail server

One small Ubuntu server: nginx serves the dashboard behind a shared password and forwards `/api` to the Node API on `127.0.0.1:8790`
(the API is never exposed directly). Replaces Render + Vercel. The daily data refresh stays on GitHub Actions.

## 1. Create the server
Lightsail > Create instance > Linux/Unix > Ubuntu 22.04 (or 24.04) > Add launch script: paste `launch.sh` > plan 1 GB RAM (about $7/month; 512 MB is too tight for `npm ci`) > Create.
Then Networking > **Create static IP** and attach it, so the address never changes. Keep ports 22 and 80 open; add 443 once you have a domain.

## 2. Add the secrets (you, in the Lightsail browser SSH terminal)
```
sudo nano /etc/tritorc/api.env      # paste MONGODB_URI=... (the same value as backend/.env), and the Google values
sudo systemctl restart tritorc-api
curl -s localhost:8790/api/health?db=1
```
The Google service-account key is only needed for the daily GitHub job, not for this server.

## 3. Create the shared password
```
sudo htpasswd -c /etc/nginx/.htpasswd tritorc
sudo systemctl reload nginx
```
Until you do, every request gets 401 (the password file starts empty).

## 4. HTTPS (do this before sharing the password)
Basic-auth passwords travel in clear text over plain HTTP. Point a name such as `seo.tritorc.com` at the static IP (DNS A record), open port 443, then:
```
sudo certbot --nginx -d seo.tritorc.com
```

## 5. MongoDB Atlas
Atlas Network Access already allows `0.0.0.0/0`. You can narrow it to the server's static IP once everything works.

## Update later
```
sudo -u tritorc git -C /opt/tritorc pull && (cd /opt/tritorc/backend && sudo -u tritorc npm ci --omit=dev) && sudo systemctl restart tritorc-api
```

## Ask Claude (optional)
After the sign-in service is installed (`auth/install.sh`) and the new code is on the server (fast-forward only, see `docs/ASK_CLAUDE.md`; the working tree may hold local edits in `auth/`), run once:
```
sudo bash /opt/tritorc/deploy/aws-lightsail/enable-ask-claude.sh
```
Then an administrator adds the Anthropic key in the dashboard (Connections, Ask Claude). Details: `docs/ASK_CLAUDE.md`.
