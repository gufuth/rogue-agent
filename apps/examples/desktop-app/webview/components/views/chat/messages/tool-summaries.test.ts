import { buildGroupedToolLabel } from "@cline/ui/components/agent-chat/tool-summary";
import { describe, expect, it } from "vitest";
import type { ChatMessage } from "@/lib/chat-schema";
import {
	buildToolPresentation,
	extractSubmitSummaryText,
	fileChangeLine,
	readNamesLabel,
	formatToolValue,
	interruptedLabelParts,
	parseToolPayload,
} from "./tool-summaries";

describe("interruptedLabelParts", () => {
	it("drops the in-progress verb and says Interrupted", () => {
		expect(
			interruptedLabelParts([
				{ text: "Running command " },
				{ text: "npm test", code: true },
			]),
		).toEqual([
			{ text: "Interrupted: " },
			{ text: "command " },
			{ text: "npm test", code: true },
		]);
		expect(interruptedLabelParts([{ text: "Reading file" }])).toEqual([
			{ text: "Interrupted: " },
			{ text: "file" },
		]);
		expect(interruptedLabelParts([])).toEqual([{ text: "Interrupted" }]);
	});
});

// Label/parser/team behavior lives in the shared module and is covered by
// sdk/packages/ui/tests/tool-summary.test.ts; these tests cover the app-local
// layer: payload parsing, hook-event conventions, and display formatting.

function makeToolMessage(
	payload: unknown,
	overrides: Partial<ChatMessage> = {},
): ChatMessage {
	return {
		id: "tool-1",
		sessionId: "session-1",
		role: "tool",
		content: typeof payload === "string" ? payload : JSON.stringify(payload),
		createdAt: 1,
		...overrides,
	} as ChatMessage;
}

describe("parseToolPayload", () => {
	it("parses JSON payloads and rejects non-JSON content", () => {
		expect(parseToolPayload('{"toolName":"read_files"}')).toEqual({
			toolName: "read_files",
		});
		expect(parseToolPayload("not-json")).toBeNull();
	});
});

describe("formatToolValue", () => {
	it("passes plain strings through", () => {
		expect(formatToolValue("hello")).toBe("hello");
	});

	it("re-parses JSON strings and surfaces error fields", () => {
		expect(formatToolValue('{"error":"boom"}')).toBe("boom");
		expect(formatToolValue({ error: "broken" })).toBe("broken");
	});

	it("pretty-prints structured values and hides null/undefined", () => {
		expect(formatToolValue({ a: 1 })).toBe('{\n  "a": 1\n}');
		expect(formatToolValue(null)).toBe("");
		expect(formatToolValue(undefined)).toBe("");
	});
});

describe("extractSubmitSummaryText", () => {
	it("reads the summary from structured or JSON-string input", () => {
		expect(
			extractSubmitSummaryText({
				toolName: "submit_and_exit",
				input: { summary: "All done.", verified: true },
			}),
		).toBe("All done.");
		expect(
			extractSubmitSummaryText({
				toolName: "submit_and_exit",
				input: '{"summary":"From string input."}',
			}),
		).toBe("From string input.");
	});

	it("returns empty for missing payloads or summaries", () => {
		expect(extractSubmitSummaryText(null)).toBe("");
		expect(
			extractSubmitSummaryText({ toolName: "submit_and_exit", input: {} }),
		).toBe("");
	});
});

describe("buildToolPresentation", () => {
	it("marks a payload without a result as in progress", () => {
		const presentation = buildToolPresentation(
			makeToolMessage({ toolName: "read_files", input: {}, result: null }),
		);
		expect(presentation.inProgress).toBe(true);
		expect(presentation.toolName).toBe("read_files");
	});

	it("prefers the meta tool name and falls back to kind labels for unparseable payloads", () => {
		const presentation = buildToolPresentation(
			makeToolMessage("not-json", {
				content: "not-json",
				meta: { toolName: "search" },
			}),
		);
		expect(presentation.payload).toBeNull();
		expect(presentation.summary.kind).toBe("search");
		expect(presentation.summary.label).toBe("Searched");
	});

	it("treats tool_call_start hook events as in progress", () => {
		const presentation = buildToolPresentation(
			makeToolMessage(
				{ toolName: "run_commands", input: {}, result: { ok: true } },
				{
					meta: { toolName: "run_commands", hookEventName: "tool_call_start" },
				},
			),
		);
		expect(presentation.inProgress).toBe(true);
	});

	it("flags errored payloads and extracts error text", () => {
		const presentation = buildToolPresentation(
			makeToolMessage({
				toolName: "run_commands",
				input: { commands: ["bun run deploy"] },
				isError: true,
				result: { error: "exit code 1" },
			}),
		);
		expect(presentation.inProgress).toBe(false);
		expect(presentation.summary.errorText).toBe("exit code 1");
	});
});

