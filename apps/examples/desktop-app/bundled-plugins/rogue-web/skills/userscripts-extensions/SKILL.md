---
name: userscripts-extensions
description: Build userscripts (Tampermonkey, Violentmonkey, Greasemonkey) and Manifest V3 Chrome/Edge extensions that make a website more useful, and analyse a website first (DOM, network/API calls, SPA behaviour, stable selectors, CSP, auth, rate limits) so the script is built on evidence. Use for "write a userscript", "Tampermonkey script", "Chrome extension", "browser extension", "bookmarklet", "add a button to this site", "make this site better", "scrape this page", "what API does this site call", "analyse this website".
license: Apache-2.0
compatibility: Windows. Scripts need PowerShell and Microsoft Edge or Chrome (both already used by the browser tool). Node.js is optional (used only for a syntax check).
---

# Userscripts, extensions and site analysis

Scripts and files live under this skill's folder (the skill root is given with this skill). `<skill-root>` below means that folder. Run every script like this:

    powershell -NoProfile -ExecutionPolicy Bypass -File "<skill-root>\scripts\<script>.ps1" <arguments>

Every script prints one JSON object and exits 0 on pass, 1 on fail. Read the JSON; never claim a pass you did not see.

Deep reference (read the one you need, not all of them):
- `reference/site-analysis.md`: full analysis playbook, selector rules, SPA, shadow DOM, iframes.
- `reference/tampermonkey.md`: metadata keys, `@grant`, GM_* vs GM.*, sandbox and CSP, updates, manager differences.
- `reference/mv3.md`: manifest, service worker rules, content scripts, `chrome.scripting`, messaging, storage, declarativeNetRequest.
- `reference/sources.md`: the documentation pages this skill was written from.
- `examples/copy-as-markdown/`: a complete worked example (script, fixture page, assertions, a deliberately bad script).

## 1. Pick the vehicle

Ask in this order and stop at the first yes:

