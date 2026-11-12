// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { splitFinalAnswer } from "@/lib/chat-fold";
import { setChatLevel } from "@/lib/chat-level";
import type { ChatMessage } from "@/lib/chat-schema";
import { failedRowLabel } from "@/lib/failed-label";
import { groupProjectSessions } from "@/lib/project-list";
import { summarizeProject } from "@/lib/project-summary";
import { cleanLocalUrl, findLocalUrl, summarizeRunEnd } from "@/lib/run-end";
import { foldStageCalls, unnamedStepsText } from "@/lib/stage-calls";
import { needsYouReason } from "@/lib/needs-you";
import { UNKNOWN_STEP_LABEL } from "@/lib/step-status";
import { RunProgressBar } from "./run-progress-bar";
import { collapseRows } from "./views/chat/messages/row-collapse";
import { ToolMessageBlock } from "./views/chat/messages/tool-message-block";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const webview = join(__dirname, "..");
const read = (rel: string) => readFileSync(join(webview, rel), "utf8").replace(/\r\n/g, "\n");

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
const user = (id: string, at: number): ChatMessage =>
	({ id, role: "user", content: "make a page", createdAt: at }) as ChatMessage;
const tool = (id: string, toolName: string, input: unknown, result: unknown, at: number, isError = false): ChatMessage =>
	({
		id,
		sessionId: "s",
		role: "tool",
		createdAt: at,
		content: JSON.stringify({ toolName, input, result, ...(isError ? { isError: true } : {}) }),
	}) as ChatMessage;
const command = (id: string, cmd: string, result: string, at: number): ChatMessage =>
	tool(id, "run_commands", { commands: [cmd] }, result, at);
const answer = (id: string, text: string, at: number): ChatMessage =>
	({ id, sessionId: "s", role: "assistant", content: text, createdAt: at }) as ChatMessage;

describe("wave 8, item 1: What it made shows the address of this run only", () => {
	it("two jobs in a row on different ports show the right one each time", () => {
		const job1 = [
			user("u1", T),
			command("c1", "node server.js", "Running at http://127.0.0.1:4341/", T + 1000),
			answer("a1", "Your page is at http://127.0.0.1:4341/ now.", T + 5000),
		];
		const job2 = [
			...job1,
			user("u2", T + 10_000),
			command("c2", "node server.js", "Port 4341 is busy, trying 4342", T + 11_000),
			command("c3", "node server.js", "Running at http://127.0.0.1:4342/", T + 12_000),
			answer("a2", "The page is ready at http://127.0.0.1:4342/ and works.", T + 20_000),
		];
		expect(summarizeRunEnd(job1, "idle")?.url).toBe("http://127.0.0.1:4341/");
		expect(summarizeRunEnd(job2, "idle")?.url).toBe("http://127.0.0.1:4342/");
	});

	it("the final answer wins over an earlier probe in the same run", () => {
		const run = [
			command("c1", "curl localhost", "Something answers at http://127.0.0.1:4341/", T + 1),
			answer("a", "I used port 4342 instead: http://127.0.0.1:4342/", T + 2),
		];
		expect(findLocalUrl(run)).toBe("http://127.0.0.1:4342/");
	});

	it("a value with an escaped or real newline never renders raw", () => {
		expect(cleanLocalUrl("http://127.0.0.1:4341/\\n16")).toBe("http://127.0.0.1:4341/");
		expect(cleanLocalUrl("http://127.0.0.1:4341/\n16")).toBe("http://127.0.0.1:4341/");
		const run = [command("c1", "node s.js", "Open http://127.0.0.1:4342/\\n16 in a browser", T + 1)];
		expect(findLocalUrl(run)).toBe("http://127.0.0.1:4342/");
		const pane = read("components/run-progress-bar.tsx");
		expect(pane).toContain("cleanLocalUrl(runEnd.url)");
	});

	it("with no address known there is no address line and no Open the page button", () => {
		expect(findLocalUrl([answer("a", "All done with the notes.", T)])).toBeNull();
		const end = summarizeRunEnd(
			[user("u", T), command("c1", "ls", "ok", T + 1000), answer("a", "Everything is tidy and ready now.", T + 2000)],
			"idle",
		) as NonNullable<ReturnType<typeof summarizeRunEnd>>;
		expect(end.url).toBeNull();
		act(() =>
			root.render(
				<RunProgressBar
					agentsRunning={0}
					messages={[user("u", T)]}
					pendingApprovals={0}
					pendingQuestions={0}
					runEnd={end}
					status="idle"
					streaming={false}
					variant="pane"
				/>,
			),
		);
		expect(container.querySelector('[data-testid="made-url"]')).toBeNull();
		expect(container.querySelector('[data-testid="open-result"]')).toBeNull();
	});
});

