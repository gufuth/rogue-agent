# Media doctor: reports which media tools are on this computer, as JSON.
# Only runs version-style probes. Installs nothing, downloads nothing, uploads nothing.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File doctor.ps1 [-ToolsFolder <folder>]
#
# -TestMode skips the Machine/User PATH, the common install spots and the saved
# settings file, so tests can point it at a fake PATH. -ExtraDir adds folders to search.
param(
	[string]$ToolsFolder = '',
	[switch]$TestMode,
	[string[]]$ExtraDir = @()
)

$ErrorActionPreference = 'Continue'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }
. (Join-Path $PSScriptRoot 'media-common.ps1')

if (-not $TestMode) {
	Add-SystemPathEntries
	if (-not $ToolsFolder) {
		$saved = Get-MediaToolsFolderSetting
		if ($saved) { $ToolsFolder = $saved }
	}
}
$toolsFolderExists = [bool]($ToolsFolder -and (Test-Path -LiteralPath $ToolsFolder -PathType Container))

$spots = @($ExtraDir)
if (-not $TestMode) { $spots += @(Get-DefaultMediaSpots) }
$toolSpots = @()
if ($toolsFolderExists) { $toolSpots += $ToolsFolder }

$results = New-Object System.Collections.ArrayList

function Add-Result {
	param([string]$Id, [string]$Label, [int]$Tier, [string]$Path, [string]$Version, [string]$Note, [string]$InstallHint, [hashtable]$Details = @{})
	[void]$results.Add([ordered]@{
		id          = $Id
		label       = $Label
		tier        = $Tier
		found       = [bool]$Path
		path        = $(if ($Path) { $Path } else { $null })
		version     = $(if ($Version) { $Version } else { $null })
		note        = $(if ($Note) { $Note } else { $null })
		installHint = $(if ($Path) { $null } else { $InstallHint })
		details     = $Details
	})
}

function Get-VersionLine([string]$path, [string[]]$probeArgs) {
	$probe = Invoke-MediaProbe -Path $path -Arguments $probeArgs
	if ($probe.output -eq 'timed out') { return 'did not answer in time' }
	return (Get-FirstLine $probe.output)
}

# --- Tier 0: ffmpeg and ffprobe ---------------------------------------------
$ffmpeg = Find-MediaTool -Name 'ffmpeg' -Folders ($spots + $toolSpots)
$ffmpegDetails = @{ license = 'unknown'; libass = $false; libvmaf = $false; freetype = $false }
$ffmpegVersion = $null
$ffmpegNote = $null
if ($ffmpeg) {
	$probe = Invoke-MediaProbe -Path $ffmpeg -Arguments @('-hide_banner', '-version')
	if ($probe.output -match 'ffmpeg version') {
		$info = Get-FfmpegBuildInfo $probe.output
		$ffmpegVersion = $info.version
		$ffmpegDetails = @{ license = $info.license; libass = $info.libass; libvmaf = $info.libvmaf; freetype = $info.freetype }
		$extras = @()
		if ($info.libass) { $extras += 'can burn in captions' } else { $extras += 'cannot burn in captions (no libass)' }
		if ($info.libvmaf) { $extras += 'has VMAF quality scoring' }
		$ffmpegNote = ("{0} build; {1}" -f $info.license, ($extras -join '; '))
	} else {
		$ffmpegNote = 'found but did not report a version: ' + (Get-FirstLine $probe.output)
	}
}
Add-Result -Id 'ffmpeg' -Label 'FFmpeg (video and audio editing)' -Tier 0 -Path $ffmpeg -Version $ffmpegVersion -Note $ffmpegNote `
	-InstallHint 'winget install Gyan.FFmpeg' -Details $ffmpegDetails

$ffprobe = Find-MediaTool -Name 'ffprobe' -Folders ($spots + $toolSpots)
$ffprobeVersion = $null
if ($ffprobe) {
	$line = Get-VersionLine $ffprobe @('-hide_banner', '-version')
	if ($line -match 'ffprobe version (\S+)') { $ffprobeVersion = $Matches[1] }
}
Add-Result -Id 'ffprobe' -Label 'FFprobe (checks media files)' -Tier 0 -Path $ffprobe -Version $ffprobeVersion `
	-InstallHint 'Comes with FFmpeg: winget install Gyan.FFmpeg'

