import { describe, expect, it } from "vitest";
import {
	isTernaryBonsai27B,
	withLocalProviderRequestTransforms,
} from "./openai-compatible";

describe("local provider request transforms", () => {
	it("injects ttl: 600 for lmstudio requests", () => {
		const out = withLocalProviderRequestTransforms("lmstudio", {
			model: "gemma-4-12b-it-qat-q4_0",
			messages: [],
		});
		expect(out.ttl).toBe(600);
		expect(out.reasoning_effort).toBeUndefined();
	});

	it("forces reasoning_effort to medium for Ternary Bonsai 2.5 27B", () => {
		expect(isTernaryBonsai27B("ternary-bonsai-2.5-27b-q2_0")).toBe(true);
		const out = withLocalProviderRequestTransforms("lmstudio", {
			model: "ternary-bonsai-2.5-27b-q2_0",
			reasoning_effort: "low",
		});
		expect(out.ttl).toBe(600);
		expect(out.reasoning_effort).toBe("medium");
	});

	it("does not inject ttl for strata", () => {
		const out = withLocalProviderRequestTransforms("strata", {
			model: "Qwen3.8-Flash-Next-IQ2_XS",
		});
		expect(out.ttl).toBeUndefined();
	});
});
