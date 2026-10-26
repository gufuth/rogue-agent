// MOCK-TRANSPORT tests (labeled): the real core plumbing (bootstrap provider
// config, connection overlay, model factory, gateway, OpenRouter serializer)
// with a vi.fn() `fetch`. Nothing here contacts openrouter.ai.
// LIVE_APP_TESTS_6 bug 1: `provider` was null in all 40 captured bodies.
import { describe, expect, it, vi } from "vitest";
import { applyProviderConfigUpdate } from "../../runtime/config/connection-update";
import { buildProviderConfig } from "../local-runtime-bootstrap";
import { createAgentModelFromConfig } from "./handler-factory";
import { toProviderConfig } from "./provider-settings";

const ROUTING = {
	allowFallbacks: true,
	order: ["siliconflow", "atlas-cloud"],
	dataCollection: "deny",
};
const MODEL = "moonshotai/kimi-k2.5";

function stopFetch() {
	return vi.fn(
		async (_input: Parameters<typeof fetch>[0], _init?: RequestInit) =>
			Response.json({ error: { message: "stopped at network boundary" } }, { status: 400 }),
	);
}

async function bodyFor(config: {
	providerId: string;
	modelId: string;
	apiKey?: string;
	providerConfig?: unknown;
}) {
	const fetchMock = stopFetch();
	const pc = (config.providerConfig ?? {}) as Record<string, unknown>;
	const model = createAgentModelFromConfig(
		{
			...config,
			providerConfig: { ...pc, fetch: fetchMock } as never,
			systemPrompt: "",
			tools: [],
		},
		{ debug: vi.fn(), log: vi.fn(), error: vi.fn() },
	);
	for await (const _ of await model.stream({
		messages: [
			{ id: "m1", createdAt: 0, role: "user", content: [{ type: "text", text: "hi" }] },
		],
		tools: [],
	})) {
		// drain
	}
	expect(fetchMock).toHaveBeenCalledTimes(1);
	return JSON.parse(String(fetchMock.mock.calls[0][1]?.body)) as Record<string, unknown>;
}

describe("OpenRouter routing preferences reach the request body", () => {
	it("start path: a host overlay without providerId is kept by the bootstrap", async () => {
		const settings = { getProviderSettings: () => undefined } as never;
		const built = buildProviderConfig(
			{
				providerId: "openrouter",
				modelId: MODEL,
				apiKey: "test-key-not-real",
				providerConfig: { openRouterRouting: ROUTING },
			} as never,
			"s1",
			"cli" as never,
			settings,
		);
		expect((built as { openRouterRouting?: unknown }).openRouterRouting).toEqual(ROUTING);
		expect(built.providerId).toBe("openrouter");
		const body = await bodyFor({
			providerId: "openrouter",
			modelId: MODEL,
			apiKey: "test-key-not-real",
			providerConfig: built,
		});
		expect(body.provider).toEqual({
			order: ["siliconflow", "atlas-cloud"],
			allow_fallbacks: true,
			data_collection: "deny",
		});
		expect(body.model).toBe(MODEL);
		expect(body.models).toBeUndefined();
		expect(body.route).toBeUndefined();
	});

	it("update path: the overlay merges over the full config instead of replacing it", async () => {
		const full = toProviderConfig({
			provider: "openrouter",
			model: MODEL,
			apiKey: "test-key-not-real",
			baseUrl: "http://127.0.0.1:1/api/v1",
		});
		const merged = applyProviderConfigUpdate(full as never, {
			openRouterRouting: { ...ROUTING, allowFallbacks: false },
		} as never) as unknown as Record<string, unknown>;
		expect(merged.providerId).toBe("openrouter");
		expect(merged.baseUrl).toBe("http://127.0.0.1:1/api/v1");
		const body = await bodyFor({ providerId: "openrouter", modelId: MODEL, providerConfig: merged });
		expect((body.provider as Record<string, unknown>).allow_fallbacks).toBe(false);
		expect(body.model).toBe(MODEL);
	});

	it("a providerConfig naming another provider is still ignored (stale snapshot)", async () => {
		const settings = { getProviderSettings: () => undefined } as never;
		const built = buildProviderConfig(
			{
				providerId: "openrouter",
				modelId: MODEL,
				apiKey: "test-key-not-real",
				providerConfig: { providerId: "anthropic", openRouterRouting: ROUTING },
			} as never,
			"s1",
			"cli" as never,
			settings,
		);
		expect((built as { openRouterRouting?: unknown }).openRouterRouting).toBeUndefined();
	});

	it("a providerConfig that names a provider replaces the old one", () => {
		const next = { providerId: "openrouter", modelId: MODEL };
		expect(applyProviderConfigUpdate({ providerId: "openrouter", apiKey: "x" } as never, next as never)).toBe(next);
	});
});
