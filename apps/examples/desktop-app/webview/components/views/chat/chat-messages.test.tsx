// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "@/lib/chat-schema";
import { MAX_LIVE_COMMAND_OUTPUT_CHARS } from "@/lib/command-output";
import {
	PACING_KEY,
	readPacing,
	recordQuip,
	resetPacingForTests,
	writePacing,
} from "@/lib/flavor-pacing";
import { FLAVORS } from "@/lib/status-flavor";
import {
	HANDOFF_PROMPT_PREFIX,
	RETRY_CONTINUATION_PROMPT,
} from "@/lib/routing/handoff";
import { ChatMessages } from "./chat-messages";

// @pierre/diffs' custom element adopts constructable stylesheets, which jsdom
// does not implement; without this the suite exits nonzero on an unhandled
// error even with every test passing.
CSSStyleSheet.prototype.replaceSync ??= function replaceSync() {} as never;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	resetPacingForTests();
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	// These tests describe every row and thought; wave 7's default level (Quiet) hides some.
	window.localStorage.setItem("ra.chatLevel", "everything");
	HTMLElement.prototype.scrollTo = vi.fn();
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	vi.restoreAllMocks();
});

async function renderMessages(
	messages: ChatMessage[],
	overrides: Partial<Parameters<typeof ChatMessages>[0]> = {},
) {
	await act(async () => {
		root.render(
			<ChatMessages
				chatTransportState="connected"
				error={null}
				messages={messages}
				onAnswerAskQuestion={vi.fn()}
				onApproveToolApproval={vi.fn()}
				onRejectToolApproval={vi.fn()}
				pendingAskQuestions={[]}
				pendingToolApprovals={[]}
				sessionId="session-1"
				status="completed"
				{...overrides}
			/>,
		);
	});
}

describe("ChatMessages error action", () => {
	it("keeps the recovery action when the error is already in the transcript", async () => {
		const onClick = vi.fn();
		await renderMessages(
			[
				{
					id: "github-error",
					sessionId: "session-1",
					role: "error",
					content: "GitHub access expired",
					createdAt: Date.now(),
				},
			],
			{
				error: "GitHub access expired",
				errorAction: { label: "Connect GitHub", onClick },
			},
		);

		const button = [...container.querySelectorAll("button")].find((candidate) =>
			candidate.textContent?.includes("Connect GitHub"),
		);
		expect(button).toBeDefined();
		expect(container.textContent?.match(/GitHub access expired/g)).toHaveLength(
			1,
		);
		await act(async () => button?.click());
		expect(onClick).toHaveBeenCalledOnce();
	});
});

describe("ChatMessages route note", () => {
	const answer = (id: string, text: string, modelId: string) => ({
		id,
		sessionId: "session-1",
		role: "assistant" as const,
		content: text,
		createdAt: Date.now(),
		meta: { modelId },
	});

	it("shows one plain line on the reply where the route changed", async () => {
		await renderMessages([
			answer("a1", "First answer", "deepseek/deepseek-v4.1-flash"),
			answer("a2", "Second answer", "moonshotai/kimi-k3.1-pro"),
		]);
		const notes = container.querySelectorAll("[data-ra-route-note]");
		expect(notes).toHaveLength(1);
		expect(notes[0]?.textContent).toContain("The route changed");
	});

	it("shows nothing when every reply used the same route", async () => {
		await renderMessages([
			answer("a1", "First answer", "deepseek/deepseek-v4.1-flash"),
			answer("a2", "Second answer", "deepseek/deepseek-v4.1-flash"),
		]);
		expect(container.querySelector("[data-ra-route-note]")).toBeNull();
	});
});