describe("buildGroupedToolLabel over presentations", () => {
	function presentationFor(payload: {
		toolName: string;
		input?: unknown;
		result?: unknown;
	}) {
		return buildToolPresentation(
			makeToolMessage({ result: {}, ...payload }, { id: payload.toolName }),
		);
	}

	function toGroupInput(presentation: {
		summary: { label: string; aggregate?: unknown };
		inProgress: boolean;
	}) {
		return {
			label: presentation.summary.label,
			aggregate: presentation.summary.aggregate as never,
			inProgress: presentation.inProgress,
		};
	}

	it("returns the single summary label untouched", () => {
		const only = presentationFor({
			toolName: "read_files",
			input: { paths: ["a.ts"] },
		});
		expect(buildGroupedToolLabel([toGroupInput(only)])).toBe("Read file a.ts");
	});

	it("merges consecutive aggregates that share a key", () => {
		const first = presentationFor({
			toolName: "read_files",
			input: { paths: ["a.ts", "b.ts"] },
		});
		const second = presentationFor({
			toolName: "read_files",
			input: { paths: ["c.ts"] },
		});
		expect(
			buildGroupedToolLabel([toGroupInput(first), toGroupInput(second)]),
		).toBe("Read 3 files");
	});

	it("joins non-mergeable segments with separators and keeps progress verbs", () => {
		const reads = presentationFor({
			toolName: "read_files",
			input: { paths: ["a.ts", "b.ts"] },
		});
		const running = buildToolPresentation(
			makeToolMessage(
				{
					toolName: "run_commands",
					input: { commands: ["bun test"] },
					result: null,
				},
				{ id: "cmd" },
			),
		);
		expect(
			buildGroupedToolLabel([toGroupInput(reads), toGroupInput(running)]),
		).toBe("Read 2 files · Running 1 command");
	});
});

describe("fileChangeLine", () => {
	const file = (extra: Record<string, unknown>) => ({
		type: "file" as const,
		path: "C:/proj/src/index.html",
		displayPath: "src/index.html",
		...extra,
	}) as never;

	it("says one line for a created file", () => {
		const line = fileChangeLine({
			items: [file({ newText: "a\nb\nc\n", additions: 3, deletions: 0 })],
		});
		expect(line?.text).toBe("Created index.html (+3)");
		expect(line?.path).toBe("src/index.html");
	});

	it("says one line for an edit with the counts", () => {
		const line = fileChangeLine({
			items: [file({ oldText: "x", newText: "y", additions: 12, deletions: 3 })],
		});
		expect(line?.text).toBe("Edited index.html (+12 -3)");
	});

	it("drops the minus part when nothing was removed", () => {
		const line = fileChangeLine({
			items: [file({ oldText: "x", newText: "y", additions: 4, deletions: 0 })],
		});
		expect(line?.text).toBe("Edited index.html (+4)");
	});

	it("names a Windows path by its file name only", () => {
		const line = fileChangeLine({
			items: [
				file({
					path: "C:\\proj\\src\\app.js",
					displayPath: "C:\\proj\\src\\app.js",
					oldText: "x",
					newText: "y",
					additions: 1,
					deletions: 1,
				}),
			],
		});
		expect(line?.text).toBe("Edited app.js (+1 -1)");
	});

	it("sums several files and ignores reads", () => {
		expect(
			fileChangeLine({
				items: [
					file({ additions: 5, deletions: 1, hunks: [{ oldText: "a", newText: "b" }] }),
					file({ displayPath: "b.ts", additions: 2, deletions: 0, hunks: [{ oldText: "", newText: "c" }] }),
				],
			})?.text,
		).toBe("Changed 2 files (+7 -1)");
		expect(fileChangeLine({ items: [file({})] })).toBeNull();
		expect(fileChangeLine({ items: [{ type: "command", command: "ls" }] })).toBeNull();
	});
});

describe("readNamesLabel", () => {
	const read = (...names: string[]) =>
		({
			kind: "read" as const,
			items: names.map((n) => ({ type: "file" as const, path: `C:\\proj\\${n}`, displayPath: n })),
		}) as never;
	it("names the files instead of counting them", () => {
		expect(readNamesLabel(read("budget.xlsx"))).toBe("Read: budget.xlsx");
		expect(readNamesLabel(read("a.ts", "b.ts", "c.ts", "d.ts", "e.ts"))).toBe("Read: a.ts, b.ts, c.ts and 2 more");
	});
	it("says nothing for a call that is not a read or names no files", () => {
		expect(readNamesLabel({ kind: "command", items: [] } as never)).toBeNull();
		expect(readNamesLabel(read())).toBeNull();
	});
});
