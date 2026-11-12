import { describe, expect, it } from "vitest";
import {
	shouldClearAttachmentsOnHydrate,
	shouldClearAttachmentsOnPaneReset,
} from "./pane-attachments";

describe("wave 14, item 16: attachments survive going away and coming back", () => {
	it("a freshly mounted draft pane keeps its restored files", () => {
		expect(shouldClearAttachmentsOnPaneReset(null, "t1")).toBe(false);
	});
	it("a pane that showed another thread is wiped when it becomes a new draft", () => {
		expect(shouldClearAttachmentsOnPaneReset("t0", "t1")).toBe(true);
	});
	it("the first hydration of a fresh pane keeps the files", () => {
		expect(shouldClearAttachmentsOnHydrate(null, "s-1")).toBe(false);
	});
	it("hydrating the same session again keeps them", () => {
		expect(shouldClearAttachmentsOnHydrate("s-1", "s-1")).toBe(false);
	});
	it("switching this pane to a different session clears them", () => {
		expect(shouldClearAttachmentsOnHydrate("s-1", "s-2")).toBe(true);
	});
});
