// Wave 17: a helper that restarts has forgotten the "Automatic retry" setting.
// The value is sent again whenever the connection comes back (same pattern as
// the spend limit mirror). Red first.
import { describe, expect, it, vi } from "vitest";
import {
	createRoutingSettingsStore,
	resendEngineRetryOnReconnect,
} from "./settings-store";

function memoryStorage() {
	const data = new Map<string, string>();
	return {
		getItem: (k: string) => data.get(k) ?? null,
		setItem: (k: string, v: string) => void data.set(k, v),
	};
}

describe("wave 17: Automatic retry is sent again after the helper restarts", () => {
	it("resend tells the engine the current value even though it did not change", () => {
		const tell = vi.fn();
		const store = createRoutingSettingsStore(memoryStorage(), tell);
		const current = store.get().autoRetryTransient;
		tell.mockClear();
		store.resendEngineRetry();
		expect(tell).toHaveBeenCalledTimes(1);
		expect(tell).toHaveBeenCalledWith(current);
	});

	it("sends again when the connection comes back, not on the first report", () => {
		const resendEngineRetry = vi.fn();
		let handler: (connected: boolean) => void = () => undefined;
		const off = vi.fn();
		resendEngineRetryOnReconnect({ resendEngineRetry }, (h) => {
			handler = h;
			return off;
		});
		handler(true);
		expect(resendEngineRetry).not.toHaveBeenCalled();
		handler(false);
		handler(true);
		expect(resendEngineRetry).toHaveBeenCalledTimes(1);
		handler(true);
		expect(resendEngineRetry).toHaveBeenCalledTimes(1);
	});
});
