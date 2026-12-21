#!/usr/bin/env python3
"""Let the SEO dashboard's API know WHO is signed in, for Ask Claude only.
   usage: ASK_SECRET=<secret> patch-nginx-ask.py <nginx-site-file>
   Adds one block, `location /api/ask`, to the site's HTTPS server. nginx already asked the sign-in service who the person is
   (auth/patch-nginx.py did that); this block passes the login, name and role to the API together with a shared secret that proves
   the headers came from nginx. Nothing else in the site file is changed. Safe to re-run (it only refreshes the secret); keeps a
   backup and restores it if `nginx -t` fails. The secret is read from the environment so it never shows up in a process list."""
import os, re, shutil, subprocess, sys, time

path, secret = sys.argv[1], os.environ.get('ASK_SECRET', '')
if not re.fullmatch(r'[A-Za-z0-9]{24,128}', secret):
    sys.exit('ASK_SECRET must be 24 to 128 letters and digits')
src = open(path).read()

# top-level server blocks
blocks, depth, start = [], 0, None
for i, ch in enumerate(src):
    if ch == '{':
        if depth == 0:
            start = src.rfind('server', 0, i)
        depth += 1
    elif ch == '}':
        depth -= 1
        if depth == 0 and start is not None:
            blocks.append((start, i + 1)); start = None
target = next(((a, b) for a, b in blocks if 'listen 443' in src[a:b] or 'listen [::]:443' in src[a:b]), None)
if not target:
    sys.exit(f'{path}: no HTTPS server block found, nothing changed')
a, b = target
block = src[a:b]
if '/_auth' not in block:
    sys.exit(f'{path}: the sign-in service is not set up on this site yet (run auth/install.sh first), nothing changed')

new_header = f'proxy_set_header X-Tritorc-Proxy "{secret}";'
if 'location /api/ask' in block:
    block, n = re.subn(r'proxy_set_header X-Tritorc-Proxy "[^"]*";', new_header, block)
    if not n:
        sys.exit(f'{path}: found location /api/ask but not its X-Tritorc-Proxy line; fix it by hand, nothing changed')
else:
    m = re.search(r'^([ \t]*)location /api/ \{', block, flags=re.M)
    if not m:
        sys.exit(f'{path}: no "location /api/ {{" block found, nothing changed')
    ind = m.group(1)
    loc = f'''{ind}# --- Ask Claude: who is asking (see /opt/tritorc/docs/ASK_CLAUDE.md) ---
{ind}location /api/ask {{
{ind}    proxy_pass http://127.0.0.1:8790;
{ind}    proxy_read_timeout 180s;
{ind}    proxy_set_header Host $host;
{ind}    {new_header}
{ind}    proxy_set_header X-Tritorc-User $t_login;
{ind}    proxy_set_header X-Tritorc-Name $t_name;
{ind}    proxy_set_header X-Tritorc-Role $t_role;
{ind}    add_header Cache-Control "private, no-store" always;
{ind}}}
{ind}# ----------------------------------------------------------------------
'''
    block = block[:m.start()] + loc + block[m.start():]

backup = f'/root/nginx-{path.split("/")[-1]}.{time.strftime("%Y%m%d%H%M%S")}.bak'
shutil.copy(path, backup)
open(path, 'w').write(src[:a] + block + src[b:])
t = subprocess.run(['nginx', '-t'], capture_output=True, text=True)
if t.returncode != 0:
    shutil.copy(backup, path)
    sys.exit(f'nginx -t failed, restored {path}:\n{t.stderr}')
print(f'{path}: Ask Claude identity headers added (backup: {backup})')