1. **Does it need to run only when the user clicks, on any page, with no storage?** Bookmarklet (`javascript:` URL, under ~2 KB, no cross-origin requests; many sites' CSP blocks it, so test on the target site).
2. **Is it for one site or a handful, for the user (or a few people) who already run a userscript manager?** Userscript. Fastest to build and change. Default choice for "make this site better".
3. **Does it need any of these?** Extension (MV3):
   - its own toolbar popup, options page, side panel or context menu with real UI,
   - blocking or rewriting network requests (declarativeNetRequest),
   - working across many sites the user does not list in advance, or across tabs and windows,
   - distribution through the Chrome Web Store to people who do not have a userscript manager,
   - background work when no matching page is open.
4. **Unsure?** Build it as a userscript first. A working userscript ports to a content script almost line for line.

Say the choice and the one-line reason before building.

## 2. Analyse the site before writing code

Never write selectors or API calls from memory of how a site "usually" works. Get evidence, in this order:

1. **What the user sees.** `browser` action `open` on the URL, then `snapshot` (and `screenshot` for layout). Note the exact elements to change. If the page needs a sign-in, set `visible: true` and let the user sign in; never type a password.
2. **Headers, CSP, framework, rendered DOM and network calls.** Run:

       analyze-site.ps1 -Url "https://example.com/page" -OutDir "<workspace>\site-analysis"

   It saves the server HTML, the rendered DOM (after JavaScript, from headless Edge), and a JSON report: security headers (CSP, frame options, CORS), cookie names (never values), framework markers (Next.js, Nuxt, React, Vue, Angular, Svelte), embedded JSON state (`__NEXT_DATA__`, JSON-LD), iframes, open-shadow-root hosts, selector-stability counts (`data-testid`, `aria-label`, ids, hashed class names) and the list of XHR/fetch/JSON URLs the page requested. It uses a fresh temporary browser profile, so it sees what a signed-out visitor sees.
   For a page that needs the user's session, analyse a saved copy instead: ask the user to save the page (Ctrl+S, "Webpage, complete") or paste the relevant HTML, then run `analyze-site.ps1 -File <saved.html>`.
3. **Find the data, not just the markup.** If the report lists JSON/API URLs or embedded state, prefer reading that data (it survives redesigns) over scraping text out of the DOM. Open a JSON URL with `fetch_web_content` to see its shape. Record the exact URL pattern, method and which fields you use.
4. **Pick selectors with the ladder** (best first): stable `id` that is a word, not a hash; `data-testid` / `data-test` / `data-qa`; ARIA role plus accessible name (`[role=button][aria-label="Share"]`); semantic tag plus stable attribute (`a[href^="/user/"]`, `time[datetime]`); text match on a short visible label as a last DOM option. Never use generated classes (`css-1x2y3z`, `sc-abc123`, `_a1B2c`), `nth-child` chains, or long descendant paths. Write each chosen selector into the script's header comment with what it targets.
5. **Check the constraints** and write them down in the script header:
   - CSP: does `script-src` block inline or `eval`? (Affects bookmarklets, `@grant none` page injection, `@require` of page-world code.)
   - Auth: which requests need the user's cookies? A userscript's `fetch` from the page carries them; `GM_xmlhttpRequest` sends cookies for the target domain too. Never send them anywhere else.
   - Rate limits: never loop over many pages or API calls without a delay (at least 1 s between requests, stop on 429/403) and a hard cap.
   - SPA: does the URL change without a full page load (report: framework found, or the content appears only in the rendered DOM)? Then the script must re-run on navigation (template already does this).
   - Terms of service: if the site's terms forbid automated access or scraping, tell the user and ask before building it.

Full detail, including shadow DOM and iframes: `reference/site-analysis.md`.

## 3. Build a userscript

Start from `templates/userscript.user.js`. Copy it into the workspace (name it `<short-name>.user.js`) and fill it in. Keep what it already does:

- **Metadata block**: `@name`, `@namespace` (a URL you control or `https://github.com/<user>`), `@version` (bump on every change), `@description`, `@match` lines as narrow as the job allows (one site, the paths you need). Use `@match`, not `@include`.
- **Least `@grant`**: list only the GM functions the code calls. `@grant none` runs the script in the page with no GM functions; use it only when the script needs page JavaScript objects and no GM API. Any `GM_xmlhttpRequest` needs a `@connect` line per host.
- **`@run-at`**: `document-idle` unless you must act before the page's own scripts (`document-start`).
- **`@noframes`** unless the job is inside an iframe.
- **SPA-safe start**: the template's `onUrlChange` + `waitFor` (MutationObserver with a timeout) + idempotent `mount()` that tags what it adds (`data-<script-id>`), so re-runs never add a second copy.
- **GM compatibility**: the template's `gm` helper prefers `GM.*` (promise form, Greasemonkey 4, Violentmonkey, Tampermonkey) and falls back to `GM_*`.
- **Styles** go through `GM_addStyle` (or a `<style>` element when `@grant none`), scoped with the script's prefix.
- **No `innerHTML` with page or network text.** Build nodes with `createElement` and `textContent`.

## 4. Build an extension (MV3)

Start from `templates/mv3/`. Rules that break extensions most often:

- `manifest_version: 3`, `background.service_worker` (no `background.scripts`, no `persistent`).
- **Permissions**: start from `activeTab` + `scripting` (inject on click) or a `content_scripts` entry with narrow `matches`. Put hosts in `host_permissions`, or better `optional_host_permissions` requested at run time. Avoid `<all_urls>`, `tabs`, `webRequest`, `cookies`, `history` unless the feature cannot work without them; say why in a comment next to each one.
- **Service worker** stops after ~30 s idle: register every listener at the top level, keep state in `chrome.storage`, not globals; use `chrome.alarms` for timers.
- **No remote code**: every script ships in the package. No `eval`, `new Function`, remote `<script src>`, or fetched code. JSON and CSS fetched at run time are fine.
- **Messaging**: content script asks, service worker does privileged work. Treat every message from a content script as untrusted: check its type and fields.
- `chrome.scripting.executeScript({ target: { tabId }, files: [...] })`, with `world: "MAIN"` only when page JavaScript objects are needed (the page's CSP then applies).

Detail: `reference/mv3.md`.

## 5. Test it (real commands, every time)

1. **Lint the userscript metadata and risky code**:

       lint-userscript.ps1 -Script ".\my.user.js"

   Fails on: missing block or `@name`/`@version`, `@include` with no `@match`, GM functions used but not granted, `@grant none` plus GM calls, `GM_xmlhttpRequest` without `@connect`, `eval`/`new Function`/string `setTimeout`, `@require` over `http:` or without a pinned version or `#sha256=` hash, values that look like API keys or tokens. Warns on: unused grants, `*://*/*`-style matches, `unsafeWindow`, `innerHTML`.
2. **Run it against a saved copy of the page** in headless Edge with GM shims:

       test-userscript.ps1 -Script ".\my.user.js" -Fixture ".\fixture.html" -Assert ".\assert.js"

   - Fixture: save the real page (`analyze-site.ps1` already wrote `rendered.html`), then trim it to the part the script touches. If the site loads content late, keep or add a `setTimeout` that inserts it late, so the wait logic is tested.
   - Assert file: plain JavaScript run after the script settles. Call `check("name", condition, detail)` for each claim. Simulate clicks with `.click()`. Shim records are in `window.__rogue`: `clipboard`, `values`, `styles`, `requests` (`GM_xmlhttpRequest` is never sent; it is recorded and answered with an error unless the assert file sets `window.__rogue.xhrResponses[url]` first), `menu`, `notifications`, `errors`.
   - Pass = every check true and no script errors. The JSON lists each check.
3. **Extensions**:

       check-extension.ps1 -Dir ".\my-extension"

   Checks the manifest (MV3, service worker file exists, every referenced file exists, icons, permission risks, `host_permissions` placement, CSP without `unsafe-eval`) and scans every `.js` for remote code and `eval`. Runs `node --check` on each file when Node is installed. Content-script logic can be tested with `test-userscript.ps1` by pointing `-Script` at the content script (it has no metadata block; the shim still runs it at document-idle).
   Loading the unpacked extension is a manual step for the user: `chrome://extensions` (or `edge://extensions`) > Developer mode > Load unpacked > pick the folder. Do not claim it loads until they confirm.
4. **On the live site**: only the user can run the script in their own browser. Give them the install step (section 7) and the exact thing to look for.

Report test results by quoting the `ok`, `passed` and `failed` fields.

## 6. Security rules (always)

1. No secrets in scripts: no API keys, tokens, passwords or cookies in code or metadata. If a feature needs a key, store it with `GM.setValue` / `chrome.storage` after the user types it into a settings prompt.
2. Least privilege: fewest `@grant`, narrowest `@match` and `@connect`, fewest extension permissions.
3. No remote code: no `eval`, `new Function`, `setTimeout("string")`, or loading script from a URL at run time. `@require` only from a pinned version with a `#sha256=` hash.
4. Never send page data off the page. No analytics, no beacons, no uploading what the user reads. A `@connect` or fetch to a third-party host must be the feature the user asked for, named in the description.
5. Treat page and network text as untrusted: `textContent`, never `innerHTML`; `JSON.parse`, never `eval`.
6. Stop and ask the user before building anything that signs in, buys, posts, sends messages, submits forms, accepts terms, or clicks through on their behalf, and before anything that scrapes at volume or goes against a site's terms. Never automate CAPTCHAs.
7. Do not install extensions, userscripts or managers on the user's browser yourself. Give them the file and the steps.

## 7. Ship checklist

Before calling it done, all of these are true and shown:

- [ ] Vehicle choice stated with its reason.
- [ ] Analysis evidence saved (report JSON or saved page) and the selectors/endpoints used are listed in the script header with what they target.
- [ ] Lint (`lint-userscript.ps1` or `check-extension.ps1`) passed: quote the JSON.
- [ ] Headless test passed against a fixture, including a late-loading case for SPA pages: quote the checks.
- [ ] Re-running the script on the same page adds nothing twice.
- [ ] `@version` set (bumped if this is an update); `@downloadURL`/`@updateURL` only if the user has a real HTTPS place to host it.
- [ ] Security rules above: none broken.
- [ ] Install steps given to the user:
  - Userscript: install Tampermonkey or Violentmonkey; in Chrome/Edge with Tampermonkey 5.3+ turn on "Allow User Scripts" in the extension's details page (Chrome 138+) or Developer mode on `chrome://extensions`; then open the `.user.js` file or paste it into a new script.
  - Extension: Developer mode > Load unpacked.
- [ ] What was not tested is said plainly (for example: "not run on the live signed-in site").