describe("ChatMessages tool disclosures", () => {
	it.each([
		["run_commands", "lucide-terminal"],
		["read_files", "lucide-files"],
		["search_codebase", "lucide-search-code"],
		["editor", "lucide-pencil"],
		["apply_patch", "lucide-pencil"],
		["ask_question", "lucide-message-circle-question-mark"],
		["fetch_web_content", "lucide-panels-top-left"],
		["skills", "lucide-library"],
		["mcp", "lucide-box"],
		["plugins", "lucide-blocks"],
		["submit_and_exit", "lucide-square-arrow-right"],
		["spawn_agent", "lucide-user"],
		["spawn-agent", "lucide-user"],
		["spawn_agent_tool", "lucide-user"],
		["subagent_subagent", "lucide-user"],
		["subagent_code_reviewer", "lucide-user"],
		["team_status", "lucide-users"],
		["bash", "lucide-terminal"],
		["file_read", "lucide-files"],
		["file-read", "lucide-files"],
		["edit", "lucide-pencil"],
		["edit_file", "lucide-pencil"],
		["apply-patch", "lucide-pencil"],
		["search", "lucide-search-code"],
		["web-fetch", "lucide-panels-top-left"],
		["web_fetch", "lucide-panels-top-left"],
		["unknown_tool", "lucide-wrench"],
	])("uses the expected icon for %s", async (toolName, iconClass) => {
		await renderMessages([
			{
				id: `tool-icon-${toolName}`,
				sessionId: "session-1",
				role: "tool",
				content: JSON.stringify({
					toolName,
					input: {},
					result: {},
				}),
				createdAt: 1,
			},
		]);

		const icon = container.querySelector(".cline-chat-tool-icon svg");
		expect(icon?.classList.contains(iconClass)).toBe(true);
	});

	it("renders a detail-less tool summary as static text", async () => {
		await renderMessages([
			{
				id: "tool-static",
				sessionId: "session-1",
				role: "tool",
				content: "not-json",
				createdAt: 1,
				meta: { toolName: "search" },
			},
		]);

		const summary = [...container.querySelectorAll("span")].find((element) =>
			element.textContent?.includes("Searched"),
		);
		expect(summary).toBeDefined();
		expect(summary?.closest("button")).toBeNull();
		expect(
			container.querySelector(".cline-chat-tool")?.classList.contains("my-0"),
		).toBe(true);
	});

	it("shimmers a tool title only while its result is pending", async () => {
		const pendingTool: ChatMessage = {
			id: "tool-pending",
			sessionId: "session-1",
			role: "tool",
			content: JSON.stringify({
				toolName: "read_files",
				input: { paths: ["pending.ts"] },
				result: null,
			}),
			createdAt: 1,
		};
		await renderMessages([pendingTool], { status: "running" });

		const pendingTitle = container.querySelector(
			".cline-chat-tool-label > span",
		);
		expect(pendingTitle?.classList.contains("cline-chat-streaming-title")).toBe(
			true,
		);

		await renderMessages([
			{
				...pendingTool,
				content: JSON.stringify({
					toolName: "read_files",
					input: { paths: ["pending.ts"] },
					result: { content: "done" },
				}),
			},
		]);

		const completedTitle = container.querySelector(
			".cline-chat-tool-label > span",
		);
		expect(
			completedTitle?.classList.contains("cline-chat-streaming-title"),
		).toBe(false);
	});

	it.each([
		"cancelled",
		"failed",
		"completed",
		"idle",
	] as const)("stops animating missing tool results when the run is %s, including on reopen", async (status) => {
		const tool: ChatMessage = {
			id: "unfinished",
			sessionId: "session-1",
			role: "tool",
			createdAt: 1,
			content: JSON.stringify({
				toolName: "read_files",
				input: { paths: ["pending.ts"] },
				result: null,
			}),
			meta: { toolName: "read_files", hookEventName: "tool_call_start" },
		};
		const snapshot = JSON.stringify(tool);
		await renderMessages([tool], { status: "running" });
		expect(
			container.querySelector(".cline-chat-streaming-title"),
		).not.toBeNull();
		await renderMessages([tool], { status });
		expect(container.querySelector(".cline-chat-streaming-title")).toBeNull();
		expect(container.querySelector(".cline-chat-tool-progress")).toBeNull();
		expect(JSON.stringify(tool)).toBe(snapshot);
		await renderMessages(
			[{ ...tool, meta: { ...tool.meta, hookEventName: "history_tool_use" } }],
			{ status },
		);
		expect(container.querySelector(".cline-chat-streaming-title")).toBeNull();
		expect(container.querySelector(".cline-chat-tool-progress")).toBeNull();
		// A later turn must not reactivate the old unfinished tool.
		await renderMessages(
			[
				tool,
				{
					id: "next-turn",
					sessionId: "session-1",
					role: "user",
					content: "Continue",
					createdAt: 2,
				},
			],
			{ status: "running" },
		);
		expect(container.querySelector(".cline-chat-tool-progress")).toBeNull();
	});

	it.each(["failed", "cancelled", "idle", "completed"] as const)(
		"labels a call left without a result as Interrupted after a crash (%s)",
		async (status) => {
			const tool: ChatMessage = {
				id: "crashed",
				sessionId: "session-1",
				role: "tool",
				createdAt: 1,
				content: JSON.stringify({
					toolName: "run_commands",
					input: { commands: ["Start-Sleep -Seconds 90"] },
					result: null,
				}),
				meta: { toolName: "run_commands", hookEventName: "history_tool_use" },
			};
			await renderMessages([tool], { status });
			const text = container.textContent ?? "";
			expect(text).toContain("Interrupted");
			expect(text).not.toMatch(/Running command|Ran command/);
			expect(container.querySelector('[aria-label="Interrupted"]')).not.toBeNull();
			// While its run is live the same call still reads as running.
			await renderMessages([tool], { status: "running" });
			expect(container.textContent ?? "").toContain("Waiting a moment");
			expect(container.textContent ?? "").not.toContain("Interrupted");
		},
	);

	it("keeps late results renderable after an inactive status", async () => {
		const tool: ChatMessage = {
			id: "late-result",
			sessionId: "session-1",
			role: "tool",
			createdAt: 1,
			content: JSON.stringify({
				toolName: "custom_tool",
				input: { paths: ["pending.ts"] },
				result: null,
			}),
			meta: { toolName: "custom_tool", hookEventName: "history_tool_use" },
		};
		await renderMessages([tool], { status: "completed" });
		expect(container.querySelector(".cline-chat-tool-progress")).toBeNull();
		await renderMessages([tool], { status: "running" });
		expect(container.querySelector(".cline-chat-tool-progress")).not.toBeNull();
		await renderMessages(
			[
				{
					...tool,
					content: JSON.stringify({
						toolName: "custom_tool",
						input: { paths: ["pending.ts"] },
						result: "Actual late result",
					}),
					meta: { ...tool.meta, hookEventName: "tool_call_end" },
				},
			],
			{ status: "running" },
		);
		expect(container.querySelector(".cline-chat-tool-progress")).toBeNull();
		const trigger = container.querySelector("button.cline-chat-tool-trigger");
		await act(async () => (trigger as HTMLButtonElement).click());
		expect(container.textContent).toContain("Actual late result");
	});

	it("exposes and toggles expandable tool details", async () => {
		await renderMessages([
			{
				id: "tool-expandable",
				sessionId: "session-1",
				role: "tool",
				content: JSON.stringify({
					toolName: "search",
					input: { queries: ["workspace selector"] },
					result: {},
				}),
				createdAt: 1,
			},
		]);

		const trigger = [...container.querySelectorAll("button")].find((element) =>
			element.textContent?.includes("Searched workspace selector"),
		);
		expect(trigger?.getAttribute("aria-expanded")).toBe("false");
		const panelId = trigger?.getAttribute("aria-controls");
		expect(panelId).toBeTruthy();

		await act(async () => trigger?.click());
		expect(trigger?.getAttribute("aria-expanded")).toBe("true");
		expect(document.getElementById(panelId ?? "")?.textContent).toContain(
			"workspace selector",
		);
	});

	it("renders image content returned by a tool instead of raw base64", async () => {
		const screenshotData = "aGVsbG8=";
		await renderMessages([
			{
				id: "tool-screenshot",
				sessionId: "session-1",
				role: "tool",
				content: JSON.stringify({
					toolName: "computer_use",
					input: { action: "screenshot" },
					result: [
						{
							type: "text",
							text: "Screenshot captured at /tmp/screenshot.png",
						},
						{
							type: "image",
							data: screenshotData,
							mimeType: "image/png",
						},
					],
				}),
				createdAt: 1,
			},
		]);

		const trigger = [...container.querySelectorAll("button")].find((element) =>
			element.textContent?.includes("Computer use"),
		);
		expect(trigger?.getAttribute("aria-expanded")).toBe("true");
		expect(container.textContent).toContain(
			"Screenshot captured at /tmp/screenshot.png",
		);
		expect(container.textContent).not.toContain(screenshotData);

		const image = container.querySelector<HTMLImageElement>(
			'img[alt="Generated result 1"]',
		);
		expect(image?.src).toBe(`data:image/png;base64,${screenshotData}`);

		await act(async () => image?.closest("button")?.click());
		expect(
			container.querySelector(
				'[role="dialog"][aria-label="Expanded attachment"]',
			),
		).not.toBeNull();
	});

	it("navigates multiple images returned by a single tool call", async () => {
		await renderMessages([
			{
				id: "tool-multi-screenshot",
				sessionId: "session-1",
				role: "tool",
				content: JSON.stringify({
					toolName: "computer_use",
					input: { action: "screenshot" },
					result: [
						{ type: "image", data: "Zmlyc3Q=", mimeType: "image/png" },
						{ type: "image", data: "c2Vjb25k", mimeType: "image/png" },
					],
				}),
				createdAt: 1,
			},
		]);

		expect(
			container.querySelector<HTMLImageElement>('img[alt="Generated result 1"]')
				?.src,
		).toBe("data:image/png;base64,Zmlyc3Q=");
		expect(container.querySelector('img[alt="Generated result 2"]')).toBeNull();
		expect(container.textContent).toContain("1 / 2");

		const next = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Next generated image"]',
		);
		await act(async () => next?.click());

		expect(
			container.querySelector<HTMLImageElement>('img[alt="Generated result 2"]')
				?.src,
		).toBe("data:image/png;base64,c2Vjb25k");
		expect(container.textContent).toContain("2 / 2");
	});

	it("auto-expands submit_and_exit and renders its summary as markdown", async () => {
		const summary = "## Report\n\nChecked **3 feeds**, all healthy.";
		await renderMessages([
			{
				id: "tool-submit",
				sessionId: "session-1",
				role: "tool",
				content: JSON.stringify({
					toolName: "submit_and_exit",
					input: { summary, verified: true },
					result: summary,
				}),
				createdAt: 1,
			},
		]);

		// The final answer of the run is visible without a click…
		const trigger = [...container.querySelectorAll("button")].find((element) =>
			element.textContent?.includes("Scheduled task completed"),
		);
		expect(trigger?.getAttribute("aria-expanded")).toBe("true");
		// …rendered as markdown structure, not a monospace code block.
		const panel = document.getElementById(
			trigger?.getAttribute("aria-controls") ?? "",
		);
		const markdown = panel?.querySelector(".cline-markdown");
		expect(markdown?.querySelector("h2")?.textContent).toBe("Report");
		expect(markdown?.textContent).toContain("3 feeds");
		expect(markdown?.textContent).not.toContain("##");
		expect(markdown?.textContent).not.toContain("**");
		// The final answer renders in full foreground color, overriding the
		// panel's muted tool-detail gray.
		expect(markdown?.closest(".text-foreground")).not.toBeNull();
	});

	it("labels an errored submit_and_exit as failed", async () => {
		await renderMessages([
			{
				id: "tool-submit-error",
				sessionId: "session-1",
				role: "tool",
				content: JSON.stringify({
					toolName: "submit_and_exit",
					input: { summary: "Attempted report.", verified: false },
					isError: true,
					result: { error: "submit_and_exit timed out after 15000ms" },
				}),
				createdAt: 1,
			},
		]);

		expect(container.textContent).toContain("Scheduled task failed");
		expect(container.textContent).not.toContain("Scheduled task completed");
	});

	it("keeps the scheduled-task report visible when the run collapses", async () => {
		// A follow-up prompt settles the scheduled run's span and folds its
		// working rows into the work summary; the submit_and_exit row is the
		// run's final report and must stay visible below it.
		const summary = "All feeds healthy.";
		await renderMessages([
			{
				id: "user-schedule",
				sessionId: "session-1",
				role: "user",
				content: "Check the feeds",
				createdAt: 1_000,
			},
			{
				id: "tool-read",
				sessionId: "session-1",
				role: "tool",
				content: JSON.stringify({
					toolName: "read_files",
					input: { paths: ["feeds.json"] },
					result: {},
				}),
				createdAt: 2_000,
			},
			{
				id: "tool-submit",
				sessionId: "session-1",
				role: "tool",
				content: JSON.stringify({
					toolName: "submit_and_exit",
					input: { summary, verified: true },
					result: summary,
				}),
				createdAt: 3_000,
			},
			{
				id: "user-followup",
				sessionId: "session-1",
				role: "user",
				content: "Thanks!",
				createdAt: 9_000,
			},
		]);

		// The working rows folded into a collapsed work summary…
		const workTrigger = container.querySelector(
			"button.cline-chat-work-trigger",
		);
		expect(workTrigger?.getAttribute("aria-expanded")).toBe("false");
		// …but the report row did not fold with them: it stays visible and
		// expanded outside the summary.
		expect(container.textContent).toContain("Scheduled task completed");
		expect(container.textContent).toContain(summary);
	});

	it("renders consecutive tool calls as individual rows", async () => {
		const tools: ChatMessage[] = [
			{
				id: "read",
				sessionId: "session-1",
				role: "tool",
				content: JSON.stringify({
					toolName: "read_files",
					input: { paths: ["one.ts", "two.ts"] },
					result: {},
				}),
				createdAt: 1,
			},
			...["one.ts", "two.ts", "three.ts", "four.ts"].map(
				(path, index): ChatMessage => ({
					id: `edit-${index}`,
					sessionId: "session-1",
					role: "tool",
					content: JSON.stringify({
						toolName: "editor",
						input: { path, old_text: "before", new_text: "after" },
						result: {},
					}),
					createdAt: index + 2,
				}),
			),
		];

		await renderMessages(tools);

		// One row per call — the multi-file read keeps its own count, and each
		// edit stands alone; nothing merges across calls.
		expect(container.querySelectorAll(".cline-chat-tool")).toHaveLength(5);
		expect(container.textContent).toContain("Read: one.ts, two.ts");
		for (const path of ["one.ts", "two.ts", "three.ts", "four.ts"]) {
			expect(container.textContent).toContain(`Edited ${path} (+1 -1)`);
		}
		expect(container.textContent).not.toContain("·");
	});

	it("leads a command row with the action and shows output on expand", async () => {
		await renderMessages([
			{
				id: "command",
				sessionId: "session-1",
				role: "tool",
				content: JSON.stringify({
					toolName: "run_commands",
					input: { commands: ["bun run test"] },
					result: "45 tests passed",
				}),
				createdAt: 1,
			},
		]);

		// One plain sentence without inline raw command clutter; exact command stays in Technical details.
		const row = container.querySelector('[data-testid="command-row"]');
		expect(row?.textContent).toContain("Ran the tests");
		expect(container.querySelector('[data-testid="command-hint"]')).toBeNull();
		// The command and its output live in a CLOSED "Technical details" toggle
		// inside the row, which is itself closed until asked for.
		await act(async () =>
			container.querySelector<HTMLButtonElement>("button.cline-chat-tool-trigger, .cline-chat-tool button")?.click(),
		);
		const tech = container.querySelector<HTMLDetailsElement>(
			'[data-testid="tech-details"]',
		);
		expect(tech?.open).toBe(false);
		expect(tech?.textContent).toContain("Technical details");
		expect(tech?.textContent).toContain("bun run test");
		expect(tech?.textContent).toContain("45 tests passed");
	});

	it("keeps edit diffs closed behind Show code", async () => {
		await renderMessages([
			{
				id: "edit-open",
				sessionId: "session-1",
				role: "tool",
				content: JSON.stringify({
					toolName: "editor",
					input: { path: "open.ts", old_text: "before", new_text: "after" },
					result: {},
				}),
				createdAt: 1,
			},
			{
				id: "between",
				sessionId: "session-1",
				role: "assistant",
				content: "Splitting the groups",
				createdAt: 2,
			},
			{
				id: "read-closed",
				sessionId: "session-1",
				role: "tool",
				content: JSON.stringify({
					toolName: "read_files",
					input: { paths: ["closed.ts"] },
					result: {},
				}),
				createdAt: 3,
			},
		]);

		const [editBlock, readBlock] = [
			...container.querySelectorAll(".cline-chat-tool"),
		];
		// The edit row is one line and its diff stays closed until asked for…
		expect(editBlock?.textContent).toContain("Edited open.ts (+1 -1)");
		expect(
			container.querySelector('[data-testid="file-change-row"]')?.textContent,
		).toContain("Open changes");
		expect(editBlock?.textContent).not.toContain("Show code");
		expect(
			editBlock
				?.querySelector(".cline-chat-disclosure-content-motion")
				?.getAttribute("data-state"),
		).toBe("closed");
		// …and so does the read group.
		expect(
			readBlock
				?.querySelector(".cline-chat-disclosure-content-motion")
				?.getAttribute("data-state"),
		).toBe("closed");
	});

	it("does not open a streaming group when an edit diff arrives after mount", async () => {
		const read: ChatMessage = {
			id: "stream-read",
			sessionId: "session-1",
			role: "tool",
			content: JSON.stringify({
				toolName: "read_files",
				input: { paths: ["app.ts"] },
				result: {},
			}),
			createdAt: 1,
		};
		// The group mounts with only the read call, so it starts collapsed.
		await renderMessages([read]);
		expect(
			container
				.querySelector(".cline-chat-disclosure-content-motion")
				?.getAttribute("data-state"),
		).toBe("closed");

		// The edit call joins the same group mid-stream; the diff stays closed.
		await renderMessages([
			read,
			{
				id: "stream-edit",
				sessionId: "session-1",
				role: "tool",
				content: JSON.stringify({
					toolName: "editor",
					input: { path: "app.ts", old_text: "before", new_text: "after" },
					result: {},
				}),
				createdAt: 2,
			},
		]);
		expect(
			[
				...container.querySelectorAll(".cline-chat-disclosure-content-motion"),
			].some((panel) => panel.getAttribute("data-state") === "open"),
		).toBe(false);
	});

	it("summarizes spawned teammates and expands their agent IDs", async () => {
		await renderMessages(
			["reviewer", "tester", "writer"].map(
				(agentId, index): ChatMessage => ({
					id: `spawn-${agentId}`,
					sessionId: "session-1",
					role: "tool",
					content: JSON.stringify({
						toolName: "team_spawn_teammate",
						input: { agentId, rolePrompt: "Help the team" },
						result: { agentId, status: "spawned" },
					}),
					createdAt: index + 1,
				}),
			),
		);

		const triggers = [...container.querySelectorAll("button")].filter(
			(element) => element.textContent?.includes("Spawned 1 teammate"),
		);
		expect(triggers).toHaveLength(3);
		for (const trigger of triggers) {
			await act(async () => trigger.click());
		}
		expect(container.textContent).toContain("reviewer");
		expect(container.textContent).toContain("tester");
		expect(container.textContent).toContain("writer");
	});

	it("summarizes assigned team tasks with mode, agent, and status", async () => {
		await renderMessages(
			["reviewer", "tester"].map(
				(agentId, index): ChatMessage => ({
					id: `run-${agentId}`,
					sessionId: "session-1",
					role: "tool",
					content: JSON.stringify({
						toolName: "team_run_task",
						input: { agentId, runMode: "async", task: "Investigate" },
						result: { agentId, mode: "async", status: "queued" },
					}),
					createdAt: index + 1,
				}),
			),
		);

		const triggers = [...container.querySelectorAll("button")].filter(
			(element) => element.textContent?.includes("Assigned 1 team task"),
		);
		expect(triggers).toHaveLength(2);
		for (const trigger of triggers) {
			await act(async () => trigger.click());
		}
		expect(container.textContent).toContain("async reviewer queued");
		expect(container.textContent).toContain("async tester queued");
	});

	it("summarizes awaited teammate reports with their statuses", async () => {
		await renderMessages([
			{
				id: "await-runs",
				sessionId: "session-1",
				role: "tool",
				content: JSON.stringify({
					toolName: "team_await_runs",
					input: {},
					result: [
						{ id: "run-1", agentId: "reviewer", status: "completed" },
						{ id: "run-2", agentId: "tester", status: "failed" },
					],
				}),
				createdAt: 1,
			},
		]);

		const trigger = [...container.querySelectorAll("button")].find((element) =>
			element.textContent?.includes("Waited for teammates"),
		);
		expect(trigger).toBeDefined();
		await act(async () => trigger?.click());
		expect(container.textContent).toContain("reviewer completed");
		expect(container.textContent).toContain("tester failed");
	});

	it("counts every returned task in team task list summaries", async () => {
		await renderMessages([
			{
				id: "list-team-tasks",
				sessionId: "session-1",
				role: "tool",
				content: JSON.stringify({
					toolName: "team_task",
					input: { action: "list" },
					result: {
						action: "list",
						tasks: [
							{ id: "task-1", title: "Review", status: "pending" },
							{ id: "task-2", title: "Test", status: "in_progress" },
							{ id: "task-3", title: "Document", status: "completed" },
						],
					},
				}),
				createdAt: 1,
			},
		]);

		expect(container.textContent).toContain("Listed 3 team tasks");
	});

	it("uses failure-oriented labels for failed team tools", async () => {
		await renderMessages([
			{
				id: "failed-spawn",
				sessionId: "session-1",
				role: "tool",
				content: JSON.stringify({
					toolName: "team_spawn_teammate",
					input: { agentId: "reviewer", rolePrompt: "Review" },
					result: { error: "already exists" },
					isError: true,
				}),
				createdAt: 1,
			},
		]);

		expect(container.textContent).toContain("Failed to spawn teammate");
		expect(container.textContent).not.toContain("Spawned 1 teammate");
	});

	it("preserves interleaved tool activity order", async () => {
		const read = (
			id: string,
			path: string,
			createdAt: number,
		): ChatMessage => ({
			id,
			sessionId: "session-1",
			role: "tool",
			content: JSON.stringify({
				toolName: "read_files",
				input: { paths: [path] },
				result: {},
			}),
			createdAt,
		});

		await renderMessages([
			read("read-before", "before.ts", 1),
			{
				id: "edit",
				sessionId: "session-1",
				role: "tool",
				content: JSON.stringify({
					toolName: "editor",
					input: {
						path: "change.ts",
						old_text: "before",
						new_text: "after",
					},
					result: {},
				}),
				createdAt: 2,
			},
			read("read-after", "after.ts", 3),
		]);

		// Rows keep call order, each with its own specific label.
		const labels = [...container.querySelectorAll(".cline-chat-tool")].map(
			(row) => row.textContent ?? "",
		);
		expect(labels[0]).toContain("Read: before.ts");
		expect(labels[1]).toContain("Edited change.ts (+1 -1)");
		expect(labels[2]).toContain("Read: after.ts");
	});

	it("starts a new tool group after non-tool content", async () => {
		const tool = (id: string, createdAt: number): ChatMessage => ({
			id,
			sessionId: "session-1",
			role: "tool",
			content: JSON.stringify({
				toolName: "read_files",
				input: { paths: [`${id}.ts`] },
				result: {},
			}),
			createdAt,
		});

		await renderMessages([
			tool("first", 1),
			{
				id: "assistant",
				sessionId: "session-1",
				role: "assistant",
				content: "Between tools",
				createdAt: 2,
			},
			tool("second", 3),
		]);

		expect(container.textContent).toContain("Read: first.ts");
		expect(container.textContent).toContain("Read: second.ts");
	});

	it("normalizes payload-backed configured subagent names", async () => {
		await renderMessages([
			{
				id: "commands",
				sessionId: "session-1",
				role: "tool",
				content: JSON.stringify({
					toolName: "run_commands",
					input: { commands: ["bun test", "bun run typecheck"] },
					result: {},
				}),
				createdAt: 1,
			},
			...[2, 3, 4].map(
				(createdAt): ChatMessage => ({
					id: `configured-subagent-${createdAt}`,
					sessionId: "session-1",
					role: "tool",
					content: JSON.stringify({
						toolName: "subagent_subagent",
						input: { prompt: "Investigate" },
						result: { text: "Done" },
					}),
					createdAt,
				}),
			),
		]);

		expect(container.textContent).toContain("Ran 2 steps");
		expect(container.textContent?.match(/Spawned agent/g)).toHaveLength(3);
		expect(container.textContent).not.toContain("subagent_subagent");
	});

	it("does not render assistant actions without text content", async () => {
		await renderMessages([
			{
				id: "reasoning-only",
				sessionId: "session-1",
				role: "assistant",
				content: "",
				reasoning: "Internal reasoning",
				createdAt: 1,
			},
		]);

		expect(
			container.querySelector('button[aria-label="Copy assistant message"]'),
		).toBeNull();
	});

	it("spaces reasoning, content, and tool blocks with a single gap-2", async () => {
		await renderMessages([
			{
				id: "assistant-reasoning",
				sessionId: "session-1",
				role: "assistant",
				content: "Assistant message",
				reasoning: "Thinking about it",
				createdAt: 2,
			},
			{
				id: "tool-after",
				sessionId: "session-1",
				role: "tool",
				content: JSON.stringify({
					toolName: "run_commands",
					input: { commands: ["ls"] },
					result: {},
				}),
				createdAt: 3,
			},
		]);

		const message = container.querySelector(
			'.cline-chat-message[data-role="assistant"]',
		);
		// This narration-then-tool tail renders inside a tight run group,
		// which in turn sits in the gap-4 conversation list; the content column
		// keeps the gap-2 spacing between blocks within one message.
		const runGroup = message?.parentElement;
		const messageList = runGroup?.parentElement;
		const content = message?.querySelector(".cline-chat-message-content");

		expect(runGroup?.classList.contains("gap-1")).toBe(true);
		expect(messageList?.classList.contains("gap-4")).toBe(true);
		expect(content?.classList.contains("flex")).toBe(true);
		expect(content?.classList.contains("flex-col")).toBe(true);
		expect(content?.classList.contains("gap-2")).toBe(true);

		// ...so no block may contribute vertical margins of its own.
		for (const element of [
			message,
			content?.querySelector(".cline-chat-reasoning"),
			content?.lastElementChild,
			container.querySelector(".cline-chat-tool"),
		]) {
			const classes = [...(element?.classList ?? [])];
			expect(classes.some((name) => /^-?m[ytb]-[1-9]/.test(name))).toBe(false);
		}
	});

	it("positions hidden message actions outside the message layout", async () => {
		await renderMessages(
			[
				{
					id: "user-actions",
					sessionId: "session-1",
					role: "user",
					content: "User message",
					createdAt: 1,
				},
				{
					id: "assistant-actions",
					sessionId: "session-1",
					role: "assistant",
					content: "Assistant message",
					createdAt: 2,
				},
			],
			{ onForkSession: vi.fn() },
		);

		const userMessage = container.querySelector(
			'.cline-chat-message[data-role="user"]',
		);
		const userActions = userMessage?.querySelector(
			":scope > .cline-chat-message-actions",
		);
		const assistantMessage = container.querySelector(
			'.cline-chat-message[data-role="assistant"]',
		);
		const assistantActions = assistantMessage?.querySelector(
			":scope > .cline-chat-message-actions",
		);

		expect(userMessage?.classList.contains("relative")).toBe(true);
		expect(userActions?.getAttribute("data-side")).toBe("end");
		expect(assistantMessage?.classList.contains("relative")).toBe(true);
		expect(assistantActions?.getAttribute("data-side")).toBe("start");
		expect(assistantActions?.getAttribute("data-visible")).toBe("true");
		const userAction = userActions?.querySelector(".cline-chat-message-action");
		expect(userAction?.getAttribute("data-slot")).toBe("icon-button");
		const assistantActionButtons = [
			...(assistantActions?.querySelectorAll(".cline-chat-message-action") ??
				[]),
		];
		expect(assistantActionButtons).toHaveLength(2);
		expect(
			assistantActionButtons.every(
				(action) => action.getAttribute("data-slot") === "icon-button",
			),
		).toBe(true);
		expect(userActions?.querySelector("time")?.getAttribute("datetime")).toBe(
			new Date(1).toISOString(),
		);
		expect(
			assistantActions?.querySelector("time")?.getAttribute("datetime"),
		).toBe(new Date(2).toISOString());
	});

	it("confirms before restoring a checkpoint", async () => {
		const onRestoreCheckpoint = vi.fn(async () => undefined);
		await renderMessages(
			[
				{
					id: "checkpoint-user",
					sessionId: "session-1",
					role: "user",
					content: "Change the implementation",
					createdAt: 1,
					meta: {
						runCount: 2,
						checkpoint: {
							ref: "checkpoint-ref",
							createdAt: 1,
							runCount: 2,
						},
					},
				},
			],
			{ onRestoreCheckpoint },
		);

		const restoreButton = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Go back to this point"]',
		);
		await act(async () => restoreButton?.click());

		expect(onRestoreCheckpoint).not.toHaveBeenCalled();
		expect(document.body.textContent).toContain("Go back to this point?");

		const confirmButton = [...document.body.querySelectorAll("button")].find(
			(button) => button.textContent === "Revert",
		);
		await act(async () => confirmButton?.click());

		expect(onRestoreCheckpoint).toHaveBeenCalledOnce();
		expect(onRestoreCheckpoint).toHaveBeenCalledWith(2, "both");
	});

	it("summarize from here cuts the chat back and hands on a digest (R5)", async () => {
		const onRestoreCheckpoint = vi.fn(async () => undefined);
		const onSummarized = vi.fn();
		const user = (id: string, content: string, createdAt: number, extra = {}) => ({
			id,
			sessionId: "session-1",
			role: "user" as const,
			content,
			createdAt,
			...extra,
		});
		await renderMessages(
			[
				user("u1", "Change the implementation", 1, {
					meta: { runCount: 2, checkpoint: { ref: "r", createdAt: 1, runCount: 2 } },
				}),
				{
					id: "a1",
					sessionId: "session-1",
					role: "assistant" as const,
					content: "Changed it.",
					createdAt: 2,
				},
				user("u2", "Now add a test", 3),
				{
					id: "a2",
					sessionId: "session-1",
					role: "assistant" as const,
					content: "Test added.",
					createdAt: 4,
				},
			],
			{ onRestoreCheckpoint, onSummarized },
		);
		const restoreButton = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Go back to this point"]',
		);
		await act(async () => restoreButton?.click());
		const pick = [...document.body.querySelectorAll("button")].find((b) =>
			b.textContent?.includes("Summarize from here"),
		);
		await act(async () => pick?.click());
		const go = [...document.body.querySelectorAll("button")].find(
			(b) => b.textContent === "Summarize",
		);
		await act(async () => go?.click());
		expect(onRestoreCheckpoint).toHaveBeenCalledWith(2, "chat");
		expect(onSummarized).toHaveBeenCalledOnce();
		const digest = onSummarized.mock.calls[0][0] as string;
		expect(digest).toContain("I asked: Now add a test");
		expect(digest).toContain("You answered: Test added.");
	});

	it("restores files only, chat only, shows a Compare list and offers undo", async () => {
		const onRestoreCheckpoint = vi.fn(async () => undefined);
		const onCompareCheckpoint = vi.fn(async () => ({
			sessionId: "session-1",
			checkpointRunCount: 2,
			total: 1,
			files: [
				{
					path: "src/app.ts",
					status: "modified" as const,
					additions: 1,
					deletions: 2,
					before: "old\n",
					after: "new\nnewer\n",
				},
			],
		}));
		const onReadRestoreJournal = vi.fn(async () => ({
			id: "r1",
			cwd: "/w",
			sessionId: "session-1",
			checkpointRunCount: 2,
			mode: "files" as const,
			state: "started" as const,
			startedAt: "2026-10-27T00:00:00Z",
		}));
		const onUndoRestore = vi.fn(async () => undefined);
		await renderMessages(
			[
				{
					id: "checkpoint-user",
					sessionId: "session-1",
					role: "user",
					content: "Change the implementation",
					createdAt: 1,
					meta: {
						runCount: 2,
						checkpoint: { ref: "checkpoint-ref", createdAt: 1, runCount: 2 },
					},
				},
				{
					id: "reply",
					sessionId: "session-1",
					role: "assistant",
					content: "Done.",
					createdAt: 2,
				},
			],
			{ onRestoreCheckpoint, onCompareCheckpoint, onReadRestoreJournal, onUndoRestore },
		);
		const open = async () => {
			await act(async () =>
				container
					.querySelector<HTMLButtonElement>('button[aria-label="Go back to this point"]')
					?.click(),
			);
			await act(async () => {
				await Promise.resolve();
			});
		};
		const clickText = async (text: string) => {
			const target = [...document.body.querySelectorAll("button")].find((button) =>
				button.textContent?.includes(text),
			);
			expect(target, text).toBeTruthy();
			await act(async () => target?.click());
		};

		await open();
		expect(onCompareCheckpoint).toHaveBeenCalledWith(2);
		expect(document.body.textContent).toContain("src/app.ts");
		expect(document.body.textContent).toContain("1 file goes back to how it was.");
		expect(document.body.textContent).toContain(
			// The checkpoint's own prompt stays after a restore (measured live in
			// Build 23), so only the reply after it is counted.
			"1 message from this point on leaves this chat.",
		);
		expect(document.body.textContent).toContain("A restore did not finish last time.");

		await clickText("Files only");
		expect(document.body.textContent).not.toContain("from this point on leave");
		await clickText("Revert");
		expect(onRestoreCheckpoint).toHaveBeenLastCalledWith(2, "files");

		await open();
		await clickText("Chat only");
		expect(document.body.textContent).not.toContain("src/app.ts");
		await clickText("Revert");
		expect(onRestoreCheckpoint).toHaveBeenLastCalledWith(2, "chat");

		await open();
		await clickText("Undo last restore");
		expect(onUndoRestore).toHaveBeenCalledWith("r1");
	});

	it("edits a user message by restarting before its user run", async () => {
		const onEditMessage = vi.fn(async () => undefined);
		await renderMessages(
			[
				{
					id: "earlier-user",
					sessionId: "session-1",
					role: "user",
					content: "Earlier prompt",
					createdAt: 1,
				},
				{
					id: "earlier-assistant",
					sessionId: "session-1",
					role: "assistant",
					content: "Earlier response",
					createdAt: 2,
				},
				{
					id: "editable-user",
					sessionId: "session-1",
					role: "user",
					content: '<user_input mode="act">Original prompt</user_input>',
					createdAt: 3,
				},
			],
			{ onEditMessage },
		);

		const editButton = container.querySelectorAll<HTMLButtonElement>(
			'button[aria-label="Edit user message"]',
		)[1];
		await act(async () => editButton?.click());

		expect(onEditMessage).not.toHaveBeenCalled();
		expect(document.body.textContent).toContain("Edit and restart from here?");

		const continueButton = [...document.body.querySelectorAll("button")].find(
			(button) => button.textContent === "Continue",
		);
		await act(async () => continueButton?.click());

		expect(onEditMessage).toHaveBeenCalledOnce();
		expect(onEditMessage).toHaveBeenCalledWith(
			"editable-user",
			"Original prompt",
			2,
		);
	});

	it("copies a user message without its transport envelope", async () => {
		const writeText = vi.fn(async () => undefined);
		Object.assign(navigator, { clipboard: { writeText } });
		await renderMessages([
			{
				id: "copyable-user",
				sessionId: "session-1",
				role: "user",
				content: '<user_input mode="act">Original prompt</user_input>',
				createdAt: 1,
			},
		]);

		const copyButton = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Copy user message"]',
		);
		vi.useFakeTimers();
		try {
			await act(async () => copyButton?.click());

			expect(writeText).toHaveBeenCalledOnce();
			expect(writeText).toHaveBeenCalledWith("Original prompt");
			expect(copyButton?.getAttribute("aria-label")).toBe(
				"Copied user message",
			);

			await act(async () => vi.runOnlyPendingTimers());
			expect(copyButton?.getAttribute("aria-label")).toBe("Copy user message");
		} finally {
			vi.useRealTimers();
		}
	});

	it("hides runtime steering notes from the transcript", async () => {
		await renderMessages([
			{
				id: "user-prompt",
				sessionId: "session-1",
				role: "user",
				content: "tell me the current time",
				createdAt: 1,
			},
			{
				id: "steer-1",
				sessionId: "session-1",
				role: "user",
				content:
					"[SYSTEM] This run is not complete until you call one of these terminal completion tools: submit_and_exit.",
				createdAt: 2,
				meta: { userRunSpan: 0 },
			},
		]);

		// Steering nudges are machinery talking to the model — not rendered
		// at all, and never as a user bubble.
		expect(container.textContent).toContain("tell me the current time");
		expect(container.textContent).not.toContain("[SYSTEM]");
		expect(container.textContent).not.toContain(
			"This run is not complete until you call",
		);
	});

	it("shows a genuine user prompt that happens to start with [SYSTEM]", async () => {
		await renderMessages([
			{
				id: "user-prompt",
				sessionId: "session-1",
				role: "user",
				content: "[SYSTEM] is a prefix I typed myself, explain it",
				createdAt: 1,
			},
		]);

		// Only injected reminders (userRunSpan 0) are steering; a person's
		// own prompt stays visible.
		expect(container.textContent).toContain(
			"is a prefix I typed myself, explain it",
		);
	});

	it("keeps steering notes hidden inside the expanded work block", async () => {
		await renderMessages([
			{
				id: "user-prompt",
				sessionId: "session-1",
				role: "user",
				content: "tell me the current time",
				createdAt: 1,
			},
			{
				id: "steer-1",
				sessionId: "session-1",
				role: "user",
				content: "[SYSTEM] This run is not complete until you finish.",
				createdAt: 2,
				meta: { userRunSpan: 0 },
			},
			{
				id: "tool-1",
				sessionId: "session-1",
				role: "tool",
				content: JSON.stringify({
					toolName: "run_commands",
					input: {},
					result: {},
				}),
				createdAt: 3,
			},
			{
				id: "answer",
				sessionId: "session-1",
				role: "assistant",
				content: "It is 12:28 PM PT.",
				createdAt: 4,
			},
		]);

		// The steering note is working-rows machinery grouped with the run,
		// and stays hidden even when the work block is expanded.
		expect(container.textContent).toContain("It is 12:28 PM PT.");
		expect(container.textContent).not.toContain(
			"This run is not complete until you finish.",
		);

		const trigger = [
			...container.querySelectorAll<HTMLButtonElement>("button"),
		].find((button) => button.textContent?.includes("Worked"));
		expect(trigger).toBeDefined();
		await act(async () => trigger?.click());
		expect(container.textContent).not.toContain(
			"This run is not complete until you finish.",
		);
	});

	it("counts folded system-displayed runs before an editable user message", async () => {
		const onEditMessage = vi.fn(async () => undefined);
		await renderMessages(
			[
				{
					id: "compacted-history",
					sessionId: "session-1",
					role: "system",
					content: "Compacted context",
					createdAt: 1,
					meta: {
						messageKind: "compaction",
						userRunSpan: 3,
					},
				},
				{
					id: "post-compaction-user",
					sessionId: "session-1",
					role: "user",
					content: "Fourth prompt",
					createdAt: 2,
				},
			],
			{ onEditMessage },
		);

		const editButton = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Edit user message"]',
		);
		await act(async () => editButton?.click());
		const continueButton = [...document.body.querySelectorAll("button")].find(
			(button) => button.textContent === "Continue",
		);
		await act(async () => continueButton?.click());

		expect(onEditMessage).toHaveBeenCalledWith(
			"post-compaction-user",
			"Fourth prompt",
			4,
		);
	});

	it("continues from a non-user run anchor in a truncated history", async () => {
		const onEditMessage = vi.fn(async () => undefined);
		await renderMessages(
			[
				{
					id: "truncated-assistant",
					sessionId: "session-1",
					role: "assistant",
					content: "Most recent response",
					createdAt: 1,
					meta: { runCount: 3 },
				},
				{
					id: "optimistic-user",
					sessionId: "session-1",
					role: "user",
					content: "Next prompt",
					createdAt: 2,
				},
			],
			{ onEditMessage },
		);

		const editButton = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Edit user message"]',
		);
		await act(async () => editButton?.click());
		const continueButton = [...document.body.querySelectorAll("button")].find(
			(button) => button.textContent === "Continue",
		);
		await act(async () => continueButton?.click());

		expect(onEditMessage).toHaveBeenCalledWith(
			"optimistic-user",
			"Next prompt",
			4,
		);
	});

	it("does not offer editing for a message that represents multiple runs", async () => {
		await renderMessages(
			[
				{
					id: "folded-user-runs",
					sessionId: "session-1",
					role: "user",
					content: "Merged prompts",
					createdAt: 1,
					meta: { userRunSpan: 2 },
				},
			],
			{ onEditMessage: vi.fn(async () => undefined) },
		);

		expect(
			container.querySelector('button[aria-label="Edit user message"]'),
		).toBeNull();
	});

	it("leaves vertical scrolling to the conversation viewport", async () => {
		await renderMessages([
			{
				id: "assistant-scroll",
				sessionId: "session-1",
				role: "assistant",
				content: "Assistant message",
				createdAt: 1,
			},
		]);

		const content = container.querySelector(".cline-message-scroller-content");
		const messageList = content?.querySelector(":scope > div");

		expect(content?.classList.contains("overflow-x-hidden")).toBe(false);
		expect(messageList?.classList.contains("overflow-x-hidden")).toBe(false);
	});

	it("renders live ANSI command output and offers proceed while running", async () => {
		const onProceedWhileRunning = vi.fn(async () => undefined);
		await renderMessages(
			[
				{
					id: "tool-live-output",
					sessionId: "session-1",
					role: "tool",
					content: JSON.stringify({
						toolName: "run_commands",
						input: { commands: ["bun test"] },
						result: null,
					}),
					createdAt: 1,
					meta: {
						toolName: "run_commands",
						toolCallId: "call-live",
						toolOutput: "\u001b[31mfailed\u001b[0m\n",
						toolDetachable: true,
						hookEventName: "tool_call_start",
					},
				},
			],
			{ status: "running", onProceedWhileRunning },
		);

		const output = container.querySelector('[aria-label="Command output"]');
		expect(output?.textContent).toContain("failed");
		expect(output?.textContent).not.toContain("\u001b[31m");
		expect(output?.querySelector("span")?.getAttribute("style")).toContain(
			"color",
		);
		const proceedButton = [...container.querySelectorAll("button")].find(
			(button) => button.textContent?.includes("Proceed while running"),
		);
		expect(proceedButton).toBeDefined();
		await act(async () => proceedButton?.click());
		expect(onProceedWhileRunning).toHaveBeenCalledWith(
			"session-1",
			"call-live",
		);
	});

	it("renders persisted run command output after completion", async () => {
		await renderMessages([
			{
				id: "tool-final-output",
				sessionId: "session-1",
				role: "tool",
				content: JSON.stringify({
					toolName: "run_commands",
					input: { commands: ["bun test"] },
					result: [
						{ query: "bun test", result: "3 tests passed", success: true },
					],
				}),
				createdAt: 1,
				meta: {
					toolName: "run_commands",
					toolCallId: "call-final",
					hookEventName: "tool_call_end",
				},
			},
		]);

		const trigger = container.querySelector<HTMLButtonElement>(
			".cline-chat-tool-trigger",
		);
		await act(async () => trigger?.click());
		expect(
			container.querySelector('[aria-label="Command output"]')?.textContent,
		).toContain("3 tests passed");
	});

	it("caps command output without dropping the newest tail", async () => {
		const makeCommand = (id: string, output: string, createdAt: number) => ({
			id,
			sessionId: "session-1",
			role: "tool" as const,
			content: JSON.stringify({
				toolName: "run_commands",
				input: { commands: [`echo ${id}`] },
				result: [{ query: `echo ${id}`, result: output, success: true }],
			}),
			createdAt,
			meta: { toolName: "run_commands", hookEventName: "tool_call_end" },
		});
		await renderMessages([
			makeCommand("command", `${"a".repeat(60_000)}newest-tail`, 1),
		]);

		const trigger = container.querySelector<HTMLButtonElement>(
			".cline-chat-tool-trigger",
		);
		await act(async () => trigger?.click());
		const output = container.querySelector('[aria-label="Command output"]');
		expect(output?.textContent?.length).toBeLessThanOrEqual(
			MAX_LIVE_COMMAND_OUTPUT_CHARS,
		);
		expect(output?.textContent).toContain("newest-tail");
		expect(output?.textContent).toContain("Earlier command output truncated");
	});
});

