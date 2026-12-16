// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ChatMessage } from "@/lib/chat-schema";
import { PANE_MIN_WINDOW_PX, paneOpenSnapshot } from "@/lib/progress-pane-state";
import { findLocalUrl, summarizeRunEnd } from "@/lib/run-end";
import { RunEndCard } from "./run-end-card";
import { RunProgressBar } from "./run-progress-bar";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const webview = join(__dirname, "..");
const read = (rel: string) => readFileSync(join(webview, rel), "utf8").replace(/\r\n/g, "\n");
const css = read("app/calm-tokens.css");

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
	window.localStorage.clear();
});
afterEach(() => {
	act(() => root.unmount());
	container.remove();
});

const T = 1_700_000_000_000;
const user = { id: "u1", role: "user", content: "make a page", createdAt: T } as ChatMessage;
const command = (id: string, output: string, at: number): ChatMessage =>
	({
		id,
		role: "tool",
		createdAt: at,
		content: JSON.stringify({
			toolName: "run_commands",
			input: { commands: ["node server.js"] },
			result: output,
		}),
	}) as ChatMessage;
const answer = (text: string, at: number): ChatMessage =>
	({ id: "a1", role: "assistant", content: text, createdAt: at }) as ChatMessage;

describe("wave 6, item 1 (wave 29: from 1000 px): the pane opens by itself on a wide window", () => {
	it("is open at about 1000 px and closed at 800 px", () => {
		expect(PANE_MIN_WINDOW_PX).toBe(1000);
		Object.defineProperty(window, "innerWidth", { configurable: true, value: 1000 });
		expect(paneOpenSnapshot()).toBe(true);
		Object.defineProperty(window, "innerWidth", { configurable: true, value: 800 });
		expect(paneOpenSnapshot()).toBe(false);
	});

	it("stays closed only when the person closed it", () => {
		Object.defineProperty(window, "innerWidth", { configurable: true, value: 1000 });
		window.localStorage.setItem("ra.progressPane.open", "0");
		expect(paneOpenSnapshot()).toBe(false);
		window.localStorage.setItem("ra.progressPane.open", "1");
		Object.defineProperty(window, "innerWidth", { configurable: true, value: 1200 });
		expect(paneOpenSnapshot()).toBe(true);
	});
});

describe("wave 6, item 2: the composer footer never overlaps", () => {
	it("hides labels by the width of the chat column, not the window", () => {
		const bar = read("components/views/chat/chat-input-bar.tsx");
		expect(bar).toContain("@max-[560px]:sr-only");
		expect(bar).toContain("@max-[560px]:max-w-none");
		expect(bar).not.toMatch(/[^@]max-\[560px\]:sr-only/);
		const picker = read("components/views/chat/workspace-selector.tsx");
		expect(picker).toContain("@max-[560px]:sr-only");
		expect(read("app/page.tsx")).toContain('"@container flex min-h-0 flex-col"');
	});
});

describe("wave 6, item 3: a normal finish shows the one Done card", () => {
	const run = [
		user,
		command("c1", "To-do page running at http://127.0.0.1:4341/", T + 1000),
		answer("The file is complete and coherent, and all three stages are finished.", T + 90_000),
	];

	it("builds a summary for a run that only ran commands, for both finished states", () => {
		for (const status of ["idle", "completed"]) {
			const s = summarizeRunEnd(run, status);
			expect(s).not.toBeNull();
			expect(s?.sentence).toContain("The file is complete");
		}
		expect(summarizeRunEnd(run, "running")).toBeNull();
	});

	it("finds the address the run started", () => {
		expect(findLocalUrl(run.slice(1))).toBe("http://127.0.0.1:4341/");
		expect(summarizeRunEnd(run, "idle")?.url).toBe("http://127.0.0.1:4341/");
	});

	it("shows the tick and one Done line (wave 7 moved the buttons into the pane)", () => {
		const s = summarizeRunEnd(run, "idle")!;
		act(() => root.render(<RunEndCard summary={s} />));
		expect(container.querySelector('[data-testid="run-end-card"]')).not.toBeNull();
		expect(container.textContent).toContain("Done in 1:30");
	});
});

describe("wave 6, item 3b: Continue with another model lives in the overflow menu", () => {
	it("is a menu item in the header and no longer floats above the composer", () => {
		expect(read("components/agent-header.tsx")).toContain("Continue with another model");
		expect(read("app/page.tsx")).not.toContain("<ContinueWithAnotherModel");
	});
});

describe("wave 6, item 4: the Now line shows a real step or nothing", () => {
	it("never says Writing the answer or Thinking", () => {
		const msgs = [user, answer("Let me make the files.", T + 500)];
		act(() =>
			root.render(
				<RunProgressBar
					agentsRunning={0}
					messages={msgs}
					pendingApprovals={0}
					pendingQuestions={0}
					status="running"
					streaming
				/>,
			),
		);
		const text = container.textContent ?? "";
		expect(text).not.toContain("Writing the answer");
		expect(text).not.toContain("Now: Thinking");
	});
});

describe("wave 6, item 5: the final answer is quieter", () => {
	it("caps answer headings at 14 px semibold, tables at 12.5 px, code blocks at 12 px text-2", () => {
		expect(css).toMatch(/\[data-ra-voice\] \.cline-markdown :is\(h1, h2, h3, h4, h5, h6\) \{[^}]*font-weight: 600/);
		expect(css).toMatch(/\[data-ra-voice\] \.cline-markdown h3 \{[^}]*font-size: calc\(14 \* var\(--calm-u\)\)/);
		expect(css).toMatch(/\[data-streamdown="table"\][^{]*\{[^}]*font-size: calc\(12\.5 \* var\(--calm-u\)\)/);
		expect(css).toMatch(/\[data-streamdown="code-block"\][^{]*\{[^}]*color: var\(--calm-t2\);[^}]*font-size: calc\(12 \* var\(--calm-u\)\)/);
	});
});

describe("wave 6, item 6: the jump arrow sits at the bottom right", () => {
	it("moves the scroll-to-bottom button out of the middle", () => {
		expect(css).toMatch(/\.cline-message-scroller-button\.cline-message-scroller-button \{[^}]*inset-inline-start: auto;[^}]*inset-inline-end: (?:0\.75|1)rem/);
	});
});

describe("wave 6, item 7: edit rows show a green +N chip", () => {
	it("colours the diff chip green and red", () => {
		expect(css).toContain('[data-diff="additions"] {\n\tcolor: var(--calm-done);');
		expect(css).toContain('[data-diff="deletions"] {\n\tcolor: var(--calm-fail);');
	});

	it("adds up the +N -M across the files a run changed", () => {
		const edit = {
			id: "e1",
			role: "tool",
			createdAt: T + 500,
			content: JSON.stringify({
				toolName: "editor",
				input: { path: "a.html", old_text: "a", new_text: "b\nc" },
				result: {},
			}),
		} as ChatMessage;
		const s = summarizeRunEnd([user, edit, answer("I changed the page now for you.", T + 2000)], "idle");
		expect(s?.filesChanged).toBe(1);
		expect(s?.additions).toBeGreaterThan(0);
	});
});
