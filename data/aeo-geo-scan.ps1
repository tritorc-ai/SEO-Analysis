# AEO / GEO scan ONLY. Adds AEO and GEO scores to the pages already in Atlas, and changes nothing else.
#   - Does NOT re-score crawlability, meta, content, links, schema or other, and does not touch your existing issues
#     (it only adds/updates two site-wide issues: "AI crawlers blocked in robots.txt" and "No llms.txt file").
#   - Page list: the pages in crawl_audit.csv (the same pages your current scores are for); if that file is missing, the page registry in tritorc_data.json.
#   - Writes aeo_geo.csv next to this script, then updates only scores.aeo, scores.geo and signals on the latest page_audits run in Atlas.
# Usage:   powershell -NoProfile -ExecutionPolicy Bypass -File .\aeo-geo-scan.ps1
# Options: -SkipLoad  (scan and write aeo_geo.csv only, nothing is sent to Atlas)    -Limit 50  (try a few pages first)    -DelayMs 250
param(
  [string]$SiteId = 'tritorc',
  [int]$Limit = 5000,
  [int]$DelayMs = 250,
  [string]$Brand = 'TRITORC',
  [switch]$SkipLoad
)
$ErrorActionPreference = 'Continue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$dir = $PSScriptRoot
$agent = 'TRITORC-SEO-Audit/1.0'
$aiFile = Join-Path $dir 'ai-signals.ps1'
if (-not (Test-Path $aiFile)) { throw 'ai-signals.ps1 must be in the same folder as this script.' }
. $aiFile

# ---- site + page list ----
$site = 'https://www.tritorc.com'
$dataFile = Join-Path $dir 'tritorc_data.json'
if (Test-Path $dataFile) { $ms = [regex]::Match((Get-Content $dataFile -Raw -Encoding UTF8), '"data":\{"demo":(?:true|false),"site":"([^"]+)"'); if ($ms.Success) { $site = $ms.Groups[1].Value.TrimEnd('/') } }
$paths = @()
$auditCsv = Join-Path $dir 'crawl_audit.csv'
if (Test-Path $auditCsv) { $paths = @(Import-Csv $auditCsv -Encoding UTF8 | ForEach-Object { $_.url } | Where-Object { $_ -match '^/' } | Select-Object -Unique) }
elseif (Test-Path $dataFile) {
  $mr = [regex]::Match((Get-Content $dataFile -Raw -Encoding UTF8), '"reg":"((?:[^"\\]|\\.)*)"')
  if ($mr.Success) { $paths = @(([regex]::Unescape($mr.Groups[1].Value) -split "`n") | ForEach-Object { ($_.Trim() -split ',')[0].Trim() } | Where-Object { $_ -match '^/' -and $_ -notmatch '\s|%20' } | Select-Object -Unique) }
}
# plus every page in the website's sitemap (new pages have no traffic, so they are in no list yet)
$smFile = Join-Path $dir 'sitemap-pages.ps1'
if (Test-Path $smFile) { . $smFile; $have = @{}; foreach ($q in $paths) { $have[$q.TrimEnd('/')] = 1 }; $add = @(Get-SitemapPaths $site | Where-Object { -not $have.ContainsKey($_.TrimEnd('/')) }); if ($add.Count) { Write-Host "Sitemap: $($add.Count) more pages that were not in your list"; $paths = @($paths) + $add } }
if (-not $paths.Count) { throw 'No pages found. Put crawl_audit.csv (or tritorc_data.json) in this folder.' }
$paths = @($paths | Select-Object -First $Limit)
Write-Host "Site: $site   Pages to scan for AEO / GEO: $($paths.Count)   (nothing else is re-scored)"

