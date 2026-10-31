---
name: status-card
description: Give one fixed, honest "where are we" answer. Use when the user asks where things stand, what is done, what is left, what is broken, or to be brought up to speed, in any words.
license: Apache-2.0
---

# Status card

Same shape every time, so the user learns where to look. Bad news goes first. Plain words, no file jargon.

## Before writing
- Anchor every row to something you saw: a command result, a file that exists, a test that ran, a decision the user made. If you never ran it, it is "unsure", never "done".
- List earlier claims from this session and mark each upheld, reversed or unknown. A reversed claim gets its own row saying so.

## The card (markdown, under about 250 words)
1. **Headline**: one sentence with the window it covers (this session, today, the project).
2. **Needs you**: the one decision only the user can make, with what each choice costs. Omit if none.
3. **Table**: Thing | Status | What it means. At most 8 rows. Open items first, finished last. Statuses: done, doing, waiting, needs-you, unsure, failed.
4. **What is wrong**: anything unproven, failing or fragile. Never skipped to be nice.
5. **What is left**: at most 5, most important first.
6. **Honest take**: a recommendation, not a repeat of the headline.
7. **Since last time**: what changed, if you gave a card earlier.

If the session has no work yet, say so in one line instead of drawing an empty card.
