# Shared helpers for the rogue-web scripts. Dot-source it: . "$PSScriptRoot\web-common.ps1"
# Nothing here installs, downloads or uploads anything.

$ErrorActionPreference = 'Stop'

function Find-WebBrowser {
	if ($env:ROGUE_BROWSER_PATH -and (Test-Path -LiteralPath $env:ROGUE_BROWSER_PATH)) { return $env:ROGUE_BROWSER_PATH }
	$candidates = @(
		"${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
		"$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
		"$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
		"${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
		"$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe",
		"$env:ProgramFiles\BraveSoftware\Brave-Browser\Application\brave.exe"
	)
	foreach ($c in $candidates) { if ($c -and (Test-Path -LiteralPath $c)) { return $c } }
	return $null
}

function New-WebTempDir([string]$Label) {
	$dir = Join-Path ([System.IO.Path]::GetTempPath()) ("rogue-web-$Label-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
	New-Item -ItemType Directory -Path $dir -Force | Out-Null
	return $dir
}

function ConvertTo-FileUrl([string]$Path) {
	return ([System.Uri](Resolve-Path -LiteralPath $Path).Path).AbsoluteUri
}

# Runs the browser headless in its own fresh profile and returns the DOM after
# scripts ran. A fresh profile means it never attaches to the user's open
# browser and exits on its own, so nothing has to be killed by name.
function Invoke-HeadlessDump {
	param(
		[Parameter(Mandatory)][string]$Url,
		[int]$BudgetMs = 5000,
		[int]$TimeoutSec = 60,
		[string]$NetLogPath,
		# Offline: every host name fails to resolve, so a saved page (which may
		# hold the user's signed-in content) cannot call home, load trackers or
		# send beacons while it is tested. file: pages still load. Measured on
		# Edge 156: the page's own requests get no socket, but Edge's built-in
		# time/experiment calls to edge.microsoft.com still connect (no page data).
		[switch]$Offline
	)
	$exe = Find-WebBrowser
	if (-not $exe) { throw 'No Edge, Chrome or Brave found. Set ROGUE_BROWSER_PATH to the browser exe.' }
	$profileDir = New-WebTempDir 'profile'
	$outFile = Join-Path $profileDir 'dom.html'
	$errFile = Join-Path $profileDir 'stderr.txt'
	$argList = @(
		'--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
		'--disable-extensions', '--disable-sync', '--mute-audio',
		'--disable-background-networking', '--disable-component-update', '--no-pings',
		"--user-data-dir=`"$profileDir`"", "--virtual-time-budget=$BudgetMs"
	)
	if ($Offline) { $argList += '--host-resolver-rules="MAP * ~NOTFOUND"' }
	if ($NetLogPath) { $argList += "--log-net-log=`"$NetLogPath`""; $argList += '--net-log-capture-mode=Default' }
	$argList += '--dump-dom'
	$argList += "`"$Url`""
	$proc = Start-Process -FilePath $exe -ArgumentList $argList -NoNewWindow -PassThru `
		-RedirectStandardOutput $outFile -RedirectStandardError $errFile
	if (-not $proc.WaitForExit($TimeoutSec * 1000)) {
		# Only this exact process (our own private profile) is stopped, by its id.
		try { Stop-Process -Id $proc.Id -Force } catch {}
		throw "Browser did not finish within $TimeoutSec s."
	}
	$dom = if (Test-Path -LiteralPath $outFile) { Get-Content -LiteralPath $outFile -Raw -Encoding UTF8 } else { '' }
	Start-Sleep -Milliseconds 300
	try { Remove-Item -LiteralPath $profileDir -Recurse -Force } catch {}
	return [pscustomobject]@{ Browser = $exe; Dom = [string]$dom; ExitCode = $proc.ExitCode }
}

function Write-WebResult($Object, [bool]$Ok) {
	$Object | ConvertTo-Json -Depth 8
	if ($Ok) { exit 0 } else { exit 1 }
}

# Reads the ==UserScript== block. Returns $null when there is none.
function Read-UserScriptMeta([string]$Source) {
	$m = [regex]::Match($Source, '(?ms)^\s*//\s*==UserScript==\s*$(.*?)^\s*//\s*==/UserScript==\s*$')
	if (-not $m.Success) { return $null }
	$entries = New-Object System.Collections.Generic.List[object]
	foreach ($line in ($m.Groups[1].Value -split "`r?`n")) {
		$lm = [regex]::Match($line, '^\s*//\s*@([\w:.\-]+)(?:\s+(.*?))?\s*$')
		if ($lm.Success) { $entries.Add([pscustomobject]@{ Key = $lm.Groups[1].Value; Value = $lm.Groups[2].Value }) }
	}
	return [pscustomobject]@{ Entries = $entries; Block = $m.Value; End = $m.Index + $m.Length }
}

function Get-MetaValues($Meta, [string]$Key) {
	if (-not $Meta) { return @() }
	return @($Meta.Entries | Where-Object { $_.Key -eq $Key } | ForEach-Object { $_.Value })
}
