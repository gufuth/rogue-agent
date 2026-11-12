import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Ownership record for the shared Hub daemon this app started.
 *
 * The daemon is a detached process that outlives its launcher and keeps the
 * environment it was started with. Without a record of who started it, a later
 * launch (possibly from a different environment) silently reuses a daemon whose
 * PATH may be missing powershell or python, and every agent command fails.
 * Only a daemon this file positively identifies as ours is ever stopped by the
 * app; an unmarked or foreign daemon is left alone unless it is idle.
 */
export interface HubOwnerMarker {
	/** Sidecar process that started or adopted the daemon. */
	ownerPid: number;
	/** Pid recorded in the Hub discovery file when the marker was written. */
	hubPid: number;
	/** Fingerprint of the PATH the daemon was started with. */
	envFingerprint: string;
	startedAt: string;
}

export const HUB_OWNER_MARKER_FILE = "rogue-hub-owner.json";

export function hubOwnerMarkerPath(dataDir: string): string {
	return join(dataDir, "locks", "hub", HUB_OWNER_MARKER_FILE);
}

/**
 * Stable fingerprint of the parts of an environment that decide whether shell
 * tools resolve: the PATH entries (order-insensitive, case-insensitive, trailing
 * slashes ignored) and PATHEXT.
 */
export function envFingerprint(
	env: Record<string, string | undefined>,
	platform: NodeJS.Platform = process.platform,
): string {
	const pathKey =
		Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
	const separator = platform === "win32" ? ";" : ":";
	const entries = (env[pathKey] ?? "")
		.split(separator)
		.map((entry) => entry.trim().replace(/[\\/]+$/, "").toLowerCase())
		.filter(Boolean);
	const unique = [...new Set(entries)].sort();
	return createHash("sha256")
		.update(unique.join("\n"))
		.update("\0")
		.update((env.PATHEXT ?? "").toLowerCase())
		.digest("hex")
		.slice(0, 16);
}

export function readHubOwnerMarker(path: string): HubOwnerMarker | undefined {
	try {
		const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<HubOwnerMarker>;
		if (
			typeof parsed.ownerPid === "number" &&
			typeof parsed.hubPid === "number" &&
			typeof parsed.envFingerprint === "string"
		) {
			return {
				ownerPid: parsed.ownerPid,
				hubPid: parsed.hubPid,
				envFingerprint: parsed.envFingerprint,
				startedAt: typeof parsed.startedAt === "string" ? parsed.startedAt : "",
			};
		}
	} catch {
		// Missing or torn marker: treated as unowned.
	}
	return undefined;
}

export function writeHubOwnerMarker(path: string, marker: HubOwnerMarker): void {
	mkdirSync(dirname(path), { recursive: true });
	const temp = `${path}.${process.pid}.tmp`;
	writeFileSync(temp, JSON.stringify(marker), "utf8");
	renameSync(temp, path);
}

export function removeHubOwnerMarker(path: string): void {
	rmSync(path, { force: true });
}

export type HubOwnershipDecision =
	| { action: "none"; reason: string }
	| { action: "keep"; reason: string }
	| { action: "replace"; reason: string; forceKillAllowed: boolean };

export interface HubOwnershipInput {
	marker: HubOwnerMarker | undefined;
	/** Pid from the Hub discovery record, if a daemon is recorded. */
	hubPid: number | undefined;
	hubAlive: boolean;
	selfPid: number;
	isPidAlive: (pid: number) => boolean;
	fingerprint: string;
	/** True when the daemon reports live sessions (answers false when unreachable). */
	hubBusy: boolean;
}

/**
 * Decide what to do with the daemon found at startup.
 *
 * Replacement is only ever for a daemon that is idle, and a hard kill is only
 * ever allowed for a daemon the marker identifies as ours.
 */
export function decideHubOwnership(input: HubOwnershipInput): HubOwnershipDecision {
	const { marker, hubPid, hubAlive } = input;
	if (!hubPid || !hubAlive) {
		return { action: "none", reason: "no live hub daemon recorded" };
	}
	const markerMatches = marker !== undefined && marker.hubPid === hubPid;
	if (markerMatches && marker.ownerPid === input.selfPid) {
		return { action: "keep", reason: "hub already owned by this app instance" };
	}
	if (markerMatches && input.isPidAlive(marker.ownerPid)) {
		return {
			action: "keep",
			reason: `hub owned by another running app instance (pid ${marker.ownerPid})`,
		};
	}
	const mismatch = markerMatches && marker.envFingerprint !== input.fingerprint;
	const why = markerMatches
		? mismatch
			? "hub was started by an app instance that has exited, with a different environment"
			: "hub was left behind by an app instance that has exited"
		: "hub daemon has no ownership record (started before this app tracked it)";
	if (input.hubBusy) {
		return {
			action: "keep",
			reason: `${why}, but it is serving live sessions, so it was left running`,
		};
	}
	return { action: "replace", reason: why, forceKillAllowed: markerMatches };
}

