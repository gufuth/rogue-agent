---
name: be-ambitious
description: Turn a rough or vague ask into a stronger, checkable prompt before any work starts. Use when the user says "be ambitious", "set the bar higher", "what would the best people do here", or gives a big open-ended task with no way to tell if the result is right.
license: Apache-2.0
---

# Be ambitious

Idea credit: public write-ups on raising the ambition of an agent prompt (Felix Rieseberg, "How to be more ambitious", and the community skill that follows it). The text here is our own.

1. **Name the field** in one line ("this is a database migration"). If you cannot tell, ask once.
2. Answer four questions, two lines each, for that field:
   - What would the best practitioners do that this ask does not mention?
   - What raw material would they start from, rather than something already summarized?
   - Which specific methods and tools would they use?
   - What outside check can say yes or no? Write it as a pass/fail line.
   If you cannot name a real source or tool for any of these, say so. Never invent one.
3. Write **one** improved prompt in a single copyable block, carrying the raw material, the methods and the pass/fail check.
4. Offer to run it ("Run this now?") and run nothing until the user says go.

## Guards
- Never call a harder target easy; say how it will be measured.
- The judge is a file, a test or a different model, never the model that did the work.
- Skip creative drafting and matters of taste.