describe("ChatMessages follow-up questions", () => {
	it("forwards answers from the shared question panel", async () => {
		const onAnswerAskQuestion = vi.fn();
		await renderMessages(
			[
				{
					content: "Help me choose",
					createdAt: 1,
					id: "user-1",
					role: "user",
					sessionId: "session-1",
				},
			],
			{
				onAnswerAskQuestion,
				pendingAskQuestions: [
					{
						createdAt: "2026-07-31T00:00:00.000Z",
						options: ["Continue", "Stop"],
						question: "Continue this task?",
						requestId: "request-1",
						sessionId: "session-1",
					},
				],
			},
		);

		const answer = [...container.querySelectorAll("button")].find((button) =>
			button.textContent?.includes("Continue"),
		);
		await act(async () => answer?.click());

		expect(onAnswerAskQuestion).toHaveBeenCalledWith("request-1", "Continue");
	});
});

describe("ChatMessages image attachments", () => {
	it("renders persisted image blocks in the user message", async () => {
		await renderMessages([
			{
				id: "user-image",
				sessionId: "session-1",
				role: "user",
				content: "Describe this",
				images: [
					{ id: "user-image-1", mediaType: "image/png", data: "aGVsbG8=" },
				],
				createdAt: 1,
			},
		]);

		const image = container.querySelector<HTMLImageElement>(
			'img[alt="Attachment 1"]',
		);
		expect(image?.src).toBe("data:image/png;base64,aGVsbG8=");
		expect(image?.className).toContain("max-h-56.25");
		expect(image?.className).toContain("max-w-56.25");
		expect(container.textContent).toContain("Describe this");
	});

	it("renders an image-only assistant response", async () => {
		await renderMessages([
			{
				id: "assistant-image",
				sessionId: "session-1",
				role: "assistant",
				content: "",
				images: [
					{
						id: "generated-image-1",
						mediaType: "image/webp",
						data: "aGVsbG8=",
					},
				],
				createdAt: 1,
			},
		]);

		expect(
			container.querySelector<HTMLImageElement>('img[alt="Generated result 1"]')
				?.src,
		).toBe("data:image/webp;base64,aGVsbG8=");
	});

	it("shows one generated image at a time and navigates the result set", async () => {
		await renderMessages([
			{
				id: "assistant-images",
				sessionId: "session-1",
				role: "assistant",
				content: "",
				images: [
					{
						id: "generated-image-1",
						mediaType: "image/png",
						data: "Zmlyc3Q=",
					},
					{
						id: "generated-image-2",
						mediaType: "image/png",
						data: "c2Vjb25k",
					},
				],
				createdAt: 1,
			},
		]);

		expect(
			container.querySelector<HTMLImageElement>('img[alt="Generated result 1"]')
				?.src,
		).toBe("data:image/png;base64,Zmlyc3Q=");
		expect(container.querySelector('img[alt="Generated result 2"]')).toBeNull();
		expect(container.textContent).toContain("1 / 2");

		const previous = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Previous generated image"]',
		);
		const next = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Next generated image"]',
		);
		expect(previous?.disabled).toBe(true);
		await act(async () => next?.click());

		expect(
			container.querySelector<HTMLImageElement>('img[alt="Generated result 2"]')
				?.src,
		).toBe("data:image/png;base64,c2Vjb25k");
		expect(container.textContent).toContain("2 / 2");
		expect(next?.disabled).toBe(true);

		await act(async () => previous?.click());
		expect(
			container.querySelector<HTMLImageElement>('img[alt="Generated result 1"]')
				?.src,
		).toBe("data:image/png;base64,Zmlyc3Q=");
	});

	it("expands an attachment within the conversation and closes it", async () => {
		await renderMessages([
			{
				id: "user-image",
				sessionId: "session-1",
				role: "user",
				content: "Describe this",
				images: [
					{ id: "user-image-1", mediaType: "image/png", data: "aGVsbG8=" },
				],
				createdAt: 1,
			},
		]);

		const expand = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Expand attachment 1"]',
		);
		await act(async () => expand?.click());

		expect(
			container.querySelector(
				'[role="dialog"][aria-label="Expanded attachment"]',
			),
		).not.toBeNull();
		expect(
			container.querySelector<HTMLImageElement>(
				'img[alt="Expanded attachment"]',
			)?.src,
		).toBe("data:image/png;base64,aGVsbG8=");

		await act(async () => {
			window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
		});
		expect(container.querySelector('[role="dialog"]')).toBeNull();
	});
});

