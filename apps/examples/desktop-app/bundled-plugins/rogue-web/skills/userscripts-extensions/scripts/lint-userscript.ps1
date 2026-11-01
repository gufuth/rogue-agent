# Lints a userscript: the ==UserScript== block, grants against the GM calls the
# code makes, and risky code. Prints JSON; exit 0 = no errors, 1 = errors.
param([Parameter(Mandatory)][string]$Script)
. "$PSScriptRoot\web-common.ps1"

if (-not (Test-Path -LiteralPath $Script)) { Write-WebResult @{ ok = $false; errors = @(@{ rule = 'file'; message = "File not found: $Script" }) } $false }
$source = Get-Content -LiteralPath $Script -Raw -Encoding UTF8
$errors = New-Object System.Collections.Generic.List[object]
$warnings = New-Object System.Collections.Generic.List[object]
function Add-Err([string]$Rule, [string]$Message) { $errors.Add([ordered]@{ rule = $Rule; message = $Message }) }
function Add-Warn([string]$Rule, [string]$Message) { $warnings.Add([ordered]@{ rule = $Rule; message = $Message }) }

$meta = Read-UserScriptMeta $source
if (-not $meta) {
	Add-Err 'no-metadata-block' 'No // ==UserScript== ... // ==/UserScript== block found.'
	Write-WebResult ([ordered]@{ ok = $false; script = $Script; errors = $errors; warnings = $warnings }) $false
}

# Code = everything after the block, with whole-line and block comments removed.
$code = $source.Substring($meta.End)
$code = [regex]::Replace($code, '(?s)/\*.*?\*/', '')
$code = [regex]::Replace($code, '(?m)^\s*//.*$', '')

$names = @(Get-MetaValues $meta 'name')
$versions = @(Get-MetaValues $meta 'version')
$matches_ = @(Get-MetaValues $meta 'match')
$includes = @(Get-MetaValues $meta 'include')
$grants = @(Get-MetaValues $meta 'grant')
$connects = @(Get-MetaValues $meta 'connect')
$requires = @(Get-MetaValues $meta 'require')
$runAts = @(Get-MetaValues $meta 'run-at')

if ($names.Count -eq 0 -or -not $names[0]) { Add-Err 'missing-name' '@name is required.' }
if (@(Get-MetaValues $meta 'namespace').Count -eq 0) { Add-Warn 'missing-namespace' '@namespace is missing; @name + @namespace identify the script for updates.' }
if (@(Get-MetaValues $meta 'description').Count -eq 0) { Add-Warn 'missing-description' '@description is missing.' }
if ($versions.Count -eq 0) { Add-Err 'missing-version' '@version is required (without it the script never updates).' }
elseif ($versions[0] -notmatch '^\d+(\.\d+)*[A-Za-z0-9.\-]*$') { Add-Err 'bad-version' "@version '$($versions[0])' should look like 1.2.3." }
if ($matches_.Count -eq 0 -and $includes.Count -eq 0) { Add-Err 'no-match' 'No @match: the script would run nowhere (or everywhere in some managers).' }
if ($includes.Count -gt 0 -and $matches_.Count -eq 0) { Add-Err 'include-instead-of-match' 'Use @match patterns (scheme://host/path); @include is the older, looser form.' }
foreach ($p in @($matches_ + $includes)) {
	if ($p -in @('*', '<all_urls>', '*://*/*', 'http*://*/*', 'http://*/*', 'https://*/*', '*://*') ) { Add-Warn 'broad-match' "Match '$p' runs on every site. Narrow it to the sites the feature needs." }
}
foreach ($r in $runAts) {
	if ($r -notin @('document-start', 'document-body', 'document-end', 'document-idle', 'context-menu')) { Add-Err 'bad-run-at' "@run-at '$r' is not a known value." }
}

