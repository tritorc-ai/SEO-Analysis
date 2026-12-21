#!/usr/bin/env python3
"""Let the SEO dashboard's API know WHO is signed in, for Ask Claude only.
   usage: ASK_SECRET=<secret> patch-nginx-ask.py <nginx-site-file>
   Adds one block, `location /api/ask`, to the site's HTTPS server. nginx already asked the sign-in service who the person is
   (auth/patch-nginx.py did that); this block passes the login, name and role to the API together with a shared secret that proves
   the headers came from nginx. The secret does NOT go into the site file: it lives in /etc/nginx/snippets/tritorc-ask-proxy.conf
   (mode 640, root:www-data) and the block `include`s it. Nothing else in the site file is changed. Safe to re-run (it refreshes the
   snippet and moves an older inline secret into it); keeps a backup of the site file and restores everything if `nginx -t` fails.
   The secret is read from the environment so it never shows up in a process list."""
import grp, os, re, shutil, subprocess, sys, time

SNIPPET = '/etc/nginx/snippets/tritorc-ask-proxy.conf'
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

include = f'include {SNIPPET};'
if 'location /api/ask' in block:
    # an earlier version kept the secret inline in the site file: replace it with the include
    block = re.sub(r'^([ \t]*)proxy_set_header X-Tritorc-Proxy "[^"]*";[ \t]*$', lambda m: m.group(1) + include, block, flags=re.M)
    if include not in block:
        sys.exit(f'{path}: found location /api/ask but not its secret line; fix it by hand, nothing changed')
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
{ind}    {include}
{ind}    proxy_set_header X-Tritorc-User $t_login;
{ind}    proxy_set_header X-Tritorc-Name $t_name;
{ind}    proxy_set_header X-Tritorc-Role $t_role;
{ind}    add_header Cache-Control "private, no-store" always;
{ind}}}
{ind}# ----------------------------------------------------------------------
'''
    block = block[:m.start()] + loc + block[m.start():]

stamp = time.strftime('%Y%m%d%H%M%S')
backup = f'/root/nginx-{path.split("/")[-1]}.{stamp}.bak'
shutil.copy(path, backup)
snip_old = open(SNIPPET).read() if os.path.exists(SNIPPET) else None

def write_snippet():
    os.makedirs(os.path.dirname(SNIPPET), exist_ok=True)
    tmp = SNIPPET + '.new'
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o640)
    with os.fdopen(fd, 'w') as f:
        f.write(f'# Ask Claude: proves to the API that the identity headers came from nginx. Secret: keep this file private (640 root:www-data).\nproxy_set_header X-Tritorc-Proxy "{secret}";\n')
    try:
        gid = grp.getgrnam('www-data').gr_gid
    except KeyError:
        gid = 0
    os.chown(tmp, 0, gid); os.chmod(tmp, 0o640)
    os.replace(tmp, SNIPPET)

def rollback():
    shutil.copy(backup, path)
    if snip_old is None:
        if os.path.exists(SNIPPET): os.remove(SNIPPET)
    else:
        open(SNIPPET, 'w').write(snip_old)

write_snippet()
open(path, 'w').write(src[:a] + block + src[b:])
t = subprocess.run(['nginx', '-t'], capture_output=True, text=True)
if t.returncode != 0:
    rollback()
    sys.exit(f'nginx -t failed, restored {path} and the snippet:\n{t.stderr}')
print(f'{path}: Ask Claude identity headers added; secret in {SNIPPET} (backup of the site file: {backup})')
