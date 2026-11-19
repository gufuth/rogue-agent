import { describe, expect, it } from "vitest";
import { spendCapState } from "./spend-cap";

describe("spendCapState", () => {
	it("is ok with no limit or plenty of room", () => {
		expect(spendCapState(50, null)).toBe("ok");
		expect(spendCapState(10, 20)).toBe("ok");
	});
	it("is near from 90 percent", () => {
		expect(spendCapState(18, 20)).toBe("near");
		expect(spendCapState(19.99, 20)).toBe("near");
	});
	it("is over at the limit", () => {
		expect(spendCapState(20, 20)).toBe("over");
		expect(spendCapState(0, 0)).toBe("over");
	});
});
