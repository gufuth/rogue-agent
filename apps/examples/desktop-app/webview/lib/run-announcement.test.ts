import { describe, expect, it } from "vitest";
import { runAnnouncement } from "./run-announcement";

describe("runAnnouncement", () => {
	it("says Working once when a run starts, not on every status tick", () => {
		expect(runAnnouncement("idle", "starting")).toBe("Working");
		expect(runAnnouncement("starting", "running")).toBeNull();
		expect(runAnnouncement("running", "running")).toBeNull();
	});
	it("says Finished or Stopped when the run ends", () => {
		expect(runAnnouncement("running", "idle")).toBe("Finished");
		expect(runAnnouncement("running", "error")).toBe("Stopped with an error");
		expect(runAnnouncement("stopping", "aborted")).toBe("Stopped");
	});
	it("is silent on first render", () => {
		expect(runAnnouncement(null, "idle")).toBeNull();
	});
});
