import { describe, expect, it, vi } from "vitest";
import { createRoutingSettingsStore } from "./settings-store";

// Wave 14, item 42: the store tells the engine about the retry switch.
function memory(initial?: string) {
	const data = new Map<string, string>();
	return {
		getItem: (k: string) => (data.has(k) ? (data.get(k) as string) : initial ?? null),
		setItem: (k: string, v: string) => void data.set(k, v),
	};
}

describe("wave 14: routing store passes the retry switch to the engine", () => {
	it("tells the engine the saved value on first read, and each change after", () => {
		const onRetry = vi.fn();
		const store = createRoutingSettingsStore(memory(), onRetry);
		const first = store.get();
		expect(onRetry).toHaveBeenCalledTimes(1);
		expect(onRetry).toHaveBeenLastCalledWith(first.autoRetryTransient);
		store.set({ ...first, autoRetryTransient: !first.autoRetryTransient });
		expect(onRetry).toHaveBeenCalledTimes(2);
		expect(onRetry).toHaveBeenLastCalledWith(!first.autoRetryTransient);
		// A save that leaves it alone does not call again.
		store.set({ ...store.get(), maxAttempts: 1 } as never);
		expect(onRetry).toHaveBeenCalledTimes(2);
	});
});
