// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { foldNarration, NARRATION_FOLD_WORDS, splitFinalAnswer } from "@/lib/chat-fold";
import { CHAT_LEVELS, chatLevelSnapshot, setChatLevel } from "@/lib/chat-level";
import type { ChatMessage } from "@/lib/chat-schema";
import { contextLeft, contextWord } from "@/lib/context-meter";
import { summarizeRunEnd } from "@/lib/run-end";
import { RunProgressBar } from "./run-progress-bar";
import { MessageBubble } from "./views/chat/messages/message-bubble";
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
const user = { id: "u1", role: "user", content: "make a page", createdAt: T } as ChatMessage;
const command = (id: string, cmd: string, at: number, extra: Record<string, unknown> = {}): ChatMessage =>
	({
		id,
		sessionId: "s",
		role: "tool",
		createdAt: at,
		content: JSON.stringify({ toolName: "run_commands", input: { commands: [cmd] }, result: "ok", ...extra }),
	}) as ChatMessage;
const assistant = (id: string, text: string, at: number): ChatMessage =>
	({ id, sessionId: "s", role: "assistant", content: text, createdAt: at }) as ChatMessage;

const LONG =
	"I will now go and look through every file in the project folder one by one so that I understand how the pages are linked together before I change anything at all. Then I will start editing.";

function bubble(message: ChatMessage, isFinalAnswer = false, reasoning = "") {
	act(() =>
		root.render(
			<MessageBubble
				agentRole="assistant"
				isFinalAnswer={isFinalAnswer}
				message={message}
				reasoningContent={reasoning}
				reasoningRedacted={false}
			/>,
		),
	);
}

describe("wave 7, item 2: a long mid-run message folds to its first sentence", () => {
	it("folds over about 25 words and unfolds on More", () => {
		expect(NARRATION_FOLD_WORDS).toBe(25);
		const fold = foldNarration(LONG);
		expect(fold?.short.endsWith("...")).toBe(true);
		expect(fold?.short.split(/\s+/).length).toBeLessThanOrEqual(25);
		expect(fold?.short).not.toContain("Then I will start editing");
		bubble(assistant("a", LONG, T));
		expect(container.textContent).not.toContain("Then I will start editing");
		act(() => container.querySelector<HTMLButtonElement>('[data-testid="narration-more"]')?.click());
		expect(container.textContent).toContain("Then I will start editing");
	});

	it("leaves a short message and code alone", () => {
		expect(foldNarration("Making the files now.")).toBeNull();
		expect(foldNarration(`${LONG}\n\n\`\`\`js\nx\n\`\`\``)).toBeNull();
	});
});

describe("wave 7, item 3: no bare rows, same-name rows become one line", () => {
	const msgs = [
		command("c1", "git status", T + 1),
		command("c2", "git status", T + 2),
		command("c3", "git status", T + 3),
		command("c4", "weirdtool --frobnicate", T + 4),
	];

	it("merges a streak and folds the fallback rows at Quiet and Normal", () => {
		const q = collapseRows(msgs, "quiet");
		expect(q.rows).toHaveLength(1);
		expect(q.rows[0]?.count).toBe(3);
		expect(q.hidden).toBe(1);
		expect(collapseRows(msgs, "normal").rows).toHaveLength(1);
	});

	it("shows every row at Everything", () => {
		const e = collapseRows(msgs, "everything");
		expect(e.rows).toHaveLength(4);
		expect(e.hidden).toBe(0);
	});

	it("never folds a failed row", () => {
		const failed = command("f", "weirdtool", T + 5, { result: "boom", isError: true });
		expect(collapseRows([failed], "quiet").rows).toHaveLength(1);
	});

	it("renders the count and the hidden-steps line", () => {
		act(() => root.render(<ToolMessageBlock isRunActive={false} messages={msgs} />));
		expect(container.querySelector('[data-testid="row-count"]')?.textContent).toBe("3 times");
		expect(container.querySelector('[data-testid="hidden-steps"]')?.textContent).toContain("1 routine step hidden");
	});
});

