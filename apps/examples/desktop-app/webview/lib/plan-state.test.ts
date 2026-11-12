import { describe, expect, it } from "vitest";
import {
	checkStageLabels,
	diffPlanLabels,
	finalizePlan,
	isPlanStale,
	MAX_STAGES,
	type Plan,
	planCounts,
	replayPlan,
	STALE_AFTER_MS,
	STALE_AFTER_TOOL_CALLS,
	setPlan,
	shortLabel,
	stripPaths,
	updateStage,
} from "./plan-state";

const T0 = 1_000_000;

function plan(labels: string[], now = T0): Plan {
	const r = setPlan(null, { stages: labels.map((label) => ({ label })) }, now);
	if (!r.ok) throw new Error(r.error);
	return r.plan;
}

function ok<T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> {
	if (!r.ok) throw new Error(`expected ok, got ${JSON.stringify(r)}`);
	return r as Extract<T, { ok: true }>;
}

describe("setPlan", () => {
	it("builds a first plan with stable ids and no change note", () => {
		const p = plan(["Read the code", "Fix the bug", "Run the tests"]);
		expect(p.stages.map((s) => s.id)).toEqual(["s1", "s2", "s3"]);
		expect(p.stages.every((s) => s.status === "pending")).toBe(true);
		expect(p.version).toBe(1);
		expect(p.changeNote).toBeUndefined();
	});

	it("rejects more than 8 stages", () => {
		const labels = Array.from({ length: MAX_STAGES + 1 }, (_, i) => `Step ${i}`);
		const r = setPlan(null, { stages: labels.map((label) => ({ label })) }, T0);
		expect(r.ok).toBe(false);
		expect(r.ok === false && r.error).toContain("at most 8");
	});

	it("accepts exactly 8 stages", () => {
		const labels = Array.from({ length: MAX_STAGES }, (_, i) => `Step ${i}`);
		expect(setPlan(null, { stages: labels.map((label) => ({ label })) }, T0).ok).toBe(true);
	});

	it("rejects an empty plan and blank labels", () => {
		expect(setPlan(null, { stages: [] }, T0).ok).toBe(false);
		expect(setPlan(null, { stages: [{ label: "  " }] }, T0).ok).toBe(false);
		expect(setPlan(null, { stages: "nope" }, T0).ok).toBe(false);
	});

	it("keeps progress for matching labels and diffs a replacement into a change note", () => {
		let p = plan(["Read the code", "Fix the bug", "Write docs"]);
		p = ok(updateStage(p, { id: "s1", status: "doing" }, T0 + 1)).plan;
		p = ok(updateStage(p, { id: "s1", status: "done", evidence: "read src/a.ts" }, T0 + 2)).plan;
		const next = ok(
			setPlan(
				p,
				{
					stages: [{ label: "read the code" }, { label: "Fix the bug" }, { label: "Run the tests" }],
					explanation: "Docs were not asked for.",
				},
				T0 + 3,
			),
		).plan;
		expect(next.stages[0]).toMatchObject({ id: "s1", status: "done", evidence: "read src/a.ts" });
		expect(next.stages[2]).toMatchObject({ id: "s4", status: "pending" });
		expect(next.version).toBe(2);
		// The note is the agent's own few words, no "Plan changed:" prefix.
		expect(next.changeNote).toBe("Docs were not asked for.");
	});

	it("restarts not_done and blocked stages as pending in a new plan", () => {
		let p = plan(["A", "B"]);
		p = ok(updateStage(p, { id: "s1", status: "doing" }, T0 + 1)).plan;
		p = ok(updateStage(p, { id: "s1", status: "blocked", reason: "needs a key" }, T0 + 2)).plan;
		const next = ok(setPlan(p, { stages: [{ label: "A" }, { label: "B" }] }, T0 + 3)).plan;
		expect(next.stages[0].status).toBe("pending");
		expect(next.stages[0].id).toBe("s1");
	});
});

describe("diffPlanLabels", () => {
	it("says when nothing changed or only the order did", () => {
		expect(diffPlanLabels(["A", "B"], ["A", "B"])).toBe("Same stages.");
		expect(diffPlanLabels(["A", "B"], ["B", "A"])).toBe("Reordered the stages.");
	});
});

