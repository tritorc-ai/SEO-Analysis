// HTML for the sign-in service. Same look as the dashboards (Inter, cool grey-blue, white rounded cards).
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const CSS = `
:root{--bg:#F4F6FB;--surface:#fff;--text:#172033;--muted:#64748B;--line:#E2E8F0;--brand:#2563EB;--soft:#DBEAFE;--bad:#DC2626;--good:#059669}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.5 Inter,"Segoe UI",Arial,sans-serif;min-height:100vh}
.wrap{max-width:420px;margin:0 auto;padding:56px 20px}.wide{max-width:1100px}
.logo{font:800 28px Inter,sans-serif;letter-spacing:-.04em;color:#D42426;margin-bottom:4px}
.card{background:var(--surface);border:1px solid var(--line);border-radius:16px;box-shadow:0 1px 2px rgba(16,24,40,.04),0 4px 14px rgba(16,24,40,.05);padding:24px}
h1{font-size:22px;margin:0 0 4px;letter-spacing:-.02em}h2{font-size:16px;margin:0 0 12px}.sub{color:var(--muted);font-size:13.5px;margin:0 0 16px}
label{display:block;font-size:12.5px;font-weight:600;color:var(--muted);margin:14px 0 5px}
input,select{width:100%;font:inherit;font-size:14.5px;padding:10px 14px;border:1px solid var(--line);border-radius:999px;background:#fff;color:var(--text);outline:none}
input:focus,select:focus{border-color:var(--brand);box-shadow:0 0 0 3px var(--soft)}
.btn{display:inline-block;font:inherit;font-weight:600;font-size:14px;padding:10px 20px;border:1px solid var(--brand);background:var(--brand);color:#fff;border-radius:999px;cursor:pointer;text-decoration:none}
.btn:hover{filter:brightness(1.08)}.btn.ghost{background:#fff;color:var(--text);border-color:var(--line)}.btn.ghost:hover{border-color:var(--brand);color:var(--brand);filter:none}.btn.danger{background:#fff;color:var(--bad);border-color:#FECACA}.btn.sm{padding:5px 12px;font-size:12.5px}
.full{width:100%;margin-top:20px}.err{background:#FEF2F2;color:#991B1B;border:1px solid #FECACA;border-radius:12px;padding:10px 14px;font-size:13.5px;margin-bottom:12px}.ok{background:#ECFDF5;color:#065F46;border:1px solid #A7F3D0;border-radius:12px;padding:10px 14px;font-size:13.5px}
.note{background:#FFF7ED;color:#9A3412;border:1px solid #FED7AA;border-radius:12px;padding:10px 14px;font-size:13.5px;margin-bottom:12px}
a{color:var(--brand)}.foot{text-align:center;color:var(--muted);font-size:12.5px;margin-top:18px}
table{width:100%;border-collapse:collapse;font-size:13.5px}th{text-align:left;font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);padding:8px;border-bottom:1px solid var(--line)}td{padding:10px 8px;border-bottom:1px solid var(--line);vertical-align:middle}
.pill{display:inline-block;font-size:11.5px;font-weight:600;padding:2px 10px;border-radius:999px;background:#F1F5F9;color:var(--muted);margin-right:4px}.pill.admin{background:#EDE9FE;color:#6D28D9}.pill.editor{background:var(--soft);color:#1D4ED8}.pill.off{background:#FCE7EF;color:#BE123C}.pill.new{background:#FFEDD5;color:#C2410C}
.row{display:flex;gap:12px;flex-wrap:wrap}.row>div{flex:1;min-width:200px}.top{display:flex;justify-content:space-between;align-items:center;margin-bottom:20px;gap:12px;flex-wrap:wrap}
.checks label{display:inline-flex;align-items:center;gap:6px;margin:6px 14px 0 0;font-weight:500;color:var(--text)}.checks input{width:auto}
.temp{font:600 20px ui-monospace,Consolas,monospace;background:#F8FAFC;border:1px dashed var(--brand);border-radius:12px;padding:12px 16px;letter-spacing:.04em;user-select:all;margin:10px 0}
dialog{border:1px solid var(--line);border-radius:16px;padding:24px;max-width:480px;width:calc(100% - 32px);box-shadow:0 20px 50px rgba(16,24,40,.25)}dialog::backdrop{background:rgba(15,23,42,.45)}
.acts{display:flex;gap:6px;flex-wrap:wrap}.small{font-size:12.5px;color:var(--muted)}
.pw{position:relative}.pw input{padding-right:46px}.pw input::-ms-reveal,.pw input::-ms-clear{display:none}
.eye{position:absolute;right:6px;top:50%;transform:translateY(-50%);display:flex;align-items:center;justify-content:center;width:34px;height:34px;padding:0;border:0;border-radius:999px;background:none;color:var(--muted);cursor:pointer}
.eye:hover{color:var(--brand);background:#F1F5F9}.eye:focus-visible{outline:none;box-shadow:0 0 0 3px var(--soft)}.eye .off{display:none}.eye[aria-pressed="true"] .on{display:none}.eye[aria-pressed="true"] .off{display:block}
`;
// Password field with an eye button that shows / hides what was typed.
const EYE_ON = '<svg class="on" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_OFF = '<svg class="off" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 19c-6.5 0-10-7-10-7a18.5 18.5 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c6.5 0 10 7 10 7a18.5 18.5 0 0 1-2.16 3.19"/><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/><path d="M1 1l22 22"/></svg>';
const pwField = (input) => `<div class="pw">${input}<button type="button" class="eye" aria-label="Show password" aria-pressed="false" title="Show password">${EYE_ON}${EYE_OFF}</button></div>`;
const EYE_JS = `<script>document.querySelectorAll('.pw .eye').forEach(function(b){b.addEventListener('click',function(){var i=b.parentNode.querySelector('input'),show=i.type==='password';i.type=show?'text':'password';b.setAttribute('aria-pressed',show);b.setAttribute('aria-label',show?'Hide password':'Show password');b.title=show?'Hide password':'Show password';i.focus()})});document.querySelectorAll('form').forEach(function(f){f.addEventListener('submit',function(){f.querySelectorAll('.pw input').forEach(function(i){i.type='password'})})});</script>`;
const FONT = '<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet">';
const ICON = "<link rel=\"icon\" type=\"image/svg+xml\" href=\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2064%2064%22%3E%3Crect%20width%3D%2264%22%20height%3D%2264%22%20rx%3D%2214%22%20fill%3D%22%23D42426%22%2F%3E%3Cpath%20d%3D%22M14%2016h36v10H37v24H27V26H14z%22%20fill%3D%22%23fff%22%2F%3E%3C%2Fsvg%3E\"><link rel=\"icon\" type=\"image/png\" sizes=\"32x32\" href=\"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAlUlEQVR42u2XMQ6AIAxFe5QOTc/FjUj0YCw9hQtHwGgwQXRwKNShJH9h4D+gTfpBiKERCnEU4iTERVmpno2tZ2sehDgPMO6Vq9cNIEww7hUuAJx087eXQKj/UowUYVDBfS5MMDQ/9W8AreUADqDeBduyPkyOvWlt6AAO4AAO4ADmANoTkflQaj6WmwcT82j2i3BqFs93oHJj/vC/AagAAAAASUVORK5CYII=\"><link rel=\"apple-touch-icon\" href=\"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAALQAAAC0CAYAAAA9zQYyAAAEbElEQVR42u3cMY7aQABAUY7gI1Agah/BF4hCnxQ+go/ATTgCR6Dd7SkjcQSa7Uks2ZIXETA29s7MvpG+lC7a8QsZzzC7OK7Wiy+sOK7W5b8/b4+r9aHpfFytL4qic+e5bZtnWXylqbn/wvy4WlfNBACRdofmWeepgV42P9jJQ/62nRoDy5hB1//17DxMXbWbclky1bLCkkJ9liR5yKAzn8ga+ImdhQZ6Y3dCI3dLNiGArv9l7T0Qvaj92E/rsWtlOxeaYkcknxt0aYmhiZcg5VygSxOumSqnBg2zgkYNs5JCDbOSQt13N8MLoEJ4UczHgs5szSmwLb1sDGiHJgrx8GUQ6I3JU6BtngWdWTcr8PV09gxo35pTDN/S6wU6N1mKpLwPaF/OV0yXBO6CLkySIqu4B9raWVGvpa9vZ5sgxdjyFujKxCjSqlugHXEr5iPxT6Bt1SmJLTzLDSW17LD3rKT2pFvQJkQptHCYoqQOWVyvUlLXtBbNL6o2GUqhrRdCJfViCLSSA+1mipK5yWLLTkkFtICWgJaAloAW0BLQEtDP9PH2fjHCGvUzARpooIEGGmigDaCBNoAGGmiggQYaaANooA2ggTaABhpooIEGGmgDaKANoIE2gAYaaKCBBhpoA2igDaCBNoAGGmiggQYaaANooA2ggTaABhpooIEGGmgD6JhA//nx83L69Tuo5h6h/fz1MwE6oeYe5hxooIEW0EADDTTQQAMNNNACGmigBTTQQAMNNNBAAw20gAYaaAENNNBAAw000EADLaCBBlpAAw000EADDTTQQAtooIEW0EADDTTQQAMNNNACGmigBTTQQAMNNNBAAw20gAYaaKCBBhpooIEGGmiggQbaJAANNNBAAw000EADLaCBBlpAAw000EADDTTQQAtooIEW0EADDTTQQAMNNNACGmigBTTQQAMNNNBAAw20gAYaaAENNNBAAw000EADLaCBBlpAAw000EADDTTQQAtooIHW+vLx9j5r5hxoAS2lA/psIpRI5xr0wUQokQ5AKznQWxOhRNrWoEsToUQqa9CFiVAiFTVoW3dKpUUL2ouhon8h7IKuTIgir+qCzk2IIi/vgq47mRRF2ql13AVt2aGolxvXoJcmRpG2vAW6bmdyFFm7ruFr0A5ZFN1hyj3Q9qQV3d7zI9C28BTVVt0j0NbSim7t/Ah05iaLQr6Z0hjtDbpuY+IUaJv/ub0Hum5v8hRY+3tmH4HOHIkrsCPubAzodtfDelohrJvzR177gHZNS0Fcr+pjtS9oqBU85mdBQ62gMQ8BDbWCxTwUdIvai6KmfAEsh9gcCrrd/bClpym25vKhLseAbvepHb7olYcm2RiTY0F3j8ktQTRmibF5hcVXgW4/rX1LT0O+NZe9yuErQXfX1i4JqM+X8/NX+5sCdPc6l09s3fpELqZyNyXo7m3yyo7It9+5qLq3s2MGfb0cqSxJvs2SoppiWRES6FvLkrL5peuHJrslce1OtM9t2zzL4itN/QXAySD0bSWbDgAAAABJRU5ErkJggg==\">";
const shell = (title, body, wide) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)} · TRITORC</title>${ICON}${FONT}<style>${CSS}</style></head><body><div class="wrap${wide ? ' wide' : ''}">${body}</div></body></html>`;

export function loginPage({ next, error, locked }) {
  return shell('Sign in', `
  <div class="logo">TRITORC</div>
  <p class="sub" style="margin-bottom:18px">Website &amp; social analytics</p>
  <form class="card" method="post" action="/auth/login" autocomplete="on">
    <h1>Sign in</h1><p class="sub">You stay signed in for about a day on this browser.</p>
    ${locked ? '<div class="err">Too many attempts. Please wait 15 minutes and try again.</div>' : error ? `<div class="err">${esc(error)}</div>` : ''}
    <input type="hidden" name="next" value="${esc(next)}">
    <label for="login">Email or username</label><input id="login" name="login" autocomplete="username" autocapitalize="none" required autofocus>
    <label for="pw">Password</label>${pwField('<input id="pw" name="password" type="password" autocomplete="current-password" required>')}
    <button class="btn full">Sign in</button>
  </form>
  <p class="foot">First time? Use the temporary password an administrator gave you. You will choose your own right after.</p>${EYE_JS}`);
}

export function changePwPage({ name, forced, next, minLen, error }) {
  return shell('Choose your password', `
  <div class="logo">TRITORC</div>
  <form class="card" method="post" action="/auth/change-password" style="margin-top:14px">
    <h1>${forced ? 'Choose your own password' : 'Change password'}</h1>
    <p class="sub">${forced ? `Welcome, ${esc(name)}. Your temporary password only works once: set a password of your own to continue.` : 'Use at least ' + minLen + ' characters.'}</p>
    ${error ? `<div class="err">${esc(error)}</div>` : ''}
    <input type="hidden" name="next" value="${esc(next)}">
    <label for="c">${forced ? 'Temporary password' : 'Current password'}</label>${pwField('<input id="c" name="current" type="password" autocomplete="current-password" required autofocus>')}
    <label for="n">New password (at least ${minLen} characters)</label>${pwField(`<input id="n" name="password" type="password" autocomplete="new-password" minlength="${minLen}" required>`)}
    <label for="n2">Repeat new password</label>${pwField(`<input id="n2" name="password2" type="password" autocomplete="new-password" minlength="${minLen}" required>`)}
    <button class="btn full">Save and continue</button>
  </form>
  ${forced ? '' : '<p class="foot"><a href="/">Back to the dashboard</a></p>'}${EYE_JS}`);
}

export function messagePage(title, text, extra = '') {
  return shell(title, `<div class="logo">TRITORC</div><div class="card" style="margin-top:14px"><h1>${esc(title)}</h1><p class="sub">${esc(text)}</p>${extra}</div>`);
}

export function adminPage({ me, name }) {
  return shell('Users', `
  <div class="top"><div><div class="logo" style="font-size:22px">TRITORC</div><h1>Users &amp; access</h1><p class="sub" style="margin:0">Signed in as ${esc(name)} (${esc(me)}). Add people, choose what they can open, and share a temporary password with them.</p></div>
    <div class="acts"><a class="btn ghost" href="/">Back to dashboards</a><a class="btn ghost" href="/auth/change-password">Change my password</a><form method="post" action="/auth/logout" style="display:inline"><button class="btn ghost">Sign out</button></form></div></div>
  <div class="card" style="margin-bottom:18px"><div class="top" style="margin-bottom:8px"><h2 style="margin:0">People</h2><button class="btn" id="add">+ Add user</button></div>
    <div style="overflow-x:auto"><table><thead><tr><th>Name</th><th>Login</th><th>Designation</th><th>Role</th><th>Dashboards</th><th>Status</th><th>Last sign-in</th><th></th></tr></thead><tbody id="rows"><tr><td colspan="8" class="small">Loading…</td></tr></tbody></table></div>
    <p class="small" style="margin-top:12px"><b>Admin</b>: everything, plus managing users. <b>Editor</b>: can change data (tags, links, imports) on the dashboards they can open. <b>Viewer</b>: view only.</p></div>

  <dialog id="dlg"><form method="dialog" id="f"><h2 id="dt">Add user</h2><div id="derr"></div>
    <div class="row"><div><label>Name</label><input id="fn" required maxlength="80"></div><div><label>Designation</label><input id="fd" maxlength="80" placeholder="e.g. Marketing manager"></div></div>
    <label>Login (email or username)</label><input id="fl" required autocapitalize="none">
    <label>Role</label><select id="fr"><option value="viewer">Viewer (view only)</option><option value="editor">Editor (can change data)</option><option value="admin">Admin (everything + users)</option></select>
    <label>Can open</label><div class="checks" id="fs"><label><input type="checkbox" value="seo" checked> SEO dashboard</label><label><input type="checkbox" value="social" checked> Social dashboard</label></div>
    <div class="acts" style="margin-top:20px"><button type="submit" class="btn" id="save">Save</button><button type="button" class="btn ghost" id="cancel">Cancel</button></div></form></dialog>
  <dialog id="tdlg"><h2 id="tt">Temporary password</h2><p class="sub" id="tp">Share this with the person. It works once; they choose their own password when they sign in. It is not shown again.</p><div class="temp" id="tv"></div><div class="acts"><button class="btn" id="copy">Copy</button><button class="btn ghost" id="tclose">Done</button></div></dialog>
