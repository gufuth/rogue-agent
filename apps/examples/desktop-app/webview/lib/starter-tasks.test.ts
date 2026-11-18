import { describe, expect, it } from "vitest";
import { buildStarterTasks } from "./starter-tasks";

describe("buildStarterTasks", () => {
	it("uses the current and one recent folder name, nothing else", () => {
		const t = buildStarterTasks("C:\\Work\\site", ["C:\\Work\\site", "D:/Notes/"]);
		expect(t.map((x) => x.label)).toEqual([
			"Explain what is in site",
			"Check site for problems",
			"Tidy up Notes",
			"Make a simple web page",
		]);
		expect(t[0]?.text).toContain('"site"');
	});
	it("still offers a generic starter when no folder is known", () => {
		const t = buildStarterTasks("", []);
		expect(t).toHaveLength(1);
		expect(t[0]?.label).toBe("Make a simple web page");
	});
	it("never offers more than four", () => {
		expect(buildStarterTasks("a/b", ["c/d", "e/f"]).length).toBeLessThanOrEqual(4);
	});
	it("tasks fill the box and never ask to run something risky without asking", () => {
		for (const t of buildStarterTasks("a/b", ["c/d"])) expect(t.text).toMatch(/Do not|ask me|new folder/i);
	});
});
