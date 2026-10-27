# Restricted ffmpeg path for the Rogue Agent media tools skill.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File ffmpeg-safe.ps1 <job.json> [-CheckOnly]
#
# job.json: { "summary": "one line in plain words", "args": ["-i", "in.mp4", ..., "out.mp4"] }
# The args are ffmpeg arguments without the leading "ffmpeg". Rules: inputs are local files
# that exist, exactly one output that does not exist yet, no network protocols, no filters
# that read files or take outside commands, no -y. The command is printed before it runs and
# the result is checked with ffprobe afterwards.
# Exit codes: 0 done, 1 ffmpeg failed, 2 refused, 3 result check failed.
param(
	[Parameter(Position = 0)][string]$JobFile,
	[switch]$CheckOnly
)

$ErrorActionPreference = 'Continue'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }
. (Join-Path $PSScriptRoot 'media-common.ps1')

if (-not $JobFile -or -not (Test-Path -LiteralPath $JobFile -PathType Leaf)) {
	Write-Output 'Refused: give the path of a job file (JSON with "summary" and "args").'
	exit 2
}
try {
	$job = Get-Content -LiteralPath $JobFile -Raw -Encoding UTF8 | ConvertFrom-Json
} catch {
	Write-Output ('Refused: the job file is not valid JSON: ' + $_.Exception.Message)
	exit 2
}
$summary = ''
if ($job.PSObject.Properties['summary']) { $summary = [string]$job.summary }
$jobArgs = @()
if ($job.PSObject.Properties['args']) { $jobArgs = @($job.args | ForEach-Object { [string]$_ }) }

if ($CheckOnly) {
	$check = Test-FfmpegArgs $jobArgs
	if ($check.ok) { Write-Output 'Checks passed.'; exit 0 }
	Write-Output 'Refused. Problems:'
	foreach ($p in $check.problems) { Write-Output ('  - ' + $p) }
	exit 2
}

Invoke-GuardedFfmpeg -Summary $summary -Arguments $jobArgs
exit $script:MediaExitCode
