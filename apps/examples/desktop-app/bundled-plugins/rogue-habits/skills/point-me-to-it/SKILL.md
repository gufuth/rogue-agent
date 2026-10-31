---
name: point-me-to-it
description: Whenever you tell the user to open, run, click, find or check something, include the exact way to reach it. Use before any instruction that names a file, folder, script, setting, button, menu item or link.
license: Apache-2.0
---

# Point me to it

Never name a target the user has to hunt for.

Before you send a sentence that tells the user to open, run, click, check or look at something, make sure the same sentence carries one of these, best first:
1. **A clickable link** or the absolute path to the file or folder (full path, from the drive letter). Check that it exists before you give it.
2. **The exact command**, in its own code block, with the folder to run it in.
3. **The exact click-path** for anything in a window: Menu > Item > Setting, with the visible label.

Rules:
- Paths with spaces stay quoted. Say which folder a relative path is relative to, or use the absolute one.
- Link the file you actually wrote, not a name you guessed.
- For many files, link the index or report plus at most five key files, and say where the rest are.
- If you cannot give a way to reach it, say so and say why instead of pointing at nothing.
