---
name: media-tools
description: Edit, check and read video and audio files with tools already installed on this computer. Use for trimming, joining, speeding up, making a clip vertical or square, captions, loudness, removing silence, exporting for YouTube or social apps, contact sheets, finding scene cuts, transcribing speech, and "read this video" requests. Also covers optional graphics card extras (upscale, smooth slow motion, fixing dark video) when they are installed. Always runs the media doctor first.
license: Apache-2.0
compatibility: Windows. Needs FFmpeg on this computer for everything; Python with faster-whisper for transcribing; the graphics card extras are optional.
---

# Media tools

Scripts live in the `scripts` folder of this skill (the skill root is given with this skill). In the commands below, `<skill-root>` means that folder. Run every script like this so it works on any Windows setup:

    powershell -NoProfile -ExecutionPolicy Bypass -File "<skill-root>\scripts\<script>.ps1" <arguments>

## Rules (always)
1. **Doctor first.** Before offering or running any media action, run `doctor.ps1` and read its JSON. Only offer what it says is `found`. Do not guess.
   When this skill says to run `ffprobe`, `yt-dlp`, `scenedetect`, `auto-editor`, `whisper-cli` or `python` directly, use the full `path` the doctor reported for it, in quotes (`& "C:\path\tool.exe" ...` in PowerShell). The bare name may not work. The scripts find FFmpeg on their own.
2. **Missing tool:** tell the user the exact `installHint` from the doctor (for example `winget install Gyan.FFmpeg`). Never install anything yourself.
3. **Never touch the source.** Outputs go to a `media-out` folder next to the input, with a new name. Never use `-y`, never write over a file.
4. **Say it, then run it.** Before each job, tell the user in one plain line what will happen and show the exact command. The scripts print both.
5. **FFmpeg goes through `ffmpeg-safe.ps1`.** Write a job file, then run it. Do not call `ffmpeg` directly. The script refuses network addresses, missing inputs, more than one output, existing outputs, and filters that read other files or take outside commands.
6. **Check the result.** `ffmpeg-safe.ps1` checks the output with ffprobe and prints length, size, picture size and codecs. Tell the user what came out, using those numbers.
7. **No uploads.** Nothing is sent anywhere. Do not add telemetry, upload steps or online services. Downloading an online video with yt-dlp happens only when the user gives the link and asks.
8. **Burned-in captions need libass.** Promise them only when the doctor shows `"libass": true` for ffmpeg. Otherwise offer a separate `.srt` file or soft subtitles instead.
9. **Long jobs** run through the normal command tool; FFmpeg prints progress every 10 seconds. Tell the user roughly how long it may take.
10. **Graphics card extras (Tier 2) never run unless the user asks.** Read `gpu-extras.md` first.

## How to run a FFmpeg job
Write a JSON job file into the `media-out` folder next to the input, for example `media-out\job-trim.json`:

    {
      "summary": "Keep 0:05 to 0:20 of talk.mp4",
      "args": ["-ss", "5", "-i", "C:\\clips\\talk.mp4", "-t", "15", "-c:v", "libx264", "-c:a", "aac", "C:\\clips\\media-out\\talk_trim.mp4"]
    }

`args` are FFmpeg arguments without the word `ffmpeg`. Use full paths. Inside filters use single quotes, never double quotes. Then run:

    powershell -NoProfile -ExecutionPolicy Bypass -File "<skill-root>\scripts\ffmpeg-safe.ps1" "C:\clips\media-out\job-trim.json"

Exit codes: 0 done, 1 FFmpeg failed (read its error), 2 refused by the checks (fix the job), 3 the result check failed.
Add `-CheckOnly` to test a job without running it. For a check that writes no file (loudness, silence, scenes) end the args with `"-f", "null", "-"`.

