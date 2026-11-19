import { describe, expect, it } from "vitest";
import {
	withoutBlockedModels,
	withoutClineAccountProviders,
} from "./rogue-providers";

describe("withoutClineAccountProviders", () => {
	it("drops the Cline account providers and keeps the rest, in order", () => {
		const out = withoutClineAccountProviders({
			settingsPath: "x",
			providers: [
				{ id: "cline" },
				{ id: "openrouter" },
				{ id: "cline-pass" },
				{ id: "openai-codex" },
				{ id: "cline-cloud" },
			],
		});
		expect(out.providers.map((p) => p.id)).toEqual(["openrouter"]);
		expect(out.settingsPath).toBe("x");
	});
	it("also drops the sign-in-only and blocked-vendor providers, keeping API-key ones", () => {
		const out = withoutClineAccountProviders({
			providers: [
				{ id: "openrouter" },
				{ id: "openai-codex" },
				{ id: "oca" },
				{ id: "anthropic" },
				{ id: "claude-code" },
				{ id: "openai-native" },
			],
		});
		expect(out.providers.map((p) => p.id)).toEqual([
			"openrouter",
			"openai-native",
		]);
	});
});

describe("withoutBlockedModels", () => {
	it("drops Anthropic Claude models and keeps the rest, in order", () => {
		const out = withoutBlockedModels({
			providerId: "openrouter",
			models: [
				{ id: "anthropic/claude-sonnet-5.5" },
				{ id: "moonshotai/kimi-k3.1-pro" },
				{ id: "anthropic.claude-opus-4.8" },
				{ id: "deepseek/deepseek-v4.1-flash" },
			],
		});
		expect(out.models.map((m) => m.id)).toEqual([
			"moonshotai/kimi-k3.1-pro",
			"deepseek/deepseek-v4.1-flash",
		]);
		expect(out.providerId).toBe("openrouter");
	});

	it("drops OpenRouter latest aliases and Bedrock region ids", () => {
		const out = withoutBlockedModels({
			models: [
				{ id: "~anthropic/claude-fable-latest" },
				{ id: "us.anthropic.claude-haiku-5-5" },
				{ id: "~moonshotai/kimi-latest" },
			],
		});
		expect(out.models.map((m) => m.id)).toEqual(["~moonshotai/kimi-latest"]);
	});

	it("keeps non-Anthropic vendors whose names merely start with 'anthropic'", () => {
		const out = withoutBlockedModels({
			models: [{ id: "anthropiccompatible/some-model" }],
		});
		expect(out.models.map((m) => m.id)).toEqual([
			"anthropiccompatible/some-model",
		]);
	});
});
