import { afterEach, describe, expect, it, vi } from "vitest";
import { buildClinePostHogClient } from "../feature-flags/posthog";
import { fetchClineRecommendedModels } from "./cline-recommended-models";
import { getLiveModelsCatalog } from "./provider-defaults";

type PostHogLike = {
	options: { disabled?: boolean };
	disable?: () => Promise<void>;
};

// Rogue Agent: the cloud guard is on by default, so these paths must resolve
// from the bundled snapshot without ever calling fetch.
describe("offline cloud (Rogue Agent default)", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
	});

	it("getLiveModelsCatalog skips models.dev and the Cline feed", async () => {
		const fetchSpy = vi.fn(async () => new Response("{}"));
		vi.stubGlobal("fetch", fetchSpy);
		await expect(getLiveModelsCatalog({})).resolves.toEqual({});
		await expect(
			getLiveModelsCatalog({ includeClineCloudModels: true }),
		).resolves.toEqual({});
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it("fetchClineRecommendedModels returns the bundled list without fetching", async () => {
		const fetchSpy = vi.fn(async () => new Response("{}"));
		vi.stubGlobal("fetch", fetchSpy);
		const data = await fetchClineRecommendedModels({
			baseUrl: "https://api.cline.bot",
		});
		expect(fetchSpy).not.toHaveBeenCalled();
		expect(data.recommended.length + data.free.length).toBeGreaterThan(0);
	});

	it("builds a disabled PostHog client for data.cline.bot", () => {
		const client = buildClinePostHogClient("phc_test_key") as unknown as PostHogLike;
		expect(client.options.disabled).toBe(true);
	});

	it("ROGUE_OFFLINE_CLOUD=0 restores the upstream behavior", () => {
		vi.stubEnv("ROGUE_OFFLINE_CLOUD", "0");
		const client = buildClinePostHogClient("phc_test_key") as unknown as PostHogLike;
		expect(client.options.disabled).not.toBe(true);
	});
});
