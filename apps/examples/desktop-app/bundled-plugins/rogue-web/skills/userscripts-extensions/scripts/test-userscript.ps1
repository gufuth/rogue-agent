# Runs a userscript (or content script) against a saved HTML page in headless
# Edge/Chrome with GM_* / GM.* shims, then runs an assert file and prints JSON.
# Only the GM functions the script's @grant lines name are defined, so a
# missing grant fails here the same way it fails in a userscript manager.
# Nothing is sent over the network: GM_xmlhttpRequest is recorded, not sent.
param(
	[Parameter(Mandatory)][string]$Script,
	[Parameter(Mandatory)][string]$Fixture,
	[string]$Assert,
	[int]$SettleMs = 3000,
	[int]$TimeoutSec = 90
)
. "$PSScriptRoot\web-common.ps1"

foreach ($p in @($Script, $Fixture) + @($Assert | Where-Object { $_ })) {
	if (-not (Test-Path -LiteralPath $p)) { Write-WebResult @{ ok = $false; error = "File not found: $p" } $false }
}

$source = Get-Content -LiteralPath $Script -Raw -Encoding UTF8
$html = Get-Content -LiteralPath $Fixture -Raw -Encoding UTF8
$assertSource = if ($Assert) { Get-Content -LiteralPath $Assert -Raw -Encoding UTF8 } else { '' }

$meta = Read-UserScriptMeta $source
$grants = @(Get-MetaValues $meta 'grant')
$runAt = @(Get-MetaValues $meta 'run-at') | Select-Object -First 1
if (-not $runAt) { $runAt = 'document-idle' }
$mode = if (-not $meta) { 'content-script' } elseif ($grants -contains 'none') { 'grant-none' } else { 'granted' }
$info = @{ script = @{ name = (@(Get-MetaValues $meta 'name') | Select-Object -First 1); version = (@(Get-MetaValues $meta 'version') | Select-Object -First 1) }; scriptHandler = 'rogue-test'; version = '1.0' }

function ConvertTo-JsLiteral($Value) { return ($Value | ConvertTo-Json -Depth 6 -Compress) }
function Protect-ScriptTag([string]$Code) { return ($Code -replace '</(script)', '<\/$1') }

$shim = @"
(function () {
  var mode = $(ConvertTo-JsLiteral $mode);
  var grants = $(ConvertTo-Json -InputObject ([string[]]@($grants)) -Compress);
  var info = $(ConvertTo-JsLiteral $info);
  var r = window.__rogue = { clipboard: [], values: {}, styles: [], requests: [], menu: [], notifications: [], tabs: [], logs: [], errors: [], xhrResponses: {}, mode: mode, granted: [] };
  window.addEventListener('error', function (e) { r.errors.push(String(e.message || e)); });
  window.addEventListener('unhandledrejection', function (e) { r.errors.push('unhandled rejection: ' + String(e.reason && e.reason.message || e.reason)); });
  var all = mode === 'content-script';
  function allowed(name) { return all || grants.indexOf(name) !== -1; }
  var api = {
    GM_getValue: function (k, d) { return Object.prototype.hasOwnProperty.call(r.values, k) ? r.values[k] : d; },
    GM_setValue: function (k, v) { r.values[k] = v; },
    GM_deleteValue: function (k) { delete r.values[k]; },
    GM_listValues: function () { return Object.keys(r.values); },
    GM_addStyle: function (css) { r.styles.push(css); var s = document.createElement('style'); s.textContent = css; (document.head || document.documentElement).appendChild(s); return s; },
    GM_setClipboard: function (text, type) { r.clipboard.push({ text: String(text), type: type || 'text' }); },
    GM_notification: function (d) { r.notifications.push(typeof d === 'string' ? d : (d && d.text)); },
    GM_openInTab: function (url) { r.tabs.push(String(url)); return { close: function () {} }; },
    GM_registerMenuCommand: function (name, fn) { r.menu.push({ name: name, run: fn }); return r.menu.length; },
    GM_log: function () { r.logs.push(Array.prototype.join.call(arguments, ' ')); },
    GM_addElement: function (a, b, c) { var parent = typeof a === 'string' ? document.head : a; var tag = typeof a === 'string' ? a : b; var attrs = (typeof a === 'string' ? b : c) || {}; var el = document.createElement(tag); Object.keys(attrs).forEach(function (k) { if (k === 'textContent') el.textContent = attrs[k]; else el.setAttribute(k, attrs[k]); }); parent.appendChild(el); return el; },
    GM_xmlhttpRequest: function (d) {
      r.requests.push({ method: d.method || 'GET', url: d.url });
      var canned = r.xhrResponses[d.url];
      setTimeout(function () {
        if (canned) { var res = { status: canned.status || 200, responseText: canned.responseText || '', response: canned.response, finalUrl: d.url, responseHeaders: '' }; d.onload && d.onload(res); }
        else { d.onerror && d.onerror({ error: 'blocked by rogue-test: no canned response for ' + d.url }); }
      }, 10);
      return { abort: function () {} };
    }
  };
  var promiseNames = { getValue: 'GM_getValue', setValue: 'GM_setValue', deleteValue: 'GM_deleteValue', listValues: 'GM_listValues', addStyle: 'GM_addStyle', setClipboard: 'GM_setClipboard', notification: 'GM_notification', openInTab: 'GM_openInTab', registerMenuCommand: 'GM_registerMenuCommand', addElement: 'GM_addElement' };
  window.GM_info = info;
  var GM = { info: info };
  Object.keys(api).forEach(function (n) { if (mode !== 'grant-none' && allowed(n)) { window[n] = api[n]; r.granted.push(n); } });
  Object.keys(promiseNames).forEach(function (n) {
    if (mode !== 'grant-none' && allowed('GM.' + n)) { GM[n] = function () { var a = arguments; return Promise.resolve().then(function () { return api[promiseNames[n]].apply(null, a); }); }; r.granted.push('GM.' + n); }
  });
  if (mode !== 'grant-none' && allowed('GM.xmlHttpRequest')) {
    GM.xmlHttpRequest = function (d) { return new Promise(function (ok, fail) { var o = d.onload, e = d.onerror; api.GM_xmlhttpRequest(Object.assign({}, d, { onload: function (x) { o && o(x); ok(x); }, onerror: function (x) { e && e(x); fail(x); } })); }); };
    r.granted.push('GM.xmlHttpRequest');
  }
  if (mode !== 'grant-none') window.GM = GM;
  if (mode === 'grant-none' || allowed('unsafeWindow')) window.unsafeWindow = window;
})();
"@

