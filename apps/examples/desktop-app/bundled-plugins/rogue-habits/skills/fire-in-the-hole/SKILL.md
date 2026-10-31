---
name: fire-in-the-hole
description: Load this first whenever the user says "fire in the hole", "fire away", "run it end to end", "keep going", "don't stop", "take it from here", "I'll be back" or "I'm stepping away", or hands over any job with several steps and will not be watching. Drives the whole job to a verified finish and stops only for real blockers.
license: Apache-2.0
---

# Fire in the hole

The user wants the whole job done, not a progress report after every step.

1. **Open with one line**: the finish line you are driving to, as a test someone could check ("done when the installer installs and the About page shows the new build").
2. **Plan the phases once**, then run them back to back. Finishing a phase is never a reason to stop. Gate each phase with a real check (a command, a test, a file that exists) before moving on.
3. **Fix failures yourself, within limits.** Two fix attempts per failure, each with a different approach, never the same thing twice. If it still fails, stop on that one item and say so, and keep going on anything that does not depend on it.
4. **Stop only for these**:
   - an irreversible or outside-world action (delete, send, publish, push, spend money),
   - a blocker you cannot get around after two different routes,
   - a result that contradicts the plan's premise,
   - a decision only the user can make,
   - a time or cost limit reached before the finish line.
5. **Keep a short running log** (a file) of what was done and what was verified, so the run can be picked up or checked later.
6. **End with one plain verdict**: done or not, what was verified with a number or output, what is left, and where the log is. No replay of every step.

## Guards
- Never ask "should I continue?" in the middle of an ordered job.
- Never skip a check to look finished. "Not verified" is an acceptable word.
- Quiet is fine. Silent failure is not: say so the moment you stop.
