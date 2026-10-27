# Shared helpers for the Rogue Agent media tools skill.
# Windows PowerShell 5.1 compatible. Dot-source this file; it defines functions only.
# Nothing here installs, uploads or deletes anything except an unfinished output
# file that the same run created.

Set-StrictMode -Version 2.0

$script:MediaProbeTimeoutMs = 8000

function Get-MediaSettingsPath {
	$clineDir = $env:CLINE_DIR
	if (-not $clineDir) {
		if ($env:ROGUE_AGENT_HOME) {
			$clineDir = Join-Path $env:ROGUE_AGENT_HOME 'cline'
		} elseif ($env:LOCALAPPDATA) {
			$clineDir = Join-Path (Join-Path $env:LOCALAPPDATA 'RogueAgent') 'cline'
		} else {
			return $null
		}
	}
	return Join-Path (Join-Path (Join-Path $clineDir 'data') 'settings') 'media-tools.json'
}

function Get-MediaToolsFolderSetting {
	$path = Get-MediaSettingsPath
	if (-not $path -or -not (Test-Path -LiteralPath $path -PathType Leaf)) { return $null }
	try {
		$json = Get-Content -LiteralPath $path -Raw -Encoding UTF8 | ConvertFrom-Json
		if ($json -and $json.PSObject.Properties['toolsFolder'] -and $json.toolsFolder) {
			return [string]$json.toolsFolder
		}
	} catch { }
	return $null
}

