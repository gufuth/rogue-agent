# Evidence for building a userscript or extension against a site. Read-only:
# one GET of the page (plus /robots.txt) and one headless page load in a fresh
# temporary profile (a signed-out visitor). No clicks, no forms, no sign-in.
# Saves server.html, rendered.html, network.txt and report.json to -OutDir and
# prints the report. Use -File to analyse a page the user saved instead.
param(
	[string]$Url,
	[string]$File,
	[string]$OutDir = '.\site-analysis',
	[int]$BudgetMs = 8000
)
. "$PSScriptRoot\web-common.ps1"

if (-not $Url -and -not $File) { Write-WebResult @{ ok = $false; error = 'Give -Url <https://...> or -File <saved.html>.' } $false }
if ($Url -and $Url -notmatch '^https?://') { Write-WebResult @{ ok = $false; error = 'Url must start with http:// or https://' } $false }
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$OutDir = (Resolve-Path -LiteralPath $OutDir).Path
$report = [ordered]@{ ok = $true; source = $(if ($Url) { $Url } else { (Resolve-Path -LiteralPath $File).Path }); outDir = $OutDir }

$serverHtml = ''
if ($Url) {
	try {
		$resp = Invoke-WebRequest -Uri $Url -UseBasicParsing -MaximumRedirection 5 -TimeoutSec 30
		$serverHtml = [string]$resp.Content
		$h = $resp.Headers
		function HeaderOf([string]$n) { $v = $h[$n]; if ($v -is [array]) { return ($v -join ', ') } return $v }
		$cookieNames = @()
		foreach ($c in @($h['Set-Cookie'])) { if ($c) { foreach ($part in ($c -split ',(?=\s*[^;,=\s]+=)')) { $cookieNames += ($part.Trim() -split '=', 2)[0] } } }
		$csp = HeaderOf 'Content-Security-Policy'
		$cspDirectives = [ordered]@{}
		if ($csp) { foreach ($d in ($csp -split ';')) { $t = $d.Trim(); if ($t) { $k, $v = $t -split '\s+', 2; $cspDirectives[$k] = $v } } }
		$scriptSrc = if ($cspDirectives.Contains('script-src')) { $cspDirectives['script-src'] } elseif ($cspDirectives.Contains('default-src')) { $cspDirectives['default-src'] } else { $null }
		$report.http = [ordered]@{
			status = [int]$resp.StatusCode
			contentType = HeaderOf 'Content-Type'
			server = HeaderOf 'Server'
			poweredBy = HeaderOf 'X-Powered-By'
			csp = $(if ($csp -and $csp.Length -gt 1500) { $csp.Substring(0, 1500) + ' ...(cut)' } else { $csp })
			cspReportOnly = HeaderOf 'Content-Security-Policy-Report-Only'
			cspNotes = @(
				$(if (-not $csp) { 'No CSP header: inline scripts, bookmarklets and @grant none page injection work.' }),
				$(if ($scriptSrc -and $scriptSrc -notmatch "'unsafe-inline'") { "script-src blocks inline scripts: bookmarklets and page-world <script> injection may fail; userscript managers inject around it in most cases." }),
				$(if ($scriptSrc -and $scriptSrc -notmatch "'unsafe-eval'") { 'script-src blocks eval (never needed; just do not use it).' }),
				$(if ($cspDirectives.Contains('connect-src')) { "connect-src limits page fetch() to $(@($cspDirectives['connect-src'] -split '\s+').Count) sources (first: $((@($cspDirectives['connect-src'] -split '\s+') | Select-Object -First 6) -join ' ')). Use GM_xmlhttpRequest (+@connect) or the extension service worker for other hosts." })
			) | Where-Object { $_ }
			frameOptions = HeaderOf 'X-Frame-Options'
			cors = HeaderOf 'Access-Control-Allow-Origin'
			hsts = [bool](HeaderOf 'Strict-Transport-Security')
			cookieNames = @($cookieNames | Select-Object -Unique)
			rateLimitHeaders = @($h.Keys | Where-Object { $_ -match '(?i)ratelimit|retry-after' })
		}
	} catch {
		$report.http = @{ error = "GET failed: $_" }
	}
	try {
		$base = [System.Uri]$Url
		$robots = Invoke-WebRequest -Uri ("{0}://{1}/robots.txt" -f $base.Scheme, $base.Authority) -UseBasicParsing -TimeoutSec 15
		$report.robotsDisallow = @(([string]$robots.Content -split "`r?`n") | Where-Object { $_ -match '^\s*Disallow:\s*\S' } | Select-Object -First 25)
	} catch { $report.robotsDisallow = 'no robots.txt' }
} else {
	$serverHtml = Get-Content -LiteralPath $File -Raw -Encoding UTF8
}
[System.IO.File]::WriteAllText((Join-Path $OutDir 'server.html'), $serverHtml, (New-Object System.Text.UTF8Encoding $false))

