import { describe, expect, it } from "vitest";
import { keySafetyTipFor } from "./key-safety-tip";

describe("keySafetyTipFor", () => {
	it("suggests a spend limit and expiry for OpenRouter only", () => {
		expect(keySafetyTipFor("openrouter")).toContain("spend limit");
		expect(keySafetyTipFor(" OpenRouter ")).toContain("no expiry");
		expect(keySafetyTipFor("anthropic")).toBeNull();
		expect(keySafetyTipFor(undefined)).toBeNull();
	});
});
