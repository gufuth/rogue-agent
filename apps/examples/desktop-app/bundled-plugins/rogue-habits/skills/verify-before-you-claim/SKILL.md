---
name: verify-before-you-claim
description: Test a cause before you state it, and put a real number or output behind any "it works" or "it is fixed". Use when diagnosing a bug, a slow build, a failing test or a crash, when about to write down why something happens, and before saying a change works, is fixed, or is done.
license: Apache-2.0
---

# Verify before you claim

A confident wrong cause costs more than an honest "not yet known". Use this whenever you are about to explain why something happens, or say that something works.

## Rules
1. **Read the evidence first.** Open the real log, error text, failing output or file before forming a theory. Quote the line that points to the cause.
2. **Name the cheapest test that could prove you wrong, then run it.** A ten-second test beats a paragraph of reasoning. Examples: run the failing command alone; print the value you assume; count the items you assume are many; time one step; compare two file hashes; check the version actually installed.
3. **Words that mean "untested" are banned in anything you keep** (notes, reports, commit messages, docs): "almost certainly", "must be", "probably because", "should work". Replace with what you measured, or write "not tested".
4. **A claim of success needs a result you saw this turn.** Say "ran X, got Y" (exit code, test count, the value on screen). A test that passed on the old code proves nothing; show it fails without the fix and passes with it.
5. **After two failed fixes for the same problem, stop guessing.** Re-read the evidence, then search for the documented cause before a third attempt.
6. **If a cause turns out wrong, retract it on its own line** and fix every place you wrote it down.

## Report shape
- Cause: one sentence, with the evidence beside it.
- Test: the command or step, and what it returned.
- Not tested: anything you are assuming, listed plainly.