# Rendered DOM (after JavaScript) and the requests the page made.
$netLog = Join-Path $OutDir 'netlog.json'
$target = if ($Url) { $Url } else { ConvertTo-FileUrl $File }
$rendered = ''
try {
	# A saved page may hold the user's signed-in content: load it offline.
	$dump = Invoke-HeadlessDump -Url $target -BudgetMs $BudgetMs -NetLogPath $netLog -Offline:([bool]$File)
	$rendered = $dump.Dom
	$report.browser = $dump.Browser
} catch { $report.renderError = "$_" }
[System.IO.File]::WriteAllText((Join-Path $OutDir 'rendered.html'), $rendered, (New-Object System.Text.UTF8Encoding $false))

$requests = @()
$pageHostEarly = if ($Url) { ([System.Uri]$Url).Host } else { '' }
if (Test-Path -LiteralPath $netLog) {
	$raw = Get-Content -LiteralPath $netLog -Raw
	$vendorNoise = '(?i)(^|\.)(edge\.microsoft\.com|msedge\.net|smartscreen\.microsoft\.com|skype\.com|measure\.office\.net|bing\.com|gvt1\.com|googleapis\.com/chrome|clients\d*\.google\.com|update\.googleapis\.com|safebrowsing\.googleapis\.com|edge\.skype\.com|office\.com|office\.net|microsoft\.com|nelreports\.net|msn\.com)$'
	$requests = @([regex]::Matches($raw, '"url":"(https?://[^"]+)"') | ForEach-Object { $_.Groups[1].Value } |
		Where-Object { $hn = ([System.Uri]$_).Host; -not ($hn -match $vendorNoise) -or ($pageHostEarly -and ($hn -eq $pageHostEarly -or $hn.EndsWith('.' + $pageHostEarly))) } | Select-Object -Unique)
	Remove-Item -LiteralPath $netLog -Force -ErrorAction SilentlyContinue
}
$requests | Set-Content -LiteralPath (Join-Path $OutDir 'network.txt') -Encoding UTF8
$pageHost = if ($Url) { ([System.Uri]$Url).Host } else { '' }
$report.network = [ordered]@{
	requestCount = $requests.Count
	apiCandidates = @($requests | Where-Object { $_ -match '(?i)/api/|graphql|\.json(\?|$)|/v\d+/|/ajax/|/rest/|/_next/data/|/wp-json/' } | Select-Object -First 40)
	thirdPartyHosts = @($requests | ForEach-Object { ([System.Uri]$_).Host } | Where-Object { $pageHost -and $_ -ne $pageHost -and -not $_.EndsWith('.' + $pageHost) } | Select-Object -Unique | Select-Object -First 30)
	note = 'URLs only (the headless load does not keep response bodies). Open a candidate with fetch_web_content to see its JSON.'
}

function Count([string]$Html, [string]$Pattern) { return ([regex]::Matches($Html, $Pattern)).Count }
function Sample([string]$Html, [string]$Pattern, [int]$Max = 15) { return @([regex]::Matches($Html, $Pattern) | ForEach-Object { $_.Groups[1].Value } | Select-Object -Unique | Select-Object -First $Max) }
$dom = if ($rendered) { $rendered } else { $serverHtml }
$text = { param($x) ([regex]::Replace([regex]::Replace($x, '(?is)<(script|style)[^>]*>.*?</\1>', ''), '<[^>]+>', ' ') -replace '\s+', ' ').Trim().Length }
$serverText = & $text $serverHtml
$renderedText = & $text $rendered

