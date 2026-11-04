import { describe, expect, it } from "vitest";
import { projectName, REPLY_ONLY, spendBreakdown } from "./spend-breakdown";

const reply = (cost: number, model: string, tools: string[] = []) => ({
	role: "assistant",
	modelInfo: { id: model },
	metrics: { cost },
	content: [
		{ type: "text", text: "x" },
		...tools.map((name) => ({ type: "tool_use", name, id: name, input: {} })),
	],
});

describe("spendBreakdown", () => {
	const result = spendBreakdown([
		{
			workspaceRoot: "C:/Code/site/",
			messages: [
				reply(0.4, "a/m1", ["read_file", "edit"]),
				reply(0.1, "a/m1"),
				{ role: "user", content: "hi", metrics: { cost: 9 } },
			],
		},
		{ workspaceRoot: "/home/me/api", messages: [reply(0.5, "b/m2", ["edit"])] },
	]);
	it("adds up per project and model", () => {
		expect(result.totalUsd).toBeCloseTo(1.0);
		const p = Object.fromEntries(result.byProject.map((r) => [r.name, r.usd]));
		expect(p.api).toBeCloseTo(0.5);
		expect(p.site).toBeCloseTo(0.5);
		expect(result.byModel.map((r) => r.name).sort()).toEqual(["a/m1", "b/m2"]);
	});
	it("splits a reply's cost across its tools and keeps reply-only cost", () => {
		const t = Object.fromEntries(result.byTool.map((r) => [r.name, r.usd]));
		expect(t.edit).toBeCloseTo(0.7);
		expect(t.read_file).toBeCloseTo(0.2);
		expect(t[REPLY_ONLY]).toBeCloseTo(0.1);
	});
	it("ignores non-assistant messages", () => {
		expect(result.totalUsd).toBeLessThan(2);
	});
	it("names a project from its folder", () => {
		const bs = String.fromCharCode(92);
		expect(projectName(`C:${bs}a${bs}b${bs}`)).toBe("b");
		expect(projectName("/x/y/")).toBe("y");
		expect(projectName("")).toBe("(no folder)");
	});
});
