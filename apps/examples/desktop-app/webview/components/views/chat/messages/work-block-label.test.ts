import { describe, expect, it } from "vitest";
import { workBlockLabel } from "./work-block";

describe("workBlockLabel", () => {
	it("reads Worked for m:ss with the step count", () => {
		expect(workBlockLabel(80_000, 6)).toBe("Worked for 1:20 · 6 steps");
		expect(workBlockLabel(4_000, 1)).toBe("Worked for 0:04 · 1 step");
	});
	it("drops what it does not know", () => {
		expect(workBlockLabel(undefined, 0)).toBe("Worked");
	});
});

describe("workBlockLabel names", () => {
	it("names the first steps instead of only counting", () => {
		expect(workBlockLabel(80_000, 2, ["Created index.html", "Started a web server"])).toBe(
			"Worked for 1:20 · Created index.html, started a web server",
		);
		expect(workBlockLabel(80_000, 5, ["Created index.html", "Started a web server"])).toBe(
			"Worked for 1:20 · Created index.html, started a web server and 3 more",
		);
	});
});
