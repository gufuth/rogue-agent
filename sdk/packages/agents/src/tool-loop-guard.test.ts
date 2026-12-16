import { describe, expect, test } from "vitest";
import { canonicalizeToolArgs, ToolLoopGuard } from "./tool-loop-guard";

describe("ToolLoopGuard", () => {
	test("canonicalizeToolArgs normalizes object key ordering", () => {
		expect(canonicalizeToolArgs({ b: 2, a: { d: 4, c: 3 } })).toBe(
			canonicalizeToolArgs({ a: { c: 3, d: 4 }, b: 2 }),
		);
	});

	test("detects exact 3-peat across turns", () => {
		const guard = new ToolLoopGuard();
		expect(guard.recordTurn([{ toolName: "read_file", input: { path: "a.ts" } }])).toBeUndefined();
		expect(guard.recordTurn([{ toolName: "read_file", input: { path: "a.ts" } }])).toBeUndefined();
		const hit = guard.recordTurn([{ toolName: "read_file", input: { path: "a.ts" } }]);
		expect(hit?.kind).toBe("exact_repeat");
		expect(hit?.toolName).toBe("read_file");
	});

	test("detects A -> B -> A -> B oscillation cycles without self-escalating on a single recovery call", () => {
		const guard = new ToolLoopGuard();
		expect(guard.recordTurn([{ toolName: "read_file", input: { path: "a.ts" } }])).toBeUndefined();
		expect(guard.recordTurn([{ toolName: "search", input: { q: "foo" } }])).toBeUndefined();
		expect(guard.recordTurn([{ toolName: "read_file", input: { path: "a.ts" } }])).toBeUndefined();
		const hit = guard.recordTurn([{ toolName: "search", input: { q: "foo" } }]);
		expect(hit?.kind).toBe("oscillation");
		expect(hit?.consecutiveBlocks).toBe(1);
		// A recovery call with a different tool or even one call should not re-trigger oscillation from the blocked turn.
		expect(guard.recordTurn([{ toolName: "edit", input: { path: "a.ts" } }])).toBeUndefined();
	});

	test("does not false-positive on 2 turns of a multi-tool batch", () => {
		const guard = new ToolLoopGuard();
		expect(
			guard.recordTurn([
				{ toolName: "read_file", input: { path: "a.ts" } },
				{ toolName: "edit", input: { path: "a.ts" } },
			]),
		).toBeUndefined();
		expect(
			guard.recordTurn([
				{ toolName: "read_file", input: { path: "a.ts" } },
				{ toolName: "edit", input: { path: "a.ts" } },
			]),
		).toBeUndefined();
	});
});
