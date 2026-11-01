# Chrome / Edge extensions, Manifest V3

Written from developer.chrome.com pages listed in `sources.md` (read 2026-11-01).

## Folder shape
```
my-extension/
  manifest.json
  service-worker.js     background logic (no DOM)
  content.js            runs in matching pages (isolated world)
  popup.html / popup.js optional toolbar UI (scripts from files only, no inline <script>)
  options.html          optional settings page
  icons/16.png 48.png 128.png
```

## manifest.json essentials
- `"manifest_version": 3`, `name`, `version` (1 to 4 dot-separated numbers), `description`.
- `"background": { "service_worker": "service-worker.js" }` (add `"type": "module"` for ES modules). No `background.scripts`, no `persistent`.
- `"action"` (not `browser_action`/`page_action`), with `default_popup` or an `onClicked` listener.
- `content_scripts`: `matches` (required), `js`, `css`, `run_at` (`document_idle` default, `document_start`, `document_end`), `all_frames`, `match_about_blank`, `world` (`ISOLATED` default or `MAIN`).
- `content_security_policy` is an object: `{ "extension_pages": "script-src 'self'; object-src 'self'" }`. No `unsafe-eval`, no remote hosts.

## Permissions, least first
| Need | Ask for |
|---|---|
| Act on the current tab when the user clicks | `activeTab` + `scripting` (temporary host access to that tab only, no install warning for hosts) |
| Always run on a few known sites | `content_scripts.matches` / `host_permissions` with those hosts |
| Sites chosen later by the user | `optional_host_permissions`, then `chrome.permissions.request()` from a user gesture |
| Save settings | `storage` |
| Block/redirect/modify requests | `declarativeNetRequest` (or `declarativeNetRequestWithHostAccess` + host permissions, no install warning) |
| Timers | `alarms` |

`permissions` holds named APIs; host patterns go in `host_permissions`. Changes to `permissions`, `host_permissions` or `content_scripts.matches` show the user a new warning on update. Avoid `<all_urls>`, `tabs` (activeTab is usually enough), `webRequest`, `cookies`, `history`, `debugger`. `webRequestBlocking` does not exist for MV3 extensions.

## Service worker rules
- Stops after about 30 s without events; one event or API call over 5 minutes, or a `fetch` waiting over 30 s, also ends it.
- Globals are lost when it stops: keep state in `chrome.storage` (or IndexedDB).
- Register every listener at the top level, synchronously. Listeners added inside a callback can miss the event that woke the worker.
- Use `chrome.alarms` (minimum period 30 s) for timers, not `setTimeout`/`setInterval`.
- No DOM. For DOM parsing use an offscreen document or do it in the content script.

## Content scripts
- Isolated world: shares the page DOM, not its JavaScript variables. Can use `chrome.storage`, `chrome.i18n`, `chrome.runtime.sendMessage/connect/onMessage` directly; everything else goes through the service worker by message.
- `world: "MAIN"` runs in the page's own JavaScript context; then the page's CSP applies and the page can see and tamper with your code. Use only to read page objects.
- Filter anything from the page or another site before inserting it: `textContent`, never `innerHTML`; `JSON.parse`, never `eval`.

## chrome.scripting (inject on demand)
```js
await chrome.scripting.executeScript({ target: { tabId, allFrames: false }, files: ["content.js"] });
await chrome.scripting.executeScript({ target: { tabId }, func: (a) => document.title + a, args: ["!"] });
await chrome.scripting.insertCSS({ target: { tabId }, files: ["style.css"] });
await chrome.scripting.registerContentScripts([{ id: "x", matches: ["https://example.com/*"], js: ["content.js"] }]);
```
Needs `scripting` plus host access (`host_permissions` or `activeTab`). `world` defaults to `ISOLATED`. Use `files` or `func`, not both.

## Messaging
```js
// content.js
const reply = await chrome.runtime.sendMessage({ type: "get-count" });
// service-worker.js (top level)
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type !== "get-count") return false;
  chrome.storage.local.get({ count: 0 }).then((v) => sendResponse(v));
  return true; // async reply
});
```
- Return `true` to answer later (most compatible), or return a promise.
- Service worker to a tab: `chrome.tabs.sendMessage(tabId, msg)`.
- Treat content-script messages as untrusted (a compromised page can craft them): check `type` and fields, and limit what a message can make the worker do.
- Web pages can message the extension only if listed in `externally_connectable`.

## Storage
`chrome.storage.local` (this device), `chrome.storage.sync` (synced, small quotas: check the storage API page before relying on a size), `chrome.storage.session` (memory, cleared on restart). All async. Never store secrets the user did not choose to store.

## declarativeNetRequest
```json
"declarative_net_request": { "rule_resources": [ { "id": "rules", "enabled": true, "path": "rules.json" } ] }
```
```json
[ { "id": 1, "priority": 1, "action": { "type": "block" },
    "condition": { "urlFilter": "||ads.example.com^", "resourceTypes": ["script", "image"] } } ]
```
Actions: `block`, `allow`, `allowAllRequests`, `upgradeScheme`, `redirect`, `modifyHeaders`. Condition: `urlFilter` or `regexFilter`, `resourceTypes`, `requestDomains`, `initiatorDomains`, `requestMethods`, `tabIds`, `domainType`. Dynamic rules (`updateDynamicRules`) persist; session rules (`updateSessionRules`) clear on restart. Limits: 30,000 dynamic rules, 5,000 session rules, 1,000 regex rules per type.

## No remotely hosted code
Everything that runs must ship inside the package: no remote `<script src>`, no fetched code run with `eval`/`new Function`, no `importScripts("https://...")`. Fetching JSON or CSS at run time is fine. Bundle libraries locally. The `userScripts` API is only for user-supplied scripts (managers like Tampermonkey) and needs the user to enable it.

## Testing
1. `check-extension.ps1 -Dir <folder>` (manifest, files, permissions, remote code, `node --check`).
2. Content-script logic: `test-userscript.ps1 -Script content.js -Fixture page.html -Assert assert.js` (no metadata block = all shims available, runs at document-idle; `chrome.*` is not stubbed, so guard calls with `typeof chrome !== "undefined" && chrome.runtime`).
3. Load unpacked (user does it): `chrome://extensions` or `edge://extensions` > Developer mode > Load unpacked > folder. Then "Inspect views: service worker" for its console. Do not claim it loads until the user confirms.
