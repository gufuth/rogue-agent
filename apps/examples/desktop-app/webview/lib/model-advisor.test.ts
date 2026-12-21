import { describe, expect, test } from "vitest";
import {
	adviseModelForTask,
	getEscalationOptions,
	lookupModelGuide,
	MODEL_GUIDE,
	matchLiveLocalModelId,
} from "./model-advisor";

describe("model-advisor", () => {
	test("registers all 7 local and cloud models with plain-English guidance", () => {
		expect(MODEL_GUIDE).toHaveLength(7);
		for (const entry of MODEL_GUIDE) {
			expect(entry.bestFor.trim().length).toBeGreaterThan(10);
			expect(entry.avoidFor.trim().length).toBeGreaterThan(10);
		}
	});

	test("lookupModelGuide and matchLiveLocalModelId resolve live LM Studio and Strata IDs", () => {
		expect(
			lookupModelGuide("lmstudio", "prism-ml/Ternary-Bonsai-2.5-27B-Q2_0")?.id,
		).toBe("bonsai-2.5");
		expect(
			lookupModelGuide("lmstudio", "gemma-4-12b-it-qat")?.id,
		).toBe("gemma-4-12b");
		expect(
			lookupModelGuide("strata", "qwen4-35b-a3b-compact")?.id,
		).toBe("qwen4-strata");

		const discovered = [
			{ id: "gemma-4-12b-it-qat" },
			{ id: "ternary-bonsai-2.5-27b-q2_0" },
		];
		expect(matchLiveLocalModelId("gemma-4-12b-it-qat", discovered)).toBe(
			"gemma-4-12b-it-qat",
		);
		expect(matchLiveLocalModelId("ternary-bonsai-2.5-27b", discovered)).toBe(
			"ternary-bonsai-2.5-27b-q2_0",
		);
	});

	test("auto-nudge stays silent on normal everyday prompts", () => {
		expect(
			adviseModelForTask({
				prompt: "Fix the typo in README.md",
				imageCount: 0,
				fileCount: 0,
				currentProviderId: "lmstudio",
				currentModelId: "ternary-bonsai-2.5-27b",
			}),
		).toBeNull();
	});

	test("auto-nudge catches image mismatch, oversized local job, tool-heavy job, coding on Gemma, and overkill cost", () => {
		const img = adviseModelForTask({
			prompt: "What is wrong with this UI?",
			imageCount: 1,
			fileCount: 0,
			currentProviderId: "openrouter",
			currentModelId: "qwen/qwen3-coder-next",
		});
		expect(img?.kind).toBe("image-mismatch");
		expect(img?.options.map((o) => o.modelId)).toContain("gemma-4-12b-it-qat");

		const large = adviseModelForTask({
			prompt: "Refactor the authentication architecture across multiple files in the repo",
			imageCount: 0,
			fileCount: 4,
			currentProviderId: "lmstudio",
			currentModelId: "ternary-bonsai-2.5-27b",
		});
		expect(large?.kind).toBe("too-large-for-local");
		expect(large?.options.map((o) => o.providerId)).toEqual(["openrouter", "openrouter"]);

		const tools = adviseModelForTask({
			prompt: "Orchestrate the MCP server and Playwright browser workflow to deploy",
			imageCount: 0,
			fileCount: 0,
			currentProviderId: "lmstudio",
			currentModelId: "ternary-bonsai-2.5-27b",
		});
		expect(tools?.kind).toBe("tool-heavy");
		expect(tools?.options[0]?.modelId).toBe("moonshotai/kimi-k3.1-pro");

		const gemmaCoding = adviseModelForTask({
			prompt: "Can you debug why my TypeScript function throws a compile error on this API endpoint?",
			imageCount: 0,
			fileCount: 0,
			currentProviderId: "lmstudio",
			currentModelId: "gemma-4-12b-it-qat",
		});
		expect(gemmaCoding?.kind).toBe("coding-on-gemma");

		const overkill = adviseModelForTask({
			prompt: "What is the capital of France?",
			imageCount: 0,
			fileCount: 0,
			currentProviderId: "openrouter",
			currentModelId: "moonshotai/kimi-k3.1-pro",
		});
		expect(overkill?.kind).toBe("overkill-cost");
	});

	test("explicit mode always returns ranked recommendations and getEscalationOptions covers local + cloud", () => {
		const explicit = adviseModelForTask({
			prompt: "Help me plan something",
			imageCount: 0,
			fileCount: 0,
			currentProviderId: "lmstudio",
			currentModelId: "ternary-bonsai-2.5-27b",
			explicit: true,
		});
		expect(explicit?.kind).toBe("explicit");
		expect(explicit?.options.length).toBeGreaterThanOrEqual(2);

		const localEsc = getEscalationOptions("lmstudio", "ternary-bonsai-2.5-27b", "stall");
		expect(localEsc.map((o) => o.providerId)).toEqual(["openrouter", "openrouter", "openrouter"]);

		const strataEsc = getEscalationOptions("strata", "qwen4-35b-a3b-compact", "failure");
		expect(strataEsc.every((o) => o.providerId === "openrouter")).toBe(true);
	});
});