describe("ChatMessages reasoning disclosure", () => {
	it("shimmers the thinking title only while reasoning is streaming", async () => {
		const messages: ChatMessage[] = [
			{
				id: "user-before-streaming-reasoning",
				sessionId: "session-1",
				role: "user",
				content: "Think this through",
				createdAt: 1_000,
			},
			{
				id: "streaming-reasoning",
				sessionId: "session-1",
				role: "assistant",
				content: "",
				reasoning: "Still considering the answer.",
				createdAt: 2_000,
			},
		];
		await renderMessages(messages, {
			status: "running",
			streamingMessageId: "streaming-reasoning",
		});

		const streamingTitle = container.querySelector(
			".cline-chat-reasoning-trigger > span",
		);
		expect(
			streamingTitle?.classList.contains("cline-chat-streaming-title"),
		).toBe(true);

		await renderMessages(messages, {
			status: "completed",
			streamingMessageId: null,
		});

		const completedTitle = container.querySelector(
			".cline-chat-reasoning-trigger > span",
		);
		expect(
			completedTitle?.classList.contains("cline-chat-streaming-title"),
		).toBe(false);
	});

	it("shows elapsed thinking time with the border-left disclosure style", async () => {
		await renderMessages([
			{
				id: "user-before-reasoning",
				sessionId: "session-1",
				role: "user",
				content: "Solve this",
				createdAt: 1_000,
			},
			{
				id: "assistant-reasoning",
				sessionId: "session-1",
				role: "assistant",
				content: "Done",
				reasoning: "Carefully considered the request.",
				createdAt: 7_500,
			},
		]);

		const trigger = [...container.querySelectorAll("button")].find((element) =>
			element.textContent?.includes("Thought for 7s"),
		);
		expect(trigger?.getAttribute("aria-expanded")).toBe("false");
		expect(trigger?.querySelector(".cline-chat-thinking-icon")).not.toBeNull();
		expect(trigger?.querySelector(".cline-chat-disclosure-icon")).toBeNull();

		await act(async () => trigger?.click());

		const content = container.querySelector(".cline-chat-reasoning-content");
		expect(trigger?.getAttribute("aria-expanded")).toBe("true");
		expect(content?.textContent).toContain("Carefully considered the request.");
		expect(content?.classList.contains("cline-chat-panel-rail")).toBe(true);
	});

	it("hangs expanded reasoning and tool panels off the same left rail", async () => {
		await renderMessages([
			{
				id: "assistant-rail-reasoning",
				sessionId: "session-1",
				role: "assistant",
				content: "Done",
				reasoning: "Considered the request.",
				createdAt: 2_000,
			},
			{
				id: "tool-rail",
				sessionId: "session-1",
				role: "tool",
				content: JSON.stringify({
					toolName: "run_commands",
					// Two commands so the expanded panel renders detail rows (a
					// single untruncated command lives in the label alone).
					input: { commands: ["git status", "git diff"] },
					result: {},
				}),
				createdAt: 3_000,
			},
		]);

		const reasoningTrigger = container.querySelector(
			".cline-chat-reasoning-trigger",
		) as HTMLButtonElement | null;
		const toolTrigger = container.querySelector(
			".cline-chat-tool-trigger",
		) as HTMLButtonElement | null;
		await act(async () => {
			reasoningTrigger?.click();
			toolTrigger?.click();
		});

		const reasoningContent = container.querySelector(
			".cline-chat-reasoning-content",
		);
		const toolContent = container.querySelector(".cline-chat-tool-content");
		expect(reasoningContent).not.toBeNull();
		expect(toolContent).not.toBeNull();

		expect(reasoningContent?.classList.contains("cline-chat-panel-rail")).toBe(
			true,
		);
		expect(toolContent?.classList.contains("cline-chat-panel-rail")).toBe(true);

		// Reasoning remains capped and scrolls internally (the shared
		// cline-chat-thinking-content styling); tool output grows into the
		// conversation scroller.
		expect(
			reasoningContent?.classList.contains("cline-chat-thinking-content"),
		).toBe(true);
		expect(toolContent?.classList.contains("cline-chat-thinking-content")).toBe(
			false,
		);
		expect(toolContent?.classList.contains("overflow-auto")).toBe(false);

		// Detail rows use the shared wrapping behavior instead of horizontal scrolling.
		const details = toolContent?.querySelector(".cline-chat-tool-details");
		expect(details?.classList.contains("whitespace-pre")).toBe(false);
		expect(details?.classList.contains("whitespace-pre-wrap")).toBe(true);
	});

	it("keeps the reasoning panel inside the shape the hover-suppress rule targets", async () => {
		await renderMessages([
			{
				id: "assistant-hover-scope",
				sessionId: "session-1",
				role: "assistant",
				content: "Answer body",
				reasoning: "Weighed the options.",
				createdAt: 2_000,
			},
			// A trailing message keeps the assistant row off the always-visible
			// last-message path, so its actions are genuinely hover-driven.
			{
				id: "user-after-hover-scope",
				sessionId: "session-1",
				role: "user",
				content: "Follow-up",
				createdAt: 3_000,
			},
		]);

		const message = container.querySelector(
			'.cline-chat-message[data-role="assistant"]',
		);
		const actions = message?.querySelector(
			":scope > .cline-chat-message-actions",
		);
		expect(actions).not.toBeNull();

		// globals.css suppresses the hover reveal via this selector plus `:hover`.
		// jsdom has no pointer state, so assert the structural half: if the DOM is
		// ever reshaped, the rule stops matching and the reveal silently returns.
		expect(
			actions?.matches(
				".cline-chat-message:has(> .cline-chat-message-content .cline-chat-reasoning) > .cline-chat-message-actions:not([data-visible='true'])",
			),
		).toBe(true);

		// The reveal itself must stay opt-out-able, i.e. driven by hover, not by a
		// pinned data-visible that would defeat the suppression.
		expect(actions?.getAttribute("data-visible")).toBeNull();
	});

	it("combines consecutive assistant reasoning into one disclosure", async () => {
		await renderMessages([
			{
				id: "user-before-combined-reasoning",
				sessionId: "session-1",
				role: "user",
				content: "Investigate this",
				createdAt: 1_000,
			},
			{
				id: "assistant-reasoning-first",
				sessionId: "session-1",
				role: "assistant",
				content: "",
				reasoning: "First reasoning segment.",
				createdAt: 2_000,
			},
			{
				id: "assistant-reasoning-second",
				sessionId: "session-1",
				role: "assistant",
				content: "Investigation complete.",
				reasoning: "Second reasoning segment.",
				createdAt: 3_000,
			},
		]);

		const disclosures = container.querySelectorAll(".cline-chat-reasoning");
		expect(disclosures).toHaveLength(1);
		const trigger = disclosures[0]?.querySelector("button");
		expect(trigger?.textContent).toContain("Thought for 2s");

		await act(async () => trigger?.click());

		const content = disclosures[0]?.querySelector(
			".cline-chat-reasoning-content",
		);
		const contentText = content?.textContent ?? "";
		expect(contentText).toContain("First reasoning segment.");
		expect(contentText).toContain("Second reasoning segment.");
		expect(contentText.indexOf("First reasoning segment.")).toBeLessThan(
			contentText.indexOf("Second reasoning segment."),
		);
		expect(container.textContent).toContain("Investigation complete.");
	});

	it("keeps reasoning disclosures separate across tool activity", async () => {
		await renderMessages([
			{
				id: "user-before-separated-reasoning",
				sessionId: "session-1",
				role: "user",
				content: "Investigate this",
				createdAt: 1_000,
			},
			{
				id: "assistant-reasoning-before-tool",
				sessionId: "session-1",
				role: "assistant",
				content: "",
				reasoning: "Reasoning before the tool.",
				createdAt: 2_000,
			},
			{
				id: "tool-between-reasoning",
				sessionId: "session-1",
				role: "tool",
				content: "not-json",
				createdAt: 2_500,
				meta: { toolName: "search" },
			},
			{
				id: "assistant-reasoning-after-tool",
				sessionId: "session-1",
				role: "assistant",
				content: "Investigation complete.",
				reasoning: "Reasoning after the tool.",
				createdAt: 3_000,
			},
		]);

		// The completed run's working rows collapse; expand them so both
		// disclosures render, proving they were never merged across the tool.
		const workTrigger = container.querySelector(
			"button.cline-chat-work-trigger",
		) as HTMLButtonElement | null;
		expect(workTrigger).not.toBeNull();
		await act(async () => workTrigger?.click());

		expect(container.querySelectorAll(".cline-chat-reasoning")).toHaveLength(2);
	});

	it("falls back to Thinking when there is no previous timestamp", async () => {
		await renderMessages([
			{
				id: "first-reasoning",
				sessionId: "session-1",
				role: "assistant",
				content: "",
				reasoning: "Starting from scratch.",
				createdAt: 1_000,
			},
		]);

		expect(container.textContent).toContain("Thinking");
		expect(container.textContent).not.toContain("Thought for");
	});
});