# Grants vs use.
$noGrantNeeded = @('GM_info', 'GM.info')
$used = New-Object System.Collections.Generic.HashSet[string]
foreach ($m in [regex]::Matches($code, '\bGM_([A-Za-z]+)\b')) { [void]$used.Add('GM_' + $m.Groups[1].Value) }
foreach ($m in [regex]::Matches($code, '\bGM\.([A-Za-z]+)\b')) { [void]$used.Add('GM.' + $m.Groups[1].Value) }
foreach ($n in $noGrantNeeded) { [void]$used.Remove($n) }
$grantNone = $grants -contains 'none'
if ($grantNone -and $used.Count -gt 0) {
	Add-Err 'grant-none-with-gm' ("@grant none disables GM functions, but the code uses: " + (($used | Sort-Object) -join ', '))
}
if (-not $grantNone) {
	foreach ($u in ($used | Sort-Object)) {
		if ($grants -notcontains $u) { Add-Err 'gm-not-granted' "$u is used but has no '// @grant $u' line." }
	}
	foreach ($g in $grants) {
		if ($g -like 'GM*' -and -not $used.Contains($g)) { Add-Warn 'unused-grant' "@grant $g is never used; remove it (least privilege)." }
	}
}
$usesXhr = $used.Contains('GM_xmlhttpRequest') -or $used.Contains('GM.xmlHttpRequest')
if ($usesXhr -and $connects.Count -eq 0) { Add-Err 'xhr-without-connect' 'GM_xmlhttpRequest needs a // @connect <host> line for each host it calls.' }
if ($connects -contains '*') { Add-Warn 'connect-star' '@connect * lets the script call any host. List the hosts instead.' }

if ($code -match '\bunsafeWindow\b') {
	Add-Warn 'unsafe-window' 'unsafeWindow gives the page access to anything you put on it; touch only what you need.'
	if (-not $grantNone -and $grants.Count -gt 0 -and $grants -notcontains 'unsafeWindow') { Add-Err 'unsafe-window-not-granted' "unsafeWindow is used but has no '// @grant unsafeWindow' line (Tampermonkey requires it)." }
}

# Risky code.
if ($code -match '(?<![\w.$])eval\s*\(') { Add-Err 'eval' 'eval() runs strings as code. Parse data with JSON.parse; never run fetched code.' }
if ($code -match '\bnew\s+Function\s*\(') { Add-Err 'new-function' 'new Function() runs strings as code.' }
if ($code -match '\bset(Timeout|Interval)\s*\(\s*[''"`]') { Add-Err 'string-timer' 'setTimeout/setInterval with a string runs it as code. Pass a function.' }
if ($code -match '\.(innerHTML|outerHTML)\s*\+?=|insertAdjacentHTML\s*\(') { Add-Warn 'inner-html' 'innerHTML/insertAdjacentHTML: never with page or network text. Use createElement + textContent.' }
if ($code -match 'document\.write\s*\(') { Add-Warn 'document-write' 'document.write breaks pages after load.' }

foreach ($req in $requires) {
	if ($req -match '^http://') { Add-Err 'require-http' "@require over plain http can be swapped in transit: $req" }
	$pinned = ($req -match '#(sha256|sha384|sha512|md5)[=-]') -or ($req -match '@\d+\.\d+(\.\d+)?' ) -or ($req -match '/\d+\.\d+\.\d+/')
	if (-not ($req -match '#(sha256|sha384|sha512|md5)[=-]')) {
		if ($pinned) { Add-Warn 'require-no-hash' "@require has a version but no #sha256= hash: $req" }
		else { Add-Err 'require-unpinned' "@require must name a fixed version and carry a #sha256= hash: $req" }
	}
}

# Credential-shaped literals anywhere in the file (metadata included).
$secretPatterns = @(
	'(?i)\b\w*(api[_-]?key|apikey|secret|token|passw(or)?d|auth|bearer)\w*\s*[:=]\s*[''"`][^''"`\s]{8,}[''"`]',
	'\bsk-[A-Za-z0-9_\-]{20,}',
	'\bgh[pousr]_[A-Za-z0-9]{30,}',
	'\bAIza[0-9A-Za-z_\-]{30,}',
	'\bAKIA[0-9A-Z]{16}\b',
	'\bxox[abposr]-[A-Za-z0-9\-]{10,}'
)
foreach ($sp in $secretPatterns) {
	$hit = [regex]::Match($source, $sp)
	if ($hit.Success) {
		$shown = $hit.Value.Substring(0, [Math]::Min(18, $hit.Value.Length)) + '...'
		Add-Err 'secret' "Credential-shaped value in the script ($shown). Store it with GM.setValue after the user enters it; never ship it."
		break
	}
}

$ok = $errors.Count -eq 0
Write-WebResult ([ordered]@{
	ok = $ok
	script = (Resolve-Path -LiteralPath $Script).Path
	name = $(if ($names.Count) { [string]$names[0] } else { $null })
	version = $(if ($versions.Count) { [string]$versions[0] } else { $null })
	grants = $grants
	gmUsed = @($used | Sort-Object)
	errors = $errors
	warnings = $warnings
}) $ok
