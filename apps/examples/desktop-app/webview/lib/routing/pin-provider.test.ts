import { describe, expect, it } from "vitest";
import {
	isProviderPinned,
	pinProvider,
	toOpenRouterRouting,
	unpinProvider,
} from "./routing-settings";
import { DEFAULT_ROUTING_SETTINGS } from "./types";

describe("provider pin", () => {
	it("pins to one provider with fallback off, and the request body carries it", () => {
		const pinned = pinProvider(DEFAULT_ROUTING_SETTINGS, " Fireworks ");
		expect(isProviderPinned(pinned, "fireworks")).toBe(true);
		const routing = toOpenRouterRouting(pinned);
		expect(routing.order).toEqual(["Fireworks"]);
		expect(routing.allowFallbacks).toBe(false);
	});

	it("sends nothing pinned by default", () => {
		const routing = toOpenRouterRouting(DEFAULT_ROUTING_SETTINGS);
		expect(routing.order).toBeUndefined();
		expect(routing.allowFallbacks).toBe(true);
		expect(isProviderPinned(DEFAULT_ROUTING_SETTINGS, "Fireworks")).toBe(false);
	});

	it("unpin restores failover and clears the list", () => {
		const back = unpinProvider(pinProvider(DEFAULT_ROUTING_SETTINGS, "Together"));
		expect(back.provider.order).toEqual([]);
		expect(back.provider.allowFallbacks).toBe(true);
	});

	it("a different provider is not reported as pinned", () => {
		expect(
			isProviderPinned(pinProvider(DEFAULT_ROUTING_SETTINGS, "Together"), "Fireworks"),
		).toBe(false);
	});
});
