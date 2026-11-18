import { describe, expect, it } from "vitest";
import { buildErrorReport } from "./run-error-text";

describe("buildErrorReport", () => {
	it("puts the plain message first, then the details", () => {
		const r = buildErrorReport("It could not reach the internet.", "ECONNRESET");
		expect(r.split("\n\n")).toEqual([
			"Rogue Agent error report",
			"It could not reach the internet.",
			"Details:\nECONNRESET",
		]);
	});
	it("omits the details block when there are none", () => {
		expect(buildErrorReport("Oops.")).toBe("Rogue Agent error report\n\nOops.");
	});
});