# --- Tier 1: analysis ---------------------------------------------------------
$ytdlp = Find-MediaTool -Name 'yt-dlp' -Folders ($spots + $toolSpots)
$ytVersion = $null
if ($ytdlp) { $ytVersion = Get-VersionLine $ytdlp @('--version') }
Add-Result -Id 'yt-dlp' -Label 'yt-dlp (downloads online videos you point to)' -Tier 1 -Path $ytdlp -Version $ytVersion `
	-InstallHint 'winget install yt-dlp.yt-dlp'

# --- Tier 1: image tools (detect only) ----------------------------------------
$imSpots = @()
$exifSpots = @()
$condaSpots = @()
if (-not $TestMode) {
	if ($env:ProgramFiles) {
		$imSpots += @(Get-ChildItem -LiteralPath $env:ProgramFiles -Directory -Filter 'ImageMagick-*' -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName })
	}
	if ($env:LOCALAPPDATA) {
		$exifSpots += (Join-Path $env:LOCALAPPDATA 'Programs\ExifTool')
		$condaSpots += (Join-Path $env:LOCALAPPDATA 'Programs\Miniconda3')
	}
}

$magick = Find-MediaTool -Name 'magick' -Folders ($spots + $toolSpots + $imSpots)
$magickVersion = $null
if ($magick) {
	$line = Get-VersionLine $magick @('-version')
	if ($line -match 'ImageMagick (\S+)') { $magickVersion = $Matches[1] } else { $magickVersion = $line }
}
Add-Result -Id 'imagemagick' -Label 'ImageMagick (precise image resize, crop and convert)' -Tier 1 -Path $magick -Version $magickVersion `
	-InstallHint 'winget install ImageMagick.ImageMagick'

$exiftool = Find-MediaTool -Name 'exiftool' -Folders ($spots + $toolSpots + $exifSpots) -SearchSubfolders
$exifVersion = $null
if ($exiftool) { $exifVersion = Get-VersionLine $exiftool @('-ver') }
Add-Result -Id 'exiftool' -Label 'ExifTool (reads and strips photo and video metadata)' -Tier 1 -Path $exiftool -Version $exifVersion `
	-InstallHint 'winget install OliverBetz.ExifTool'

$pillowPath = $null
$pillowVersion = $null
$pyCandidates = @()
foreach ($name in 'python', 'py') {
	$candidate = Find-MediaTool -Name $name -Folders $spots
	if ($candidate) { $pyCandidates += $candidate }
}
$condaPython = Find-MediaTool -Name 'python' -Folders $condaSpots
if ($condaPython) { $pyCandidates += $condaPython }
foreach ($candidate in ($pyCandidates | Select-Object -Unique)) {
	$probe = Invoke-MediaProbe -Path $candidate -Arguments @('-c', 'import PIL; print(PIL.__version__)')
	$line = Get-FirstLine $probe.output
	if ($probe.ok -and $line -match '^\d+\.\d+') { $pillowPath = $candidate; $pillowVersion = $line; break }
}
Add-Result -Id 'pillow' -Label 'Pillow (Python image library)' -Tier 1 -Path $pillowPath -Version $pillowVersion `
	-Note $(if ($pillowPath) { 'Reported path is the Python that has it.' } else { $null }) `
	-InstallHint 'pip install pillow'

$scenedetect = Find-MediaTool -Name 'scenedetect' -Folders ($spots + $toolSpots)
$sdVersion = $null
if ($scenedetect) {
	$line = Get-VersionLine $scenedetect @('version')
	if ($line -match '(\d+\.\d+(\.\d+)?)') { $sdVersion = $Matches[1] } else { $sdVersion = $line }
}
Add-Result -Id 'scenedetect' -Label 'PySceneDetect (finds scene cuts)' -Tier 1 -Path $scenedetect -Version $sdVersion `
	-InstallHint 'pip install scenedetect'

