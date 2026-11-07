import { describe, expect, it } from "vitest";
import { buildPrivacyNotes } from "@/lib/privacy-notes";

describe("buildPrivacyNotes", () => {
	it("reports usage reports as off when telemetry is unavailable", () => {
		const notes = buildPrivacyNotes({ telemetryAvailable: false });
		expect(notes.find((n) => n.title === "Usage reports")?.text).toMatch(
			/^Off/,
		);
	});
	it("says when usage reports are on", () => {
		const notes = buildPrivacyNotes({ telemetryAvailable: true });
		expect(notes.find((n) => n.title === "Usage reports")?.text).toMatch(
			/^On/,
		);
	});
	it("names the provider and always covers updates and local data", () => {
		const notes = buildPrivacyNotes({
			telemetryAvailable: false,
			providerName: "OpenRouter",
		});
		expect(notes[0].title).toBe("Sent to OpenRouter");
		expect(notes.map((n) => n.title)).toEqual(
			expect.arrayContaining(["Updates", "Stays on this computer"]),
		);
	});
});
