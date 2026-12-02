#!/usr/bin/env python3
"""Switch one nginx site from the shared password prompt to the TRITORC sign-in service.
   usage: patch-nginx.py <nginx-site-file> <seo|social>
   Safe to re-run; keeps a backup; restores it if `nginx -t` fails."""
import re, shutil, subprocess, sys, time

path, site = sys.argv[1], sys.argv[2]
src = open(path).read()
if '/_auth' in src:
    print(f'{path}: already uses the sign-in service'); sys.exit(0)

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

block = re.sub(r'^[ \t]*auth_basic[^\n]*\n', '', block, flags=re.M)   # auth_basic and auth_basic_user_file
auth = f'''
    # --- TRITORC sign-in (see /opt/tritorc/auth) ---
    auth_request /_auth;
    error_page 401 = @login;
    error_page 403 = @denied;
    auth_request_set $t_login $upstream_http_x_user_login;
    auth_request_set $t_name  $upstream_http_x_user_name;
    auth_request_set $t_role  $upstream_http_x_user_role;
    location = /_auth {{
        internal;
        auth_request off;
        proxy_pass http://127.0.0.1:8791/verify?site={site};
        proxy_pass_request_body off;
        proxy_set_header Content-Length "";
        proxy_set_header X-Original-URI $request_uri;
    }}
    location /auth/ {{
        auth_request off;
        proxy_pass http://127.0.0.1:8791/;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }}
    location @login {{ return 302 /auth/login?next=$uri; }}
    location @denied {{ return 302 /auth/denied; }}
    # -----------------------------------------------
'''
m = re.search(r'^[ \t]*server_name[^\n]*\n', block, flags=re.M)
block = block[:m.end()] + auth + block[m.end():]
if site == 'social':   # pass who is signed in to the app (it makes viewers read-only)
    block = re.sub(r'([ \t]*)(proxy_pass http://127\.0\.0\.1:3100;)',
                   r'\1\2\n\1proxy_set_header X-Tritorc-User $t_login;\n\1proxy_set_header X-Tritorc-Role $t_role;', block, count=1)

backup = f'/root/nginx-{path.split("/")[-1]}.{time.strftime("%Y%m%d%H%M%S")}.bak'
shutil.copy(path, backup)
open(path, 'w').write(src[:a] + block + src[b:])
t = subprocess.run(['nginx', '-t'], capture_output=True, text=True)
if t.returncode != 0:
    shutil.copy(backup, path)
    sys.exit(f'nginx -t failed, restored {path}:\n{t.stderr}')
print(f'{path}: now uses the sign-in service (backup: {backup})')