$autoEditor = Find-MediaTool -Name 'auto-editor' -Folders ($spots + $toolSpots)
$aeVersion = $null
if ($autoEditor) { $aeVersion = Get-VersionLine $autoEditor @('--version') }
Add-Result -Id 'auto-editor' -Label 'auto-editor (cuts silent parts)' -Tier 1 -Path $autoEditor -Version $aeVersion `
	-InstallHint 'pip install auto-editor'

# Python: the Windows Store placeholder is skipped because it opens the Store.
$python = $null
foreach ($name in 'python', 'py') {
	$candidate = Find-MediaTool -Name $name -Folders $spots
	if ($candidate) { $python = $candidate; break }
}
$pyVersion = $null
$fwVersion = $null
if ($python) {
	$line = Get-VersionLine $python @('--version')
	if ($line -match 'Python (\S+)') { $pyVersion = $Matches[1] }
	# find_spec looks for the package without importing (running) it.
	$code = "import importlib.util as u, importlib.metadata as m; s=u.find_spec('faster_whisper'); print('FW=' + (m.version('faster-whisper') if s else 'none'))"
	$probe = Invoke-MediaProbe -Path $python -Arguments @('-c', $code)
	if ($probe.output -match 'FW=(\S+)') {
		if ($Matches[1] -ne 'none') { $fwVersion = $Matches[1] }
	}
}
Add-Result -Id 'python' -Label 'Python (needed for transcribing)' -Tier 1 -Path $python -Version $pyVersion `
	-InstallHint 'winget install Python.Python.3.12'
$fwPath = $null
if ($fwVersion) { $fwPath = $python }
$fwHint = 'pip install faster-whisper'
if (-not $python) { $fwHint = 'Install Python first, then: pip install faster-whisper' }
Add-Result -Id 'faster-whisper' -Label 'faster-whisper (turns speech into text)' -Tier 1 -Path $fwPath -Version $fwVersion `
	-Note $(if ($fwVersion) { 'The first use of each model size downloads it (small is about 460 MB). Ask first.' } else { $null }) `
	-InstallHint $fwHint

$whisperCpp = $null
foreach ($name in 'whisper-cli', 'whisper') {
	$candidate = Find-MediaTool -Name $name -Folders ($spots + $toolSpots) -SearchSubfolders
	if ($candidate) { $whisperCpp = $candidate; break }
}
Add-Result -Id 'whisper-cpp' -Label 'whisper.cpp (speech to text without Python)' -Tier 1 -Path $whisperCpp `
	-Note $(if ($whisperCpp) { 'Needs a model file (.bin) that you choose.' } else { $null }) `
	-InstallHint 'Optional. Download whisper-cli and a model from github.com/ggml-org/whisper.cpp, then add it to PATH or the tools folder.'

# --- Tier 2: GPU extras (optional) -------------------------------------------
$gpuName = $null
$vram = $null
$smi = Find-MediaTool -Name 'nvidia-smi' -Folders $spots
if ($smi) {
	$probe = Invoke-MediaProbe -Path $smi -Arguments @('--query-gpu=name,memory.total', '--format=csv,noheader,nounits')
	$line = Get-FirstLine $probe.output
	if ($probe.ok -and $line -match '^(.+?),\s*(\d+)') {
		$gpuName = $Matches[1].Trim()
		$vram = [int]$Matches[2]
	}
}
$gpuPath = $null
if ($gpuName) { $gpuPath = $smi }
Add-Result -Id 'nvidia-gpu' -Label 'NVIDIA graphics card' -Tier 2 -Path $gpuPath `
	-Version $(if ($gpuName) { "$gpuName, $vram MB" } else { $null }) `
	-InstallHint 'Optional. Needs an NVIDIA card and its driver.' -Details @{ name = $gpuName; vramMiB = $vram }