describe("wave 7, item 4: thought rows are hidden at Quiet", () => {
	it("hides thoughts at Quiet and shows them at Everything", () => {
		const msg = assistant("t", "Here is the answer for you today.", T);
		bubble(msg, false, "I should think about this carefully.");
		expect(container.textContent).not.toContain("think about this carefully");
		setChatLevel("everything");
		bubble(msg, false, "I should think about this carefully.");
		expect(container.textContent).toContain("Here is the answer");
		expect(chatLevelSnapshot()).toBe("everything");
	});
});

describe("wave 7, item 5: the final message is a card with Details", () => {
	const FINAL =
		"I made the to-do page.\nIt has add, tick and delete.\nOpen it at http://127.0.0.1:4341/.\nCheck: I did not test it in Firefox.\n\n## What I verified\n- Ran the server\n- Port 4341 is free\n\n| a | b |\n|---|---|\n| 1 | 2 |";

	it("keeps the lead short and folds headings, tables and checks", () => {
		const { lead, details } = splitFinalAnswer(FINAL);
		expect(lead.split("\n").filter(Boolean).length).toBeLessThanOrEqual(4);
		expect(lead).toContain("I made the to-do page.");
		expect(details).toContain("## What I verified");
		expect(details).toContain("| a | b |");
	});

	it("renders Details only when there is something to fold", () => {
		bubble(assistant("f", FINAL, T), true);
		expect(container.querySelector('[data-testid="final-details"]')).not.toBeNull();
		bubble(assistant("g", "All done, the page is ready to open now.", T), true);
		expect(container.querySelector('[data-testid="final-details"]')).toBeNull();
	});
});

describe("wave 7, item 6: three levels in the top-bar menu, errors never shortened", () => {
	it("names Quiet, Normal, Everything, defaults to Quiet and remembers the choice", () => {
		expect(CHAT_LEVELS.map((l) => l.label)).toEqual(["Quiet", "Normal", "Everything"]);
		expect(chatLevelSnapshot()).toBe("quiet");
		setChatLevel("normal");
		expect(window.localStorage.getItem("ra.chatLevel")).toBe("normal");
		expect(read("components/agent-header.tsx")).toContain("chat-level-");
	});

	it("a long error is shown whole at every level", () => {
		const error = { id: "e", sessionId: "s", role: "error", content: `${LONG} ${LONG}`, createdAt: T } as ChatMessage;
		bubble(error);
		expect(container.querySelector('[data-testid="narration-more"]')).toBeNull();
	});
});

describe("wave 7, item 7: a question is an amber card, a progress line is quiet", () => {
	it("wraps the ask-question card in the amber fill and border", () => {
		const src = read("components/views/chat/chat-messages.tsx");
		expect(src).toContain('data-testid="question-card"');
		expect(src).toContain("border-calm-ask/35 bg-calm-ask/12");
	});
});

