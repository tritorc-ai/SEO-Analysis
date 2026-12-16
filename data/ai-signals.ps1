# AEO / GEO readiness checks, used by tritorc-crawler.ps1 (dot-sourced).
# Works on the raw HTML only (no JavaScript is run), so a page that builds its content in the browser can score lower than it looks.
#   AEO = Answer Engine Optimization : is the page easy to lift an answer from (featured snippet, People also ask, voice, AI answer boxes)?
#   GEO = Generative Engine Optimization : does the page give AI tools clear, trustworthy facts about the brand to quote?
# The weights below must match AISIG in dashboard/TRITORC_Website_SEO_Dashboard.html (it shows the same checks and their meaning).

$script:AiBots = @('gptbot', 'oai-searchbot', 'chatgpt-user', 'google-extended', 'perplexitybot', 'claudebot', 'claude-web', 'anthropic-ai', 'ccbot')

function Get-WordCount([string]$t) { if (-not $t) { return 0 }; ([regex]::Matches($t, "[\p{L}\p{N}']+")).Count }
function Strip-Tags([string]$h) { if (-not $h) { return '' }; $t = ($h -replace '<[^>]+>', ' ') -replace '\s+', ' '; return ([System.Net.WebUtility]::HtmlDecode($t)).Trim() }

# Returns @{ aeo = 0..1; geo = 0..1; sig = 'a_qHead=1;a_shortAns=0;...;g_brand=1;...' }
function Get-AiSignals([string]$Html, [string]$Brand, [string]$SiteHost) {
  $main = $Html -replace '(?is)<(script|style|noscript|svg|head|nav|footer|header|aside)\b.*?</\1>', ' '
  $plain = Strip-Tags $main
  # Soft-404 or empty pages (the server says 200 but the page says "Not found", or there is almost no text) are not scored: a score would be meaningless.
  $ttl = [regex]::Match($Html, '<title[^>]*>(.*?)</title>', 'IgnoreCase,Singleline').Groups[1].Value
  $h1t = [regex]::Match($main, '<h1\b[^>]*>(.*?)</h1>', 'IgnoreCase,Singleline').Groups[1].Value
  if ((Strip-Tags ("$ttl $h1t")) -match '(?i)\b(page not found|blog not found|not found|404|does not exist|no longer available)\b' -or (Get-WordCount $plain) -lt 30) { return @{ aeo = $null; geo = $null; sig = ''; skip = $true } }
  $ld = ''
  foreach ($b in [regex]::Matches($Html, '<script[^>]*type=["'']application/ld\+json["''][^>]*>(.*?)</script>', 'IgnoreCase,Singleline')) { $ld += ' ' + $b.Groups[1].Value }

  # ---- AEO ----
  $qHead = $false; $shortAns = $false
  foreach ($h in [regex]::Matches($main, '<h([2-4])\b[^>]*>(.*?)</h\1>', 'IgnoreCase,Singleline')) {
    $t = Strip-Tags $h.Groups[2].Value
    if ($t -match '\?\s*$' -or $t -match '^(what|how|why|when|where|which|who|can|could|does|do|is|are|should|will|whats)\b') {
      $qHead = $true
      $after = $main.Substring($h.Index + $h.Length, [math]::Min(2500, $main.Length - $h.Index - $h.Length))
      $pm = [regex]::Match($after, '<(p|dd)\b[^>]*>(.*?)</\1>', 'IgnoreCase,Singleline')
      if ($pm.Success) { $w = Get-WordCount (Strip-Tags $pm.Groups[2].Value); if ($w -ge 15 -and $w -le 80) { $shortAns = $true } }
    }
  }
  $faqSchema = ($ld -match '(FAQPage|HowTo|QAPage)')
  $liCount = ([regex]::Matches($main, '<li\b', 'IgnoreCase')).Count
  $tables = ([regex]::Matches($main, '<table\b', 'IgnoreCase')).Count
  $lists = ($liCount -ge 4 -or $tables -ge 1)
  $sections = (([regex]::Matches($main, '<h2\b', 'IgnoreCase')).Count -ge 3)
  $opening = $false
  $p1 = [regex]::Match($main, '<p\b[^>]*>(.*?)</p>', 'IgnoreCase,Singleline')
  while ($p1.Success) { $w = Get-WordCount (Strip-Tags $p1.Groups[1].Value); if ($w -ge 12) { $opening = ($w -le 70); break }; $p1 = $p1.NextMatch() }

  # ---- GEO ----
  $entity = ($ld -match '"@type"\s*:\s*\[?\s*"(Organization|LocalBusiness|Corporation|Product|Service|Article|BlogPosting|NewsArticle|Person)"')
  $brandOk = ($Brand -and $plain -match [regex]::Escape($Brand))
  $author = ($Html -match '<meta[^>]+name=["'']author["'']' -or $ld -match '"author"' -or $Html -match 'rel=["'']author["'']')
  $date = ($ld -match '"(datePublished|dateModified)"' -or $Html -match '<time\b' -or $Html -match 'article:(published|modified)_time')
  $trust = ($Html -match 'href=["''][^"'']*(about|contact|privacy|terms|certificat|accredit|quality)[^"'']*["'']')
  $unitN = ([regex]::Matches($plain, '\b\d+(?:[.,]\d+)?\s?(?:%|mm|cm|kg|nm|bar|psi|kn|mpa|years?|tons?|ft|hrs?|hours?|days?)\b', 'IgnoreCase')).Count
  $digitN = ([regex]::Matches($plain, '\b\d+(?:[.,]\d+)?\b')).Count
  $facts = ($unitN -ge 2 -or $digitN -ge 10)
  $sources = $false
  foreach ($m in [regex]::Matches($Html, '<a\b[^>]*href=["'']https?://([^/"'']+)[^"'']*["'']', 'IgnoreCase')) {
    $hst = $m.Groups[1].Value.ToLower()
    if ($SiteHost -and $hst -like "*$($SiteHost.ToLower().Replace('www.', ''))*") { continue }
    if ($hst -match '(facebook|twitter|x\.com|linkedin|instagram|youtube|wa\.me|whatsapp|tritorc)') { continue }
    $sources = $true; break
  }
  $sameAs = ($ld -match '"sameAs"')

  $a = [ordered]@{ qHead = $qHead; shortAns = $shortAns; faqSchema = $faqSchema; lists = $lists; sections = $sections; opening = $opening }
  $g = [ordered]@{ entitySchema = $entity; brand = [bool]$brandOk; author = $author; date = $date; trust = $trust; facts = $facts; sources = $sources; sameAs = $sameAs }
  $wa = @{ qHead = 0.20; shortAns = 0.20; faqSchema = 0.20; lists = 0.15; sections = 0.10; opening = 0.15 }
  $wg = @{ entitySchema = 0.20; brand = 0.10; author = 0.075; date = 0.075; trust = 0.15; facts = 0.15; sources = 0.10; sameAs = 0.15 }
  $sa = 0.0; foreach ($k in $a.Keys) { if ($a[$k]) { $sa += $wa[$k] } }
  $sg = 0.0; foreach ($k in $g.Keys) { if ($g[$k]) { $sg += $wg[$k] } }
  $sig = (($a.Keys | ForEach-Object { 'a_' + $_ + '=' + $(if ($a[$_]) { 1 } else { 0 }) }) + ($g.Keys | ForEach-Object { 'g_' + $_ + '=' + $(if ($g[$_]) { 1 } else { 0 }) })) -join ';'
  # (not [math]::Min(1, $x): PowerShell would pick the integer overload and round 0.65 up to 1)
  if ($sa -gt 1) { $sa = 1.0 }; if ($sg -gt 1) { $sg = 1.0 }
  return @{ aeo = [math]::Round([double]$sa, 2); geo = [math]::Round([double]$sg, 2); sig = $sig }
}