$wrappedScript = @"
(function () {
  function __rogueRun() {
    try {
$source
    } catch (e) { window.__rogue.errors.push('script threw: ' + (e && e.stack || e)); }
  }
  var runAt = $(ConvertTo-JsLiteral $runAt);
  if (runAt === 'document-start' || document.readyState !== 'loading') { if (runAt === 'document-idle') setTimeout(__rogueRun, 0); else __rogueRun(); }
  else document.addEventListener('DOMContentLoaded', function () { if (runAt === 'document-idle') setTimeout(__rogueRun, 0); else __rogueRun(); });
})();
"@

$assertWrapped = @"
(function () {
  var results = [];
  function check(name, pass, detail) { results.push({ name: String(name), pass: !!pass, detail: detail === undefined ? null : String(detail) }); }
  function sleep(ms) { return new Promise(function (ok) { setTimeout(ok, ms); }); }
  function finish(extraError) {
    var r = window.__rogue;
    if (extraError) r.errors.push(extraError);
    var out = document.createElement('pre');
    out.id = '__rogue_results';
    out.textContent = JSON.stringify({ checks: results, errors: r.errors, clipboard: r.clipboard, requests: r.requests, granted: r.granted, values: r.values, menu: r.menu.map(function (m) { return m.name; }) });
    document.documentElement.appendChild(out);
  }
  function start() {
    setTimeout(function () {
      Promise.resolve().then(async function () {
$assertSource
      }).then(function () { finish(); }, function (e) { finish('assert threw: ' + (e && e.stack || e)); });
    }, $SettleMs);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
"@

$inject = "<script>$(Protect-ScriptTag $shim)</script><script>$(Protect-ScriptTag $wrappedScript)</script><script>$(Protect-ScriptTag $assertWrapped)</script>"
if ($html -match '(?i)<head[^>]*>') {
	$idx = $html.IndexOf($Matches[0]) + $Matches[0].Length
	$page = $html.Substring(0, $idx) + $inject + $html.Substring($idx)
} else {
	$page = $inject + $html
}

# The page copy sits next to the fixture so relative images/styles still resolve.
$fixtureDir = Split-Path -Parent (Resolve-Path -LiteralPath $Fixture).Path
$pagePath = Join-Path $fixtureDir ('.rogue-test-' + [guid]::NewGuid().ToString('N').Substring(0, 8) + '.html')
[System.IO.File]::WriteAllText($pagePath, $page, (New-Object System.Text.UTF8Encoding $false))
try {
	$dump = Invoke-HeadlessDump -Url (ConvertTo-FileUrl $pagePath) -BudgetMs ($SettleMs + 5000) -TimeoutSec $TimeoutSec -Offline
} catch {
	Remove-Item -LiteralPath $pagePath -Force -ErrorAction SilentlyContinue
	Write-WebResult @{ ok = $false; error = "$_" } $false
}
Remove-Item -LiteralPath $pagePath -Force -ErrorAction SilentlyContinue

$m = [regex]::Match($dump.Dom, '(?s)<pre id="__rogue_results">(.*?)</pre>')
if (-not $m.Success) {
	Write-WebResult @{ ok = $false; error = 'No results in the page. The assert step never finished (page error before it ran, or SettleMs too long).'; browser = $dump.Browser } $false
}
$data = [System.Net.WebUtility]::HtmlDecode($m.Groups[1].Value) | ConvertFrom-Json
$checks = @($data.checks)
$failed = @($checks | Where-Object { -not $_.pass })
$errors = @($data.errors)
$ok = ($checks.Count -gt 0 -or -not $Assert) -and $failed.Count -eq 0 -and $errors.Count -eq 0
Write-WebResult ([ordered]@{
	ok = $ok
	script = (Resolve-Path -LiteralPath $Script).Path
	fixture = (Resolve-Path -LiteralPath $Fixture).Path
	browser = $dump.Browser
	mode = $mode
	runAt = $runAt
	granted = @($data.granted)
	passed = $checks.Count - $failed.Count
	failed = $failed.Count
	checks = $checks
	errors = $errors
	clipboard = @($data.clipboard)
	requests = @($data.requests)
	menu = @($data.menu)
}) $ok
