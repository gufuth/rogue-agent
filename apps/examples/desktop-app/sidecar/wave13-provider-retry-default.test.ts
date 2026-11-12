import { describe, expect, it } from "vitest";
import { applyProviderRetryDefault } from "./provider-retry-default";

describe("wave 13: engine provider retry is off by default", () => {
	it("sets 0 when nothing is set", () => {
		const env: NodeJS.ProcessEnv = {};
		applyProviderRetryDefault(env);
		expect(env.ROGUE_PROVIDER_ERROR_RETRY).toBe("0");
	});
	it("keeps a value that is already set", () => {
		const env: NodeJS.ProcessEnv = { ROGUE_PROVIDER_ERROR_RETRY: "1" };
		applyProviderRetryDefault(env);
		expect(env.ROGUE_PROVIDER_ERROR_RETRY).toBe("1");
	});
});