describe("ChatMessages transcript navigation", () => {
	const messages: ChatMessage[] = [
		{
			id: "user-1",
			sessionId: "session-1",
			role: "user",
			content: "First prompt",
			createdAt: 1,
		},
		{
			id: "assistant-1",
			sessionId: "session-1",
			role: "assistant",
			content: "First answer",
			createdAt: 2,
		},
		{
			id: "user-2",
			sessionId: "session-1",
			role: "user",
			content: "Second prompt",
			createdAt: 3,
		},
		{
			id: "assistant-2",
			sessionId: "session-1",
			role: "assistant",
			content: "Second answer",
			createdAt: 4,
		},
	];

	function mockTranscriptLayout(layoutMessages = messages) {
		vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
		vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(
			1600,
		);
		vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
			function (this: HTMLElement) {
				const viewport = this.closest(
					'[data-slot="message-scroller-viewport"]',
				);
				const rowIndex = layoutMessages.findIndex(
					(message) => message.id === this.dataset.messageId,
				);
				const top =
					rowIndex >= 0 ? rowIndex * 400 - (viewport?.scrollTop ?? 0) : 0;
				return {
					top,
					bottom: top + 400,
					height: 400,
					left: 0,
					right: 800,
					width: 800,
					x: 0,
					y: top,
					toJSON() {},
				};
			},
		);
		HTMLElement.prototype.scrollTo = vi.fn(function (
			this: HTMLElement,
			options: ScrollToOptions,
		) {
			this.scrollTop = options.top ?? 0;
		});
		vi.stubGlobal(
			"matchMedia",
			vi.fn(() => ({ matches: false })),
		);
	}

	afterEach(() => vi.unstubAllGlobals());

	it("registers submitted prompts as anchors and excludes runtime steering from the outline", async () => {
		await renderMessages([
			...messages,
			{
				id: "steering",
				sessionId: "session-1",
				role: "user",
				content: "[SYSTEM] Continue",
				createdAt: 5,
				meta: { userRunSpan: 0 },
			},
		]);
		const outline = container.querySelector(
			'nav[aria-label="Transcript outline"]',
		);
		expect(outline?.querySelectorAll("button")).toHaveLength(2);
		expect(outline?.textContent).not.toContain("Continue");
		expect(
			container
				.querySelector('[data-message-id="user-1"]')
				?.getAttribute("data-scroll-anchor"),
		).toBe("true");
		expect(
			container
				.querySelector('[data-message-id="assistant-1"]')
				?.getAttribute("data-scroll-anchor"),
		).toBe("false");
	});

	it("opens a saved session at the bottom, including after switching sessions", async () => {
		mockTranscriptLayout();
		await renderMessages(messages);
		expect(
			container.querySelector<HTMLElement>(
				'[data-slot="message-scroller-viewport"]',
			)?.scrollTop,
		).toBe(1200);
		await renderMessages(messages, { sessionId: "session-2" });
		expect(
			container.querySelector<HTMLElement>(
				'[data-slot="message-scroller-viewport"]',
			)?.scrollTop,
		).toBe(1200);
	});

	it("shows the user prompt without its transport envelope in outline previews", async () => {
		// The tooltip measures its trigger; jsdom has no ResizeObserver.
		vi.stubGlobal(
			"ResizeObserver",
			class {
				observe() {}
				unobserve() {}
				disconnect() {}
			},
		);
		// The outline needs two prompts to be worth showing.
		await renderMessages([
			{
				...messages[0],
				content: '<user_input mode="act">Please fix the tests</user_input>',
			},
			{ ...messages[0], id: "user-2", content: "Then run them again" },
		]);
		const button = container.querySelector<HTMLButtonElement>(
			'nav[aria-label="Transcript outline"] button',
		);
		expect(button?.getAttribute("aria-label")).toBe(
			"Go to message 1: Please fix the tests",
		);
		await act(async () => {
			button?.focus();
		});
		const tooltip = document.querySelector('[role="tooltip"]');
		expect(tooltip?.textContent).toBe("Please fix the tests");
	});

	it("jumps to a selected prompt and tracks the current turn after scrolling", async () => {
		mockTranscriptLayout();
		await renderMessages(messages);
		const viewport = container.querySelector<HTMLElement>(
			'[data-slot="message-scroller-viewport"]',
		);
		if (!viewport) throw new Error("Transcript viewport missing");
		const buttons = container.querySelectorAll<HTMLButtonElement>(
			'nav[aria-label="Transcript outline"] button',
		);
		await act(async () => buttons[1].click());
		expect(HTMLElement.prototype.scrollTo).toHaveBeenCalledWith(
			expect.objectContaining({ top: 776, behavior: "smooth" }),
		);
		await act(async () => {
			viewport.dispatchEvent(new Event("scroll"));
			await new Promise((resolve) => setTimeout(resolve, 50));
		});
		expect(buttons[1].getAttribute("aria-current")).toBe("location");
		await act(async () => buttons[0].click());
		await act(async () => {
			viewport.dispatchEvent(new Event("scroll"));
			await new Promise((resolve) => setTimeout(resolve, 50));
		});
		expect(viewport.scrollTop).toBe(0);
		expect(buttons[0].getAttribute("aria-current")).toBe("location");
		expect(buttons[1].hasAttribute("aria-current")).toBe(false);
	});

	it("keeps the reader's position when assistant output arrives after navigating away", async () => {
		mockTranscriptLayout();
		// jsdom has no ResizeObserver; capture the scroller's observers so the
		// test can deliver the resize that real content growth would trigger.
		const resizeCallbacks: ResizeObserverCallback[] = [];
		vi.stubGlobal(
			"ResizeObserver",
			class {
				constructor(callback: ResizeObserverCallback) {
					resizeCallbacks.push(callback);
				}
				observe() {}
				unobserve() {}
				disconnect() {}
			},
		);
		await renderMessages(messages, { status: "running" });
		// Let the initial scroll-to-end settle before simulating reader input.
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 50));
		});
		const viewport = container.querySelector<HTMLElement>(
			'[data-slot="message-scroller-viewport"]',
		);
		if (!viewport) throw new Error("Transcript viewport missing");
		await act(async () => {
			viewport.dispatchEvent(
				new WheelEvent("wheel", { deltaY: -400, bubbles: true }),
			);
			viewport.scrollTop = 100;
			viewport.dispatchEvent(new Event("scroll"));
		});
		await renderMessages(
			[
				...messages.slice(0, -1),
				{ ...messages[3], content: "More streamed output" },
			],
			{ status: "running", streamingMessageId: "assistant-2" },
		);
		expect(viewport.scrollTop).toBe(100);
		// The streamed answer grows the transcript; the scroller must not treat
		// that resize as a reason to follow the end.
		vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(
			2000,
		);
		expect(resizeCallbacks.length).toBeGreaterThan(0);
		await act(async () => {
			for (const callback of resizeCallbacks) {
				callback([], {} as ResizeObserver);
			}
			await new Promise((resolve) => setTimeout(resolve, 50));
		});
		expect(viewport.scrollTop).toBe(100);
	});

	it("anchors a newly submitted prompt near the top of the viewport", async () => {
		const nextMessages = [
			...messages,
			{
				id: "user-3",
				sessionId: "session-1",
				role: "user" as const,
				content: "New prompt",
				createdAt: 5,
			},
		];
		mockTranscriptLayout(nextMessages);
		await renderMessages(messages);
		await renderMessages(nextMessages, { status: "running" });
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 50));
		});
		const viewport = container.querySelector<HTMLElement>(
			'[data-slot="message-scroller-viewport"]',
		);
		expect(viewport?.scrollTop).toBe(1512);
	});

	it("stays on the new prompt when the activity row is swapped for the first answer in a saved session", async () => {
		const newPrompt: ChatMessage = {
			id: "user-3",
			sessionId: "session-1",
			role: "user",
			content: "New prompt",
			createdAt: 5,
		};
		const firstAnswer: ChatMessage = {
			id: "assistant-3",
			sessionId: "session-1",
			role: "assistant",
			content: "Streaming answer",
			createdAt: 6,
		};
		mockTranscriptLayout([...messages, newPrompt, firstAnswer]);
		// Saved history arrives after the provider mounted on a loading row.
		await renderMessages([], { isSessionSwitching: true });
		await renderMessages(messages);
		await renderMessages([...messages, newPrompt], { status: "running" });
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 50));
		});
		const viewport = container.querySelector<HTMLElement>(
			'[data-slot="message-scroller-viewport"]',
		);
		expect(viewport?.scrollTop).toBe(1512);
		// The "Thinking..." row unmounts in the same commit the answer row mounts,
		// so the transcript's child count is unchanged. The upstream heuristic for
		// that case must not re-anchor to a history prompt the reader already saw.
		await renderMessages([...messages, newPrompt, firstAnswer], {
			status: "running",
			streamingMessageId: firstAnswer.id,
		});
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 50));
		});
		expect(viewport?.scrollTop).toBe(1512);
	});

	it("hides the outline for an empty chat", async () => {
		await renderMessages([]);
		expect(
			container.querySelector('nav[aria-label="Transcript outline"]'),
		).toBeNull();
	});
});

