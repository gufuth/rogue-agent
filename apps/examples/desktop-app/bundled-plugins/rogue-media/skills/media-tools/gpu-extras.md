# Graphics card extras (Tier 2, optional)

Use these only when the doctor found the tool and the user asked for this result. Before running, say in one line: it is optional, roughly how long it will take, and how much graphics memory it needs. Read the GPU line from the doctor (`nvidia-gpu`, with `vramMiB`). Without an NVIDIA card these tools may still run on the CPU, but many times slower; say so.

All of them work on frames, so the usual shape is: pull frames out with an FFmpeg job, run the tool on the frame folder, then put the frames back together with an FFmpeg job (keep the original audio with `-i ORIGINAL -map 0:v -map 1:a`). Keep every folder inside `media-out`. Never write over the source.

## Upscale (Real-ESRGAN, `realesrgan-ncnn-vulkan`)
- Picture: `realesrgan-ncnn-vulkan -i IN.png -o C:\...\media-out\IN_x4.png -n realesrgan-x4plus`
- Video: frames out (`-i IN -qscale:v 1 C:\...\media-out\frames\%06d.png`), then `realesrgan-ncnn-vulkan -i frames -o frames_x4 -n realesr-animevideov3 -s 2`, then frames back in at the source frame rate.
- Time: about 1 to 2 seconds per small frame on a mid-range card; a 1 minute 1080p clip can take 30 minutes or more. Memory: 2 to 4 GB.

## Smooth slow motion or more frames (RIFE, `rife-ncnn-vulkan`)
- `rife-ncnn-vulkan -i frames -o frames_2x` doubles the frame count; rebuild at double the frame rate for smoother motion, or at the same rate for 2x slow motion.
- Time: roughly the clip length times 2 to 5 on a mid-range card. Memory: 2 to 4 GB.

## Upscale for drawings and anime (waifu2x, `waifu2x-ncnn-vulkan`)
- `waifu2x-ncnn-vulkan -i IN.png -o OUT.png -s 2 -n 1` (`-n` is noise removal from 0 to 3).
- Best on flat colour art, not on camera footage.

## Fix dark video (DarkIR, only from the user's tools folder)
- The doctor reports where it found DarkIR, its Python and its model file. Run its own script with that Python, reading frames from `media-out` and writing to a new folder in `media-out`. Follow the README in that folder for the exact arguments; do not guess them.
- Time: about 1 second per 1080p frame on a 12 GB card. Memory: about 5 GB. A 1 minute clip at 30 frames per second is about 1800 frames, so about 30 minutes.

## After any of these
Rebuild the video with an FFmpeg job through `ffmpeg-safe.ps1` so the result is checked with ffprobe, then tell the user the numbers. Offer to delete the frame folders only if the user wants the space back; do not delete them yourself without asking.