describe("updateStage", () => {
	it("walks pending to doing to done, stamping times in the harness", () => {
		let p = plan(["A", "B"]);
		p = ok(updateStage(p, { id: "s1", status: "doing" }, T0 + 10)).plan;
		expect(p.stages[0]).toMatchObject({ status: "doing", startedAt: T0 + 10 });
		p = ok(updateStage(p, { id: "s1", status: "done", evidence: "test passed: 4 of 4" }, T0 + 50)).plan;
		expect(p.stages[0]).toMatchObject({ status: "done", startedAt: T0 + 10, endedAt: T0 + 50 });
		expect(p.updatedAt).toBe(T0 + 50);
	});

	it("rejects a second stage doing at once", () => {
		let p = plan(["A", "B"]);
		p = ok(updateStage(p, { id: "s1", status: "doing" }, T0)).plan;
		const r = updateStage(p, { id: "s2", status: "doing" }, T0 + 1);
		expect(r.ok).toBe(false);
		expect(r.ok === false && r.error).toContain("Only one stage can be doing");
	});

	it("rejects done without evidence", () => {
		let p = plan(["A"]);
		p = ok(updateStage(p, { id: "s1", status: "doing" }, T0)).plan;
		expect(updateStage(p, { id: "s1", status: "done" }, T0 + 1).ok).toBe(false);
		expect(updateStage(p, { id: "s1", status: "done", evidence: "   " }, T0 + 1).ok).toBe(false);
	});

	it("rejects jumping from pending to done", () => {
		const r = updateStage(plan(["A"]), { id: "s1", status: "done", evidence: "x" }, T0);
		expect(r.ok).toBe(false);
		expect(r.ok === false && r.error).toContain("Mark it doing first");
	});

	it("needs a reason for not_done and blocked, and lets a blocked stage resume", () => {
		let p = plan(["A"]);
		p = ok(updateStage(p, { id: "s1", status: "doing" }, T0)).plan;
		expect(updateStage(p, { id: "s1", status: "blocked" }, T0 + 1).ok).toBe(false);
		p = ok(updateStage(p, { id: "s1", status: "blocked", reason: "waiting on a key" }, T0 + 2)).plan;
		expect(p.stages[0].endedAt).toBeUndefined();
		p = ok(updateStage(p, { id: "s1", status: "doing" }, T0 + 3)).plan;
		expect(p.stages[0]).toMatchObject({ status: "doing", startedAt: T0 });
	});

	it("keeps a done stage done and refuses to go back to pending", () => {
		let p = plan(["A"]);
		p = ok(updateStage(p, { id: "s1", status: "doing" }, T0)).plan;
		p = ok(updateStage(p, { id: "s1", status: "done", evidence: "file a.ts" }, T0 + 1)).plan;
		expect(updateStage(p, { id: "s1", status: "doing" }, T0 + 2).ok).toBe(false);
		expect(updateStage(plan(["A"]), { id: "s1", status: "pending" }, T0).ok).toBe(false);
	});

	it("explains a missing plan, an unknown id and a bad status", () => {
		expect(updateStage(null, { id: "s1", status: "doing" }, T0)).toEqual({
			ok: false,
			error: "There is no plan yet. Call set_plan first.",
		});
		const p = plan(["A"]);
		const unknown = updateStage(p, { id: "s9", status: "doing" }, T0);
		expect(unknown.ok === false && unknown.error).toContain("s1");
		expect(updateStage(p, { id: "s1", status: "finished" }, T0).ok).toBe(false);
	});
});

describe("finalizePlan and counts", () => {
	it("turns pending and doing into not_done at run end and keeps the rest", () => {
		let p = plan(["A", "B", "C", "D"]);
		p = ok(updateStage(p, { id: "s1", status: "doing" }, T0)).plan;
		p = ok(updateStage(p, { id: "s1", status: "done", evidence: "a.ts" }, T0 + 1)).plan;
		p = ok(updateStage(p, { id: "s2", status: "doing" }, T0 + 2)).plan;
		p = ok(updateStage(p, { id: "s4", status: "blocked", reason: "no access" }, T0 + 3)).plan;
		const end = finalizePlan(p, T0 + 99);
		expect(end.stages.map((s) => s.status)).toEqual(["done", "not_done", "not_done", "blocked"]);
		expect(end.stages[1]).toMatchObject({ endedAt: T0 + 99 });
		expect(planCounts(end)).toMatchObject({ total: 4, done: 1, notDone: 2, blocked: 1 });
	});

	it("points at the doing stage, else the next pending one", () => {
		let p = plan(["A", "B"]);
		expect(planCounts(p).currentIndex).toBe(1);
		p = ok(updateStage(p, { id: "s1", status: "doing" }, T0)).plan;
		p = ok(updateStage(p, { id: "s1", status: "done", evidence: "x" }, T0 + 1)).plan;
		expect(planCounts(p).currentIndex).toBe(2);
	});
});

