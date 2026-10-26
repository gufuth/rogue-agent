import { describe, expect, it } from "vitest";
import { formatBuildLabel, ROGUE_BUILD_NUMBER } from "./build-info";

describe("formatBuildLabel", () => {
	it("shows the build number and a short commit", () => {
		expect(formatBuildLabel(12, "ab12cd34ef56")).toBe("Build 12 (ab12cd34e)");
	});
	it("shows only the build number when no commit is known", () => {
		expect(formatBuildLabel(12, "")).toBe("Build 12");
		expect(formatBuildLabel(12, undefined)).toBe("Build 12");
		expect(formatBuildLabel(12, "not-a-hash")).toBe("Build 12");
	});
	it("defaults to the current build number", () => {
		expect(formatBuildLabel(undefined, "")).toBe(`Build ${ROGUE_BUILD_NUMBER}`);
	});
});