export interface ReconcileDeps {
	markerPath: string;
	selfPid: number;
	env: Record<string, string | undefined>;
	platform?: NodeJS.Platform;
	readDiscoveryPid: () => Promise<number | undefined>;
	isPidAlive: (pid: number) => boolean;
	/** Wave 14: "unknown" (could not be asked) is never treated as idle. */
	hasLiveSessions: () => Promise<boolean | "unknown">;
	/** Graceful stop through the bundled CLI (`hub stop`). Resolves true when the hub is gone. */
	stopHub: () => Promise<boolean>;
	/** Last resort, only called for a daemon the marker identifies as ours. */
	killPid: (pid: number) => void;
	log: (message: string, details?: Record<string, unknown>) => void;
}

export interface ReconcileResult {
	decision: HubOwnershipDecision;
	replaced: boolean;
}

export async function reconcileHubOwnership(
	deps: ReconcileDeps,
): Promise<ReconcileResult> {
	const hubPid = await deps.readDiscoveryPid();
	const hubAlive = hubPid !== undefined && deps.isPidAlive(hubPid);
	const marker = readHubOwnerMarker(deps.markerPath);
	const fingerprint = envFingerprint(deps.env, deps.platform);
	const hubBusy =
		hubAlive && !(marker?.ownerPid === deps.selfPid)
			? // Unknown counts as busy: a hub that cannot be asked is not proven idle.
				(await deps.hasLiveSessions().catch(() => "unknown" as const)) !== false
			: false;
	const decision = decideHubOwnership({
		marker,
		hubPid,
		hubAlive,
		selfPid: deps.selfPid,
		isPidAlive: deps.isPidAlive,
		fingerprint,
		hubBusy,
	});
	deps.log("Hub ownership check", { action: decision.action, reason: decision.reason, hubPid });
	if (decision.action !== "replace" || hubPid === undefined) {
		return { decision, replaced: false };
	}
	let gone = await deps.stopHub().catch(() => false);
	if (!gone && decision.forceKillAllowed && deps.isPidAlive(hubPid)) {
		try {
			deps.killPid(hubPid);
		} catch {
			// fall through to the liveness check below
		}
		gone = !deps.isPidAlive(hubPid);
	}
	if (gone) {
		removeHubOwnerMarker(deps.markerPath);
	}
	deps.log(gone ? "Replaced stale hub daemon" : "Could not stop stale hub daemon", { hubPid });
	return { decision, replaced: gone };
}

export interface ClaimDeps {
	markerPath: string;
	selfPid: number;
	env: Record<string, string | undefined>;
	platform?: NodeJS.Platform;
	readDiscoveryPid: () => Promise<number | undefined>;
	/** Needed to tell a live owner from one that has exited. */
	isPidAlive?: (pid: number) => boolean;
	now?: () => Date;
}

/** Record this app instance as the owner of whichever daemon is now running. */
export async function claimHubOwnership(deps: ClaimDeps): Promise<HubOwnerMarker | undefined> {
	const hubPid = await deps.readDiscoveryPid();
	if (hubPid === undefined) return undefined;
	const existing = readHubOwnerMarker(deps.markerPath);
	// Wave 11: never overwrite the marker of an owner that is still running.
	// The real caller always passes isPidAlive; a caller that cannot check keeps
	// the earlier behaviour (adopt).
	if (
		existing &&
		existing.hubPid === hubPid &&
		existing.ownerPid !== deps.selfPid &&
		deps.isPidAlive?.(existing.ownerPid) === true
	) {
		return existing;
	}
	const fingerprint = envFingerprint(deps.env, deps.platform);
	const marker: HubOwnerMarker = {
		ownerPid: deps.selfPid,
		hubPid,
		// A daemon we adopted keeps the fingerprint it was started with.
		envFingerprint:
			existing && existing.hubPid === hubPid ? existing.envFingerprint : fingerprint,
		startedAt: (deps.now?.() ?? new Date()).toISOString(),
	};
	writeHubOwnerMarker(deps.markerPath, marker);
	return marker;
}

export interface ReleaseDeps {
	markerPath: string;
	selfPid: number;
	hasLiveSessions: () => Promise<boolean | "unknown">;
	stopHub: () => Promise<boolean>;
	log: (message: string, details?: Record<string, unknown>) => void;
}

/**
 * On app exit, stop the daemon this instance owns unless something else is
 * still using it. Never touches a daemon owned by another instance or unowned.
 */
export async function releaseHubOwnership(deps: ReleaseDeps): Promise<"stopped" | "kept" | "not-owner"> {
	const marker = readHubOwnerMarker(deps.markerPath);
	if (!marker || marker.ownerPid !== deps.selfPid) return "not-owner";
	const activity = await deps.hasLiveSessions().catch(() => "unknown" as const);
	if (activity !== false) {
		deps.log(
			activity === "unknown"
				? "Hub left running: its sessions could not be checked"
				: "Hub left running: it still has live sessions",
			{ hubPid: marker.hubPid },
		);
		return "kept";
	}
	const stopped = await deps.stopHub().catch(() => false);
	if (stopped) removeHubOwnerMarker(deps.markerPath);
	deps.log(stopped ? "Stopped hub daemon on exit" : "Hub daemon did not stop on exit", {
		hubPid: marker.hubPid,
	});
	return stopped ? "stopped" : "kept";
}