# Site-wide checks, run once per crawl: which AI crawlers robots.txt blocks, and whether /llms.txt exists.
function Get-AiSite([string]$Site, [string]$Agent) {
  $res = @{ robotsOk = $false; blocked = @(); llms = $false; llmsChecked = $false }
  try {
    $r = Invoke-WebRequest -Uri "$Site/robots.txt" -UseBasicParsing -UserAgent $Agent -TimeoutSec 20
    $res.robotsOk = $true; $agents = @(); $lastAgent = $false; $blocked = @{}
    foreach ($line in (([string]$r.Content) -split "`r?`n")) {
      $l = ($line -replace '#.*$', '').Trim(); if ($l -eq '') { continue }
      if ($l -match '^(?i)user-agent\s*:\s*(.+)$') { if (-not $lastAgent) { $agents = @() }; $agents += $Matches[1].Trim().ToLower(); $lastAgent = $true; continue }
      $lastAgent = $false
      if ($l -match '^(?i)disallow\s*:\s*/\s*$') { foreach ($a in $agents) { if ($script:AiBots -contains $a) { $blocked[$a] = 1 } } }
    }
    $res.blocked = @($blocked.Keys | Sort-Object)
  } catch {}
  try {
    $r2 = Invoke-WebRequest -Uri "$Site/llms.txt" -UseBasicParsing -UserAgent $Agent -TimeoutSec 20
    $c = [string]$r2.Content; $res.llmsChecked = $true
    $res.llms = ([int]$r2.StatusCode -eq 200 -and $c.Trim().Length -gt 20 -and $c -notmatch '^\s*<')
  } catch { try { if ([int]$_.Exception.Response.StatusCode -ge 400) { $res.llmsChecked = $true } } catch {} }
  return $res
}
