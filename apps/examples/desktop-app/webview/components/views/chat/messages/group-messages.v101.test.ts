// 1.0.1: while a run is live, older steps fold under "N earlier steps" and
// only the last few show. Failures and memory notes are never folded.
import { describe, expect, it } from "vitest";
import type { ChatMessage } from "@/lib/chat-schema";
import {
	countToolMessages,
	groupChatMessages,
	LIVE_RECENT_STEPS,
	splitLiveRun,
} from "./group-messages";

function msg(overrides: Partial<ChatMessage> & { id: string }): ChatMessage {
	return {
		sessionId: "s",
		role: "assistant",
		content: "",
		createdAt: 1,
		...overrides,
	} as ChatMessage;
}
const tool = (id: string, toolName: string, result: unknown, isError = false, input: unknown = { path: id }) =>
	msg({
		id,
		role: "tool",
		content: JSON.stringify({ toolName, input, result, isError }),
	});
const inProgress = (id: string) =>
	msg({
		id,
		role: "tool",
		content: JSON.stringify({ toolName: "read_files", input: { path: id } }),
	});

const ids = (items: ReturnType<typeof splitLiveRun>["recent"]) =>
	items.flatMap((i) => (i.type === "tools" ? i.messages.map((m) => m.id) : [`msg:${i.type === "message" ? i.message.id : i.type}`]));

function run(...messages: ChatMessage[]) {
	return groupChatMessages([msg({ id: "u", role: "user", content: "go" }), ...messages]).filter(
		(i) => !(i.type === "message" && i.message.role === "user"),
	);
}

describe("splitLiveRun", () => {
	it("keeps the last 3 steps and folds the rest", () => {
		expect(LIVE_RECENT_STEPS).toBe(3);
		const items = run(...[1, 2, 3, 4, 5, 6, 7].map((n) => tool(`t${n}`, "read_files", { ok: n })));
		const split = splitLiveRun(items);
		expect(ids(split.recent)).toEqual(["t5", "t6", "t7"]);
		expect(split.earlierStepCount).toBe(4);
		expect(countToolMessages(split.earlier)).toBe(4);
	});

	it("folds nothing when the run has 3 steps or fewer", () => {
		const items = run(tool("a", "read_files", {}), tool("b", "read_files", {}), tool("c", "read_files", {}));
		const split = splitLiveRun(items);
		expect(split.earlier).toEqual([]);
		expect(split.earlierStepCount).toBe(0);
		expect(ids(split.recent)).toEqual(["a", "b", "c"]);
	});

	it("never folds a failed step", () => {
		const items = run(
			tool("bad", "read_files", { error: "no such file" }, true),
			...[1, 2, 3, 4, 5].map((n) => tool(`t${n}`, "run_commands", { ok: n }, false, { commands: [`c${n}`] })),
		);
		const split = splitLiveRun(items);
		// The failure is unresolved or continued: it must stay visible either way.
		const visibleBad = [...split.failed, ...split.continued, ...split.recovered].map((m) => m.id);
		expect(visibleBad).toEqual(["bad"]);
		expect(countToolMessages(split.earlier)).toBe(split.earlierStepCount);
		expect(split.earlier.flatMap((i) => (i.type === "tools" ? i.messages.map((m) => m.id) : []))).not.toContain("bad");
	});

	it("never folds a memory note", () => {
		const items = run(
			tool("rem", "remember", { ok: 1 }),
			...[1, 2, 3, 4, 5].map((n) => tool(`t${n}`, "read_files", { ok: n })),
		);
		const split = splitLiveRun(items);
		expect(split.shown.map((m) => m.id)).toEqual(["rem"]);
	});

	it("keeps the step still in progress in the recent rows", () => {
		const items = run(...[1, 2, 3, 4, 5].map((n) => tool(`t${n}`, "read_files", { ok: n })), inProgress("now"));
		const split = splitLiveRun(items);
		expect(ids(split.recent)).toContain("now");
		expect(ids(split.recent).at(-1)).toBe("now");
	});

	it("does not count plan bookkeeping as steps", () => {
		const items = run(
			tool("p", "set_plan", "ok"),
			tool("a", "read_files", {}),
			tool("b", "read_files", {}),
			tool("c", "read_files", {}),
		);
		const split = splitLiveRun(items);
		expect(split.earlierStepCount).toBe(0);
	});

	it("folds older narration with the steps and keeps narration after the fold point", () => {
		const items = run(
			msg({ id: "n1", content: "Looking around." }),
			...[1, 2, 3].map((n) => tool(`a${n}`, "read_files", { ok: n })),
			msg({ id: "n2", content: "Now editing." }),
			...[1, 2, 3].map((n) => tool(`b${n}`, "read_files", { ok: n })),
		);
		const split = splitLiveRun(items);
		const earlierMessages = split.earlier.flatMap((i) => (i.type === "message" ? [i.message.id] : []));
		expect(earlierMessages).toEqual(["n1", "n2"]);
		expect(ids(split.recent)).toEqual(["b1", "b2", "b3"]);
	});
});
