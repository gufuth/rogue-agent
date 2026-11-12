import { describe, expect, it } from "vitest";
import { shouldCloseChangesView, shouldCloseDiffView } from "./changes-panel";

describe("wave 14, item 21: the Changes panel is not closed by a zero count", () => {
	it("the tool-derived diff view closes when its count is zero", () => {
		expect(shouldCloseDiffView(0)).toBe(true);
		expect(shouldCloseDiffView(12)).toBe(false);
	});
	it("a delayed refresh that reads zero does not touch the Changes panel", () => {
		// Same session, count dropped to zero: the Changes panel decision only
		// looks at the session, never at the count.
		expect(shouldCloseChangesView("s-1", "s-1")).toBe(false);
	});
	it("a new session closes it; the first session of a pane does not", () => {
		expect(shouldCloseChangesView("s-1", "s-2")).toBe(true);
		expect(shouldCloseChangesView("s-1", null)).toBe(true);
		expect(shouldCloseChangesView(null, "s-1")).toBe(false);
	});
});
