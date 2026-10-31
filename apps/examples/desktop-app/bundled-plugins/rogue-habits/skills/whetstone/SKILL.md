---
name: whetstone
description: Get a hard, independent review of finished work before calling it done. Use when the user says "whetstone this", "tear this apart", "review this hard", "red-team it", "is this actually good", or when you are about to call a build, fix, plan, document or code change finished or ready to send.
license: Apache-2.0
---

# Whetstone

Work you just made always looks fine to you. Sharpen it against someone who did not make it.

1. **State the contract in two lines**: what the work was supposed to do, and who it is for. Judge against that first, craft second. Well made but off-brief fails.
2. **Get a reviewer who did not do the work.** Best: a sub-agent or a different model given only the work and the contract, told to find faults, not to praise. If neither exists, re-read the work as a stranger and test it by running it, not by rereading your own reasoning.
3. **Hunt on purpose** for: a requirement that was quietly dropped, a claim with no evidence behind it, something that works only on the happy path, leftovers (placeholders, old names, debug output), and anything you did not actually run.
4. **Rank the findings.** P0 breaks the contract or is untrue. P1 will bite later. P2 is polish. Reject a finding only with a reason you can show (a test, a line of the file), never with a feeling.
5. **Fix P0 once, then re-check it.** If a P0 survives the fix, stop and tell the user plainly instead of a third round.
6. **Report**: what was checked, what was found, what was fixed, what is still open. A passing review is not a guarantee, so say what the reviewer could not see.

## Guards
- The reviewer is never the same pass that wrote the work.
- Do not add features to satisfy a reviewer; subtract or fix.
- Do not call it clean if you skipped the review. Say it was not reviewed.
