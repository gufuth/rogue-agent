import { describe, expect, it } from "vitest";
import { describeHeadersForDisplay } from "./mcp-display";

/** Wave 15, item 9 (C1): header values (tokens) are never shown on the server card. */
describe("wave 15: MCP header values are masked on the card", () => {
	it("shows names, hides values", () => {
		const text = describeHeadersForDisplay({
			Authorization: "Bearer sk-secret-123",
			"X-Api-Key": "abc",
		});
		expect(text).toContain("Authorization");
		expect(text).toContain("X-Api-Key");
		expect(text).not.toContain("sk-secret-123");
		expect(text).not.toContain("abc");
	});
	it("is empty when there are no headers", () => {
		expect(describeHeadersForDisplay(undefined)).toBe("");
	});
});
