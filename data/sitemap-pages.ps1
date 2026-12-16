# Every page listed in the website's sitemap (used by tritorc-crawler.ps1 and aeo-geo-scan.ps1, so new pages are crawled before they have any traffic).
# Read-only: a few public GET requests. If the sitemap cannot be read, the callers just keep their own page list.
function Get-SitemapPaths([string]$Site, [string]$Agent = 'TRITORC-SEO-Audit/1.0') {
  function Read-Locs($u) { try { $c = [string](Invoke-WebRequest $u -UseBasicParsing -UserAgent $Agent -TimeoutSec 40).Content; return @([regex]::Matches($c, '<loc>\s*([^<\s]+)\s*</loc>') | ForEach-Object { $_.Groups[1].Value }) } catch { return @() } }
  $urls = @(); foreach ($t in (Read-Locs "$Site/sitemap.xml")) { if ($t -match '\.xml(\?|$)') { $urls += Read-Locs $t } else { $urls += $t } }
  $seen = @{}; $paths = @()
  foreach ($u in $urls) { try { $p = ([Uri]$u).AbsolutePath; if ($p.Length -gt 1) { $p = $p.TrimEnd('/') }; if ($p -match '^/' -and $p -notmatch '\s|%20' -and -not $seen.ContainsKey($p)) { $seen[$p] = 1; $paths += $p } } catch {} }
  return $paths
}
# Same group names the dashboard already uses
function Get-GroupOf([string]$Path) {
  $s = @($Path -split '/' | Where-Object { $_ })
  if ($s.Count -and $s[0] -match '^([a-z]{2}|gcc|casp|exports|en-us|de-en|en-gcc)$') { $s = @($s | Select-Object -Skip 1); if ($s.Count -and $s[0] -match '^[a-z]{2}$') { $s = @($s | Select-Object -Skip 1) } }
  $f = if ($s.Count) { $s[0] } else { '' }
  if ($f -match '^(lp|ppc|landing|landing-pages?|campaigns?|promo|promotions?|offers?|lead-gen)(-|$)') { return 'Lead gen' }
  if ($f -eq 'blog') { return 'Blog' }
  return 'Corporate'
}
