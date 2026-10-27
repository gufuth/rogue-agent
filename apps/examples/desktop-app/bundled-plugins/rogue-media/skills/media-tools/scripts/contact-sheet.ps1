# Contact sheet: up to 8 evenly spaced frames from a video in one image, each stamped with
# its time, plus a text file listing the times. Output goes to a media-out folder next to
# the video and never replaces an existing file.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File contact-sheet.ps1 <video> [-Count 8]
param(
	[Parameter(Position = 0)][string]$InputFile,
	[int]$Count = 8
)

$ErrorActionPreference = 'Continue'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }
. (Join-Path $PSScriptRoot 'media-common.ps1')

if (-not $InputFile -or (Test-ProtocolText $InputFile) -or -not (Test-Path -LiteralPath $InputFile -PathType Leaf)) {
	Write-Output 'Refused: give the path of a video file on this computer.'
	exit 2
}
$inputPath = (Resolve-Path -LiteralPath $InputFile).ProviderPath
$ffmpeg = Resolve-FfmpegTool 'ffmpeg'
$ffprobe = Resolve-FfmpegTool 'ffprobe'
if (-not $ffmpeg -or -not $ffprobe) {
	Write-Output 'FFmpeg and FFprobe are needed. Ask the user to run: winget install Gyan.FFmpeg'
	exit 2
}

$probe = Invoke-MediaProbe -Path $ffprobe -Arguments @('-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_type:format=duration', '-of', 'json', $inputPath) -TimeoutMs 60000
try { $info = $probe.output | ConvertFrom-Json } catch { $info = $null }
if (-not $probe.ok -or -not $info -or -not $info.PSObject.Properties['streams'] -or @($info.streams).Count -eq 0) {
	Write-Output 'Refused: this file has no video picture to take frames from.'
	exit 2
}
$duration = 0.0
if ($info.PSObject.Properties['format'] -and $info.format.PSObject.Properties['duration']) {
	[void][double]::TryParse([string]$info.format.duration, [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$duration)
}

$n = [Math]::Max(1, [Math]::Min(8, $Count))
if ($duration -le 0) { $n = 1 }
# Round up so the grid has no empty cells: 1-4 in one row, 6 as 3x2, 8 as 4x2.
if ($n -eq 5) { $n = 6 } elseif ($n -eq 7) { $n = 8 }
$cols = [Math]::Min($n, 4)
if ($n -eq 6) { $cols = 3 }

$build = Get-FfmpegBuildInfo ((Invoke-MediaProbe -Path $ffmpeg -Arguments @('-hide_banner', '-version')).output)
$font = $null
foreach ($f in 'arial.ttf', 'segoeui.ttf', 'calibri.ttf') {
	$candidate = Join-Path (Join-Path $env:WINDIR 'Fonts') $f
	if (Test-Path -LiteralPath $candidate -PathType Leaf) { $font = $candidate; break }
}
$stamp = [bool]($build.freetype -and $font)

function Format-Stamp([double]$seconds) {
	$ts = [TimeSpan]::FromSeconds($seconds)
	return ('{0:00}:{1:00}:{2:00}.{3}' -f [int][Math]::Floor($ts.TotalHours), $ts.Minutes, $ts.Seconds, [int][Math]::Floor($ts.Milliseconds / 100))
}

$times = @()
for ($i = 0; $i -lt $n; $i++) {
	if ($duration -gt 0) { $times += ($duration * ($i + 0.5) / $n) } else { $times += 0.0 }
}

$ffArgs = @()
foreach ($t in $times) {
	$ffArgs += @('-ss', $t.ToString('0.###', [Globalization.CultureInfo]::InvariantCulture), '-i', $inputPath)
}
$chains = @()
$labels = ''
$layout = @()
for ($i = 0; $i -lt $n; $i++) {
	$chain = "[${i}:v]scale=480:270:force_original_aspect_ratio=decrease,pad=480:270:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1"
	if ($stamp) {
		$fontArg = ($font -replace '\\', '/') -replace ':', '\:'
		$text = (Format-Stamp $times[$i]) -replace ':', '\:'
		$chain += ",drawtext=fontfile='$fontArg':text='$text':x=8:y=8:fontsize=22:fontcolor=white:box=1:boxcolor=black@0.6:boxborderw=4"
	}
	$chains += ($chain + "[v$i]")
	$labels += "[v$i]"
	$layout += ('{0}_{1}' -f (($i % $cols) * 480), ([Math]::Floor($i / $cols) * 270))
}
if ($n -gt 1) {
	$graph = ($chains -join ';') + ';' + $labels + "xstack=inputs=${n}:layout=" + ($layout -join '|') + '[out]'
} else {
	$graph = ($chains[0] -replace '\[v0\]$', '[out]')
}
$output = Get-MediaOutPath $inputPath 'contact' 'jpg'
$ffArgs += @('-filter_complex', $graph, '-map', '[out]', '-frames:v', '1', '-q:v', '3', $output)

Invoke-GuardedFfmpeg -Summary ("Make a contact sheet of {0} frames from {1}" -f $n, (Split-Path -Leaf $inputPath)) -Arguments $ffArgs
if ($script:MediaExitCode -ne 0) { exit $script:MediaExitCode }

$listPath = [System.IO.Path]::ChangeExtension($output, '.txt')
if (Test-Path -LiteralPath $listPath) { $listPath = Get-MediaOutPath $inputPath 'contact_times' 'txt' }
$lines = @("Contact sheet: $output", "Frames, left to right, top to bottom:")
for ($i = 0; $i -lt $n; $i++) { $lines += ('{0}  {1}' -f ($i + 1), (Format-Stamp $times[$i])) }
if (-not $stamp) { $lines += 'Times are not printed on the image (this FFmpeg has no font support or no font was found).' }
[System.IO.File]::WriteAllLines($listPath, $lines, (New-Object System.Text.UTF8Encoding $false))
Write-Output ("Frame times: {0}" -f $listPath)
foreach ($line in $lines[2..($lines.Count - 1)]) { Write-Output ('  ' + $line) }
exit 0
