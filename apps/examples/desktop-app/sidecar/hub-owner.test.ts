import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	claimHubOwnership,
	decideHubOwnership,
	envFingerprint,
	hubOwnerMarkerPath,
	readHubOwnerMarker,
	reconcileHubOwnership,
	releaseHubOwnership,
	writeHubOwnerMarker,
} from "./hub-owner";

const GOOD_ENV = {
	Path: "C:\\Windows\\System32;C:\\Windows\\System32\\WindowsPowerShell\\v1.0;C:\\Python312",
	PATHEXT: ".EXE;.CMD",
};
const POOR_ENV = { Path: "C:\\Windows\\System32;C:\\Python312", PATHEXT: ".EXE;.CMD" };

let dir: string;
let markerPath: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "hub-owner-"));
	markerPath = hubOwnerMarkerPath(dir);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("envFingerprint", () => {
	it("ignores order, case and trailing slashes", () => {
		const a = envFingerprint({ PATH: "C:\\A\\;c:\\b" }, "win32");
		const b = envFingerprint({ Path: "C:\\B;c:\\a" }, "win32");
		expect(a).toBe(b);
	});
	it("changes when powershell leaves PATH", () => {
		expect(envFingerprint(GOOD_ENV, "win32")).not.toBe(
			envFingerprint(POOR_ENV, "win32"),
		);
	});
});

describe("decideHubOwnership", () => {
	const base = {
		hubPid: 100,
		hubAlive: true,
		selfPid: 1,
		isPidAlive: () => false,
		fingerprint: "fp-now",
		hubBusy: false,
	};
	const marker = (over: Partial<{ ownerPid: number; hubPid: number; envFingerprint: string }> = {}) => ({
		ownerPid: 50,
		hubPid: 100,
		envFingerprint: "fp-now",
		startedAt: "",
		...over,
	});

	it("does nothing when no daemon runs", () => {
		expect(decideHubOwnership({ ...base, marker: undefined, hubAlive: false }).action).toBe("none");
		expect(decideHubOwnership({ ...base, marker: undefined, hubPid: undefined }).action).toBe("none");
	});
	it("keeps a daemon this instance owns", () => {
		expect(decideHubOwnership({ ...base, marker: marker({ ownerPid: 1 }) }).action).toBe("keep");
	});
	it("never replaces a daemon owned by another running app instance", () => {
		const d = decideHubOwnership({ ...base, marker: marker(), isPidAlive: (pid) => pid === 50 });
		expect(d.action).toBe("keep");
		expect(d.reason).toContain("another running app instance");
	});
	it("replaces a daemon whose owner exited, allowing a force kill", () => {
		const d = decideHubOwnership({ ...base, marker: marker() });
		expect(d).toMatchObject({ action: "replace", forceKillAllowed: true });
	});
	it("replaces a daemon with a mismatched environment after its owner exited", () => {
		const d = decideHubOwnership({ ...base, marker: marker({ envFingerprint: "fp-old" }) });
		expect(d.action).toBe("replace");
		expect(d.reason).toContain("different environment");
	});
	it("replaces an unmarked daemon but forbids a force kill", () => {
		const d = decideHubOwnership({ ...base, marker: undefined });
		expect(d).toMatchObject({ action: "replace", forceKillAllowed: false });
	});
	it("treats a marker for a different daemon pid as unowned", () => {
		const d = decideHubOwnership({ ...base, marker: marker({ hubPid: 999 }) });
		expect(d).toMatchObject({ action: "replace", forceKillAllowed: false });
	});
	it("leaves a busy daemon running", () => {
		expect(decideHubOwnership({ ...base, marker: undefined, hubBusy: true }).action).toBe("keep");
	});
});

