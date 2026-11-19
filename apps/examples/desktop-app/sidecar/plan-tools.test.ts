import { describe, expect, it } from "vitest";
import { createPlanTools } from "./plan-tools";
import { ROGUE_PLAN_RULE, withPlanRule } from "./plan-rule";

const ctx = (sessionId: string) => ({ sessionId, agentId: "a", iteration: 1 });

function setup() {
	let t = 1_000;
	const { tools, planFor } = createPlanTools({ now: () => (t += 10) });
	const call = (name: string, input: unknown, sessionId = "s-1") => {
		const tool = tools.find((x) => x.name === name);
		if (!tool) throw new Error(`no tool ${name}`);
		return tool.execute(input, ctx(sessionId));
	};
	return { call, planFor, tools };
}

describe("plan tools", () => {
	it("registers set_plan and update_stage", () => {
		expect(setup().tools.map((t) => t.name)).toEqual(["set_plan", "update_stage"]);
	});

	it("answers ok and keeps the plan per session", async () => {
		const { call, planFor } = setup();
		expect(await call("set_plan", { stages: [{ label: "A" }, { label: "B" }] })).toBe("ok");
		expect(await call("update_stage", { id: "s1", status: "doing" })).toBe("ok");
		expect(planFor("s-1")?.stages[0].status).toBe("doing");
		expect(planFor("other")).toBeNull();
	});

	it("sends a rejected call back as a fixable error and leaves the plan alone", async () => {
		const { call, planFor } = setup();
		await call("set_plan", { stages: [{ label: "A" }, { label: "B" }] });
		await call("update_stage", { id: "s1", status: "doing" });
		const twoDoing = await call("update_stage", { id: "s2", status: "doing" });
		expect(twoDoing).toMatch(/^rejected: .*Only one stage can be doing/);
		const noEvidence = await call("update_stage", { id: "s1", status: "done" });
		expect(noEvidence).toMatch(/^rejected: Done needs evidence/);
		expect(planFor("s-1")?.stages.map((s) => s.status)).toEqual(["doing", "pending"]);
	});

	it("rejects too many stages and updates before any plan", async () => {
		const { call } = setup();
		expect(await call("update_stage", { id: "s1", status: "doing" })).toMatch(/^rejected: There is no plan/);
		const nine = Array.from({ length: 9 }, (_, i) => ({ label: `S${i}` }));
		expect(await call("set_plan", { stages: nine })).toMatch(/^rejected: Too many stages/);
	});
});

describe("plan rule", () => {
	it("holds the Codex-style wording and the evidence rule", () => {
		expect(ROGUE_PLAN_RULE).toContain('Exactly one stage is "doing"');
		expect(ROGUE_PLAN_RULE).toContain("Do not jump a stage from pending to done");
		expect(ROGUE_PLAN_RULE).toContain("Do not repeat the plan");
		expect(ROGUE_PLAN_RULE).toContain("evidence");
	});
	it("goes after the rules a session already has", () => {
		expect(withPlanRule(undefined).startsWith(ROGUE_PLAN_RULE)).toBe(true);
		expect(withPlanRule(undefined)).toContain("SendToRecycleBin");
		expect(withPlanRule("Use tabs.").startsWith("Use tabs.")).toBe(true);
	});
});

describe("plan tool label limits", () => {
	it("rejects a long or path-heavy label so the model shortens it", async () => {
		const { call, planFor } = setup();
		const result = await call("set_plan", {
			stages: [{ label: "Read every file in C:\\Users\\ian\\project and then summarise it all carefully" }],
		});
		expect(String(result)).toMatch(/^rejected: .*Label too long/);
		expect(planFor("s-1")).toBeNull();
	});
});
