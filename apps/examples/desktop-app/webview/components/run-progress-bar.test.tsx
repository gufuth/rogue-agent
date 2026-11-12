// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ChatMessage } from "@/lib/chat-schema";
import { RunProgressBar } from "./run-progress-bar";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(() => {
	act(() => root.unmount());
	container.remove();
});

const messages = [
	{ id: "u1", role: "user", content: "fix it", createdAt: Date.now() - 5000 },
	{
		id: "t1",
		role: "tool",
		content: JSON.stringify({ toolName: "read_files", input: {}, result: { ok: 1 } }),
		createdAt: Date.now() - 4000,
	},
	{
		id: "t2",
		role: "tool",
		content: JSON.stringify({ toolName: "editor", input: {} }),
		createdAt: Date.now() - 3000,
	},
] as ChatMessage[];

const props = {
	messages,
	pendingApprovals: 0,
	pendingQuestions: 0,
	streaming: false,
	agentsRunning: 2,
};

const bar = () => container.querySelector<HTMLElement>('[data-testid="run-progress-bar"]');
const click = (el: Element | null | undefined) =>
	act(() => {
		el?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
	});

let k = 0;
const base0 = Date.now() - 60_000;
const tool = (toolName: string, input: unknown, result?: unknown) =>
	({
		id: `p${k}`,
		role: "tool",
		createdAt: base0 + 1000 * ++k,
		content: JSON.stringify({ toolName, input, ...(result !== undefined ? { result } : {}) }),
		meta: { toolCallId: `call${k}` },
	}) as unknown as ChatMessage;
const user = { id: "pu", role: "user", content: "fix it", createdAt: base0 } as ChatMessage;
const planned = (labels = ["Read the code", "Fix the bug", "Run tests"]) => {
	k = 0;
	return [
		user,
		tool("set_plan", { stages: labels.map((label) => ({ label })) }, "ok"),
		tool("update_stage", { id: "s1", status: "doing" }, "ok"),
		tool("read_files", { files: [{ path: "src/a.ts" }] }, { ok: 1 }),
		tool("update_stage", { id: "s1", status: "done", evidence: "read src/a.ts" }, "ok"),
		tool("update_stage", { id: "s2", status: "doing" }, "ok"),
		tool("run_commands", { commands: ["npm test"] }),
	];
};