describe("reconcileHubOwnership", () => {
	function deps(over: Partial<Parameters<typeof reconcileHubOwnership>[0]> = {}) {
		const alive = new Set([100]);
		return {
			markerPath,
			selfPid: 1,
			env: GOOD_ENV,
			platform: "win32" as const,
			readDiscoveryPid: async () => 100,
			isPidAlive: (pid: number) => alive.has(pid),
			hasLiveSessions: async () => false,
			stopHub: vi.fn(async () => {
				alive.delete(100);
				return true;
			}),
			killPid: vi.fn(),
			log: vi.fn(),
			...over,
		};
	}

	it("stops an orphaned daemon from a poor environment and clears its marker", async () => {
		writeHubOwnerMarker(markerPath, {
			ownerPid: 50,
			hubPid: 100,
			envFingerprint: envFingerprint(POOR_ENV, "win32"),
			startedAt: "",
		});
		const d = deps();
		const result = await reconcileHubOwnership(d);
		expect(result.replaced).toBe(true);
		expect(d.stopHub).toHaveBeenCalledTimes(1);
		expect(d.killPid).not.toHaveBeenCalled();
		expect(existsSync(markerPath)).toBe(false);
	});

	it("force-kills only the pid the marker names, and only after a graceful stop fails", async () => {
		writeHubOwnerMarker(markerPath, { ownerPid: 50, hubPid: 100, envFingerprint: "x", startedAt: "" });
		const alive = new Set([100]);
		const d = deps({
			isPidAlive: (pid) => alive.has(pid),
			stopHub: vi.fn(async () => false),
			killPid: vi.fn((pid: number) => alive.delete(pid)),
		});
		const result = await reconcileHubOwnership(d);
		expect(d.killPid).toHaveBeenCalledWith(100);
		expect(result.replaced).toBe(true);
	});

	it("does not force-kill an unmarked daemon when the graceful stop fails", async () => {
		const d = deps({ stopHub: vi.fn(async () => false) });
		const result = await reconcileHubOwnership(d);
		expect(d.killPid).not.toHaveBeenCalled();
		expect(result.replaced).toBe(false);
	});

	it("leaves another running instance's daemon alone", async () => {
		writeHubOwnerMarker(markerPath, { ownerPid: 50, hubPid: 100, envFingerprint: "x", startedAt: "" });
		const d = deps({ isPidAlive: (pid) => pid === 100 || pid === 50 });
		const result = await reconcileHubOwnership(d);
		expect(result.decision.action).toBe("keep");
		expect(d.stopHub).not.toHaveBeenCalled();
	});

	it("does nothing when no daemon is recorded", async () => {
		const d = deps({ readDiscoveryPid: async () => undefined });
		const result = await reconcileHubOwnership(d);
		expect(result.decision.action).toBe("none");
		expect(d.stopHub).not.toHaveBeenCalled();
	});
});

describe("claim and release", () => {
	it("claims the running daemon, then stops it on release", async () => {
		const marker = await claimHubOwnership({
			markerPath,
			selfPid: 7,
			env: GOOD_ENV,
			platform: "win32",
			readDiscoveryPid: async () => 100,
		});
		expect(marker).toMatchObject({ ownerPid: 7, hubPid: 100 });
		expect(readHubOwnerMarker(markerPath)?.envFingerprint).toBe(envFingerprint(GOOD_ENV, "win32"));

		const stopHub = vi.fn(async () => true);
		const outcome = await releaseHubOwnership({
			markerPath,
			selfPid: 7,
			hasLiveSessions: async () => false,
			stopHub,
			log: vi.fn(),
		});
		expect(outcome).toBe("stopped");
		expect(stopHub).toHaveBeenCalledTimes(1);
		expect(existsSync(markerPath)).toBe(false);
	});

	it("adopting a daemon keeps the fingerprint it started with", async () => {
		writeHubOwnerMarker(markerPath, { ownerPid: 5, hubPid: 100, envFingerprint: "original", startedAt: "" });
		const marker = await claimHubOwnership({
			markerPath, selfPid: 7, env: GOOD_ENV, platform: "win32", readDiscoveryPid: async () => 100,
		});
		expect(marker?.envFingerprint).toBe("original");
		expect(marker?.ownerPid).toBe(7);
	});

	it("never stops a daemon it does not own", async () => {
		writeHubOwnerMarker(markerPath, { ownerPid: 8, hubPid: 100, envFingerprint: "x", startedAt: "" });
		const stopHub = vi.fn(async () => true);
		expect(
			await releaseHubOwnership({ markerPath, selfPid: 7, hasLiveSessions: async () => false, stopHub, log: vi.fn() }),
		).toBe("not-owner");
		expect(stopHub).not.toHaveBeenCalled();
	});

	it("keeps a daemon that still has live sessions", async () => {
		await claimHubOwnership({ markerPath, selfPid: 7, env: GOOD_ENV, platform: "win32", readDiscoveryPid: async () => 100 });
		const stopHub = vi.fn(async () => true);
		expect(
			await releaseHubOwnership({ markerPath, selfPid: 7, hasLiveSessions: async () => true, stopHub, log: vi.fn() }),
		).toBe("kept");
		expect(stopHub).not.toHaveBeenCalled();
	});
});
