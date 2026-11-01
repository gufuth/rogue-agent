// MV3 service worker. It stops after about 30 seconds idle, so:
//  - every listener is registered here at the top level, synchronously;
//  - state lives in chrome.storage, never in global variables;
//  - timers use chrome.alarms, not setTimeout.

// Toolbar click: inject the content script into the current tab only.
// activeTab grants temporary access to this tab, so no host permission is needed.
chrome.action.onClicked.addListener(async (tab) => {
	if (!tab.id) return;
	await chrome.scripting.executeScript({
		target: { tabId: tab.id },
		files: ["content.js"],
	});
});

// Messages from content scripts are untrusted: check type and fields.
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
	if (!message || typeof message !== "object") return false;
	if (message.type === "get-count") {
		chrome.storage.local.get({ count: 0 }).then(({ count }) => {
			sendResponse({ ok: true, count });
		});
		return true; // keep the channel open for the async sendResponse
	}
	if (message.type === "bump-count") {
		chrome.storage.local.get({ count: 0 }).then(({ count }) => {
			const next = Number(count) + 1;
			chrome.storage.local.set({ count: next }).then(() => sendResponse({ ok: true, count: next }));
		});
		return true;
	}
	return false;
});
