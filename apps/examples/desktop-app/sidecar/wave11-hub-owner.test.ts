// Wave 11, item 8: claiming the shared Hub must not overwrite the marker of an
// owner that is still running.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	claimHubOwnership,
	hubOwnerMarkerPath,
	readHubOwnerMarker,
	writeHubOwnerMarker,
} from "./hub-owner";

const ENV = { Path: "C:\\Windows\\System32", PATHEXT: ".EXE" };

let dir: string;
let markerPath: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "wave11-hub-owner-"));
	markerPath = hubOwnerMarkerPath(dir);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const live = {
	ownerPid: 50,
	hubPid: 100,
	envFingerprint: "abc",
	startedAt: "2026-11-01T00:00:00.000Z",
};

describe("wave 11, item 8: hub ownership claim", () => {
	it("does not overwrite the marker of a live owner of the same hub", async () => {
		writeHubOwnerMarker(markerPath, live);
		const result = await claimHubOwnership({
			markerPath,
			selfPid: 7,
			env: ENV,
			platform: "win32",
			readDiscoveryPid: async () => 100,
			isPidAlive: (pid) => pid === 50,
		});
		expect(result).toEqual(live);
		expect(readHubOwnerMarker(markerPath)).toEqual(live);
	});

	it("takes over when the recorded owner has exited", async () => {
		writeHubOwnerMarker(markerPath, live);
		const result = await claimHubOwnership({
			markerPath,
			selfPid: 7,
			env: ENV,
			platform: "win32",
			readDiscoveryPid: async () => 100,
			isPidAlive: () => false,
		});
		expect(result?.ownerPid).toBe(7);
		expect(readHubOwnerMarker(markerPath)?.ownerPid).toBe(7);
	});

	it("takes the hub when the marker is for a different hub", async () => {
		writeHubOwnerMarker(markerPath, live);
		const result = await claimHubOwnership({
			markerPath,
			selfPid: 7,
			env: ENV,
			platform: "win32",
			readDiscoveryPid: async () => 200,
			isPidAlive: () => true,
		});
		expect(result?.ownerPid).toBe(7);
		expect(result?.hubPid).toBe(200);
	});

	it("refreshes its own marker", async () => {
		writeHubOwnerMarker(markerPath, { ...live, ownerPid: 7 });
		const result = await claimHubOwnership({
			markerPath,
			selfPid: 7,
			env: ENV,
			platform: "win32",
			readDiscoveryPid: async () => 100,
			isPidAlive: () => true,
		});
		expect(result?.ownerPid).toBe(7);
	});
});