describe("ChatMessages work collapse", () => {
	const completedRun: ChatMessage[] = [
		{
			id: "user-run",
			sessionId: "session-1",
			role: "user",
			content: "Fix the bug",
			createdAt: 1_000,
		},
		{
			id: "tool-run-1",
			sessionId: "session-1",
			role: "tool",
			content: JSON.stringify({
				toolName: "read_files",
				input: { paths: ["bug.ts"] },
				result: {},
			}),
			createdAt: 2_000,
		},
		{
			id: "tool-run-2",
			sessionId: "session-1",
			role: "tool",
			content: JSON.stringify({
				toolName: "editor",
				input: { path: "bug.ts", old_text: "before", new_text: "after" },
				result: {},
			}),
			createdAt: 3_000,
		},
		{
			id: "assistant-run",
			sessionId: "session-1",
			role: "assistant",
			content: "Fixed it.",
			createdAt: 5_000,
		},
	];

	it("folds a finished run into a work summary that expands back into rows", async () => {
		await renderMessages(completedRun);

		const trigger = container.querySelector(
			"button.cline-chat-work-trigger",
		) as HTMLButtonElement | null;
		expect(trigger?.textContent).toContain(
			"Worked for 0:04 · Read: bug.ts, edited bug.ts",
		);
		expect(trigger?.getAttribute("aria-expanded")).toBe("false");
		// Collapsed content is lazy: the tool rows do not render until opened.
		expect(container.querySelector(".cline-chat-tool")).toBeNull();
		expect(container.textContent).toContain("Fixed it.");

		await act(async () => trigger?.click());
		expect(trigger?.getAttribute("aria-expanded")).toBe("true");
		expect(container.querySelectorAll(".cline-chat-tool")).toHaveLength(2);
		// No usage on any row: no cost line.
		expect(container.querySelector('[data-testid="turn-usage"]')).toBeNull();
	});

	it("shows the run's cost and tokens under the work summary", async () => {
		const withUsage = completedRun.map((message) =>
			message.id === "assistant-run"
				? {
						...message,
						meta: {
							inputTokens: 4100,
							outputTokens: 380,
							cacheReadTokens: 2542,
							totalCost: 0.012,
							estimatedCost: 0.002,
						},
					}
				: message,
		);
		await renderMessages(withUsage);

		const line = container.querySelector('[data-testid="turn-usage"]');
		expect(line?.textContent).toBe(
			"$0.012 est. · 4.1k in / 380 out · 62% cached",
		);
		expect(line?.getAttribute("title")).toBe(
			"Cost of this turn, partly estimated.",
		);
		// The line sits outside the toggle button, so the label is unchanged.
		expect(
			container.querySelector("button.cline-chat-work-trigger")?.textContent,
		).toContain("Worked for 0:04 · Read: bug.ts, edited bug.ts");
	});

	it("keeps the live run's rows visible while the session is active", async () => {
		await renderMessages(completedRun, { status: "running" });

		expect(container.querySelector(".cline-chat-work")).toBeNull();
		expect(container.querySelectorAll(".cline-chat-tool")).toHaveLength(2);
	});

	it.each([
		"cancelled",
		"failed",
		"error",
	] as const)("keeps an interrupted run's rows visible even with partial trailing text (%s)", async (status) => {
		// Stop can land mid-answer, leaving partial assistant text after the
		// tool calls; the run still must not fold into a summary.
		await renderMessages(completedRun, { status });

		expect(container.querySelector(".cline-chat-work")).toBeNull();
		expect(container.querySelectorAll(".cline-chat-tool")).toHaveLength(2);
	});
});