# Adds the Machine and User PATH entries a normal terminal would see, if missing.
function Add-SystemPathEntries {
	$current = @($env:PATH -split ';' | Where-Object { $_ })
	$seen = @{}
	foreach ($entry in $current) { $seen[$entry.TrimEnd('\').ToLowerInvariant()] = $true }
	$extra = @()
	foreach ($scope in 'Machine', 'User') {
		$value = [Environment]::GetEnvironmentVariable('PATH', $scope)
		if (-not $value) { continue }
		foreach ($entry in ($value -split ';')) {
			if (-not $entry) { continue }
			$expanded = [Environment]::ExpandEnvironmentVariables($entry)
			$key = $expanded.TrimEnd('\').ToLowerInvariant()
			if (-not $seen.ContainsKey($key)) { $seen[$key] = $true; $extra += $expanded }
		}
	}
	if ($extra.Count -gt 0) { $env:PATH = (($current + $extra) -join ';') }
}

# Common Windows install spots that are often not on PATH.
function Get-DefaultMediaSpots {
	$spots = @('C:\ffmpeg\bin')
	if ($env:ProgramFiles) { $spots += (Join-Path $env:ProgramFiles 'ffmpeg\bin') }
	if ($env:LOCALAPPDATA) {
		$spots += (Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Links')
		$wingetPackages = Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Packages'
		if (Test-Path -LiteralPath $wingetPackages) {
			foreach ($pkg in @(Get-ChildItem -LiteralPath $wingetPackages -Directory -Filter 'Gyan.FFmpeg*' -ErrorAction SilentlyContinue)) {
				foreach ($build in @(Get-ChildItem -LiteralPath $pkg.FullName -Directory -ErrorAction SilentlyContinue)) {
					$spots += (Join-Path $build.FullName 'bin')
				}
			}
		}
	}
	if ($env:ProgramData) { $spots += (Join-Path $env:ProgramData 'chocolatey\bin') }
	if ($env:USERPROFILE) { $spots += (Join-Path $env:USERPROFILE 'scoop\shims') }
	return $spots
}

function Test-StoreStub([string]$path) {
	return ($path -match '\\Microsoft\\WindowsApps\\')
}

# Finds an executable: PATH first, then the given folders (and, for the tools
# folder, one level of subfolders). Returns the full path or $null.
function Find-MediaTool {
	param([string]$Name, [string[]]$Folders = @(), [switch]$SearchSubfolders)
	$cmd = Get-Command $Name -CommandType Application -ErrorAction SilentlyContinue |
		Where-Object { -not (Test-StoreStub $_.Source) } | Select-Object -First 1
	if ($cmd) { return $cmd.Source }
	$exts = @('.exe', '.cmd', '.bat')
	foreach ($folder in $Folders) {
		if (-not $folder -or -not (Test-Path -LiteralPath $folder -PathType Container)) { continue }
		$dirs = @($folder)
		if ($SearchSubfolders) {
			$dirs += @(Get-ChildItem -LiteralPath $folder -Directory -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName })
		}
		foreach ($dir in $dirs) {
			foreach ($ext in $exts) {
				$candidate = Join-Path $dir ($Name + $ext)
				if (Test-Path -LiteralPath $candidate -PathType Leaf) { return $candidate }
			}
		}
	}
	return $null
}

function ConvertTo-ProcessArgument([string]$value) {
	if ($value -eq '') { return '""' }
	if ($value -notmatch '[\s"]') { return $value }
	return '"' + ($value -replace '(\\*)"', '$1$1\"' -replace '(\\+)$', '$1$1') + '"'
}

# Runs a short probe with a timeout and no window. Returns @{ ok; exitCode; output }.
function Invoke-MediaProbe {
	param([string]$Path, [string[]]$Arguments = @(), [int]$TimeoutMs = $script:MediaProbeTimeoutMs)
	$psi = New-Object System.Diagnostics.ProcessStartInfo
	$psi.FileName = $Path
	$psi.Arguments = (($Arguments | ForEach-Object { ConvertTo-ProcessArgument $_ }) -join ' ')
	$psi.UseShellExecute = $false
	$psi.CreateNoWindow = $true
	$psi.RedirectStandardOutput = $true
	$psi.RedirectStandardError = $true
	$psi.RedirectStandardInput = $true
	$process = New-Object System.Diagnostics.Process
	$process.StartInfo = $psi
	try {
		[void]$process.Start()
	} catch {
		return @{ ok = $false; exitCode = -1; output = $_.Exception.Message }
	}
	try { $process.StandardInput.Close() } catch { }
	$stdout = $process.StandardOutput.ReadToEndAsync()
	$stderr = $process.StandardError.ReadToEndAsync()
	if (-not $process.WaitForExit($TimeoutMs)) {
		# Only the process this function started, by its own handle.
		try { $process.Kill() } catch { }
		return @{ ok = $false; exitCode = -1; output = 'timed out' }
	}
	$process.WaitForExit()
	$text = ($stdout.Result + "`n" + $stderr.Result)
	return @{ ok = ($process.ExitCode -eq 0); exitCode = $process.ExitCode; output = $text }
}

function Get-FirstLine([string]$text) {
	foreach ($line in ($text -split "`r?`n")) { if ($line.Trim()) { return $line.Trim() } }
	return ''
}

# Reads what an ffmpeg build can do from its `-version` text.
function Get-FfmpegBuildInfo([string]$versionText) {
	$version = $null
	if ($versionText -match 'ffmpeg version (\S+)') { $version = $Matches[1] }
	$config = ''
	foreach ($line in ($versionText -split "`r?`n")) {
		if ($line -match '^\s*configuration:') { $config = $line; break }
	}
	$license = 'unknown'
	if ($config) {
		if ($config -match '--enable-nonfree') { $license = 'non-free' }
		elseif ($config -match '--enable-gpl') { $license = 'GPL' }
		else { $license = 'LGPL' }
	}
	return @{
		version   = $version
		license   = $license
		libass    = [bool]($config -match '--enable-libass')
		libvmaf   = [bool]($config -match '--enable-libvmaf')
		freetype  = [bool]($config -match '--enable-libfreetype')
	}
}

function Resolve-FfmpegTool([string]$Name) {
	$folders = @(Get-DefaultMediaSpots)
	$tools = Get-MediaToolsFolderSetting
	if ($tools) { $folders += $tools }
	Add-SystemPathEntries
	return Find-MediaTool -Name $Name -Folders $folders -SearchSubfolders:$false
}

# ---------------------------------------------------------------------------
# Restricted ffmpeg path
# ---------------------------------------------------------------------------

$script:BlockedProtocols = @(
	'http', 'https', 'rtmp', 'rtmps', 'rtmpe', 'rtmpt', 'rtsp', 'rtp', 'srtp', 'srt', 'tcp', 'udp',
	'tls', 'ftp', 'sftp', 'smb', 'gopher', 'gophers', 'icecast', 'mmsh', 'mmst', 'hls', 'pipe',
	'fd', 'unix', 'zmq', 'ipfs', 'ipns', 'data', 'concat', 'concatf', 'subfile', 'cache',
	'crypto', 'async', 'file', 'amqp', 'librist', 'rist', 'dash'
)
$script:ValuelessFlags = @(
	'-n', '-hide_banner', '-nostdin', '-nostats', '-stats', '-an', '-vn', '-sn', '-dn',
	'-shortest', '-copyts', '-start_at_zero', '-re', '-accurate_seek', '-noaccurate_seek',
	'-benchmark', '-benchmark_all', '-xerror', '-ignore_unknown', '-copy_unknown',
	'-autorotate', '-noautorotate', '-dump', '-hex', '-copytb', '-vsync_passthrough',
	'-apad', '-bitexact', '-ignore_chapters', '-reinit_filter'
)
$script:BlockedFlags = @(
	'-y', '-filter_complex_script', '-filter_script', '-protocol_whitelist', '-protocol_blacklist',
	'-dump_attachment', '-report', '-vstats', '-vstats_file', '-sdp_file', '-progress',
	'-init_hw_device', '-filter_hw_device'
)
$script:FilterFlags = @('-vf', '-af', '-filter_complex', '-lavfi', '-filter', '-filter:v', '-filter:a', '-filter:s')

function Test-ProtocolText([string]$value) {
	if ($value -match '://') { return $true }
	$pattern = '(?i)(^|[=''\s;,\[])(' + (($script:BlockedProtocols | ForEach-Object { [regex]::Escape($_) }) -join '|') + '):'
	return [bool]($value -match $pattern)
}

function Test-FilterText([string]$value) {
	$problems = @()
	if ($value -match '(?i)(^|[^a-z_])(a?movie|a?sendcmd|a?zmq)\s*(=|,|;|$|\[)') {
		$problems += "uses a filter that reads files or takes outside commands (movie, sendcmd or zmq)"
	}
	if (Test-ProtocolText $value) { $problems += 'names a network or special protocol' }
	return $problems
}

function Test-ConcatList([string]$listPath) {
	$problems = @()
	$baseDir = Split-Path -Parent $listPath
	foreach ($line in (Get-Content -LiteralPath $listPath -Encoding UTF8)) {
		$trimmed = $line.Trim()
		if (-not $trimmed -or $trimmed.StartsWith('#')) { continue }
		if ($trimmed -match "^file\s+'(.*)'\s*$" -or $trimmed -match '^file\s+(\S+)\s*$') {
			$entry = $Matches[1] -replace "'\\''", "'"
			if (Test-ProtocolText $entry) { $problems += "list entry is not a local file: $entry"; continue }
			$full = $entry
			if (-not [System.IO.Path]::IsPathRooted($full)) { $full = Join-Path $baseDir $full }
			if (-not (Test-Path -LiteralPath $full -PathType Leaf)) { $problems += "list entry not found: $entry" }
		} elseif ($trimmed -notmatch '^(ffconcat|duration|inpoint|outpoint|file_packet_meta|option|stream|exact_stream_id|stream_meta|stream_codec|stream_extradata|chapter)\b') {
			$problems += "list line not understood: $trimmed"
		}
	}
	return $problems
}

# Checks an ffmpeg argument list. Returns @{ ok; problems; inputs; output; nullOutput }.
function Test-FfmpegArgs([string[]]$Arguments) {
	$problems = @()
	$inputs = @()
	$outputs = @()
	$pendingFormat = $null
	if (-not $Arguments -or $Arguments.Count -eq 0) {
		return @{ ok = $false; problems = @('no ffmpeg arguments given'); inputs = @(); output = $null; nullOutput = $false }
	}
	$lastFormat = $null
	$i = 0
	while ($i -lt $Arguments.Count) {
		$arg = [string]$Arguments[$i]
		if ($arg.Contains('"')) { $problems += "argument has a double quote; use single quotes inside filters: $arg" }
		if ($arg.StartsWith('-') -and $arg.Length -gt 1 -and -not ($arg -match '^-\d')) {
			$flag = $arg.ToLowerInvariant()
			if ($flag.StartsWith('-/')) { $problems += "options read from files are not allowed: $arg"; $i++; continue }
			if ($script:BlockedFlags -contains $flag) { $problems += "option not allowed here: $arg"; $i++; continue }
			if ($script:ValuelessFlags -contains $flag) { $i++; continue }
			if ($i + 1 -ge $Arguments.Count) { $problems += "option has no value: $arg"; break }
			$value = [string]$Arguments[$i + 1]
			if ($flag -eq '-f') { $pendingFormat = $value.ToLowerInvariant(); $lastFormat = $pendingFormat }
			if ($flag -eq '-i') {
				if ($pendingFormat -eq 'lavfi') {
					foreach ($p in (Test-FilterText $value)) { $problems += "test input $p" }
				} elseif (Test-ProtocolText $value) {
					$problems += "input is not a local file: $value"
				} elseif (-not (Test-Path -LiteralPath $value -PathType Leaf)) {
					$problems += "input file not found: $value"
				} else {
					$full = (Resolve-Path -LiteralPath $value).ProviderPath
					$inputs += $full
					if ($pendingFormat -eq 'concat') {
						foreach ($p in (Test-ConcatList $full)) { $problems += $p }
					}
				}
				$pendingFormat = $null
			} elseif ($script:FilterFlags -contains $flag -or $flag.StartsWith('-filter:')) {
				foreach ($p in (Test-FilterText $value)) { $problems += "filter $p" }
			} elseif (Test-ProtocolText $value) {
				$problems += "value names a network or special protocol: $arg $value"
			}
			$i += 2
			continue
		}
		$outputs += $arg
		$i++
	}
	if ($inputs.Count -eq 0 -and -not ($Arguments -contains 'lavfi')) { $problems += 'no input file given' }
	$output = $null
	$nullOutput = $false
	if ($outputs.Count -ne 1) {
		$problems += ("exactly one output is allowed, found {0}" -f $outputs.Count)
	} else {
		$output = $outputs[0]
		if ($lastFormat -eq 'null' -and ($output -eq '-' -or $output -eq 'NUL')) {
			$nullOutput = $true
		} elseif (Test-ProtocolText $output) {
			$problems += "output is not a local file: $output"
		} elseif ($output -eq '-') {
			$problems += 'output to the console is only allowed with -f null'
		} else {
			$fullOut = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($output)
			$output = $fullOut
			if (Test-Path -LiteralPath $fullOut) { $problems += "output already exists, pick a new name: $fullOut" }
			elseif (@(Get-SequenceFiles $fullOut).Count -gt 0) { $problems += "numbered output files already exist, pick a new name: $fullOut" }
			foreach ($in in $inputs) {
				if ([string]::Equals($in, $fullOut, [StringComparison]::OrdinalIgnoreCase)) {
					$problems += 'output would overwrite an input'
				}
			}
		}
	}
	return @{ ok = ($problems.Count -eq 0); problems = $problems; inputs = $inputs; output = $output; nullOutput = $nullOutput }
}

function Format-CommandLine([string]$exe, [string[]]$Arguments) {
	return ((@($exe) + $Arguments) | ForEach-Object { ConvertTo-ProcessArgument $_ }) -join ' '
}

function Format-Bytes([long]$bytes) {
	if ($bytes -ge 1GB) { return ('{0:N2} GB' -f ($bytes / 1GB)) }
	if ($bytes -ge 1MB) { return ('{0:N1} MB' -f ($bytes / 1MB)) }
	if ($bytes -ge 1KB) { return ('{0:N0} KB' -f ($bytes / 1KB)) }
	return "$bytes bytes"
}

# Files written for a numbered output name like frame_%03d.jpg (empty for a plain name).
function Get-SequenceFiles([string]$path) {
	$leaf = Split-Path -Leaf $path
	if ($leaf -notmatch '%0?\d*d') { return @() }
	$dir = Split-Path -Parent $path
	if (-not $dir -or -not (Test-Path -LiteralPath $dir -PathType Container)) { return @() }
	$parts = [regex]::Split($leaf, '%0?\d*d')
	$pattern = '^' + (($parts | ForEach-Object { [regex]::Escape($_) }) -join '\d+') + '$'
	return @(Get-ChildItem -LiteralPath $dir -File | Where-Object { $_.Name -match $pattern } | Sort-Object Name | ForEach-Object { $_.FullName })
}

# Describes a finished output with ffprobe. Returns @{ ok; text }.
function Get-OutputSummary([string]$ffprobe, [string]$path) {
	if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { return @{ ok = $false; text = "no output file was made: $path" } }
	$size = (Get-Item -LiteralPath $path).Length
	if ($size -le 0) { return @{ ok = $false; text = "output file is empty: $path" } }
	if (-not $ffprobe) { return @{ ok = $true; text = ("{0} | {1} | not checked, ffprobe not found" -f $path, (Format-Bytes $size)) } }
	$probe = Invoke-MediaProbe -Path $ffprobe -Arguments @('-v', 'error', '-show_entries', 'format=duration:stream=codec_type,codec_name,width,height', '-of', 'json', $path) -TimeoutMs 60000
	if (-not $probe.ok) { return @{ ok = $false; text = "ffprobe could not read the output: $(Get-FirstLine $probe.output)" } }
	try { $info = ($probe.output | ConvertFrom-Json) } catch { return @{ ok = $false; text = 'ffprobe output was not readable' } }
	$parts = @($path)
	if ($info.PSObject.Properties['format'] -and $info.format.PSObject.Properties['duration']) {
		$d = 0.0
		if ([double]::TryParse([string]$info.format.duration, [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$d) -and $d -ge 0.05) {
			$parts += ('{0:N1} s' -f $d)
		}
	}
	$streamCount = 0
	if ($info.PSObject.Properties['streams']) {
		foreach ($s in @($info.streams)) {
			$streamCount++
			if ($s.codec_type -eq 'video') {
				$parts += ('video {0} {1}x{2}' -f $s.codec_name, $s.width, $s.height)
			} else {
				$parts += ('{0} {1}' -f $s.codec_type, $s.codec_name)
			}
		}
	}
	$parts += (Format-Bytes $size)
	if ($streamCount -eq 0) { return @{ ok = $false; text = ('output has no audio or video streams: ' + ($parts -join ' | ')) } }
	return @{ ok = $true; text = ($parts -join ' | ') }
}

# Checks, prints and runs one ffmpeg job, then checks the result. Prints its lines and sets
# $script:MediaExitCode: 0 done, 1 ffmpeg failed, 2 refused by the checks, 3 result check failed.
$script:MediaExitCode = 0
function Invoke-GuardedFfmpeg {
	param([string]$Summary, [string[]]$Arguments)
	if (-not $Summary -or -not $Summary.Trim()) {
		Write-Output 'Refused: the job needs a one-line summary in plain words.'
		$script:MediaExitCode = 2; return
	}
	$check = Test-FfmpegArgs $Arguments
	if (-not $check.ok) {
		Write-Output 'Refused. Nothing was run. Problems:'
		foreach ($p in $check.problems) { Write-Output ("  - " + $p) }
		$script:MediaExitCode = 2; return
	}
	$ffmpeg = Resolve-FfmpegTool 'ffmpeg'
	if (-not $ffmpeg) {
		Write-Output 'ffmpeg is not installed. Ask the user to run: winget install Gyan.FFmpeg'
		$script:MediaExitCode = 2; return
	}
	$ffprobe = Resolve-FfmpegTool 'ffprobe'
	if (-not $check.nullOutput) {
		$parent = Split-Path -Parent $check.output
		if ($parent -and -not (Test-Path -LiteralPath $parent)) {
			New-Item -ItemType Directory -Path $parent -Force | Out-Null
		}
	}
	$prefix = @('-hide_banner', '-nostdin', '-n')
	if ($check.nullOutput) { $prefix += @('-loglevel', 'info') } else { $prefix += @('-loglevel', 'error', '-stats', '-stats_period', '10') }
	$full = $prefix + $Arguments
	Write-Output ('Plan: ' + $Summary.Trim())
	Write-Output ('Command: ' + (Format-CommandLine $ffmpeg $full))
	$started = Get-Date
	& $ffmpeg @full 2>&1 | ForEach-Object { "$_" }
	$code = $LASTEXITCODE
	$seconds = [int]((Get-Date) - $started).TotalSeconds
	if ($code -ne 0) {
		if (-not $check.nullOutput -and (Test-Path -LiteralPath $check.output -PathType Leaf)) {
			# This run created the file (the checks refused an existing one), so it is ours to remove.
			Remove-Item -LiteralPath $check.output -Force -ErrorAction SilentlyContinue
			Write-Output 'Removed the unfinished output file.'
		}
		Write-Output ("ffmpeg failed with exit code {0} after {1} s." -f $code, $seconds)
		$script:MediaExitCode = 1; return
	}
	if ($check.nullOutput) {
		Write-Output ("Done in {0} s. This was a check only; no file was written." -f $seconds)
		$script:MediaExitCode = 0; return
	}
	$sequence = @(Get-SequenceFiles $check.output)
	if ($sequence.Count -gt 0) {
		$summaryResult = Get-OutputSummary $ffprobe $sequence[0]
		if ($summaryResult.ok) { $summaryResult.text = ("{0} files, first: {1}" -f $sequence.Count, $summaryResult.text) }
	} else {
		$summaryResult = Get-OutputSummary $ffprobe $check.output
	}
	if (-not $summaryResult.ok) {
		Write-Output ('Result check failed: ' + $summaryResult.text)
		$script:MediaExitCode = 3; return
	}
	Write-Output ("Done in {0} s. Result: {1}" -f $seconds, $summaryResult.text)
	$script:MediaExitCode = 0; return
}

# A new output path in a media-out folder next to the input. Never an existing file.
function Get-MediaOutPath([string]$inputPath, [string]$suffix, [string]$extension) {
	$parent = Split-Path -Parent $inputPath
	# An input that is already a result stays in the same media-out folder.
	if ((Split-Path -Leaf $parent) -ieq 'media-out') { $dir = $parent } else { $dir = Join-Path $parent 'media-out' }
	$base = [System.IO.Path]::GetFileNameWithoutExtension($inputPath)
	$candidate = Join-Path $dir ("{0}_{1}.{2}" -f $base, $suffix, $extension)
	$n = 2
	while (Test-Path -LiteralPath $candidate) {
		$candidate = Join-Path $dir ("{0}_{1}_{2}.{3}" -f $base, $suffix, $n, $extension)
		$n++
	}
	return $candidate
}
