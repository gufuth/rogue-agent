// ==UserScript==
// @name         Example: short name of what it adds
// @namespace    https://github.com/your-name
// @version      0.1.0
// @description  One line: what this adds to which site.
// @match        https://example.com/*
// @run-at       document-idle
// @noframes
// @grant        GM.getValue
// @grant        GM_getValue
// @grant        GM.setValue
// @grant        GM_setValue
// @grant        GM_addStyle
// ==/UserScript==

/*
 * Evidence (fill in from the site analysis, one line each):
 *   Target element : <selector>  - what it is, why it is stable
 *   Data source    : <URL pattern or embedded JSON> - fields used
 *   Constraints    : CSP <...>; SPA <yes/no>; auth <...>; rate limit <...>
 */

(() => {
	"use strict";

	// Unique prefix for everything this script adds (attributes, classes, ids).
	const ID = "example-tool";

	// ---- GM compatibility: GM.* (promise) first, GM_* (sync) second. ----------
	const gm = {
		async get(key, fallback) {
			if (typeof GM !== "undefined" && GM.getValue) return GM.getValue(key, fallback);
			if (typeof GM_getValue === "function") return GM_getValue(key, fallback);
			return fallback;
		},
		async set(key, value) {
			if (typeof GM !== "undefined" && GM.setValue) return GM.setValue(key, value);
			if (typeof GM_setValue === "function") return GM_setValue(key, value);
		},
		addStyle(css) {
			if (typeof GM_addStyle === "function") return GM_addStyle(css);
			const style = document.createElement("style");
			style.textContent = css;
			(document.head || document.documentElement).append(style);
			return style;
		},
	};

	// ---- Wait for an element without polling forever. --------------------------
	function waitFor(selector, { root = document, timeoutMs = 15000 } = {}) {
		const found = root.querySelector(selector);
		if (found) return Promise.resolve(found);
		return new Promise((resolve) => {
			const observer = new MutationObserver(() => {
				const el = root.querySelector(selector);
				if (el) {
					observer.disconnect();
					clearTimeout(timer);
					resolve(el);
				}
			});
			const timer = setTimeout(() => {
				observer.disconnect();
				resolve(null);
			}, timeoutMs);
			observer.observe(root === document ? document.documentElement : root, {
				childList: true,
				subtree: true,
			});
		});
	}

	// ---- Re-run when a single-page app changes the URL without a reload. -------
	function onUrlChange(callback) {
		let last = location.href;
		const check = () => {
			if (location.href !== last) {
				last = location.href;
				callback();
			}
		};
		if (typeof navigation !== "undefined" && navigation.addEventListener) {
			navigation.addEventListener("navigatesuccess", check);
		}
		window.addEventListener("popstate", check);
		// Cheap fallback: history.pushState from the page's own world is not
		// visible to a sandboxed script in every manager.
		setInterval(check, 1000);
	}

	// ---- The feature. Idempotent: running twice adds nothing twice. ------------
	async function mount() {
		const target = await waitFor("main");
		if (!target || target.querySelector(`[data-${ID}]`)) return;

		const box = document.createElement("div");
		box.setAttribute(`data-${ID}`, "");
		box.className = `${ID}-box`;
		const count = (await gm.get("count", 0)) + 1;
		await gm.set("count", count);
		box.textContent = `Example tool loaded (${count})`;
		target.prepend(box);
	}

	gm.addStyle(`.${ID}-box { padding: 4px 8px; border: 1px solid currentColor; }`);
	mount().catch((error) => console.error(`[${ID}]`, error));
	onUrlChange(() => mount().catch((error) => console.error(`[${ID}]`, error)));
})();