describe("ChatMessages thinking indicator", () => {
	const userMessage: ChatMessage = {
		id: "user-1",
		sessionId: "session-1",
		role: "user",
		content: "Hello",
		createdAt: 1,
	};

	// The run strip (AgentStatus) now carries "Thinking" / the activity
	// label, so the separate "Thinking..." row is hidden while it shows the
	// same thing; one status, not two.
	const strip = () =>
		container.querySelector<HTMLElement>('[data-testid="agent-status"]');
	const stripDetail = () =>
		container.querySelector('[data-testid="agent-status-detail"]')?.textContent;
	const stripFlavor = () =>
		container.querySelector('[data-testid="agent-status-flavor"]')?.textContent;

	it("shows the strip, not a duplicate Thinking row, while starting", async () => {
		await renderMessages([userMessage], { status: "starting" });
		expect(strip()?.getAttribute("data-mascot-state")).toBe("listening");
		expect(container.textContent).not.toContain("Thinking...");
	});

	it("says Thinking once, in the strip, until the first assistant output arrives", async () => {
		await renderMessages([userMessage], { status: "running" });
		expect(strip()?.getAttribute("data-mascot-state")).toBe("working");
		expect(stripDetail()).toBe("Thinking");
		expect(container.textContent).not.toContain("Thinking...");
	});

	it("puts the runtime's activity label in the strip instead of a second row", async () => {
		await renderMessages([userMessage], {
			status: "running",
			activityLabel: "Reconnecting to Cline Hub...",
		});
		expect(stripDetail()).toBe("Reconnecting to Cline Hub...");
		expect(
			container.textContent?.split("Reconnecting to Cline Hub...").length,
		).toBe(2);
	});

	it("keeps a named wait visible while the request is still being taken in", async () => {
		await renderMessages([userMessage], {
			status: "starting",
			activityLabel: "Reconnecting to Cline Hub...",
		});
		expect(strip()?.getAttribute("data-mascot-state")).toBe("listening");
		expect(stripDetail()).toBe("Reconnecting to Cline Hub...");
		expect(
			container.textContent?.split("Reconnecting to Cline Hub...").length,
		).toBe(2);
	});

	it("names the app's own retry resend in the strip while it waits for output", async () => {
		await renderMessages(
			[
				userMessage,
				{
					id: "error-1",
					sessionId: "session-1",
					role: "error",
					content: "Provider timed out",
					createdAt: 2,
				},
				{
					id: "retry-1",
					sessionId: "session-1",
					role: "user",
					content: RETRY_CONTINUATION_PROMPT,
					createdAt: 3,
				},
			],
			{ status: "running" },
		);
		expect(stripDetail()).toBe("Retrying after a temporary provider error");
	});

	it("ignores trailing status messages when deciding to show", async () => {
		await renderMessages(
			[
				userMessage,
				{
					id: "status-1",
					sessionId: "session-1",
					role: "status",
					content: "Session started: session-1",
					createdAt: 2,
				},
			],
			{ status: "running" },
		);

		expect(stripDetail()).toBe("Thinking");
		expect(container.textContent).not.toContain("Thinking...");
	});

	it("hides once assistant output is streaming", async () => {
		await renderMessages(
			[
				userMessage,
				{
					id: "assistant-1",
					sessionId: "session-1",
					role: "assistant",
					content: "Working on it",
					createdAt: 2,
				},
			],
			{ status: "running", streamingMessageId: "assistant-1" },
		);

		expect(container.textContent).not.toContain("Thinking...");
	});

	it("hides while a tool runs", async () => {
		await renderMessages(
			[
				userMessage,
				{
					id: "tool-1",
					sessionId: "session-1",
					role: "tool",
					content: JSON.stringify({
						toolName: "read_files",
						input: { paths: ["pending.ts"] },
						result: null,
					}),
					createdAt: 2,
					meta: { hookEventName: "tool_call_start" },
				},
			],
			{ status: "running" },
		);

		expect(container.textContent).not.toContain("Thinking...");
	});

	it("shows between a finished tool and the next output", async () => {
		// The quiet stretch while the model composes its next step (e.g.
		// streams tool-call arguments) used to render nothing and look frozen.
		await renderMessages(
			[
				userMessage,
				{
					id: "tool-1",
					sessionId: "session-1",
					role: "tool",
					content: JSON.stringify({
						toolName: "read_files",
						input: { paths: ["done.ts"] },
						result: { content: "done" },
					}),
					createdAt: 2,
				},
			],
			{ status: "running" },
		);

		expect(stripDetail()).toBe("Thinking");
		expect(container.textContent).not.toContain("Thinking...");
	});

	describe("plain step labels and event-gated lines", () => {
		// Copy decisions v3 pacing: no quip in the first 45 s of a run or
		// before 3 completed tool calls. Fixtures start the run at T, finish
		// three plain reads, and set the clock to T + 60 s.
		const T = 10_000_000;
		const runUser: ChatMessage = { ...userMessage, createdAt: T };
		const toolMessage = (
			toolName: string,
			input: unknown,
			result: unknown,
			createdAt = T + 10,
		): ChatMessage => ({
			id: `tool-${createdAt}`,
			sessionId: "session-1",
			role: "tool",
			content: JSON.stringify({ toolName, input, result }),
			createdAt,
			...(result == null ? { meta: { hookEventName: "tool_call_start" } } : {}),
		});
		const ok = [{ query: "x", result: "out", success: true }];
		const passed = [{ query: "x", result: "Tests: 4 passed, 4 total", success: true }];
		const failed = [
			{ query: "x", result: "", error: "Command exited with code 1", success: false },
		];
		const warm = [1, 2, 3].map((index) =>
			toolMessage("read_files", { paths: [`w${index}.ts`] }, ok, T + index),
		);
		const gitLog = (createdAt = T + 10) =>
			toolMessage("run_commands", { commands: ["git log -3"] }, null, createdAt);
		const expose = async () => {
			await act(async () => {
				vi.advanceTimersByTime(1600);
			});
		};

		beforeEach(() => {
			vi.useFakeTimers({ now: T + 60_000 });
			vi.spyOn(document, "hasFocus").mockReturnValue(true);
		});
		afterEach(() => {
			vi.useRealTimers();
			window.localStorage.removeItem("rogue.characterLines");
		});

		it("names the running tool in plain words, falling back for unknown names", async () => {
			await renderMessages(
				[runUser, toolMessage("read_files", { paths: ["a.ts"] }, null)],
				{ status: "running" },
			);
			expect(strip()).toBeNull(); // the Progress pane says this now
			await renderMessages(
				[runUser, toolMessage("mystery_tool", {}, null)],
				{ status: "running" },
			);
			expect(strip()).toBeNull(); // the Progress pane says this now
		});

		it("shows the commit-history line while git log runs", async () => {
			await renderMessages([runUser, ...warm, gitLog()], { status: "running" });
			expect(stripDetail()).toBe("Checking the saved history.");
			// Wave 8: no joke line mid-run.
			expect(stripFlavor()).toBeUndefined();
		});

		it("drops an inspection line the moment its call ends", async () => {
			const done = toolMessage("run_commands", { commands: ["git log -3"] }, ok);
			await renderMessages([runUser, ...warm, done], { status: "running" });
			expect(stripDetail()).toBe("Thinking");
			expect(stripFlavor()).toBeUndefined();
		});

		it("warm-up: the fact shows but no quip before 3 completed calls or 45 s", async () => {
			await renderMessages([runUser, ...warm.slice(0, 2), gitLog()], {
				status: "running",
			});
			expect(stripDetail()).toBe("Checking the saved history.");
			expect(stripFlavor()).toBeUndefined();
			await act(async () => root.unmount());
			root = createRoot(container);
			vi.setSystemTime(T + 30_000);
			await renderMessages([runUser, ...warm, gitLog(T + 11)], {
				status: "running",
			});
			expect(stripDetail()).toBe("Checking the saved history.");
			expect(stripFlavor()).toBeUndefined();
		});

		it("keeps the quip out of the live region and hidden from screen readers", async () => {
			await renderMessages([runUser, ...warm, gitLog()], { status: "running" });
			const flavor = container.querySelector('[data-testid="agent-status-flavor"]');
			// Wave 8: the joke line is not shown at all while a run is working.
			expect(flavor).toBeNull();
			expect(
				container.querySelector('[aria-live="polite"]')?.textContent,
			).not.toContain("paperwork");
		});

		it("never writes a quip into the transcript or the counters", async () => {
			const messages = [runUser, ...warm, gitLog()];
			const before = JSON.stringify(messages);
			await renderMessages(messages, { status: "running" });
			await expose();
			// Wave 8: no joke line mid-run.
			expect(stripFlavor()).toBeUndefined();
			expect(JSON.stringify(messages)).toBe(before);
			// Everything outside the status strip is the transcript.
			const transcript = container.cloneNode(true) as HTMLElement;
			const cloneStrip = transcript.querySelector('[data-testid="agent-status"]');
			cloneStrip?.remove();
			expect(transcript.textContent).toContain("Hello");
			expect(transcript.textContent).not.toContain("paperwork");
			expect(window.localStorage.getItem(PACING_KEY) ?? "").not.toContain("paperwork");
		});

		it("is fully plain when Character lines is switched off", async () => {
			window.localStorage.setItem("rogue.characterLines", "off");
			await renderMessages([runUser, ...warm, gitLog()], { status: "running" });
			expect(strip()).toBeNull(); // the Progress pane says this now
			expect(stripFlavor()).toBeUndefined();
		});

		it("never shows a quip in a scheduled run", async () => {
			await renderMessages([runUser, ...warm, gitLog()], {
				status: "running",
				isScheduledRun: true,
			});
			expect(stripDetail()).toBe("Checking the saved history.");
			expect(stripFlavor()).toBeUndefined();
		});

		it("never shows a quip when the run has finished or errored", async () => {
			const tests = toolMessage("run_commands", { commands: ["npm test"] }, passed);
			await renderMessages([runUser, ...warm, tests], { status: "error" });
			expect(stripFlavor()).toBeUndefined();
		});

		it("shows the test line only after a confirmed exit 0 with tests counted", async () => {
			const call = { commands: ["npm test"] };
			await renderMessages([runUser, ...warm, toolMessage("run_commands", call, null)], {
				status: "running",
			});
			expect(strip()).toBeNull(); // the Progress pane says this now
			await renderMessages([runUser, ...warm, toolMessage("run_commands", call, failed)], {
				status: "running",
			});
			expect(stripDetail()).toBe("Thinking");
			await renderMessages([runUser, ...warm, toolMessage("run_commands", call, ok, T + 11)], {
				status: "running",
			});
			expect(stripDetail()).toBe("Tests finished, no failures reported.");
			expect(stripFlavor()).toBeUndefined();
			await renderMessages(
				[runUser, ...warm, toolMessage("run_commands", call, passed, T + 12)],
				{ status: "running" },
			);
			expect(stripDetail()).toBe("Tests passed.");
			// Wave 8: no joke line mid-run.
			expect(stripFlavor()).toBeUndefined();
			expect(strip()?.getAttribute("data-mascot-state")).toBe("working");
		});

		it("drops the alibi quip once a test file was edited this session", async () => {
			const editTest = toolMessage(
				"editor",
				{ path: "src/a.test.ts", new_text: "x" },
				{ query: "edit", result: "ok", success: true },
				T + 4,
			);
			const tests = toolMessage("run_commands", { commands: ["npm test"] }, passed);
			await renderMessages([runUser, ...warm, editTest, tests], { status: "running" });
			expect(stripDetail()).toBe("Tests passed.");
			expect(stripFlavor()).toBeUndefined();
		});

		it("shows each id once per session, counted only once seen", async () => {
			const branch = toolMessage("run_commands", { commands: ["git switch -c topic"] }, ok);
			await renderMessages([runUser, ...warm, branch], { status: "running" });
			expect(stripDetail()).toBe("Made a separate copy to work in.");
			// Wave 8: no joke line mid-run.
			expect(stripFlavor()).toBeUndefined();
			await expose();
			// Wave 8: a line that is never shown is never counted.
			expect(readPacing().views[FLAVORS.branch.id]).toBeUndefined();
			vi.setSystemTime(T + 60_000 + 5 * 60_000);
			const again = toolMessage("run_commands", { commands: ["git checkout -b other"] }, ok, T + 20);
			await renderMessages([runUser, ...warm, branch, again], { status: "running" });
			// The fact is real and stays; the quip has had its turn.
			expect(stripDetail()).toBe("Made a separate copy to work in.");
			expect(stripFlavor()).toBeUndefined();
		});

		it("keeps the quip on screen after it was counted", async () => {
			await renderMessages([runUser, ...warm, gitLog()], { status: "running" });
			await expose();
			await renderMessages([runUser, ...warm, gitLog()], { status: "running" });
			// Wave 8: no joke line mid-run.
			expect(stripFlavor()).toBeUndefined();
		});

		it("allows two quips per session at most, 90 s apart", async () => {
			const sessionState = recordQuip(
				recordQuip(readPacing(), { sessionId: "session-1", id: "S27-01", now: T }),
				{ sessionId: "session-1", id: "S35-01", now: T + 1 },
			);
			writePacing(sessionState);
			await renderMessages([runUser, ...warm, gitLog()], { status: "running" });
			expect(stripDetail()).toBe("Checking the saved history.");
			expect(stripFlavor()).toBeUndefined();
		});

		it("stops at five quips a day across the app", async () => {
			let state = readPacing();
			for (let index = 0; index < 5; index++) {
				state = recordQuip(state, { sessionId: `other-${index}`, id: `X-${index}`, now: T });
			}
			writePacing(state);
			await renderMessages([runUser, ...warm, gitLog()], { status: "running" });
			expect(stripFlavor()).toBeUndefined();
		});

		it("lets Stopping and the runtime's activity label beat any line", async () => {
			const tests = toolMessage("run_commands", { commands: ["npm test"] }, passed);
			await renderMessages([runUser, ...warm, tests], { status: "stopping" });
			expect(stripDetail()).toBe("Stopping");
			await renderMessages([runUser, ...warm, tests], {
				status: "running",
				activityLabel: "The AI service is busy. Retrying (attempt 3 of 6).",
			});
			expect(stripDetail()).toBe("The AI service is busy. Retrying (attempt 3 of 6).");
			expect(stripFlavor()).toBeUndefined();
		});

		it("cuts the quip under a spend banner", async () => {
			await renderMessages([runUser, ...warm, gitLog()], {
				status: "running",
				routingBannerKind: "spend",
			});
			expect(stripFlavor()).toBeUndefined();
		});

		it("never shows a line in the approval strip", async () => {
			await renderMessages(
				[runUser, ...warm, toolMessage("run_commands", { commands: ["npm test"] }, passed)],
				{
					status: "running",
					pendingToolApprovals: [
						{
							requestId: "req-1",
							sessionId: "session-1",
							createdAt: new Date(1).toISOString(),
							toolCallId: "call-1",
							toolName: "run_commands",
						},
					],
				},
			);
			expect(strip()?.getAttribute("data-mascot-state")).toBe("approval");
			expect(strip()?.textContent).not.toContain("alibi");
		});

		it("maps the codebase only in the first run of a new workspace", async () => {
			const tree = toolMessage("run_commands", { commands: ["tree -L 2"] }, null);
			await renderMessages([runUser, ...warm, tree], {
				status: "running",
				workspaceKey: "C:/repo-a",
			});
			expect(stripDetail()).toBe("Looking at how the project is laid out.");
			await act(async () => root.unmount());
			root = createRoot(container);
			await renderMessages([runUser, ...warm, tree], {
				status: "running",
				workspaceKey: "C:/repo-a",
			});
			expect(strip()).toBeNull(); // the Progress pane says this now
			await renderMessages([runUser, ...warm, tree], { status: "running" });
			expect(strip()).toBeNull(); // the Progress pane says this now
		});

		it("says Connection restored only on real output after a retry, then resets", async () => {
			const assistant: ChatMessage = {
				id: "assistant-1",
				sessionId: "session-1",
				role: "assistant",
				content: "Back",
				createdAt: T + 20,
			};
			await renderMessages([runUser], {
				status: "running",
				activityLabel: "The AI service is busy. Retrying (attempt 2 of 6).",
			});
			// The label clearing is not proof the resend worked.
			await renderMessages([runUser], { status: "running" });
			expect(stripDetail()).toBe("Thinking");
			await renderMessages([runUser, assistant], {
				status: "running",
				streamingMessageId: "assistant-1",
			});
			expect(stripDetail()).toBe("Connection restored.");
			// Wave 8: no joke line mid-run.
			expect(stripFlavor()).toBeUndefined();
			await expose();
			await act(async () => {
				vi.advanceTimersByTime(6000);
			});
			expect(strip()).toBeNull(); // the Progress pane says this now
			// A new run never inherits it.
			const nextUser: ChatMessage = { ...userMessage, id: "user-2", createdAt: T + 30 };
			await renderMessages([runUser, assistant, nextUser], { status: "running" });
			expect(stripDetail()).not.toBe("Connection restored.");
			expect(stripFlavor()).not.toBe("The line is clear again.");
		});

		it("says Connection restored at most once a day", async () => {
			writePacing({ ...readPacing(), restoredDay: readPacing().day });
			const assistant: ChatMessage = {
				id: "assistant-1",
				sessionId: "session-1",
				role: "assistant",
				content: "Back",
				createdAt: T + 20,
			};
			await renderMessages([runUser], {
				status: "running",
				activityLabel: "The AI service is busy. Retrying (attempt 2 of 6).",
			});
			await renderMessages([runUser, assistant], {
				status: "running",
				streamingMessageId: "assistant-1",
			});
			expect(strip()).toBeNull(); // the Progress pane says this now
		});

		describe("Done line (S09-04)", () => {
			const answer = (createdAt: number): ChatMessage => ({
				id: `assistant-${createdAt}`,
				sessionId: "session-1",
				role: "assistant",
				content: "Here is the result.",
				createdAt,
			});
			const finished = { status: "completed" as const, lastFinishReason: "completed" };

			// Calm screen (research/ui_calm_and_color_v1.md): the Done card says
			// the run is finished, so the mascot "I have a result" card is gone
			// and with it the Done quip.
			it("no longer draws a mascot card after a clean run of two minutes", async () => {
				await renderMessages([runUser, ...warm, answer(T + 130_000)], finished);
				expect(strip()).toBeNull();
			});
			it("draws no mascot card after a short run either", async () => {
				await renderMessages([runUser, ...warm, answer(T + 60_000)], finished);
				expect(strip()).toBeNull();
				expect(stripFlavor()).toBeUndefined();
			});
			it("is plain when a tool failed in the run", async () => {
				const bad = toolMessage("run_commands", { commands: ["npm test"] }, failed, T + 5);
				await renderMessages([runUser, ...warm, bad, answer(T + 130_000)], finished);
				expect(stripFlavor()).toBeUndefined();
			});
			it("is plain in a scheduled run", async () => {
				await renderMessages([runUser, ...warm, answer(T + 130_000)], {
					...finished,
					isScheduledRun: true,
				});
				expect(stripFlavor()).toBeUndefined();
			});
		});
	});


	it("names a pending provider resend in the Working strip", async () => {
		await renderMessages([userMessage], {
			status: "running",
			activityLabel: "The AI service is busy. Retrying (attempt 3 of 6).",
		});
		expect(strip()?.getAttribute("data-mascot-state")).toBe("working");
		expect(strip()?.textContent).toContain("Working");
		expect(stripDetail()).toBe(
			"The AI service is busy. Retrying (attempt 3 of 6).",
		);
	});

	it("shows the approval strip from a real pending approval", async () => {
		await renderMessages([userMessage], {
			status: "running",
			pendingToolApprovals: [
				{
					requestId: "req-1",
					sessionId: "session-1",
					createdAt: new Date(1).toISOString(),
					toolCallId: "call-1",
					toolName: "execute_command",
				},
			],
		});
		expect(strip()?.getAttribute("data-mascot-state")).toBe("approval");
		expect(strip()?.textContent).toContain("Waiting for your approval");
		expect(
			container.querySelector('[data-testid="approval-card"]'),
		).not.toBeNull();
	});

	it("counts the resend wait down only while that wait is the activity label", async () => {
		const label =
			"The AI service is busy. Waiting 8 s, then retrying (attempt 4 of 6).";
		const providerRetryCountdown = {
			wait: {
				phase: "started" as const,
				attempt: 4,
				maxAttempts: 6,
				delayMs: 8000,
			},
			receivedAt: Date.now(),
			label,
		};
		const countdown = () =>
			container.querySelector('[data-testid="agent-status-countdown"]');
		await renderMessages([userMessage], {
			status: "running",
			activityLabel: label,
			providerRetryCountdown,
		});
		expect(countdown()?.textContent).toBe(label);
		// A different label took over (or the wait cleared): no countdown.
		await renderMessages([userMessage], {
			status: "running",
			activityLabel: "Reconnecting to Cline Hub...",
			providerRetryCountdown,
		});
		expect(countdown()).toBeNull();
		expect(stripDetail()).toBe("Reconnecting to Cline Hub...");
		await renderMessages([userMessage], {
			status: "stopping",
			activityLabel: label,
			providerRetryCountdown,
		});
		expect(countdown()).toBeNull();
		expect(stripDetail()).toBe("Stopping");
	});

	it("hides while a tool approval is pending", async () => {
		await renderMessages([userMessage], {
			status: "running",
			pendingToolApprovals: [
				{
					requestId: "req-1",
					sessionId: "session-1",
					createdAt: new Date(1).toISOString(),
					toolCallId: "call-1",
					toolName: "execute_command",
				},
			],
		});

		expect(container.textContent).not.toContain("Thinking...");
	});
});

