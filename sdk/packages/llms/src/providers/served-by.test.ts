import { describe, expect, it } from "vitest";
import { extractServedBy } from "./ai-sdk";

describe("extractServedBy", () => {
	it("reads OpenRouter's provider from finish metadata", () => {
		expect(
			extractServedBy({ openrouter: { provider: "Fireworks", usage: {} } }),
		).toBe("Fireworks");
	});
	it("ignores empty, missing or non-string values", () => {
		expect(extractServedBy(undefined)).toBeUndefined();
		expect(extractServedBy({ openrouter: { provider: "" } })).toBeUndefined();
		expect(extractServedBy({ openrouter: { provider: 3 } })).toBeUndefined();
		expect(extractServedBy({ google: { provider: "x" } })).toBeUndefined();
	});
});
