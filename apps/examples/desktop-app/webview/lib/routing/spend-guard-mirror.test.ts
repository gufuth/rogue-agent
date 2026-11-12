// @vitest-environment node
//
// Wave 11, item 10: the screen tells the helper the daily limit and today's
// spend, at start and whenever either changes, so the helper can enforce it.
import { describe, expect, it, vi } from "vitest";
import { createRoutingSettingsStore } from "./settings-store";
import { createSpendLedger } from "./spend-ledger";
import { mirrorSpendGuard } from "./spend-guard-mirror";
import { DEFAULT_ROUTING_SETTINGS } from "./types";

function memoryStorage() {
	const map = new Map<string, string>();
	return {
		getItem: (k: string) => map.get(k) ?? null,
		setItem: (k: string, v: string) => void map.set(k, v),
	};
}

describe("wave 11, item 10: mirror to the helper", () => {
	it("sends the limit and today's spend at start", () => {
		const invoke = vi.fn(async () => ({ ok: true }));
		const storage = memoryStorage();
		const ledger = createSpendLedger({ storage });
		const settings = createRoutingSettingsStore(storage);
		const stop = mirrorSpendGuard({ ledger, settings, invoke });
		expect(invoke).toHaveBeenCalledWith("set_spend_guard", {
			day: ledger.snapshot().day,
			todayUsd: 0,
			dailyLimitUsd: DEFAULT_ROUTING_SETTINGS.dailySpendLimitUsd,
			seq: expect.any(Number),
		});
		stop();
	});

	it("sends again when the limit changes, including no limit", async () => {
		const invoke = vi.fn(async () => ({ ok: true }));
		const storage = memoryStorage();
		const settings = createRoutingSettingsStore(storage);
		const stop = mirrorSpendGuard({
			ledger: createSpendLedger({ storage }),
			settings,
			invoke,
		});
		invoke.mockClear();
		settings.set({ ...settings.get(), dailySpendLimitUsd: null });
		// Wave 13: sends go one at a time, so the new figure follows the one in flight.
		await new Promise((r) => setTimeout(r, 0));
		expect(invoke).toHaveBeenCalledWith(
			"set_spend_guard",
			expect.objectContaining({ dailyLimitUsd: null }),
		);
		stop();
	});

	it("never throws when the helper is not reachable", async () => {
		const invoke = vi.fn(async () => {
			throw new Error("down");
		});
		const storage = memoryStorage();
		expect(() =>
			mirrorSpendGuard({
				ledger: createSpendLedger({ storage }),
				settings: createRoutingSettingsStore(storage),
				invoke,
			})(),
		).not.toThrow();
		await Promise.resolve();
	});
});