describe("wave 7, items 8 to 12: the pane", () => {
	const props = { agentsRunning: 0, pendingApprovals: 0, pendingQuestions: 0, streaming: false };
	const runEnd = summarizeRunEnd(
		[
			user,
			command("c1", "node server.js", T + 1000, { result: "Running at http://127.0.0.1:4341/" }),
			assistant("a", "The page is ready to use now.", T + 90_000),
		],
		"idle",
	) as NonNullable<ReturnType<typeof summarizeRunEnd>>;

	it("item 8: steps scroll the chat; the current stage is open by itself", () => {
		const src = read("components/run-progress-bar.tsx");
		expect(src).toContain("scrollChatToMessage(call.id)");
		expect(src).toContain('stageOpen[s.id] ?? s.status === "doing"');
	});

	it("item 9: What it made holds the buttons once", () => {
		act(() => root.render(<RunProgressBar {...props} messages={[user]} runEnd={runEnd} status="idle" variant="pane" />));
		const card = container.querySelector('[data-testid="what-it-made"]');
		expect(card).not.toBeNull();
		expect(card?.textContent).toContain("http://127.0.0.1:4341/");
		expect(card?.textContent).toContain("Done in 1:30");
		expect(container.querySelector('[data-testid="open-result"]')?.textContent).toBe("Open the page");
		expect(container.querySelector('[data-testid="see-changes"]')).not.toBeNull();
		expect(container.querySelector('[data-testid="roll-back"]')).not.toBeNull();
	});

	it("item 9: with the pane closed the buttons show in the thin line, not twice", () => {
		act(() =>
			root.render(
				<RunProgressBar
					{...props}
					messages={[user, command("c9", "ls", T + 5)]}
					onOpenPane={() => {}}
					runEnd={runEnd}
					status="idle"
					variant="line"
				/>,
			),
		);
		expect(container.querySelector('[data-testid="line-actions"]')).not.toBeNull();
		expect(container.querySelectorAll('[data-testid="open-result"]')).toHaveLength(1);
		expect(container.querySelector('[data-testid="what-it-made"]')).toBeNull();
	});

	it("item 10: Needs you is a solid amber card below the scrolling body", () => {
		act(() =>
			root.render(
				<RunProgressBar {...props} messages={[user]} pendingApprovals={1} pendingQuestions={1} status="running" variant="pane" />,
			),
		);
		const card = container.querySelector('[data-testid="needs-you-card"]');
		expect(card?.className).toContain("bg-calm-ask/12");
		expect(card?.className).not.toMatch(/animate|shimmer|pulse/);
		expect(card?.textContent).toContain("Needs you (2)");
		const body = container.querySelector('[data-testid="pane-body"]');
		expect(body?.contains(card ?? null)).toBe(false);
		expect(container.querySelector('[data-testid="needs-you-banner"]')).toBeNull();
	});

	it("item 11: the context bar says Plenty, Getting full or Start fresh", () => {
		expect(contextWord(0.7)).toBe("Plenty");
		expect(contextWord(0.5)).toBe("Getting full");
		expect(contextWord(0.2)).toBe("Getting full");
		expect(contextWord(0.1)).toBe("Start fresh");
		expect(contextLeft(0, 1000)).toBeNull();
		act(() =>
			root.render(
				<RunProgressBar {...props} contextUsed={900} contextWindow={1000} messages={[user]} status="idle" variant="pane" />,
			),
		);
		expect(container.querySelector('[data-testid="context-word"]')?.textContent).toBe("Start fresh");
		expect(read("components/views/chat/token-usage-ring.tsx")).toContain("const baseChip = formatUsageChip(usage)");
	});

	it("item 12: no Finished line and no orphan step count", () => {
		act(() =>
			root.render(<RunProgressBar {...props} messages={[user, command("c1", "ls", T + 20)]} status="idle" variant="pane" />),
		);
		expect(container.textContent).not.toContain("Finished:");
		expect(container.querySelector('[data-testid="pane-counts"]')).toBeNull();
	});

	it("humanize: one chevron style, and the sidebar group dot carries a state word", () => {
		const css = read("app/calm-tokens.css");
		expect(css).toContain('content: "\\203A"');
		expect(css).toContain("summary::-webkit-details-marker");
		expect(read("components/agent-sidebar.tsx")).toContain('title={running ? "Running" : "Finished, not opened yet"}');
	});

	it("chat-fold: does not fold an ordinary 3-bullet answer mentioning check", () => {
		const reply = [
			"- **Cache-Control** tells browsers how long to keep a response.",
			"- **ETag** gives each file version a unique fingerprint.",
			"- **Revalidation** uses an If-None-Match check to avoid re-downloading unchanged files.",
		].join("\n");
		const split = splitFinalAnswer(reply);
		expect(split.details).toBe("");
		expect(split.lead).toBe(reply);
	});
});
