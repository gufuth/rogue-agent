import { describe, expect, it } from "vitest";
import { telemetryView } from "./rogue-telemetry-view";

describe("telemetryView", () => {
	it("reads as opted out by default, because nothing is sent without the env switch", () => {
		const view = telemetryView({ telemetryOptOut: false, other: 1 }, {});
		expect(view.telemetryOptOut).toBe(true);
		expect(view.telemetryAvailable).toBe(false);
		expect(view.other).toBe(1);
	});
	it("follows the stored flag when the env switch is on", () => {
		expect(
			telemetryView({ telemetryOptOut: false }, { ROGUE_AGENT_TELEMETRY: "1" })
				.telemetryOptOut,
		).toBe(false);
		expect(
			telemetryView({ telemetryOptOut: true }, { ROGUE_AGENT_TELEMETRY: "1" })
				.telemetryOptOut,
		).toBe(true);
	});
	it("any other value of the env switch counts as off", () => {
		expect(
			telemetryView({ telemetryOptOut: false }, { ROGUE_AGENT_TELEMETRY: "true" })
				.telemetryAvailable,
		).toBe(false);
	});
});