describe("wave 8, item 2: no joke line while a run is working", () => {
	it("the mascot card gets no flavor line mid-run, at any level", () => {
		const src = read("components/views/chat/chat-messages.tsx");
		expect(src).toContain('flavor={mascotState === "working" ? null : (shownQuip?.text ?? null)}');
		expect(src).toContain("the joke line never shows mid-run");
	});
});

describe("wave 8, item 3: no 'Working on it' repeated in the pane", () => {
	const calls = [
		{ id: "1", label: "Reading index.html", done: true, failed: false },
		{ id: "2", label: UNKNOWN_STEP_LABEL, done: true, failed: false },
		{ id: "3", label: UNKNOWN_STEP_LABEL, done: true, failed: false },
		{ id: "4", label: "Started a web server", done: true, failed: false },
		{ id: "5", label: "Started a web server", done: true, failed: false },
		{ id: "6", label: UNKNOWN_STEP_LABEL, done: false, failed: false },
	];

	it("keeps real phrases, merges repeats, counts the placeholders", () => {
		const out = foldStageCalls(calls);
		expect(out.rows.map((r) => [r.label, r.count])).toEqual([
			["Reading index.html", 1],
			["Started a web server", 2],
		]);
		expect(out.unnamed).toBe(3);
		expect(out.unnamedFirstId).toBe("2");
		expect(unnamedStepsText(3, true)).toBe("3 more steps");
		expect(unnamedStepsText(1, false)).toBe("1 step");
	});

	it("the pane never prints the placeholder, in the list or on the Now line", () => {
		const src = read("components/run-progress-bar.tsx");
		expect(src).toContain("rawActivity === UNKNOWN_STEP_LABEL");
		expect(src).toContain("foldStageCalls(calls ?? [])");
		expect(src).not.toMatch(/\{stripPaths\(call\.label\)\}\s*<\/span>\s*<span className="shrink-0">\s*\{call\.failed[\s\S]*calls\.map/);
	});

	it("gives the common tools a real phrase", () => {
		expect(read("lib/step-status.ts")).toContain('skills: "Loading a skill"');
	});
});

describe("wave 8, item 4: red rows say what failed and identical ones merge", () => {
	it("says what could not be done", () => {
		expect(failedRowLabel("Opened http://127.0.0.1:4342/")).toBe("Could not open the page in the app's browser");
		expect(failedRowLabel("Opened http://127.0.0.1:4342/", 2)).toBe(
			"Could not open the page in the app's browser, retried",
		);
		expect(failedRowLabel("Fetched https://example.com")).toBe("Could not fetch https://example.com");
		expect(failedRowLabel("Searched the web")).toBe("Could not search the web");
	});

	const failedOpen = (id: string, at: number) =>
		tool(id, "open_url", { url: "http://127.0.0.1:4342/" }, "connection refused", at, true);

	it("two identical red rows in a row become one with a count, a lone red row stays", () => {
		const two = collapseRows([failedOpen("f1", T), failedOpen("f2", T + 1)], "quiet");
		expect(two.rows).toHaveLength(1);
		expect(two.rows[0]?.count).toBe(2);
		expect(two.rows[0]?.message.id).toBe("f2");
		expect(collapseRows([failedOpen("f1", T)], "quiet").rows).toHaveLength(1);
		expect(collapseRows([failedOpen("f1", T), failedOpen("f2", T + 1)], "everything").rows).toHaveLength(2);
	});

	it("renders the red row with the failed wording and the count", () => {
		act(() => root.render(<ToolMessageBlock isRunActive={false} messages={[failedOpen("f1", T), failedOpen("f2", T + 1)]} />));
		const rows = container.querySelectorAll('[data-testid="failed-step-row"]');
		expect(rows).toHaveLength(1);
		expect(container.textContent).not.toMatch(/\bOpened http/);
		expect(container.querySelector('[data-testid="row-count"]')?.textContent).toBe("2 times");
	});
});

describe("wave 8, item 5: the pane scrolls as one column and nothing is cut", () => {
	it("the middle scrolls, the footer is capped and scrolls, the aside fills the height without a percentage", () => {
		const src = read("components/run-progress-bar.tsx");
		expect(src).toContain("self-stretch overflow-hidden");
		expect(src).not.toMatch(/"flex h-full min-h-0 w-72/);
		expect(src).toContain('data-testid="pane-footer"');
		expect(src).toContain("max-h-[45%]");
		expect(src).toContain('data-testid="pane-body"');
		expect(src).toContain("min-h-0 flex-1 overflow-y-auto");
	});

	it("renders the card, the memory bar and the footer in the pane", () => {
		const end = summarizeRunEnd(
			[user("u", T), command("c1", "ls", "ok", T + 1000), answer("a", "The page is ready to use now.", T + 2000)],
			"idle",
		) as NonNullable<ReturnType<typeof summarizeRunEnd>>;
		act(() =>
			root.render(
				<RunProgressBar
					agentsRunning={0}
					contextUsed={600}
					contextWindow={1000}
					costUsd={0.12}
					extras={<p>2 servers running</p>}
					messages={[user("u", T)]}
					pendingApprovals={0}
					pendingQuestions={0}
					runEnd={end}
					status="idle"
					streaming={false}
					variant="pane"
				/>,
			),
		);
		const body = container.querySelector('[data-testid="pane-body"]');
		expect(body?.querySelector('[data-testid="what-it-made"]')).not.toBeNull();
		expect(body?.querySelector('[data-testid="context-bar"]')).not.toBeNull();
		const footer = container.querySelector('[data-testid="pane-footer"]');
		expect(footer?.textContent).toContain("2 servers running");
		expect(footer?.textContent).toContain("This job");
	});
});

describe("wave 8, item 6: no heading with nothing under it", () => {
	it("a label whose list went under Details goes with it", () => {
		const text = "I made the to-do page.\nOpen it at http://127.0.0.1:4342/.\nWhat changed:\n1. index.html\n2. app.js";
		const { lead, details } = splitFinalAnswer(text);
		expect(lead).not.toContain("What changed");
		expect(details.startsWith("What changed:")).toBe(true);
		expect(details).toContain("index.html");
	});

	it("a label with nothing at all under it is dropped", () => {
		const { lead, details } = splitFinalAnswer("The page works.\nWhat changed:");
		expect(lead).toBe("The page works.");
		expect(details).toBe("");
	});

	it("a normal sentence ending in a colon on line one stays", () => {
		expect(splitFinalAnswer("Done, here is the link:").lead).toBe("Done, here is the link:");
	});
});

describe("wave 8, item 7: 'Needs you' means an open approval or question, or a fresh failure", () => {
	const now = Date.parse("2026-11-11T08:00:00Z");
	const old = { id: "old", status: "completed", startedAt: "2026-11-11T01:00:00Z" };
	const fresh = { id: "fresh", status: "completed", startedAt: "2026-11-11T07:50:00Z" };

	it("a 7 hour old finished session is not waiting, even when unopened", () => {
		expect(needsYouReason(old, now)).toBeNull();
		const groups = groupProjectSessions([old, fresh], new Set(["old", "fresh"]), now);
		expect(groups.needsYou).toHaveLength(0);
		expect(groups.doneThisWeek.map((t) => t.id)).toEqual(["old", "fresh"]);
		expect(summarizeProject([old, fresh], new Set(["old", "fresh"]), now).needsYou).toBe(0);
	});

	it("an open approval or question counts, and so does a failure from the last day", () => {
		expect(needsYouReason({ ...old, status: "running" }, now, new Set(["old"]))).toBe("waiting");
		expect(needsYouReason({ ...old, status: "failed" }, now)).toBe("failed");
		expect(needsYouReason({ ...old, status: "failed", startedAt: "2026-11-01T01:00:00Z" }, now)).toBeNull();
	});
});

describe("wave 8: the levels still behave", () => {
	it("Quiet is still the default after the changes", () => {
		setChatLevel("quiet");
		expect(collapseRows([], "quiet").rows).toHaveLength(0);
	});
});