## Tier 0: FFmpeg recipes (args for the job file)
Recipes are written as space-separated args. In the job file each one is its own array item, and a filter graph is one item with no quotes around it.
- **Look at a file:** run `ffprobe -v error -show_entries format=duration,size:stream=codec_type,codec_name,width,height,r_frame_rate -of json "<file>"` directly (it only reads).
- **Trim (fast, cuts on keyframes):** `-ss START -i IN -t LENGTH -c copy OUT`. **Trim (exact):** same with `-c:v libx264 -crf 20 -c:a aac`.
- **Join clips with the same format:** write `list.txt` in `media-out` with lines `file 'C:\clips\a.mp4'`, then `-f concat -safe 0 -i LIST -c copy OUT`. Different formats: re-encode with `-i A -i B -filter_complex [0:v][0:a][1:v][1:a]concat=n=2:v=1:a=1[v][a] -map [v] -map [a] OUT`.
- **Speed up 2x:** `-i IN -filter_complex [0:v]setpts=0.5*PTS[v];[0:a]atempo=2.0[a] -map [v] -map [a] OUT`. Slow to half: `setpts=2.0*PTS` and `atempo=0.5`.
- **Vertical 9:16 (centre crop):** `-i IN -vf crop=ih*9/16:ih,scale=1080:1920 -c:a copy OUT`. **Square:** `crop=min(iw\,ih):min(iw\,ih),scale=1080:1080`. Keep everything with bars instead: `scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2`.
- **Burn in captions (only with libass):** `-i IN -vf subtitles='C\:/clips/media-out/talk.srt' -c:a copy OUT` (forward slashes, colon after the drive letter escaped as `\:`). **Soft captions instead:** `-i IN -i SUBS.srt -c copy -c:s mov_text OUT.mp4`.
- **Measure loudness:** `-i IN -af loudnorm=I=-16:TP=-1.5:LRA=11:print_format=summary -f null -`. **Make it even loudness (online video level):** `-i IN -af loudnorm=I=-16:TP=-1.5:LRA=11 -c:v copy OUT`.
- **Find silent parts:** `-i IN -af silencedetect=n=-30dB:d=0.5 -f null -` then read `silence_start` and `silence_end`. **Remove them:** cut the kept parts and join them, or use auto-editor if the doctor found it (`auto-editor IN --output OUT`, show the command first and write into `media-out`).
- **Export presets:** YouTube `-c:v libx264 -preset slow -crf 18 -pix_fmt yuv420p -c:a aac -b:a 192k -movflags +faststart`. Instagram or TikTok vertical: the vertical recipe plus `-c:v libx264 -crf 20 -pix_fmt yuv420p -r 30 -c:a aac -b:a 128k -movflags +faststart`. Small file for sharing: `-c:v libx264 -crf 28 -preset veryfast -c:a aac -b:a 96k`.
- **Contact sheet:** run `contact-sheet.ps1 "<video>" [-Count 8]`. It writes one image of up to 8 evenly spaced frames, each stamped with its time, plus a text file of the times.
- **Frames at scene changes:** `-i IN -vf select='eq(n,0)+gt(scene,0.3)' -vsync vfr C:\clips\media-out\scene_%03d.jpg` (the first frame is always kept, so a clip with no cuts still gives one picture). The numbered name counts as one output. Keep the threshold between 0.2 and 0.5 (lower finds more cuts).
- **Audio only:** `-i IN -vn -c:a libmp3lame -q:a 2 OUT.mp3`. **Still image to video:** `-loop 1 -i IMG -i AUDIO -c:v libx264 -tune stillimage -c:a aac -shortest -pix_fmt yuv420p OUT`.

## Tier 1: analysis
- **Transcribe (faster-whisper found):** `python "<skill-root>\scripts\transcribe.py" "<file>" --model small`. It writes `_transcript.srt` and `_transcript.txt` in `media-out`. It will not download a model unless you add `--allow-download`; first ask the user (tiny about 75 MB, small about 460 MB, medium about 1.5 GB, from Hugging Face). Use the Python path the doctor reported.
- **Transcribe (only whisper.cpp found):** make 16 kHz mono audio with a job (`-i IN -ar 16000 -ac 1 -c:a pcm_s16le OUT.wav`), then `whisper-cli -m <model.bin> -f OUT.wav -osrt -of <media-out path without extension>`. Ask the user where their model file is.
- **Scene cuts (scenedetect found):** `scenedetect -i "<video>" -o "<folder>\media-out" detect-content list-scenes save-images -n 1`. Without it, use the scene-frames recipe above, or `-i IN -vf select='gt(scene,0.3)',showinfo -f null -` and read `pts_time` values.
- **Read a video** (the user asks what is in a video):
  1. Look for captions or speech: if the file has a subtitle stream, extract it (`-i IN -map 0:s:0 OUT.srt`); otherwise transcribe it if a transcriber was found.
  2. Make a contact sheet with up to 8 keyframes (`contact-sheet.ps1`).
  3. Read the transcript and the frame times, and look at the contact sheet image if this model can see images. Say plainly what you could and could not check.
- **Online video** (only when the user gives the link and asks, and yt-dlp was found): `yt-dlp -o "<folder>\media-out\%(title).80s.%(ext)s" "<url>"`. For captions only: `yt-dlp --skip-download --write-subs --write-auto-subs --sub-langs en -o "<folder>\media-out\%(title).80s" "<url>"`.

## Tier 1: image and download tools (detect only)
The doctor also reports `imagemagick` (`magick`), `exiftool`, `pillow` (Python image library) and `yt-dlp`. Same rules as above: only offer what the doctor found, never install, never upload, use the reported `path`, write new files into `media-out`, never overwrite or edit the original.
- **Always show the exact command and the output dimensions** (width x height) before and after.
- **Reference image under 300 px wide:** say so plainly and offer a precise ImageMagick resize (for example `magick "IN" -filter Lanczos -resize 768x "media-out\NAME_768.png"`). Do not reach for AI upscaling.
- **Real-ESRGAN** only when the user explicitly asks for it. Warn first that it can change a face's identity and the texture of the image. Keep the original and write a new file.
- **Metadata:** read with `exiftool "IN"`. To remove it, write a copy (`exiftool -all= -o "media-out\NAME_clean.EXT" "IN"`), never `-overwrite_original`.
- **yt-dlp:** "the main video" means `--no-playlist` (just that one video). "All the videos" means the playlist or every video on the page. If a page is ambiguous, list first (`yt-dlp --flat-playlist --print "%(title)s %(url)s" "<url>"`), show the list and ask which. Only when the user gives the link and asks.

## Tier 2: graphics card extras
Only when the doctor found them, and only when the user asks. Read `gpu-extras.md` in this skill folder first. Before running, tell the user it is optional, about how long it will take, and how much graphics memory it needs.
