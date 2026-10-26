// LOCAL-PROXY test (labeled, opt-in): real core plumbing and real HTTP to
// verify/live/fault_proxy.mjs on 127.0.0.1. Run it with the proxy plan's
// default set to "neutral" (the proxy answers itself, nothing is forwarded)
// and a dummy key, so an accidental pass-through gets a 401, never a charge.
//   ROGUE_PROXY_URL=http://127.0.0.1:18090/api/v1
//   ROGUE_PROXY_BODIES=<verify/live/proxy_bodies>
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { applyProviderConfigUpdate } from "../../runtime/config/connection-update";
import { buildProviderConfig } from "../local-runtime-bootstrap";
import { createAgentModelFromConfig } from "./handler-factory";

const url = process.env.ROGUE_PROXY_URL;
const bodies = process.env.ROGUE_PROXY_BODIES;
const MODEL = "moonshotai/kimi-k2.5";

function newestBody(dir: string, after: number): Record<string, unknown> {
	const files = readdirSync(dir)
		.map((name) => ({ name, t: statSync(join(dir, name)).mtimeMs }))
		.filter((f) => f.t >= after)
		.sort((a, b) => b.t - a.t);
	expect(files.length).toBeGreaterThan(0);
	return JSON.parse(readFileSync(join(dir, files[0].name), "utf8"));
}

async function send(providerConfig: unknown) {
	const model = createAgentModelFromConfig(
		{
			providerId: "openrouter",
			modelId: MODEL,
			apiKey: "dummy-key-not-real",
			baseUrl: url,
			providerConfig: providerConfig as never,
			systemPrompt: "",
			tools: [],
		},
		{ debug: vi.fn(), log: vi.fn(), error: vi.fn() },
	);
	const events: unknown[] = [];
	for await (const e of await model.stream({
		messages: [{ id: "m1", createdAt: 0, role: "user", content: [{ type: "text", text: "Reply with: Done. No tools." }] }],
		tools: [],
	}))
		events.push(e);
	return events;
}

describe.skipIf(!url || !bodies)("OpenRouter body on the wire (local proxy)", () => {
	it("sends provider.order, allow_fallbacks and data_collection; model unchanged", async () => {
		const start = Date.now() - 50;
		const built = buildProviderConfig(
			{
				providerId: "openrouter",
				modelId: MODEL,
				apiKey: "dummy-key-not-real",
				baseUrl: url,
				providerConfig: {
					openRouterRouting: {
						allowFallbacks: true,
						order: ["siliconflow", "atlas-cloud"],
						dataCollection: "deny",
					},
				},
			} as never,
			"proxy-test",
			"cli" as never,
			{ getProviderSettings: () => undefined } as never,
		);
		const events = await send(built);
		const body = newestBody(bodies as string, start);
		expect(body.model).toBe(MODEL);
		expect(body.provider).toEqual({
			order: ["siliconflow", "atlas-cloud"],
			allow_fallbacks: true,
			data_collection: "deny",
		});
		expect(body.models).toBeUndefined();
		expect(body.route).toBeUndefined();
		// The proxy's neutral answer reports cost 0; it is booked as 0, not priced.
		const usage = events.find((e) => (e as { type?: string }).type === "usage") as
			| { usage: { totalCost?: number; estimatedCost?: number } }
			| undefined;
		expect(usage?.usage.totalCost).toBe(0);
		expect(usage?.usage.estimatedCost).toBeUndefined();
	});

	it("after a settings change the overlay replaces only the routing", async () => {
		const start = Date.now() - 50;
		const full = buildProviderConfig(
			{ providerId: "openrouter", modelId: MODEL, apiKey: "dummy-key-not-real", baseUrl: url } as never,
			"proxy-test",
			"cli" as never,
			{ getProviderSettings: () => undefined } as never,
		);
		const merged = applyProviderConfigUpdate(full as never, {
			openRouterRouting: { allowFallbacks: false, order: ["deepinfra"] },
		} as never);
		await send(merged);
		const body = newestBody(bodies as string, start);
		expect(body.provider).toEqual({ order: ["deepinfra"], allow_fallbacks: false });
		expect(body.model).toBe(MODEL);
	});
});
