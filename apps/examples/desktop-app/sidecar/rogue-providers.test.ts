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
		expect(out.providers.map((p) => p.id)).toEqual(["openrouter", "openai-codex"]);
		expect(out.settingsPath).toBe("x");
	});
});