describe("RunProgressBar, the right-hand pane", () => {
	it("is a 288 px column on surface-1 with a line on its left edge", () => {
		act(() => root.render(<RunProgressBar {...props} agentsRunning={0} messages={planned()} status="running" />));
		expect(bar()?.tagName).toBe("ASIDE");
		expect(bar()?.getAttribute("data-variant")).toBe("pane");
		const cls = bar()?.className ?? "";
		expect(cls).toContain("w-72");
		expect(cls).toContain("bg-calm-s1");
		expect(cls).toContain("border-l");
		expect(cls).toContain("border-calm-line");
	});

	it("shows the state word in its job colour and the clock", () => {
		act(() => root.render(<RunProgressBar {...props} agentsRunning={0} messages={planned()} status="running" />));
		const word = container.querySelector('[data-testid="state-word"]');
		expect(word?.className).toContain("text-calm-live");
		expect(word?.textContent).toBe("Running");
		expect(container.querySelector('[data-testid="run-clock"]')).not.toBeNull();
		expect(bar()?.getAttribute("data-light")).toBe("working");
	});

	it("lists every stage by its full name, wrapped, never cut with an ellipsis", () => {
		const long = "Create the to-do page and wire the buttons";
		act(() =>
			root.render(
				<RunProgressBar {...props} agentsRunning={0} messages={planned([long, "Fix the bug", "Run tests"])} status="running" />,
			),
		);
		const names = [...container.querySelectorAll('[data-testid="stage-name"]')];
		expect(names.map((n) => n.textContent)).toEqual([`1. ${long}`, "2. Fix the bug", "3. Run tests"]);
		for (const name of names) {
			expect(name.className).not.toContain("truncate");
			expect(name.className).not.toContain("line-clamp");
			expect(name.className).toContain("break-words");
		}
		const row = names[0].closest("li");
		expect(row?.innerHTML ?? "").not.toContain("truncate");
	});

	it("marks done, now and waiting, with the current stage in text-1 and the rest in text-2", () => {
		act(() => root.render(<RunProgressBar {...props} agentsRunning={0} messages={planned()} status="running" />));
		const rows = [...container.querySelectorAll("[data-stage-id]")];
		expect(rows.map((r) => r.getAttribute("data-stage-status"))).toEqual(["done", "doing", "pending"]);
		const names = [...container.querySelectorAll('[data-testid="stage-name"]')];
		expect(names[1].className).toContain("text-calm-t1");
		expect(names[0].className).toContain("text-calm-t2");
		expect(names[2].className).toContain("text-calm-t2");
		expect(rows[0].textContent).toContain("1 step");
		expect(rows[2].textContent).toContain("Waiting");
		// Done shows a green tick, now a blue spinner, waiting a hollow grey circle.
		expect(rows[0].querySelector("svg")?.getAttribute("class")).toContain("text-calm-done");
		expect(rows[1].querySelector("svg")?.getAttribute("class")).toContain("text-calm-live");
		expect(rows[2].querySelector("svg")?.getAttribute("class")).toContain("text-calm-t3");
	});

	it("says what it is doing right now under the current stage only", () => {
		act(() => root.render(<RunProgressBar {...props} agentsRunning={0} messages={planned()} status="running" />));
		const nows = container.querySelectorAll('[data-testid="stage-now"]');
		expect(nows).toHaveLength(1);
		expect(nows[0].textContent).toBe("Now: Running the tests (still going)");
		expect(nows[0].closest("li")?.getAttribute("data-stage-status")).toBe("doing");
	});

	it("opens a stage's steps and proof on click, with no popover and nothing floating over the chat", () => {
		act(() => root.render(<RunProgressBar {...props} agentsRunning={0} messages={planned()} status="running" />));
		expect(container.querySelector('[data-testid="stage-panel"]')).toBeNull();
		expect(container.innerHTML).not.toContain("bottom-full");
		expect(container.querySelector('[role="dialog"]')).toBeNull();
		const rows = [...container.querySelectorAll("[data-stage-id]")];
		// The current stage is open by itself (wave 7); finished ones are closed.
		expect(rows[0].querySelector('[data-testid="stage-calls"]')).toBeNull();
		expect(rows[1].querySelector('[data-testid="stage-calls"]')?.textContent).toContain("Running the tests");
		expect(rows[0].textContent).not.toContain("Proof");
		click(rows[0].querySelector("button"));
		expect(rows[0].querySelector('[data-testid="stage-proof"]')?.textContent).toContain("read src/a.ts");
	});

	it("shows this job's cost once, muted, at the bottom, and nowhere else", () => {
		act(() =>
			root.render(<RunProgressBar {...props} agentsRunning={0} costUsd={0.012} messages={planned()} status="running" />),
		);
		const cost = container.querySelector('[data-testid="pane-cost"]');
		expect(cost?.textContent).toBe("This job: $0.012");
		expect(container.textContent?.match(/\$\d/g)).toHaveLength(1);
		act(() => root.render(<RunProgressBar {...props} agentsRunning={0} messages={planned()} status="running" />));
		expect(container.querySelector('[data-testid="pane-cost"]')).toBeNull();
	});

	it("has a quiet Where are you at button that answers inline, and a neutral outlined Stop", () => {
		let stopped = 0;
		act(() =>
			root.render(
				<RunProgressBar
					{...props}
					agentsRunning={0}
					messages={planned()}
					onStop={() => {
						stopped++;
					}}
					status="running"
				/>,
			),
		);
		const btn = container.querySelector<HTMLButtonElement>('[data-testid="where-at-button"]');
		expect(btn?.textContent).toContain("Where are you at?");
		expect(container.querySelector('[data-testid="where-at-answer"]')).toBeNull();
		click(btn);
		const answer = container.querySelector('[data-testid="where-at-answer"]');
		expect(answer?.textContent?.length).toBeGreaterThan(10);
		// Inline in the pane, not floating.
		expect(answer?.className).not.toContain("absolute");
		const stop = container.querySelector<HTMLButtonElement>('[data-testid="pane-stop"]');
		expect(stop?.textContent).toBe("Stop");
		expect(stop?.getAttribute("title")).toContain("Stop the agent");
		expect(stop?.className).toContain("border-calm-line");
		// Stop is not a failure: never red.
		expect(stop?.className).not.toContain("calm-fail");
		click(stop);
		expect(stopped).toBe(1);
	});

	it("keeps the quiet extras (servers, what the app did on its own) in the pane", () => {
		act(() =>
			root.render(
				<RunProgressBar
					{...props}
					agentsRunning={0}
					extras={<span data-testid="x-servers">2 servers running</span>}
					messages={planned()}
					status="running"
				/>,
			),
		);
		expect(container.querySelector('[data-testid="pane-extras"] [data-testid="x-servers"]')).not.toBeNull();
	});

	it("shows the plan-changed note and the out-of-date line inline", () => {
		const msgs = planned();
		k = 10;
		msgs.push(
			tool(
				"set_plan",
				{ stages: [{ label: "Read the code" }, { label: "Fix the bug" }, { label: "Write the changelog" }], explanation: "Tests were not asked for." },
				"ok",
			),
		);
		for (let i = 0; i < 11; i++) msgs.push(tool("read_files", {}, { ok: 1 }));
		act(() => root.render(<RunProgressBar {...props} agentsRunning={0} messages={msgs} status="running" />));
		expect(container.querySelector('[data-testid="plan-change-note"]')?.textContent).toContain("Tests were not asked for.");
		expect(container.querySelector('[data-testid="plan-stale"]')?.textContent).toContain("Plan may be out of date");
	});

	it("is loud when it needs you, amber, and says how long it has waited", () => {
		act(() =>
			root.render(<RunProgressBar {...props} agentsRunning={0} messages={planned()} pendingApprovals={1} status="running" />),
		);
		const banner = container.querySelector('[data-testid="needs-you-card"]');
		expect(banner?.getAttribute("role")).toBe("alert");
		expect(banner?.textContent).toContain("Needs you (1)");
		expect(banner?.textContent).toContain("1 approval waiting");
		expect(banner?.textContent).toContain("clock is paused");
		expect(banner?.className).toContain("bg-calm-ask");
		const word = container.querySelector('[data-testid="state-word"]');
		expect(word?.textContent).toBe("Needs you");
		expect(word?.className).toContain("text-calm-ask");
	});

	it("after the run ends, wears green Ready and counts what finished", () => {
		act(() => root.render(<RunProgressBar {...props} agentsRunning={0} messages={planned()} status="idle" />));
		expect(bar()?.getAttribute("data-light")).toBe("finished");
		const word = container.querySelector('[data-testid="state-word"]');
		expect(word?.textContent).toBe("Ready");
		expect(word?.className).toContain("text-calm-done");
		expect(bar()?.textContent).not.toContain("Finished:");
		expect(container.querySelector('[data-testid="pane-stop"]')).toBeNull();
		expect(container.querySelector('[data-testid="where-at-button"]')).toBeNull();
	});

	it("stays as an empty pane when nothing ran, and hides a plan left over from an earlier prompt", () => {
		act(() => root.render(<RunProgressBar {...props} agentsRunning={0} status="idle" />));
		expect(bar()?.textContent).toContain("Nothing running yet.");
		const msgs = [...planned(), { id: "pu2", role: "user", content: "next job", createdAt: Date.now() - 1000 } as ChatMessage];
		act(() => root.render(<RunProgressBar {...props} agentsRunning={0} messages={msgs} status="idle" />));
		expect(bar()?.textContent).not.toContain("Fix the bug");
	});

	it("without a stage list, says what it is doing in one wrapped line", () => {
		act(() => root.render(<RunProgressBar {...props} status="running" />));
		expect(bar()?.getAttribute("data-light")).toBe("working");
		expect(container.querySelector('[data-testid="stage-now"]')?.textContent).toContain("Editing files");
		expect(container.querySelector('[data-testid="pane-counts"]')).toBeNull();
	});

	describe("may be stuck", () => {
		const failing = (id: string): ChatMessage =>
			({
				id,
				role: "tool",
				createdAt: Date.now() - 1000,
				content: JSON.stringify({ toolName: "run_commands", input: { c: "x" }, result: "boom", isError: true }),
			}) as ChatMessage;
		const loop = [messages[0] as ChatMessage, failing("f1"), failing("f2"), failing("f3")];
		it("warns on three identical failures, with Stop and Keep waiting, and Keep waiting hides it without stopping", () => {
			let stopped = 0;
			act(() =>
				root.render(
					<RunProgressBar
						{...props}
						messages={loop}
						onStop={() => {
							stopped++;
						}}
						status="running"
					/>,
				),
			);
			const warn = container.querySelector('[data-testid="may-be-stuck"]');
			expect(warn?.textContent).toContain("It tried this 3 times");
			expect(warn?.className).toContain("bg-calm-ask");
			act(() => container.querySelector<HTMLButtonElement>('[data-testid="keep-waiting"]')?.click());
			expect(container.querySelector('[data-testid="may-be-stuck"]')).toBeNull();
			expect(stopped).toBe(0);
		});
	});
});

