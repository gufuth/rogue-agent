import { describe, expect, it } from "vitest";
import { pickSignoffLine, SIGNOFF_LINES } from "./signoff-overlay";

describe("sign-off lines (S17-02, S17-04, S17-06)", () => {
	it("keeps the package wording exactly", () => {
		expect(SIGNOFF_LINES.map((line) => `${line.title} ${line.detail}`)).toEqual([
			"I'll see myself out. Closing the app.",
			"End of shift. Closing up.",
			"I'm out. Until there's more work.",
		]);
	});
	it("picks each line from the whole range and never goes out of bounds", () => {
		expect(pickSignoffLine(() => 0)).toBe(SIGNOFF_LINES[0]);
		expect(pickSignoffLine(() => 0.5)).toBe(SIGNOFF_LINES[1]);
		expect(pickSignoffLine(() => 0.99)).toBe(SIGNOFF_LINES[2]);
		expect(pickSignoffLine(() => 1)).toBe(SIGNOFF_LINES[2]);
	});
});
