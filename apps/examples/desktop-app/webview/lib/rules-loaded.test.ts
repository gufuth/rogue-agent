import { describe, expect, it } from "vitest";
import {
	describeLoadedRules,
	rulesChipLabel,
	rulesWarnings,
} from "@/lib/rules-loaded";

const root = ["C:", "work", "app"].join("\\");
const rules = [
	{ name: "AGENTS.md", path: [root, "AGENTS.md"].join("\\"), instructions: "Use tabs." },
	{ name: "big", path: "C:/work/app/.clinerules/big.md", instructions: "x".repeat(30000) },
	{ name: "global", path: "C:/Users/me/.agents/AGENTS.md", instructions: "" },
];

describe("describeLoadedRules", () => {
	const files = describeLoadedRules(rules, root);
	it("separates project and global files", () => {
		expect(files.map((f) => f.scope)).toEqual(["project", "project", "global"]);
	});
	it("flags long and empty files", () => {
		expect(files[1].long).toBe(true);
		expect(files[2].empty).toBe(true);
		expect(files[0].long).toBe(false);
	});
	it("writes plain warnings", () => {
		const w = rulesWarnings(files);
		expect(w).toHaveLength(2);
		expect(w[0]).toContain("big is long");
	});
});

describe("rulesChipLabel", () => {
	it("counts files", () => {
		expect(rulesChipLabel([])).toBe("Rules: none");
		expect(rulesChipLabel(describeLoadedRules(rules.slice(0, 1), root))).toBe("Rules: 1 file");
		expect(rulesChipLabel(describeLoadedRules(rules, root))).toBe("Rules: 3 files");
	});
});