<script>
const H={'Content-Type':'application/json','X-Requested-With':'tritorc'};
const $=s=>document.querySelector(s), e=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let USERS=[],ME='',EDIT=null;
const SITE={seo:'SEO',social:'Social'};
const fmt=d=>d?new Date(d).toLocaleString('en-IN',{day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}):'Never';
async function api(url,method,body){const r=await fetch(url,{method:method||'GET',headers:H,credentials:'same-origin',body:body?JSON.stringify(body):undefined});const j=await r.json().catch(()=>({}));if(!r.ok)throw new Error(j.error||'Something went wrong');return j}
async function load(){const j=await api('/auth/api/users');USERS=j.users;ME=j.me;render()}
function render(){$('#rows').innerHTML=USERS.map(u=>'<tr><td><b>'+e(u.name)+'</b></td><td>'+e(u.login)+'</td><td>'+e(u.designation)+'</td><td><span class="pill '+u.role+'">'+u.role+'</span></td><td>'+u.sites.map(s=>'<span class="pill">'+SITE[s]+'</span>').join('')+'</td><td>'+(u.active?(u.mustChange?'<span class="pill new">Temp password</span>':'<span class="pill">Active</span>'):'<span class="pill off">Disabled</span>')+'</td><td class="small">'+fmt(u.lastLoginAt)+'</td><td><div class="acts"><button class="btn ghost sm" data-a="edit" data-id="'+u.id+'">Edit</button><button class="btn ghost sm" data-a="reset" data-id="'+u.id+'">Reset password</button>'+(u.login===ME?'':'<button class="btn ghost sm" data-a="toggle" data-id="'+u.id+'">'+(u.active?'Disable':'Enable')+'</button><button class="btn danger sm" data-a="del" data-id="'+u.id+'">Delete</button>')+'</div></td></tr>').join('')||'<tr><td colspan="8" class="small">No users yet.</td></tr>'}
function openForm(u){EDIT=u;$('#dt').textContent=u?'Edit user':'Add user';$('#derr').innerHTML='';$('#fn').value=u?u.name:'';$('#fd').value=u?u.designation:'';$('#fl').value=u?u.login:'';$('#fl').disabled=!!u;$('#fr').value=u?u.role:'viewer';document.querySelectorAll('#fs input').forEach(c=>c.checked=u?u.sites.includes(c.value):true);syncRole();$('#dlg').showModal()}
function syncRole(){const a=$('#fr').value==='admin';document.querySelectorAll('#fs input').forEach(c=>{if(a)c.checked=true;c.disabled=a})}
$('#fr').onchange=syncRole;$('#add').onclick=()=>openForm(null);$('#cancel').onclick=()=>$('#dlg').close();
function showTemp(login,pw,title){$('#tt').textContent=title;$('#tp').textContent='Temporary password for '+login+'. Share it with them privately. It works once; they choose their own password when they sign in. It is not shown again.';$('#tv').textContent=pw;$('#tdlg').showModal()}
$('#copy').onclick=async()=>{try{await navigator.clipboard.writeText($('#tv').textContent);$('#copy').textContent='Copied'}catch{}};$('#tclose').onclick=()=>{$('#tdlg').close();$('#copy').textContent='Copy'};
$('#f').onsubmit=async ev=>{ev.preventDefault();const body={name:$('#fn').value,designation:$('#fd').value,role:$('#fr').value,sites:[...document.querySelectorAll('#fs input:checked')].map(c=>c.value)};try{if(EDIT){await api('/auth/api/users/'+EDIT.id,'PATCH',body);$('#dlg').close();await load()}else{body.login=$('#fl').value;const j=await api('/auth/api/users','POST',body);$('#dlg').close();await load();showTemp(j.user,j.tempPassword,'User created')}}catch(x){$('#derr').innerHTML='<div class="err">'+e(x.message)+'</div>'}};
$('#rows').onclick=async ev=>{const b=ev.target.closest('button');if(!b)return;const u=USERS.find(x=>x.id===b.dataset.id);try{if(b.dataset.a==='edit')openForm(u);else if(b.dataset.a==='reset'){if(confirm('Give '+u.name+' a new temporary password? They will be signed out and must choose a new password.')){const j=await api('/auth/api/users/'+u.id+'/reset','POST');await load();showTemp(j.user,j.tempPassword,'New temporary password')}}else if(b.dataset.a==='toggle'){await api('/auth/api/users/'+u.id,'PATCH',{active:!u.active});await load()}else if(b.dataset.a==='del'){if(confirm('Delete '+u.name+' ('+u.login+')? This cannot be undone.')){await api('/auth/api/users/'+u.id,'DELETE');await load()}}}catch(x){alert(x.message)}};
load().catch(x=>{$('#rows').innerHTML='<tr><td colspan="8"><div class="err">'+e(x.message)+'</div></td></tr>'});
</script>`, true);
}