$classTokens = @([regex]::Matches($dom, '\bclass="([^"]*)"') | ForEach-Object { $_.Groups[1].Value -split '\s+' } | Where-Object { $_ })
$hashed = @($classTokens | Where-Object { $_ -match '^(css|sc|jsx|emotion|styled)-(?=[A-Za-z]*\d)[A-Za-z0-9]{4,}$|^_(?=[A-Za-z]*\d)[A-Za-z0-9]{5,}$|^[A-Za-z]+_[A-Za-z]+__[A-Za-z0-9_-]{5,}$|^(?=[a-z]*\d)[a-z0-9]{6,8}$' })
$ids = Sample $dom '\bid="([^"]+)"' 40
$frameworks = @(
	$(if ($dom -match '__NEXT_DATA__|/_next/') { 'Next.js (React)' }),
	$(if ($dom -match '__NUXT__|/_nuxt/') { 'Nuxt (Vue)' }),
	$(if ($dom -match 'data-reactroot|data-reactid|__REACT|react-dom|<react-app|<react-partial') { 'React' }),
	$(if ($dom -match '\sdata-v-[0-9a-f]{6,}') { 'Vue' }),
	$(if ($dom -match '\sng-version=|_ngcontent-') { 'Angular' }),
	$(if ($dom -match 'class="[^"]*svelte-[a-z0-9]+') { 'Svelte' }),
	$(if ($dom -match 'wp-content|wp-json') { 'WordPress' }),
	$(if ($dom -match 'cdn\.shopify\.com|Shopify\.') { 'Shopify' })
) | Where-Object { $_ }
$report.framework = [string[]]@($frameworks)
$report.spa = [ordered]@{
	serverTextChars = $serverText
	renderedTextChars = $renderedText
	contentAddedByJavaScript = (($renderedText - $serverText) -gt 100 -and $renderedText -gt ($serverText * 1.5))
	advice = 'If content is added by JavaScript or a framework is listed, wait for elements (MutationObserver) and re-run on URL changes.'
}
$report.embeddedData = [ordered]@{
	nextData = [bool]($dom -match 'id="__NEXT_DATA__"')
	nuxtState = [bool]($dom -match 'window\.__NUXT__')
	otherState = @(Sample $dom '(window\.__[A-Z_]+__)\s*=' 10)
	jsonLd = Count $dom 'type="application/ld\+json"'
	advice = 'Embedded JSON usually holds the same data as the page, with stable field names. Prefer reading it over scraping text.'
}
$report.selectors = [ordered]@{
	dataTestIds = Count $dom '\bdata-(testid|test-id|test|qa|cy)="'
	dataTestIdSamples = [string[]]@(Sample $dom '\bdata-(?:testid|test-id|test|qa|cy)="([^"]+)"')
	ariaLabels = Count $dom '\baria-label="'
	ariaLabelSamples = [string[]]@(Sample $dom '\baria-label="([^"]+)"' 12)
	roles = Count $dom '\brole="'
	idsReadable = @($ids | Where-Object { $_ -notmatch '[0-9a-f]{6,}|^:r|^_R_|\d{3,}' } | Select-Object -First 20)
	idsGenerated = @($ids | Where-Object { $_ -match '[0-9a-f]{6,}|^:r|^_R_|\d{3,}' }).Count
	classTokens = $classTokens.Count
	hashedClassTokens = $hashed.Count
	hashedClassSamples = @($hashed | Select-Object -Unique | Select-Object -First 8)
	advice = 'Use data-testid / aria-label / readable ids / semantic tags. Never the hashed classes listed here.'
}
$report.structure = [ordered]@{
	iframes = @(Sample $dom '<iframe[^>]+src="([^"]+)"' 15)
	customElements = @(Sample $dom '<([a-z][a-z0-9]*-[a-z0-9-]+)[\s>]' 20)
	declarativeShadowRoots = Count $dom '<template[^>]+shadowrootmode='
	shadowNote = 'Custom elements may hide content in shadow roots, which are not in rendered.html. Check with element.shadowRoot in a test, or browser screenshot.'
	forms = Count $dom '<form\b'
	passwordFields = Count $dom 'type="password"'
}
$report.files = [ordered]@{ server = 'server.html'; rendered = 'rendered.html'; network = 'network.txt'; report = 'report.json' }
$json = $report | ConvertTo-Json -Depth 8
[System.IO.File]::WriteAllText((Join-Path $OutDir 'report.json'), $json, (New-Object System.Text.UTF8Encoding $false))
$json
exit 0