describe("isPlanStale", () => {
	const p = plan(["A", "B"]);
	it("is false while the plan is fresh or no other work happened", () => {
		expect(isPlanStale({ plan: p, now: T0 + STALE_AFTER_MS * 5, toolCallsSincePlanUpdate: 0 })).toBe(false);
		expect(isPlanStale({ plan: p, now: T0 + 1000, toolCallsSincePlanUpdate: 3 })).toBe(false);
	});
	it("is true after enough tool calls or enough time with calls still coming", () => {
		expect(isPlanStale({ plan: p, now: T0, toolCallsSincePlanUpdate: STALE_AFTER_TOOL_CALLS })).toBe(true);
		expect(isPlanStale({ plan: p, now: T0 + STALE_AFTER_MS, toolCallsSincePlanUpdate: 1 })).toBe(true);
	});
	it("is false once every stage has finished", () => {
		expect(isPlanStale({ plan: finalizePlan(p, T0), now: T0, toolCallsSincePlanUpdate: 99 })).toBe(false);
	});
});

describe("replayPlan", () => {
	let n = 0;
	const tool = (toolName: string, input: unknown, result?: unknown, at = T0 + n * 10) => ({
		id: `m${n++}`,
		role: "tool",
		createdAt: at,
		content: JSON.stringify({ toolName, input, ...(result !== undefined ? { result } : {}) }),
		meta: { toolCallId: `c${n}` },
	});
	const user = (at = T0) => ({ id: `u${n++}`, role: "user", content: "go", createdAt: at });

	it("rebuilds the plan from accepted calls and ignores rejected ones", () => {
		n = 0;
		const messages = [
			user(),
			tool("set_plan", { stages: [{ label: "Read" }, { label: "Fix" }] }, "ok"),
			tool("update_stage", { id: "s1", status: "doing" }, "ok"),
			tool("update_stage", { id: "s2", status: "doing" }, "rejected: Only one stage can be doing"),
			tool("read_files", { files: [{ path: "a.ts" }] }, { ok: 1 }),
			tool("update_stage", { id: "s1", status: "done", evidence: "a.ts" }, "ok"),
		];
		const r = replayPlan(messages);
		expect(r.plan?.stages.map((s) => s.status)).toEqual(["done", "pending"]);
		expect(r.toolCallsSincePlanUpdate).toBe(0);
		expect(r.lastUserAt).toBe(T0);
	});

	it("tags each tool call with the stage that was doing and counts calls since the last plan change", () => {
		n = 0;
		const messages = [
			user(),
			tool("set_plan", { stages: [{ label: "Read" }, { label: "Fix" }] }, "ok"),
			tool("read_files", {}, { ok: 1 }), // before any stage is doing: untagged
			tool("update_stage", { id: "s1", status: "doing" }, "ok"),
			tool("read_files", { files: [{ path: "a.ts" }] }, { ok: 1 }),
			tool("run_commands", { commands: ["npm test"] }),
		];
		const r = replayPlan(messages, (name) => name);
		expect(r.callsByStage.s1?.map((c) => c.toolName)).toEqual(["read_files", "run_commands"]);
		expect(r.callsByStage.s1?.[1]).toMatchObject({ done: false });
		expect(r.callsByStage.s2).toBeUndefined();
		expect(r.toolCallsSincePlanUpdate).toBe(2);
	});

	it("waits for a result before it applies a plan call", () => {
		n = 0;
		const r = replayPlan([user(), tool("set_plan", { stages: [{ label: "A" }] })]);
		expect(r.plan).toBeNull();
	});

	it("handles plan results wrapped in an output field and unparsable messages", () => {
		n = 0;
		const messages = [
			tool("set_plan", { stages: [{ label: "A" }] }, { output: "ok" }),
			{ id: "x", role: "tool", content: "not json", createdAt: T0 },
		];
		expect(replayPlan(messages).plan?.stages).toHaveLength(1);
	});
});

describe("display labels", () => {
	it("strips Windows and home paths down to the file name", () => {
		expect(stripPaths("Edit C:\\Users\\ian\\proj\\src\\app.js now")).toBe("Edit app.js now");
		expect(stripPaths("Read ~/notes/todo.md")).toBe("Read todo.md");
		expect(stripPaths("No paths here")).toBe("No paths here");
	});

	it("clips a label to 8 words and 48 characters", () => {
		expect(shortLabel("one two three four five six seven eight nine ten")).toBe(
			"one two three four five six seven eight...",
		);
		expect(shortLabel("x".repeat(80)).length).toBeLessThanOrEqual(48);
		expect(shortLabel("Fix the bug")).toBe("Fix the bug");
	});

	it("rejects long labels for the live tool but never for replay", () => {
		expect(checkStageLabels([{ label: "Fix the bug" }])).toBeNull();
		expect(checkStageLabels([{ label: "a b c d e f g h i" }])).toMatch(/Label too long/);
		expect(checkStageLabels(["y".repeat(60)])).toMatch(/Label too long/);
	});
});
