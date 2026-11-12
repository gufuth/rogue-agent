// Wave 14, item 11: "the hub could not be asked" is not "the hub is idle".
// An unknown state never leads to a replace, a kill or a stop request.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
	reconcileHubOwnership,
	releaseHubOwnership,
	writeHubOwnerMarker,
} from "./hub-owner";
import { classifyHubActivity } from "./hub-lifecycle";

const dir = mkdtempSync(join(tmpdir(), "ra-hub-unknown-"));

describe("wave 14: unknown hub state", () => {
	it("startup does not replace or kill a hub it could not ask", async () => {
		const markerPath = join(dir, "a.json");
		writeHubOwnerMarker(markerPath, {
			ownerPid: 50,
			hubPid: 100,
			envFingerprint: "x",
			startedAt: "",
		});
		const stopHub = vi.fn(async () => true);
		const killPid = vi.fn();
		for (const answer of ["unknown", "rejects"] as const) {
			const result = await reconcileHubOwnership({
				markerPath,
				selfPid: 1,
				env: {},
				platform: "win32",
				readDiscoveryPid: async () => 100,
				isPidAlive: (pid) => pid === 100,
				hasLiveSessions:
					answer === "unknown"
						? async () => "unknown" as const
						: async () => {
								throw new Error("no answer");
							},
				stopHub,
				killPid,
				log: vi.fn(),
			});
			expect(result.replaced).toBe(false);
			expect(result.decision.action).toBe("keep");
		}
		expect(stopHub).not.toHaveBeenCalled();
		expect(killPid).not.toHaveBeenCalled();
	});

	it("exit does not ask a hub to stop when it could not be asked about sessions", async () => {
		const markerPath = join(dir, "b.json");
		writeHubOwnerMarker(markerPath, {
			ownerPid: 7,
			hubPid: 100,
			envFingerprint: "x",
			startedAt: "",
		});
		const stopHub = vi.fn(async () => true);
		const outcome = await releaseHubOwnership({
			markerPath,
			selfPid: 7,
			hasLiveSessions: async () => "unknown" as const,
			stopHub,
			log: vi.fn(),
		});
		expect(outcome).toBe("kept");
		expect(stopHub).not.toHaveBeenCalled();
	});

	it("busy, idle and unknown are told apart", async () => {
		expect(await classifyHubActivity(true, async () => false)).toBe(true);
		expect(await classifyHubActivity(false, async () => true)).toBe(false);
		expect(await classifyHubActivity(false, async () => false)).toBe("unknown");
	});
});
