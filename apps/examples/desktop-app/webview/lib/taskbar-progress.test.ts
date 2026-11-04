import { describe, expect, it } from "vitest";
import { taskbarProgressFor } from "./taskbar-progress";

describe("taskbarProgressFor", () => {
	it("moves while a run is going", () => {
		for (const s of ["starting", "running", "stopping"]) {
			expect(taskbarProgressFor(s)).toBe("indeterminate");
		}
	});
	it("turns red on failure and clears otherwise", () => {
		expect(taskbarProgressFor("failed")).toBe("error");
		expect(taskbarProgressFor("error")).toBe("error");
		for (const s of ["idle", "completed", "cancelled", ""]) {
			expect(taskbarProgressFor(s)).toBe("none");
		}
	});
});
