# Site analysis playbook

Goal: know what to change, where the data really comes from, and what will stop the script, before writing code. Every claim in the script header should point back to something in this evidence.

## Tools Rogue Agent has for this
| Tool | Good for | Cannot |
|---|---|---|
| `browser` (open, snapshot, click, type, scroll, screenshot) | what the user sees after JavaScript; numbered elements; screenshots; letting the user sign in (`visible: true`) | run your JavaScript in the page, show network calls, show shadow roots |
| `fetch_web_content` | raw server HTML, JSON endpoints, robots.txt, docs | run JavaScript |
| `analyze-site.ps1` (this skill) | headers + CSP, cookie names, rendered DOM, requested URLs, framework, embedded JSON, selector stats | see signed-in pages (fresh profile), keep response bodies |
| `test-userscript.ps1` | running code against a saved page, including `element.shadowRoot` and iframe checks in an assert file | reach the live site with the user's session |
| `run_commands` | anything above from the shell, `curl -I` for headers | (it is the user's machine: no installs without asking) |

## Order of work
1. **Screenshot and snapshot** the exact page and state the user means. Write down the one or two elements the feature touches.
2. **analyze-site.ps1** on the URL (signed-out) or on the user's saved page (signed-in). Read `report.json`:
   - `http.csp`, `http.cspNotes`: what will be blocked.
   - `http.cookieNames`, `structure.passwordFields`: is the content behind a session?
   - `spa.contentAddedByJavaScript`, `framework`: needs waiting and re-run on navigation.
   - `embeddedData`: `__NEXT_DATA__`, `__NUXT__`, `window.__X__` state, JSON-LD. Often the cleanest data source.
   - `network.apiCandidates`: JSON/API URLs the page itself called. Open one with `fetch_web_content`; if it answers without a session, its shape is the contract.
   - `selectors`: what stable hooks exist (`data-testid`, `aria-label`, readable ids) and how much is generated class noise.
   - `structure.iframes`, `customElements`: content that lives in frames or shadow roots.
   - `robotsDisallow`: paths the site asks robots to avoid. A user-run userscript is not a crawler, but anything that fetches many pages should respect it.
3. **Pick the data source**: API JSON > embedded state JSON > JSON-LD > DOM text. DOM is still right for UI changes (add a button, hide a panel).
4. **Pick selectors** (below) and confirm each one against `rendered.html` (search the file) or a `browser` snapshot.
5. **Save a fixture**: copy `rendered.html` (or the user's saved page), trim it to the region the script touches, keep the stable hooks. If content arrives late on the real site, wrap its insertion in `setTimeout` in the fixture.

## Selector ladder (best first)
1. Readable `id` (`#comments`, not `#_R_5knd_` or `#a7f3c9`).
2. Test hooks: `[data-testid="..."]`, `[data-test]`, `[data-qa]`, `[data-cy]`. Teams keep these stable for their own tests.
3. ARIA: `[role="dialog"][aria-label="Share"]`, `button[aria-label="Like"]`.
4. Semantic tag + stable attribute: `article`, `main`, `nav`, `time[datetime]`, `a[href^="/user/"]`, `input[name="q"]`, `form[action$="/search"]`.
5. Text of a short, stable label, matched in code (`[...document.querySelectorAll("button")].find(b => b.textContent.trim() === "Save")`). Language-dependent: say so.
Never: generated classes (`css-1x2y3z`, `sc-abc123`, `_x9Yz1`, `Button-module__Button___scH9Z`), `:nth-child` chains, deep descendant paths, XPath by position. Anchor on the closest stable ancestor, then search inside it.

## SPA behaviour
- Signs: `contentAddedByJavaScript: true`, a framework in the report, the URL changes on click without a page load (check with `browser` snapshot before/after).
- Handling: wait with MutationObserver plus timeout; re-run on URL change; idempotent mount; re-attach if the framework re-renders your node away.
- Prefer reacting to the data (API JSON) over parsing text that re-renders.

## Shadow DOM
- `customElements` in the report hint at it; `rendered.html` does not contain open shadow roots.
- Open roots: `host.shadowRoot.querySelector(...)`; walk down host by host. Closed roots (`mode: "closed"`) cannot be read from outside; say so and pick another hook.
- Styles you add to the document do not reach inside a shadow root; add a `<style>` inside the root instead.
- Test it: in the assert file, `document.querySelector("my-widget").shadowRoot` works in the headless test.

## Iframes
- Same-origin iframe: `frame.contentDocument` works. Cross-origin: it does not; the script must run inside the frame (`@match` the frame's URL and drop `@noframes`; extension: `all_frames: true`) and talk to the top page with `postMessage` (check `event.origin`).

## Auth, CORS, CSP, rate limits
- Auth: requests from page context (`fetch` in a userscript) carry the user's cookies for that site. That is the feature, and also the risk: never send anything to a different host.
- CORS: page `fetch` to another origin is limited by the target's CORS and the page's `connect-src`. `GM_xmlhttpRequest` (+ `@connect`) or the extension service worker are not.
- CSP: strict `script-src` blocks inline `<script>` injection and bookmarklets; scripts that stay in the manager's sandbox are usually fine.
- Rate limits: look for `RateLimit-*`/`Retry-After` headers (`http.rateLimitHeaders`). Default to at most one request per second, a hard cap on total requests, and stop on 403/429.
- Terms: some sites forbid automated collection. If the task is bulk collection, read the terms and ask the user first.
