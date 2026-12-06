import { describe, expect, it } from "vitest";
import {
	CORE_PROFILES,
	DEFAULT_PROFILE_ID,
	formatPresetPrice,
	MODEL_PROFILES,
	QUALITY_PRESET_PROFILES,
} from "./model-profiles";
import { candidatesFor } from "./routing/takeover";

describe("quality presets", () => {
	it("are Best, Balanced, Budget with exact OpenRouter ids and a price line", () => {
		expect(QUALITY_PRESET_PROFILES.map((p) => p.preset)).toEqual([
			"best",
			"balanced",
			"budget",
		]);
		expect(QUALITY_PRESET_PROFILES.map((p) => p.openRouterModelId)).toEqual([
			"anthropic/claude-sonnet-5.5",
			"deepseek/deepseek-v4.1-flash",
			"xiaomi/mimo-v2.6-flash",
		]);
		expect(formatPresetPrice(QUALITY_PRESET_PROFILES[0])).toBe(
			"$2 in / $10 out per million tokens",
		);
	});
	it("do not change the app default and stay out of the three-model list", () => {
		expect(DEFAULT_PROFILE_ID).toBe("kimi-main");
		expect(CORE_PROFILES).toHaveLength(3);
		expect(MODEL_PROFILES).toHaveLength(6);
	});
	it("never trigger automatic takeover to another model", () => {
		expect(
			candidatesFor({ currentModelId: "xiaomi/mimo-v2.6-flash" }),
		).toEqual([]);
	});
});
