import { describe, expect, it } from "vitest";
import { jumpToLatestLabel } from "./jump-to-latest";

describe("jumpToLatestLabel", () => {
	it("is plain when nothing new arrived", () => {
		expect(jumpToLatestLabel(0)).toBe("Jump to latest");
	});
	it("counts what arrived while scrolled away", () => {
		expect(jumpToLatestLabel(3)).toBe("Jump to latest (3 new)");
	});
});