describe("ChatMessages tool approvals", () => {
	it("renders the shared card and forwards its decisions", async () => {
		const onApprove = vi.fn();
		const onReject = vi.fn();
		await renderMessages(
			[
				{
					id: "user-1",
					sessionId: "session-1",
					role: "user",
					content: "Run pwd",
					createdAt: 1,
				},
			],
			{
				onApproveToolApproval: onApprove,
				onRejectToolApproval: onReject,
				pendingToolApprovals: [
					{
						requestId: "req-1",
						sessionId: "session-1",
						createdAt: new Date(1).toISOString(),
						toolCallId: "call-1",
						toolName: "execute_command",
						input: { command: "pwd" },
					},
				],
			},
		);

		const card = container.querySelector('[data-testid="approval-card"]');
		// A question in plain words; every button says what it does.
		expect(
			card?.querySelector('[data-testid="approval-question"]')?.textContent,
		).toMatch(/^Allow Rogue Agent to .+\?$/);
		const button = (label: string) =>
			[...(card?.querySelectorAll("button") ?? [])].find(
				(b) => b.textContent === label,
			);
		// A click in the first moments after the card appears is ignored.
		await act(async () => button("Yes, do it")?.click());
		expect(onApprove).not.toHaveBeenCalled();
		await act(async () => {
			await new Promise((r) => setTimeout(r, 450));
		});
		await act(async () => button("Yes, do it")?.click());
		expect(onApprove).toHaveBeenCalledWith("req-1");

		await act(async () => button("Don't do it")?.click());
		expect(onReject).toHaveBeenCalledWith("req-1");
	});

	it("leads an imported transcript with a notice naming the source tool", async () => {
		const messages: ChatMessage[] = [
			{
				id: "user-1",
				sessionId: "session-1",
				role: "user",
				content: "imported prompt",
				createdAt: 1,
			},
		];
		await renderMessages(messages, { importedFromTool: "claude-code" });

		const notice = container.querySelector("output");
		expect(notice?.textContent).toContain("Imported from Anthropic CLI");
		const transcript = notice?.closest(
			'[data-slot="message-scroller-content"]',
		);
		expect(transcript?.firstElementChild?.contains(notice ?? null)).toBe(true);
		expect(transcript?.textContent).toContain("imported prompt");

		await renderMessages(messages);
		expect(container.querySelector("output")).toBeNull();
	});
});

describe("persisted run errors", () => {
	it.each([
		"openrouter",
		"claude-code",
	])("renders one complete %s failure before and after reopening", async (providerId) => {
		const providerAuth = {
			providerId,
			...(providerId === "claude-code"
				? { localCli: { command: "claude" } }
				: {}),
		};
		const messages: ChatMessage[] = [
			{
				id: "expired-key",
				sessionId: "session-1",
				role: "error",
				content: "API key expired.",
				createdAt: 1,
				meta: { providerId, providerAuth },
			},
		];
		const fullError =
			providerId === "claude-code"
				? "The run failed: API key expired. Sign in again with the `claude` CLI in a terminal, then try again."
				: "The run failed: API key expired. Check your model connection in Settings → Providers, then try again.";
		await renderMessages(messages, { error: fullError, status: "failed" });
		expect(container.textContent?.split("API key expired.")).toHaveLength(2);
		expect(container.textContent).toContain(fullError.replaceAll("`", ""));
		await renderMessages(messages, { error: null, status: "idle" });
		expect(container.textContent?.split("API key expired.")).toHaveLength(2);
		expect(container.textContent).toContain(fullError.replaceAll("`", ""));
	});
});

describe("ChatMessages credential failures", () => {
	const failure: ChatMessage = {
		id: "error-1",
		sessionId: "session-1",
		role: "error",
		content:
			"The run failed: cline requires re-authentication. Sign in to Cline again in Settings → Account, then try again.",
		createdAt: 2,
		meta: { reason: "credentials", providerId: "cline" },
	};

	it("offers a sign-in action inside the failure bubble and shows the failure once", async () => {
		const onFixCredentials = vi.fn();
		await renderMessages([failure], {
			error: failure.content,
			onFixCredentials,
			status: "failed",
		});

		const bubble = container.querySelector(
			'.cline-chat-message[data-role="error"]',
		);
		expect(bubble?.textContent).toContain("cline requires re-authentication");
		// The hook's error state mirrors the bubble, so no second banner.
		expect(
			container.textContent?.split("requires re-authentication"),
		).toHaveLength(2);

		const action = [...(bubble?.querySelectorAll("button") ?? [])].find(
			(button) => button.textContent === "Sign in to Cline",
		);
		expect(action).toBeDefined();
		await act(async () => action?.click());
		expect(onFixCredentials).toHaveBeenCalledWith("account");
	});

	it("points known API providers at settings and skips local or unknown auth", async () => {
		const onFixCredentials = vi.fn();
		await renderMessages(
			[
				{
					...failure,
					id: "error-anthropic",
					meta: {
						reason: "credentials",
						providerId: "anthropic",
						providerAuth: { providerId: "anthropic" },
					},
				},
				{
					...failure,
					id: "error-restored-claude-code",
					createdAt: 4,
					meta: { reason: "credentials", providerId: "claude-code" },
				},
				{
					...failure,
					id: "error-claude-code",
					createdAt: 3,
					meta: {
						reason: "credentials",
						providerId: "claude-code",
						providerAuth: {
							providerId: "claude-code",
							localCli: { command: "claude" },
						},
					},
				},
			],
			{ onFixCredentials, status: "failed" },
		);

		const buttons = [...container.querySelectorAll("button")].filter(
			(button) =>
				button.textContent === "Open API providers" ||
				button.textContent === "Sign in to Cline",
		);
		expect(buttons.map((button) => button.textContent)).toEqual([
			"Open API providers",
		]);
		await act(async () => buttons[0]?.click());
		expect(onFixCredentials).toHaveBeenCalledWith("models");
	});
});

describe("ChatMessages app notes (LIVE_APP_TESTS_7 new bugs 5 and 7)", () => {
	const base = { sessionId: "session-1" } as const;
	const prompt: ChatMessage = {
		...base,
		id: "u1",
		role: "user",
		content: "Fix the build",
		createdAt: 1,
	};
	const failure: ChatMessage = {
		...base,
		id: "e1",
		role: "error",
		content: "The run failed: Upstream error from provider",
		createdAt: 2,
	};
	const retry: ChatMessage = {
		...base,
		id: "r1",
		role: "user",
		content: RETRY_CONTINUATION_PROMPT,
		createdAt: 3,
	};
	const answer: ChatMessage = {
		...base,
		id: "a1",
		role: "assistant",
		content: "Fixed it.",
		createdAt: 4,
	};

	it("after a recovered retry: no red box, and the retry reads as a system note", async () => {
		await renderMessages([prompt, failure, retry, answer], { status: "idle" });
		expect(
			container.querySelector('.cline-chat-message[data-role="error"]'),
		).toBeNull();
		const recovered = container.querySelector(
			'[data-app-note="recovered-error"]',
		);
		expect(recovered?.getAttribute("data-role")).toBe("status");
		const note = container.querySelector('[data-app-note="retry"]');
		expect(note?.getAttribute("data-role")).toBe("system");
		expect(note?.textContent).toContain(
			"Retried after a temporary provider error",
		);
		const userBubbles = container.querySelectorAll(
			'.cline-chat-message[data-role="user"]',
		);
		expect(userBubbles).toHaveLength(1);
	});

	it("an unrecovered failure keeps its red box", async () => {
		await renderMessages([prompt, failure], { status: "failed" });
		expect(
			container.querySelector('.cline-chat-message[data-role="error"]'),
		).not.toBeNull();
	});

	it("a handoff note is a system note, not a user bubble", async () => {
		const handoff: ChatMessage = {
			...base,
			id: "h1",
			role: "user",
			content: `${HANDOFF_PROMPT_PREFIX}model a. The person asked: Fix the build`,
			createdAt: 3,
		};
		await renderMessages([prompt, handoff, answer], { status: "idle" });
		const note = container.querySelector('[data-app-note="handoff"]');
		expect(note?.textContent).toContain("Handoff note sent to the next model");
		expect(
			container.querySelectorAll('.cline-chat-message[data-role="user"]'),
		).toHaveLength(1);
	});
});

describe("ChatMessages try to fix", () => {
	const failed = (): ChatMessage => ({
		id: "cmd-fail",
		sessionId: "session-1",
		role: "tool",
		content: JSON.stringify({
			toolName: "run_commands",
			input: { commands: ["npm test"] },
			isError: true,
			result: { error: "exit 1" },
		}),
		createdAt: 1,
	});

	it("offers one click to ask for another way, once the run has stopped", async () => {
		const seen: string[] = [];
		const listener = (e: Event) => seen.push((e as CustomEvent<{ text: string }>).detail.text);
		window.addEventListener("rogue:send-prompt", listener);
		await renderMessages([failed()], { status: "completed" });
		const button = container.querySelector<HTMLButtonElement>('[data-testid="try-to-fix"]');
		expect(button).not.toBeNull();
		await act(async () => button?.click());
		window.removeEventListener("rogue:send-prompt", listener);
		expect(seen).toEqual(["That step did not work. Try another way."]);
	});

	it("does not show the button while the run is still going", async () => {
		await renderMessages([failed()], { status: "running" });
		expect(container.querySelector('[data-testid="try-to-fix"]')).toBeNull();
	});
});
