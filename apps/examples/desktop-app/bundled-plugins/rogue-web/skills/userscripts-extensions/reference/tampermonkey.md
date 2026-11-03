# Userscripts: Tampermonkey, Violentmonkey, Greasemonkey

Written from the manager docs listed in `sources.md` (read 2026-11-01). When a detail matters for the user's manager version, check the live doc.

## Metadata block

```
// ==UserScript==
// @name         Unique name (with @namespace it identifies the script)
// @namespace    https://github.com/you
// @version      1.2.3          (needed for updates; dot-separated numbers)
// @description  One line
// @match        https://example.com/path/*
// @exclude-match https://example.com/path/admin/*   (Violentmonkey name; Tampermonkey: @exclude)
// @run-at       document-idle
// @noframes
// @grant        GM_setValue
// @connect      api.example.com
// @require      https://cdn.jsdelivr.net/npm/lib@1.2.3/dist/lib.min.js#sha256=<base64-or-hex>
// @resource     css https://cdn.example.com/x@1.0.0/x.css#sha256=<hash>
// @downloadURL  https://your-host/script.user.js
// @updateURL    https://your-host/script.meta.js
// ==/UserScript==
```

Each line is `// @key value`, one space after `//`. Keys with no value: `@noframes`, `@unwrap`, `@top-level-await` (Violentmonkey).

### Where it runs
- `@match` uses Chrome match patterns `scheme://host/path` (`*` allowed in parts). Prefer it over `@include` (older, glob or regex, looser). Narrow is better: one host, the paths you need.
- `@noframes`: top frame only. Leave it out only when the target is inside an iframe.

### When it runs: `@run-at`
| Value | Meaning |
|---|---|
| `document-start` | as early as possible, before the page's own scripts (DOM mostly empty) |
| `document-body` | once `<body>` exists |
| `document-end` | at or after DOMContentLoaded |
| `document-idle` | after DOMContentLoaded. Tampermonkey's default; Violentmonkey's default is `document-end` |
| `context-menu` | Tampermonkey only: runs when chosen from the right-click menu, ignores @include/@exclude |

A script with `@require` can start later than its `@run-at` (the libraries load first).

### Permissions: `@grant`
- Each GM function the code calls needs its own line: `@grant GM_setValue`, `@grant GM.setValue`. Grant both forms when the code falls back from one to the other.
- No `@grant` at all: Tampermonkey gives an empty list; Violentmonkey gives only `GM_info`, `GM.info`, `unsafeWindow`.
- `@grant none`: no sandbox. The script runs with the page's own globals, no GM functions except `GM_info`. Use only when you need page JavaScript objects and no GM API.
- `@grant unsafeWindow` (Tampermonkey): access to the page's real `window`. Anything you put on it, the page can read and overwrite. Never expose GM functions or data through it.
- `@grant window.onurlchange` (Tampermonkey): `window.addEventListener('urlchange', ...)` for SPA navigation. `window.close`, `window.focus` also need grants.

### Network: `GM_xmlhttpRequest` and `@connect`
- Cross-origin requests that ignore the page's CORS and CSP. Each target host needs `@connect` (a domain covers its subdomains; also `self`, `localhost`, an IP, or `*`). Both the first and the final (redirected) URL are checked. A host that is not listed makes the manager ask the user.
- Cookies for the target host are sent. Treat that as the user's session: call only hosts the feature needs, never forward page data elsewhere.
- Greasemonkey 4 spells the promise form `GM.xmlHttpRequest` (capital H). Tampermonkey accepts `GM.xmlHttpRequest` too.

### Libraries: `@require` and `@resource`
- Pin an exact version and add a Subresource Integrity hash in the URL fragment: `#sha256=<hash>` (also `md5`, and `sha1`/`sha384`/`sha512` where the browser supports them; hex or base64; several separated by commas, the last supported one is used).
- Never `http://`. Never "latest". Prefer no library: modern DOM APIs cover most jobs.
- `GM_getResourceText(name)` / `GM_getResourceURL(name)` read a `@resource`.

### Updates
- `@version` must go up for managers to install an update.
- `@downloadURL` (where the full script lives) and `@updateURL` (a small `.meta.js` with only the block) must be HTTPS addresses the user controls. Leave them out for a script the user pastes in by hand.

## GM API, sync vs promise

| Sync (Tampermonkey, Violentmonkey) | Promise (Greasemonkey 4, also TM and VM) |
|---|---|
| `GM_getValue(k, d)` / `GM_setValue(k, v)` / `GM_deleteValue(k)` / `GM_listValues()` | `GM.getValue` / `GM.setValue` / `GM.deleteValue` / `GM.listValues` |
| `GM_addStyle(css)` | `GM.addStyle` (TM/VM; not in GM4: add a `<style>` element) |
| `GM_setClipboard(text, type)` | `GM.setClipboard` |
| `GM_xmlhttpRequest({...})` | `GM.xmlHttpRequest({...})` |
| `GM_notification`, `GM_openInTab`, `GM_registerMenuCommand`, `GM_getResourceURL` | `GM.notification`, `GM.openInTab`, `GM.registerMenuCommand`, `GM.getResourceUrl` (GM4 spelling) |
| `GM_info` (no grant needed) | `GM.info` |

Tampermonkey-only extras worth knowing: `GM_addElement` (adds `<script>`/`<style>`/`<img>` even under strict CSP), `GM_addValueChangeListener` (sync settings between tabs), `GM_download`, `GM_cookie`, `GM_webRequest`, `GM_getTab`/`GM_saveTab`.

Portable pattern (the template uses it): try `GM.x` first, then `GM_x`, then a plain DOM/Web API fallback.

## Sandbox, worlds and CSP
- Tampermonkey `@sandbox raw` (default today) runs in the page world and falls back to an isolated world when CSP blocks it; `@sandbox JavaScript` is for scripts that need `unsafeWindow` (Firefox gets its own world that also bypasses CSP); `@sandbox DOM` is DOM-only (isolated world).
- Violentmonkey `@inject-into page | content | auto` (default `auto`: page, falling back to content when CSP blocks). In `content` mode the script sees the DOM but not page JavaScript objects.
- Practical rules: if the script needs only the DOM, do not ask for `unsafeWindow` or `@grant none`; it then works on strict-CSP sites. If it needs page objects (a framework store, a global config), expect CSP trouble and test on the real site.
- Adding a `<script>` element with inline code into the page fails under a strict `script-src`. Use `GM_addElement` (Tampermonkey) or keep the code in the userscript itself.

## Chrome/Edge with Manifest V3 managers
Tampermonkey 5.3+ on Chromium uses the `userScripts` API, which the user must allow: "Allow User Scripts" toggle on the extension's details page (Chrome 138+), or Developer mode on `chrome://extensions` / `edge://extensions`. If a script "does nothing", check this first.

## SPA patterns
- Wait: `MutationObserver` on `document.documentElement` with `{ childList: true, subtree: true }`, disconnect when found, always with a timeout.
- Re-run on navigation: Navigation API `navigation.addEventListener('navigatesuccess', ...)` (Baseline 2026, may be missing in older browsers), `popstate`, plus a cheap 1 s `location.href` check because `history.pushState` from the page world is invisible to a sandboxed script. Tampermonkey also offers `window.onurlchange`.
- Idempotent mount: tag every node you add (`data-<script-id>`), check for it before adding, so re-runs never duplicate.
- Sites that re-render (React, Vue) can remove your node. Keep the observer running (throttled) if the element must survive re-renders, and re-attach.
