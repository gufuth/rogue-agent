// Runs inside the test page after the script settles. `check(name, pass, detail)`
// records a result; `sleep(ms)` waits; window.__rogue holds what the GM shims saw.
const buttons = () => document.querySelectorAll("[data-copy-md]");

// The article arrives 1.5 s late, so the button is there only if waitFor worked.
check("button injected once after late load", buttons().length === 1, `found ${buttons().length}`);
check("button sits in the article header", !!document.querySelector('[data-testid="post"] header [data-copy-md]'));

buttons()[0] && buttons()[0].click();
await sleep(50);
const copied = window.__rogue.clipboard.map((c) => c.text);
check("click copies exactly once", copied.length === 1, `clipboard writes: ${copied.length}`);

const expected = [
	"# Field notes on *small* tools",
	"",
	"Small tools win when they do **one** job. Read the [guide](https://example.com/guide).",
	"",
	"## What to keep",
	"",
	"- One button",
	"- No settings page",
	"",
	"Run `npm test` before you ship.",
	"",
].join("\n");
check("clipboard holds the expected Markdown", copied[0] === expected, JSON.stringify(copied[0]));

// SPA navigation: the URL changes without a reload; the script must not add a second button.
history.pushState({}, "", "#next-post");
await sleep(1500);
check("no duplicate button after a URL change", buttons().length === 1, `found ${buttons().length}`);
