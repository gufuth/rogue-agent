import { describe, expect, it } from "vitest";
import { withoutClineAccountProviders } from "./rogue-providers";

describe("withoutClineAccountProviders", () => {
	it("drops the Cline account providers and keeps the rest, in order", () => {
		const out = withoutClineAccountProviders({
			settingsPath: "x",
			providers: [
				{ id: "cline" },
				{ id: "openrouter" },
				{ id: "cline-pass" },
				{ id: "openai-codex" },
				{ id: "cline-cloud" },
			],
		});
		expect(out.providers.map((p) => p.id)).toEqual(["openrouter"]);
		expect(out.settingsPath).toBe("x");
	});
	it("also drops the sign-in-only providers and keeps API-key ones", () => {
		const out = withoutClineAccountProviders({
			providers: [
				{ id: "openrouter" },
				{ id: "openai-codex" },
				{ id: "oca" },
				{ id: "anthropic" },
				{ id: "openai-native" },
			],
		});
		expect(out.providers.map((p) => p.id)).toEqual([
			"openrouter",
			"anthropic",
			"openai-native",
		]);
	});
});
