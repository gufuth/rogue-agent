"""Turn speech in a local audio or video file into an .srt caption file and a .txt transcript.

Uses faster-whisper if it is installed in this Python. Writes into a media-out folder next to
the input and never replaces an existing file. Does not download a model unless
--allow-download is given (the user must agree first; small is about 460 MB). Nothing is
uploaded.

    python transcribe.py <file> [--model small] [--language en] [--allow-download]
"""

import argparse
import os
import re
import sys
import time


def unique_path(directory: str, stem: str, ext: str) -> str:
    candidate = os.path.join(directory, f"{stem}.{ext}")
    n = 2
    while os.path.exists(candidate):
        candidate = os.path.join(directory, f"{stem}_{n}.{ext}")
        n += 1
    return candidate


def srt_time(seconds: float) -> str:
    ms = int(round(seconds * 1000))
    h, ms = divmod(ms, 3_600_000)
    m, ms = divmod(ms, 60_000)
    s, ms = divmod(ms, 1000)
    return f"{h:02}:{m:02}:{s:02},{ms:03}"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input")
    parser.add_argument("--model", default="small")
    parser.add_argument("--language", default=None)
    parser.add_argument("--allow-download", action="store_true")
    args = parser.parse_args()

    if re.match(r"^[A-Za-z][A-Za-z0-9+.\-]+:", args.input) or "://" in args.input:
        print("Refused: give the path of a file on this computer.")
        return 2
    source = os.path.abspath(args.input)
    if not os.path.isfile(source):
        print(f"Refused: file not found: {source}")
        return 2

    try:
        from faster_whisper import WhisperModel
    except ImportError:
        print(
            "faster-whisper is not installed in this Python. Ask the user to run: pip install faster-whisper"
        )
        return 2

    model = None
    last_error = None
    for device in ("cuda", "cpu"):
        try:
            model = WhisperModel(
                args.model,
                device=device,
                compute_type="default",
                local_files_only=not args.allow_download,
            )
            used_device = device
            break
        except Exception as error:  # noqa: BLE001 - report the real reason below
            # The graphics card may lack CUDA libraries; the CPU is tried next.
            last_error = error
    if model is None:
        if not args.allow_download:
            print(
                f"The '{args.model}' speech model is not on this computer yet. It downloads once from "
                "Hugging Face (tiny about 75 MB, base about 145 MB, small about 460 MB, medium about 1.5 GB). "
                "Ask the user, then run again with --allow-download."
            )
            print(f"(Details: {last_error})")
        else:
            print(f"Could not load the speech model: {last_error}")
        return 2

    out_dir = os.path.join(os.path.dirname(source), "media-out")
    os.makedirs(out_dir, exist_ok=True)
    stem = os.path.splitext(os.path.basename(source))[0] + "_transcript"
    srt_path = unique_path(out_dir, stem, "srt")
    txt_path = unique_path(out_dir, stem, "txt")

    print(
        f"Plan: transcribe {os.path.basename(source)} with the '{args.model}' model on {used_device}."
    )
    started = time.time()
    segments, info = model.transcribe(source, language=args.language, vad_filter=True)
    count = 0
    with (
        open(srt_path, "x", encoding="utf-8") as srt,
        open(txt_path, "x", encoding="utf-8") as txt,
    ):
        for segment in segments:
            count += 1
            text = segment.text.strip()
            srt.write(
                f"{count}\n{srt_time(segment.start)} --> {srt_time(segment.end)}\n{text}\n\n"
            )
            txt.write(f"[{srt_time(segment.start)[:8]}] {text}\n")
    seconds = int(time.time() - started)
    print(
        f"Done in {seconds} s. Language {info.language}, {info.duration:.1f} s of audio, {count} lines.\n"
        f"Captions: {srt_path}\nTranscript: {txt_path}"
    )
    if count == 0:
        print("No speech was found.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
