---
name: tool-finder
description: Load this first whenever the user asks whether a tool exists, has been looked up, or what could do a job, and whenever an ask needs a capability in video, audio, music, voice, captions, cutting silence or dead air, cleaning or smoothing footage, stems, speech cleanup, trimming long command output, or Svelte interface parts, even when no tool is named. It holds the user's own catalog of tools already found, which is the only place to answer "have we looked that up". Matches the ask by meaning and names the best entry. Never installs anything.
license: Apache-2.0
compatibility: Any. Read-only lookup of one JSON file.
---

# Tool finder

The user says what they want, not which tool. Match the meaning of the ask against `needs` and `does` in the catalog and name the best fit.

The catalog is `tool_catalog.json`. If a file with that name exists in the Rogue Agent data folder, use it; otherwise use the copy next to this skill (`<skill-root>\tool_catalog.json`). It is a list of `tools`; each has `id`, `name`, `url`, `license`, `needs`, `does`, `improves`, `verdict`, `state`.

## Steps
1. List only the names and `does` lines first (for example `(Get-Content -Raw "<path>" | ConvertFrom-Json).tools | ForEach-Object { "$($_.id) | $($_.name) | $($_.does)" }`). Do not paste the whole file into the chat. Open the one to three nearest entries in full.
2. Pick by meaning, not keyword. If nothing fits, say nothing about the catalog and carry on with the task.
3. Check what is already on this computer first (the media-tools skill and its doctor). If something installed does the job, use it, and mention a catalog entry only when it would improve that.
4. Answer in one line: the tool, what it does for this ask, its `state`, and its licence.
5. **Never install.** `state: cataloged` means not installed. Give the entry's `url` and licence and let the user decide. Tools with a non-commercial, AGPL or unclear licence get a plain warning before anything else.
6. `verdict: STEAL` means the idea is worth copying into something we already have, not installing the tool.

Do not edit the catalog from here. It is read-only.
