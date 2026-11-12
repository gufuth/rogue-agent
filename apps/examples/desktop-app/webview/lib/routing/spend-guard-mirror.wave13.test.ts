// @vitest-environment node
//
// Wave 13, item 12: the helper's spend guard is sent again when the helper
// comes back, failed sends are retried, and an older figure can never land
// after a newer one.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRoutingSettingsStore } from "./settings-store";
import { createSpendLedger } from "./spend-ledger";
import { mirrorSpendGuard } from "./spend-guard-mirror";

function memoryStorage() {
	const map = new Map<string, string>();
	return {
		getItem: (k: string) => map.get(k) ?? null,
		setItem: (k: string, v: string) => void map.set(k, v),
	};
}

function connection() {
	let handler: ((connected: boolean) => void) | null = null;
	return {
		subscribe: (h: (connected: boolean) => void) => {
			handler = h;
			h(true); // like the desktop client: reports the current state at once
			return () => {
				handler = null;
			};
		},
		emit: (connected: boolean) => handler?.(connected),
	};
}

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
});

describe("wave 13, item 12: spend guard survives a helper restart", () => {
	it("sends the figure again when the connection comes back", async () => {
		const invoke = vi.fn(async (_c: string, _a: Record<string, unknown>) => ({ ok: true }));
		const storage = memoryStorage();
		const conn = connection();
		const stop = mirrorSpendGuard({
			ledger: createSpendLedger({ storage }),
			settings: createRoutingSettingsStore(storage),
			invoke,
			subscribeConnection: conn.subscribe,
		});
		await vi.advanceTimersByTimeAsync(0);
		invoke.mockClear();
		conn.emit(false);
		conn.emit(true);
		await vi.advanceTimersByTimeAsync(0);
		expect(invoke).toHaveBeenCalledTimes(1);
		expect(invoke.mock.calls[0]?.[0]).toBe("set_spend_guard");
		stop();
	});

	it("retries a failed send until it gets through", async () => {
		let up = false;
		const invoke = vi.fn(async (_c: string, _a: Record<string, unknown>) => {
			if (!up) throw new Error("down");
			return { ok: true };
		});
		const storage = memoryStorage();
		const stop = mirrorSpendGuard({
			ledger: createSpendLedger({ storage }),
			settings: createRoutingSettingsStore(storage),
			invoke,
		});
		await vi.advanceTimersByTimeAsync(0);
		expect(invoke).toHaveBeenCalledTimes(1);
		up = true;
		await vi.advanceTimersByTimeAsync(60_000);
		expect(invoke.mock.calls.length).toBeGreaterThanOrEqual(2);
		const calls = invoke.mock.calls.length;
		await vi.advanceTimersByTimeAsync(120_000);
		expect(invoke.mock.calls.length).toBe(calls); // stops retrying once accepted
		stop();
	});

	it("never lets an older figure arrive after a newer one", async () => {
		const resolvers: Array<() => void> = [];
		const seen: Array<{ todayUsd: number; seq: number }> = [];
		const invoke = vi.fn(
			(_c: string, args: Record<string, unknown>) =>
				new Promise((resolve) => {
					seen.push({ todayUsd: args.todayUsd as number, seq: args.seq as number });
					resolvers.push(() => resolve({ ok: true }));
				}),
		);
		const storage = memoryStorage();
		const ledger = createSpendLedger({ storage });
		const stop = mirrorSpendGuard({
			ledger,
			settings: createRoutingSettingsStore(storage),
			invoke,
		});
		// First send is still in flight while two more ledger changes happen.
		ledger.book("s1", "c1", 1);
		ledger.book("s1", "c2", 2);
		expect(invoke).toHaveBeenCalledTimes(1);
		resolvers[0]?.();
		await vi.advanceTimersByTimeAsync(0);
		expect(invoke).toHaveBeenCalledTimes(2);
		expect(seen[1]?.todayUsd).toBe(3); // the latest figure, not the stale 1
		expect((seen[1]?.seq ?? 0) > (seen[0]?.seq ?? 0)).toBe(true);
		stop();
	});
});
