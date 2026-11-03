# Checks an unpacked Manifest V3 extension folder: manifest shape, referenced
# files, permission risk, extension CSP, and remote code in every .js file.
# Runs `node --check` on each .js when Node is installed. Prints JSON.
param([Parameter(Mandatory)][string]$Dir)
. "$PSScriptRoot\web-common.ps1"

$errors = New-Object System.Collections.Generic.List[object]
$warnings = New-Object System.Collections.Generic.List[object]
function Add-Err([string]$Rule, [string]$Message) { $errors.Add([ordered]@{ rule = $Rule; message = $Message }) }
function Add-Warn([string]$Rule, [string]$Message) { $warnings.Add([ordered]@{ rule = $Rule; message = $Message }) }

$manifestPath = Join-Path $Dir 'manifest.json'
if (-not (Test-Path -LiteralPath $manifestPath)) { Write-WebResult @{ ok = $false; errors = @(@{ rule = 'no-manifest'; message = "No manifest.json in $Dir" }) } $false }
try { $mf = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json } catch {
	Write-WebResult @{ ok = $false; errors = @(@{ rule = 'manifest-json'; message = "manifest.json is not valid JSON: $_" }) } $false
}
function Has($Obj, [string]$Name) { return $null -ne $Obj -and $Obj.PSObject.Properties.Name -contains $Name }
$referenced = New-Object System.Collections.Generic.List[string]
function Ref([string]$Path) { if ($Path) { $referenced.Add($Path) } }

if ($mf.manifest_version -ne 3) { Add-Err 'manifest-version' "manifest_version must be 3 (found '$($mf.manifest_version)')." }
foreach ($k in 'name', 'version') { if (-not (Has $mf $k)) { Add-Err "missing-$k" "manifest.json needs '$k'." } }
if ((Has $mf 'version') -and ($mf.version -notmatch '^\d+(\.\d+){0,3}$')) { Add-Err 'bad-version' "version '$($mf.version)' must be 1 to 4 dot-separated numbers." }
if (Has $mf 'background') {
	if (Has $mf.background 'scripts') { Add-Err 'background-scripts' 'background.scripts is MV2. Use background.service_worker.' }
	if (Has $mf.background 'persistent') { Add-Err 'background-persistent' 'background.persistent is MV2; service workers are never persistent.' }
	if (Has $mf.background 'service_worker') { Ref $mf.background.service_worker }
}
if (Has $mf 'browser_action' -or (Has $mf 'page_action')) { Add-Err 'mv2-action' 'browser_action/page_action are MV2. Use "action".' }
foreach ($cs in @($mf.content_scripts)) {
	if (-not $cs) { continue }
	if (-not (Has $cs 'matches') -or @($cs.matches).Count -eq 0) { Add-Err 'content-script-matches' 'Every content_scripts entry needs "matches".' }
	foreach ($f in @($cs.js) + @($cs.css)) { Ref $f }
	foreach ($p in @($cs.matches)) { if ($p -in @('<all_urls>', '*://*/*')) { Add-Warn 'broad-content-script' "content script matches '$p' (every site)." } }
}
if (Has $mf 'action') { Ref $mf.action.default_popup }
if (Has $mf 'options_page') { Ref $mf.options_page }
if (Has $mf 'options_ui') { Ref $mf.options_ui.page }
if (Has $mf 'side_panel') { Ref $mf.side_panel.default_path }
if (Has $mf 'icons') { foreach ($p in $mf.icons.PSObject.Properties) { Ref $p.Value } } else { Add-Warn 'no-icons' 'No icons: the store and the toolbar show a placeholder.' }
if (Has $mf 'declarative_net_request') { foreach ($rr in @($mf.declarative_net_request.rule_resources)) { Ref $rr.path } }

foreach ($r in $referenced) {
	if (-not (Test-Path -LiteralPath (Join-Path $Dir $r))) { Add-Err 'missing-file' "manifest references '$r' but the file is not in the folder." }
}

# Permissions.
$perms = @($mf.permissions | Where-Object { $_ })
$hostPerms = @($mf.host_permissions | Where-Object { $_ })
$risky = @{
	'tabs' = 'reads every tab URL and title; activeTab is usually enough'
	'history' = 'reads browsing history'
	'cookies' = 'reads and writes cookies'
	'webRequest' = 'observes all requests; use declarativeNetRequest where possible'
	'debugger' = 'full control of pages; shows a warning bar'
	'clipboardRead' = 'reads the clipboard'
	'downloads' = 'manages downloads'
	'management' = 'manages other extensions'
	'nativeMessaging' = 'talks to programs on the computer'
	'userScripts' = 'runs user code; needs the user to enable developer mode'
}
foreach ($p in $perms) {
	if ($p -match '://|^<all_urls>$') { Add-Err 'host-in-permissions' "'$p' is a host pattern; in MV3 it belongs in host_permissions (or optional_host_permissions)." }
	elseif ($risky.ContainsKey($p)) { Add-Warn 'risky-permission' "$p : $($risky[$p]). Keep only if the feature needs it." }
	if ($p -eq 'webRequestBlocking') { Add-Err 'webrequest-blocking' 'webRequestBlocking is not available to MV3 extensions; use declarativeNetRequest.' }
}
foreach ($h in $hostPerms) { if ($h -in @('<all_urls>', '*://*/*', 'http://*/*', 'https://*/*')) { Add-Warn 'broad-host' "host_permissions '$h' covers every site; prefer named hosts or optional_host_permissions." } }
if ($perms -contains 'scripting' -and $hostPerms.Count -eq 0 -and $perms -notcontains 'activeTab' -and @($mf.optional_host_permissions).Count -eq 0) {
	Add-Warn 'scripting-no-host' 'scripting without host access or activeTab cannot inject anywhere.'
}