# ---- scan ----
$rows = New-Object System.Collections.ArrayList; $skipped = 0; $n = 0; $clear = New-Object System.Collections.ArrayList
foreach ($p in $paths) {
  $n++
  $status = 0; $html = ''
  try { $r = Invoke-WebRequest -Uri ($site + [Uri]::EscapeUriString($p)) -UseBasicParsing -UserAgent $agent -TimeoutSec 30 -MaximumRedirection 5; $status = [int]$r.StatusCode; $html = [string]$r.Content } catch { $status = 0 }
  if ($status -eq 200 -and $html) {
    try { $ai = Get-AiSignals -Html $html -Brand $Brand -SiteHost ([Uri]$site).Host; if ($ai.skip) { [void]$clear.Add($p); continue }; [void]$rows.Add([pscustomobject]@{ url = $p; aeo = $ai.aeo; geo = $ai.geo; aisig = $ai.sig }) } catch { $skipped++ }
  } else { $skipped++ }
  if ($n % 25 -eq 0 -or $n -eq $paths.Count) { Write-Host ("  {0} / {1} pages   scored {2}   skipped {3} (could not be read)" -f $n, $paths.Count, $rows.Count, $skipped) }
  Start-Sleep -Milliseconds $DelayMs
}
$sb = New-Object System.Text.StringBuilder
[void]$sb.AppendLine('url,aeo,geo,aisig')
foreach ($r in $rows) { [void]$sb.AppendLine((('"' + $r.url.Replace('"', "'") + '"'), $r.aeo, $r.geo, ('"' + $r.aisig + '"')) -join ',') }
$csv = Join-Path $dir 'aeo_geo.csv'
[IO.File]::WriteAllText($csv, $sb.ToString(), (New-Object System.Text.UTF8Encoding($false)))
Write-Host "Saved $csv"
Write-Host "Not scored because the page says Not Found or has almost no text: $($clear.Count) (their old AEO/GEO scores, if any, are removed)"
if ($rows.Count) {
  $am = [math]::Round((($rows | Measure-Object aeo -Average).Average) * 100); $gm = [math]::Round((($rows | Measure-Object geo -Average).Average) * 100)
  Write-Host "Average AEO $am / 100, average GEO $gm / 100 over $($rows.Count) pages"
}

# ---- site-wide checks (robots.txt AI bots, llms.txt) ----
$aiSite = Get-AiSite $site $agent
Write-Host ("robots.txt read: {0}   AI bots blocked: {1}   llms.txt present: {2}" -f $aiSite.robotsOk, $(if ($aiSite.blocked.Count) { $aiSite.blocked -join ', ' } else { 'none' }), $aiSite.llms)

if ($SkipLoad) { Write-Host 'SkipLoad: nothing was sent to Atlas.'; return }
if (-not $rows.Count) { throw 'No pages were scored, so nothing will be loaded.' }

# ---- load into Atlas: only scores.aeo, scores.geo, signals (page_audits) and the two AI issues ----
$cfg = @{}
Get-Content (Join-Path $dir '.env') -Encoding UTF8 | ForEach-Object { if ($_ -match '^\s*([A-Z_]+)\s*=\s*(.*?)\s*$' -and $_ -notmatch '^\s*#') { $cfg[$Matches[1]] = $Matches[2].Trim('"').Trim("'") } }
$uri = $cfg['MONGODB_URI']; $dbName = if ($cfg['MONGODB_DB']) { $cfg['MONGODB_DB'] } else { 'tritorc_seo' }
if (-not $uri -or $uri -notmatch '^mongodb(\+srv)?://') { throw 'The .env file does not contain a valid MONGODB_URI.' }
$m = [regex]::Match($uri, '^(mongodb(?:\+srv)?://)([^:/@]*):(.*)@([^/@?]+)(/[^?]*)?(\?.*)?$')
if ($m.Success) { $pw = $m.Groups[3].Value; if ($pw -notmatch '%[0-9A-Fa-f]{2}') { $pw = [Uri]::EscapeDataString($pw) }; $uri = $m.Groups[1].Value + $m.Groups[2].Value + ':' + $pw + '@' + $m.Groups[4].Value + $m.Groups[5].Value + $m.Groups[6].Value }
$sh = (Get-ChildItem (Join-Path $dir 'mongo_tools\mongosh') -Recurse -Filter mongosh.exe | Select-Object -First 1).FullName
if (-not $sh) { throw 'mongosh.exe was not found in mongo_tools\mongosh (it is the same tool load-to-atlas.ps1 uses).' }