$ncnn = @(
	@{ id = 'realesrgan'; exe = 'realesrgan-ncnn-vulkan'; label = 'Real-ESRGAN (makes images and frames sharper and larger)'; hint = 'Optional. Download realesrgan-ncnn-vulkan from github.com/xinntao/Real-ESRGAN releases, unzip it into the tools folder.' },
	@{ id = 'rife'; exe = 'rife-ncnn-vulkan'; label = 'RIFE (adds in-between frames for smooth slow motion)'; hint = 'Optional. Download rife-ncnn-vulkan from github.com/nihui/rife-ncnn-vulkan releases, unzip it into the tools folder.' },
	@{ id = 'waifu2x'; exe = 'waifu2x-ncnn-vulkan'; label = 'waifu2x (cleans up drawings and anime frames)'; hint = 'Optional. Download waifu2x-ncnn-vulkan from github.com/nihui/waifu2x-ncnn-vulkan releases, unzip it into the tools folder.' }
)
foreach ($tool in $ncnn) {
	$path = Find-MediaTool -Name $tool.exe -Folders ($spots + $toolSpots) -SearchSubfolders
	Add-Result -Id $tool.id -Label $tool.label -Tier 2 -Path $path `
		-Note $(if ($path) { 'Uses the graphics card. Runs only when you ask.' } else { $null }) -InstallHint $tool.hint
}

# DarkIR: only from the tools folder, and only when its script, Python and weights are all there.
$darkirPath = $null
$darkirDetails = @{ script = $null; python = $null; weights = $null }
if ($toolsFolderExists) {
	$darkDir = Get-ChildItem -LiteralPath $ToolsFolder -Directory -ErrorAction SilentlyContinue | Where-Object { $_.Name -ieq 'DarkIR' } | Select-Object -First 1
	if ($darkDir) {
		foreach ($s in 'darkir_local.py', 'inference_video.py') {
			$candidate = Join-Path $darkDir.FullName $s
			if (Test-Path -LiteralPath $candidate -PathType Leaf) { $darkirDetails.script = $candidate; break }
		}
		foreach ($venv in @(Get-ChildItem -LiteralPath $darkDir.FullName -Directory -ErrorAction SilentlyContinue | Where-Object { $_.Name -like '*venv*' })) {
			$candidate = Join-Path $venv.FullName 'Scripts\python.exe'
			if (Test-Path -LiteralPath $candidate -PathType Leaf) { $darkirDetails.python = $candidate; break }
		}
		$weights = Get-ChildItem -LiteralPath $darkDir.FullName -Recurse -Depth 2 -Filter '*.pt' -File -ErrorAction SilentlyContinue | Select-Object -First 1
		if ($weights) { $darkirDetails.weights = $weights.FullName }
		if ($darkirDetails.script -and $darkirDetails.python -and $darkirDetails.weights) { $darkirPath = $darkirDetails.script }
	}
}
$darkNote = $null
if ($darkirPath) { $darkNote = 'Fixes dark or noisy video. Slow: about 1 s per 1080p frame and about 5 GB of graphics memory. Runs only when you ask.' }
elseif ($toolsFolderExists) { $darkNote = 'No complete DarkIR folder (script, Python environment and weights) in the tools folder.' }
Add-Result -Id 'darkir' -Label 'DarkIR (fixes dark or noisy video)' -Tier 2 -Path $darkirPath -Note $darkNote `
	-InstallHint 'Optional. Set the tools folder to a folder that holds a DarkIR folder with its Python environment and model weights.' -Details $darkirDetails

$report = [ordered]@{
	schema            = 1
	checkedAt         = (Get-Date).ToUniversalTime().ToString('o')
	toolsFolder       = $(if ($ToolsFolder) { $ToolsFolder } else { $null })
	toolsFolderExists = $toolsFolderExists
	tools             = @($results)
}
$report | ConvertTo-Json -Depth 6 -Compress
