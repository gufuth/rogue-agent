// Content script: isolated world, sees the page DOM but not the page's JavaScript.
// Privileged work (storage across tabs, network, other tabs) goes through the
// service worker by message. Never use innerHTML with page or network text.
(() => {
	const ID = "example-tool";
	if (document.querySelector(`[data-${ID}]`)) return; // idempotent: may be injected twice

	const box = document.createElement("div");
	box.setAttribute(`data-${ID}`, "");
	box.style.cssText = "padding:4px 8px;border:1px solid currentColor";
	box.textContent = "Example tool loaded";
	(document.querySelector("main") || document.body).prepend(box);

	if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.sendMessage) {
		chrome.runtime
			.sendMessage({ type: "bump-count" })
			.then((reply) => {
				if (reply && reply.ok) box.textContent = `Example tool loaded (${reply.count})`;
			})
			.catch(() => {});
	}
})();