function ParseSig($s) { $o = [ordered]@{ aeo = [ordered]@{}; geo = [ordered]@{} }; foreach ($kv in ("$s" -split ';')) { $q = $kv -split '=', 2; if ($q.Count -eq 2 -and $q[0].Length -gt 2) { $g = if ($q[0].StartsWith('a_')) { 'aeo' } else { 'geo' }; $o[$g][$q[0].Substring(2)] = ($q[1] -eq '1') } }; return $o }
$data = @($rows | ForEach-Object { [ordered]@{ path = $_.url; aeo = [double]$_.aeo; geo = [double]$_.geo; signals = (ParseSig $_.aisig) } })
$siteChecks = [ordered]@{
  robots = [ordered]@{ checked = [bool]$aiSite.robotsOk; blocked = @($aiSite.blocked); evidence = $(if ($aiSite.blocked.Count) { 'robots.txt blocks: ' + ($aiSite.blocked -join ', ') + '. Site-wide.' } else { '' }) }
  llms   = [ordered]@{ checked = [bool]$aiSite.llmsChecked; present = [bool]$aiSite.llms; evidence = "$site/llms.txt is missing or empty. Site-wide." }
}
$js = @"
const siteId = $(ConvertTo-Json $SiteId -Compress);
const rows = $(ConvertTo-Json -InputObject $data -Depth 8 -Compress);
const clear = $(ConvertTo-Json -InputObject @($clear) -Compress);
const sc = $(ConvertTo-Json -InputObject $siteChecks -Depth 6 -Compress);
const d = db.getSiblingDB($(ConvertTo-Json $dbName -Compress));
const last = d.page_audits.find({ siteId }).sort({ runId: -1 }).limit(1).toArray()[0];
if (!last) { print('No page_audits found for ' + siteId + ' in Atlas. Run refresh-all.ps1 once first.'); quit(1); }
const runId = last.runId;
let matched = 0, modified = 0;
for (let i = 0; i < rows.length; i += 400) {
  const res = d.page_audits.bulkWrite(rows.slice(i, i + 400).map(r => ({ updateOne: { filter: { siteId, runId, path: r.path }, update: { `$set: { 'scores.aeo': r.aeo, 'scores.geo': r.geo, signals: r.signals } } } })), { ordered: false });
  matched += res.matchedCount; modified += res.modifiedCount;
}
let cleared = 0;
for (let i = 0; i < clear.length; i += 400) {
  const res = d.page_audits.bulkWrite(clear.slice(i, i + 400).map(p => ({ updateOne: { filter: { siteId, runId, path: p }, update: { `$unset: { 'scores.aeo': '', 'scores.geo': '', signals: '' } } } })), { ordered: false });
  cleared += res.matchedCount;
}
print('Latest crawl run in Atlas: ' + runId);
if (clear.length) print('Not-found or empty pages cleared: ' + cleared);
print('Pages updated with AEO / GEO: ' + matched + ' of ' + rows.length + (matched < rows.length ? '  (' + (rows.length - matched) + ' were not in that crawl run and were skipped)' : ''));
const now = new Date();
function site(type, problem, severity, evidence, fix, owner) {
  const f = { siteId, type, path: '/' };
  if (problem) {
    d.issues.updateOne(f, { `$set: { severity, status: 'Open', owner, evidence, fix, lastSeen: now, resolvedAt: null }, `$setOnInsert: { issueKey: 'AI-' + type.replace(/[^A-Za-z]/g, '').slice(0, 14).toUpperCase(), firstSeen: now } }, { upsert: true });
    print('Site-wide issue open: ' + type);
  } else {
    const r = d.issues.updateMany({ ...f, status: { `$ne: 'Resolved' } }, { `$set: { status: 'Resolved', lastSeen: now, resolvedAt: now } });
    if (r.modifiedCount) print('Site-wide issue resolved: ' + type);
  }
}
if (sc.robots.checked) site('AI crawlers blocked in robots.txt', sc.robots.blocked.length > 0, 'Warning', sc.robots.evidence, 'Remove the Disallow rule for these bots if you want AI answers to be able to cite TRITORC', 'Web dev');
if (sc.llms.checked) site('No llms.txt file', !sc.llms.present, 'Notice', sc.llms.evidence, 'Add a short llms.txt that lists your key pages for AI tools', 'SEO');
print('Done. Only scores.aeo, scores.geo, signals and the two site-wide AI issues were written.');
"@
$tmp = Join-Path $dir 'aeo_geo_update.js'
[IO.File]::WriteAllText($tmp, $js, (New-Object System.Text.UTF8Encoding($false)))
try {
  Write-Host "Loading into Atlas (database '$dbName') ..."
  & $sh $uri --quiet --file $tmp 2>&1 | ForEach-Object { $_ -replace [regex]::Escape($uri), '[URI]' }
  if ($LASTEXITCODE -ne 0) { throw 'The Atlas update failed (see the message above).' }
} finally { Remove-Item $tmp -Force -ErrorAction SilentlyContinue }
Write-Host 'Reload the dashboard: the AEO & GEO tab now has scores.'
