// ==UserScript==
// @name         Copy article as Markdown
// @namespace    https://github.com/rogue-agent-examples
// @version      1.0.0
// @description  Adds a "Copy as Markdown" button to blog posts on example.com.
// @match        https://example.com/posts/*
// @match        file:///*
// @run-at       document-idle
// @noframes
// @grant        GM_setClipboard
// @grant        GM.setClipboard
// @grant        GM_addStyle
// ==/UserScript==

/*
 * Evidence (from the saved page):
 *   Target element : [data-testid="post"]       - the article; test id, stable
 *   Title          : [data-testid="post-title"] - h1 inside the article header
 *   Body           : [data-testid="post-body"]  - paragraphs, lists, links, code
 *   Constraints    : article arrives ~1.5 s after load (SPA); classes are generated
 *                    (sc-*, _x9Yz1), so they are never used as selectors.
 * The file:/// match exists only so the headless test can run it; drop it before shipping.
 */

(() => {
	"use strict";
	const ID = "copy-md";

	const gm = {
		setClipboard(text) {
			if (typeof GM !== "undefined" && GM.setClipboard) return GM.setClipboard(text, "text");
			if (typeof GM_setClipboard === "function") return GM_setClipboard(text, "text");
			return navigator.clipboard.writeText(text);
		},
		addStyle(css) {
			if (typeof GM_addStyle === "function") return GM_addStyle(css);
			const style = document.createElement("style");
			style.textContent = css;
			document.head.append(style);
		},
	};

	function waitFor(selector, timeoutMs = 15000) {
		const found = document.querySelector(selector);
		if (found) return Promise.resolve(found);
		return new Promise((resolve) => {
			const observer = new MutationObserver(() => {
				const el = document.querySelector(selector);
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
			observer.observe(document.documentElement, { childList: true, subtree: true });
		});
	}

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
		setInterval(check, 1000);
	}

	// Inline content to Markdown: text, strong, em, code, links.
	function inline(node) {
		let out = "";
		for (const child of node.childNodes) {
			if (child.nodeType === Node.TEXT_NODE) {
				out += child.textContent.replace(/\s+/g, " ");
				continue;
			}
			if (child.nodeType !== Node.ELEMENT_NODE) continue;
			const text = inline(child);
			switch (child.tagName) {
				case "STRONG":
				case "B":
					out += `**${text}**`;
					break;
				case "EM":
				case "I":
					out += `*${text}*`;
					break;
				case "CODE":
					out += `\`${child.textContent}\``;
					break;
				case "A":
					out += `[${text}](${child.href})`;
					break;
				case "BR":
					out += "\n";
					break;
				default:
					out += text;
			}
		}
		return out;
	}

	function blocks(root) {
		const parts = [];
		for (const el of root.children) {
			const tag = el.tagName;
			if (/^H[1-6]$/.test(tag)) parts.push(`${"#".repeat(Number(tag[1]))} ${inline(el).trim()}`);
			else if (tag === "P") parts.push(inline(el).trim());
			else if (tag === "UL" || tag === "OL") {
				const items = [...el.children].map((li, i) =>
					`${tag === "OL" ? `${i + 1}.` : "-"} ${inline(li).trim()}`,
				);
				parts.push(items.join("\n"));
			} else if (tag === "PRE") parts.push("```\n" + el.textContent.replace(/\n$/, "") + "\n```");
			else if (tag === "BLOCKQUOTE") parts.push(blocks(el).split("\n").map((l) => `> ${l}`).join("\n"));
			else if (el.children.length) parts.push(blocks(el));
			else if (el.textContent.trim()) parts.push(inline(el).trim());
		}
		return parts.filter(Boolean).join("\n\n");
	}

	function toMarkdown(article) {
		const title = article.querySelector('[data-testid="post-title"]');
		const body = article.querySelector('[data-testid="post-body"]');
		const head = title ? `# ${inline(title).trim()}` : "";
		return [head, body ? blocks(body) : ""].filter(Boolean).join("\n\n") + "\n";
	}

	async function mount() {
		const article = await waitFor('[data-testid="post"]');
		if (!article || article.querySelector(`[data-${ID}]`)) return;
		const button = document.createElement("button");
		button.type = "button";
		button.setAttribute(`data-${ID}`, "");
		button.className = `${ID}-button`;
		button.textContent = "Copy as Markdown";
		button.addEventListener("click", async () => {
			await gm.setClipboard(toMarkdown(article));
			button.textContent = "Copied";
			setTimeout(() => (button.textContent = "Copy as Markdown"), 1500);
		});
		(article.querySelector("header") || article).append(button);
	}

	gm.addStyle(`.${ID}-button { margin-left: 8px; font: inherit; cursor: pointer; }`);
	mount().catch((error) => console.error(`[${ID}]`, error));
	onUrlChange(() => mount().catch((error) => console.error(`[${ID}]`, error)));
})();