describe("RunProgressBar, the line left when the pane is closed", () => {
	it("shows nothing when idle", () => {
		act(() => root.render(<RunProgressBar {...props} status="idle" variant="line" />));
		expect(bar()).toBeNull();
	});

	it("is one 28 px line: state word, stage x of y, clock", () => {
		act(() =>
			root.render(<RunProgressBar {...props} agentsRunning={0} messages={planned()} status="running" variant="line" />),
		);
		expect(bar()?.getAttribute("data-variant")).toBe("line");
		const line = container.querySelector('[data-testid="progress-line"]');
		expect(line?.className).toContain("h-7");
		expect(line?.textContent).toMatch(/^Running\s*· stage 2 of 3 · \d+:\d{2}$/);
		// Nothing of the old strip is left: no chips, no stage popover, no Stop, no money.
		expect(container.querySelector('[data-testid="stages-pill"]')).toBeNull();
		expect(container.querySelector('[data-testid="stage-dots"]')).toBeNull();
		expect(container.querySelector('[data-testid="stage-panel"]')).toBeNull();
		expect(line?.textContent).not.toContain("Stop");
		expect(line?.textContent).not.toMatch(/\$\d/);
	});

	it("opens the pane when clicked", () => {
		let opened = 0;
		act(() =>
			root.render(
				<RunProgressBar
					{...props}
					agentsRunning={0}
					messages={planned()}
					onOpenPane={() => {
						opened++;
					}}
					status="running"
					variant="line"
				/>,
			),
		);
		click(container.querySelector('[data-testid="progress-line"]'));
		expect(opened).toBe(1);
	});

	it("wears amber when it needs you, and still warns when it may be stuck", () => {
		act(() =>
			root.render(
				<RunProgressBar {...props} agentsRunning={0} messages={planned()} pendingApprovals={1} status="running" variant="line" />,
			),
		);
		expect(container.querySelector('[data-testid="state-word"]')?.className).toContain("text-calm-ask");
		expect(container.querySelector('[data-testid="needs-you-banner"]')).not.toBeNull();
	});
});