# Extension CSP.
$csp = $null
if (Has $mf 'content_security_policy') { $csp = $mf.content_security_policy }
if ($csp -is [string]) { Add-Err 'csp-mv2-shape' 'content_security_policy must be an object { "extension_pages": "..." } in MV3.' }
elseif ($csp -and (Has $csp 'extension_pages')) {
	if ($csp.extension_pages -match "unsafe-eval|unsafe-inline") { Add-Err 'csp-unsafe' "extension_pages CSP may not allow unsafe-eval or unsafe-inline." }
	if ($csp.extension_pages -match "https?://") { Add-Err 'csp-remote' 'extension_pages CSP may not allow remote script hosts (no remotely hosted code).' }
}

# Code scan.
$jsFiles = @(Get-ChildItem -LiteralPath $Dir -Recurse -File | Where-Object { $_.Extension -in '.js', '.mjs' -and $_.FullName -notmatch '\\node_modules\\' })
$node = Get-Command node -ErrorAction SilentlyContinue
$syntax = New-Object System.Collections.Generic.List[object]
foreach ($f in $jsFiles) {
	$rel = $f.FullName.Substring((Resolve-Path -LiteralPath $Dir).Path.Length).TrimStart('\')
	$c = Get-Content -LiteralPath $f.FullName -Raw -Encoding UTF8
	$c = [regex]::Replace($c, '(?s)/\*.*?\*/', '')
	$c = [regex]::Replace($c, '(?m)^\s*//.*$', '')
	if ($c -match '(?<![\w.$])eval\s*\(') { Add-Err 'eval' "$rel uses eval()." }
	if ($c -match '\bnew\s+Function\s*\(') { Add-Err 'new-function' "$rel uses new Function()." }
	if ($c -match '\bset(Timeout|Interval)\s*\(\s*[''"`]') { Add-Err 'string-timer' "$rel passes a string to setTimeout/setInterval." }
	if ($c -match 'importScripts\s*\(\s*[''"`]https?:') { Add-Err 'remote-code' "$rel imports a script from a URL." }
	if ($c -match '\bimport\s*\(\s*[''"`]https?:') { Add-Err 'remote-code' "$rel dynamically imports code from a URL." }
	if ($c -match '\.src\s*=\s*[''"`]https?:[^''"`]*\.m?js') { Add-Err 'remote-code' "$rel points a script at a remote URL." }
	if ($c -match '\.(innerHTML|outerHTML)\s*\+?=|insertAdjacentHTML\s*\(') { Add-Warn 'inner-html' "$rel uses innerHTML; never with page or network text." }
	if ($node) {
		$prevPref = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
		$out = & $node.Source --check $f.FullName 2>&1
		$code = $LASTEXITCODE; $ErrorActionPreference = $prevPref
		$syntax.Add([ordered]@{ file = $rel; ok = ($code -eq 0) })
		if ($code -ne 0) { Add-Err 'syntax' "$rel does not parse: $(($out | Out-String).Trim())" }
	}
}
foreach ($h in @(Get-ChildItem -LiteralPath $Dir -Recurse -File | Where-Object { $_.Extension -eq '.html' -and $_.FullName -notmatch '\\node_modules\\' })) {
	$c = Get-Content -LiteralPath $h.FullName -Raw -Encoding UTF8
	if ($c -match '<script[^>]+src\s*=\s*["'']https?:') { Add-Err 'remote-code' "$($h.Name) loads a script from a URL." }
	if ($c -match '(?is)<script(?![^>]*\bsrc=)[^>]*>\s*\S') { Add-Err 'inline-script' "$($h.Name) has an inline <script>; extension pages only run scripts from files." }
}

$ok = $errors.Count -eq 0
Write-WebResult ([ordered]@{
	ok = $ok
	dir = (Resolve-Path -LiteralPath $Dir).Path
	name = $mf.name
	version = $mf.version
	permissions = $perms
	hostPermissions = $hostPerms
	jsFiles = $jsFiles.Count
	nodeSyntaxCheck = $(if ($node) { $syntax } else { 'skipped: node not installed' })
	errors = $errors
	warnings = $warnings
	loadUnpacked = 'manual: chrome://extensions (or edge://extensions) > Developer mode > Load unpacked'
}) $ok
