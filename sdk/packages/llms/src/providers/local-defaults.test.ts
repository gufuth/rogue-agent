import { describe, expect, it } from "vitest";
import { GatewayRegistry } from "./registry";
import { buildCompatibleProviderOptions } from "./routing/generic-compatible";
import {
	createLocalTimingsMetadataExtractor,
	withLocalProviderRequestTransforms,
} from "./vendors/openai-compatible";

describe("local provider unregistered defaults and KV cache prompt", () => {
	it("populates 32K context and model capabilities for unregistered local models", async () => {
		const registry = new GatewayRegistry();
		registry.registerProvider({
			manifest: {
				id: "lmstudio",
				name: "LM Studio",
				models: [],
				metadata: { localProvider: true },
			},
			createProvider: () => ({
				operations: { language: () => ({}) as never },
			}),
		});
		registry.configureProvider({
			providerId: "lmstudio",
			enabled: true,
			defaultModelId: "local-default",
		});

		const gemma = await registry.resolveModel({
			providerId: "lmstudio",
			modelId: "google/gemma-4-12b-it",
		});
		expect(gemma.model.contextWindow).toBe(32_768);
		expect(gemma.model.maxOutputTokens).toBe(4_096);
		expect(gemma.model.capabilities).toContain("images");
		expect(gemma.model.capabilities).toContain("tools");

		const bonsai = await registry.resolveModel({
			providerId: "lmstudio",
			modelId: "ternary-bonsai-2.5-27b",
		});
		expect(bonsai.model.capabilities).toContain("reasoning");
	});

	it("adds cache_prompt: true for local OpenAI-compatible requests", () => {
		const opts = buildCompatibleProviderOptions({
			request: {
				providerId: "lmstudio",
				modelId: "gemma-4-12b",
				messages: [],
			} as never,
			context: {
				provider: {
					id: "lmstudio",
					name: "LM Studio",
					metadata: { localProvider: true },
				},
				model: { id: "gemma-4-12b", name: "gemma-4-12b", providerId: "lmstudio" },
				config: { enabled: true },
			} as never,
			target: "openai-compatible",
			suppressions: {},
		});
		expect(opts.cache_prompt).toBe(true);
	});

	it("injects cache_prompt: true in local request bodies and extracts llama.cpp timings.cache_n", async () => {
		const lmBody = withLocalProviderRequestTransforms("lmstudio", {
			model: "google/gemma-4-12b-it",
			messages: [],
		});
		expect(lmBody.cache_prompt).toBe(true);
		expect(lmBody.ttl).toBe(600);

		const strataBody = withLocalProviderRequestTransforms("strata", {
			model: "qwen3.8-flash-next",
			messages: [],
		});
		expect(strataBody.cache_prompt).toBe(true);

		const extractor = createLocalTimingsMetadataExtractor("strata");
		const nonStream = await extractor.extractMetadata({
			parsedBody: { timings: { cache_n: 12_345 } },
		});
		expect(nonStream).toEqual({
			strata: { usage: { cache_read_tokens: 12_345 }, timings: { cache_n: 12_345 } },
		});

		const streamExt = extractor.createStreamExtractor();
		streamExt.processChunk({ choices: [], timings: { cache_n: 8_192 } });
		expect(streamExt.buildMetadata()).toEqual({
			strata: { usage: { cache_read_tokens: 8_192 }, timings: { cache_n: 8_192 } },
		});
	});
});
