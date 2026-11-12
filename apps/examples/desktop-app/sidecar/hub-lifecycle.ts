import { execFile } from "node:child_process";
import {
	hubHasLiveSessions,
	readHubDiscovery,
	resolveClineDataDir,
	resolveProductionHubOwnerContext,
	resolveSharedHubOwnerContext,
} from "@cline/core";
import { resolveClineBuildEnv } from "@cline/shared";
import {
	claimHubOwnership,
	hubOwnerMarkerPath,
	reconcileHubOwnership,
	releaseHubOwnership,
} from "./hub-owner";

type Log = (message: string, details?: Record<string, unknown>) => void;

function isPidAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException)?.code === "EPERM";
	}
}

/** Same owner context the bundled CLI's `hub ensure` and `hub stop` use. */
function discoveryPath(): string {
	return (
		resolveClineBuildEnv() === "production"
			? resolveProductionHubOwnerContext()
			: resolveSharedHubOwnerContext()
	).discoveryPath;
}

async function readDiscovery() {
	return await readHubDiscovery(discoveryPath()).catch(() => undefined);
}

async function readDiscoveryPid(): Promise<number | undefined> {
	return (await readDiscovery())?.pid;
}

/**
 * Wave 14: busy (true), idle (false) or unknown. The core check answers false
 * for a hub it could not reach, so an idle answer is trusted only when the hub
 * answers a plain request at all.
 */
export async function classifyHubActivity(
	busy: boolean,
	hubAnswers: () => Promise<boolean>,
): Promise<boolean | "unknown"> {
	if (busy) return true;
	return (await hubAnswers().catch(() => false)) ? false : "unknown";
}

async function hubAnswersAtAll(url: string): Promise<boolean> {
	try {
		const http = url.replace(/^ws(s?):/i, "http$1:");
		await fetch(http, { signal: AbortSignal.timeout(2_000) });
		return true;
	} catch {
		return false;
	}
}

async function hasLiveSessions(): Promise<boolean | "unknown"> {
	const record = await readDiscovery();
	// A record without an address cannot be asked: unknown, not idle.
	if (!record?.url) return "unknown";
	const busy = await hubHasLiveSessions(record);
	return await classifyHubActivity(busy, () => hubAnswersAtAll(record.url));
}

function stopHubWithCli(
	cliPath: string | undefined,
	timeoutMs: number,
): () => Promise<boolean> {
	return () =>
		new Promise((resolve) => {
			if (!cliPath) {
				resolve(false);
				return;
			}
			execFile(
				cliPath,
				["hub", "stop"],
				{ timeout: timeoutMs, windowsHide: true, env: { ...process.env, CLINE_NO_AUTO_UPDATE: "1" } },
				(error) => resolve(!error),
			);
		});
}

function markerPath(): string {
	return hubOwnerMarkerPath(resolveClineDataDir());
}

/** Before the app starts its Hub: replace a stale, orphaned or wrong-environment daemon. */
export async function reconcileDesktopHub(cliPath: string | undefined, log: Log) {
	return await reconcileHubOwnership({
		markerPath: markerPath(),
		selfPid: process.pid,
		env: process.env,
		readDiscoveryPid,
		isPidAlive,
		hasLiveSessions,
		stopHub: stopHubWithCli(cliPath, 10_000),
		killPid: (pid) => process.kill(pid),
		log,
	});
}

/** After the Hub is up: record this app instance as its owner. */
export async function claimDesktopHub() {
	return await claimHubOwnership({
		markerPath: markerPath(),
		selfPid: process.pid,
		env: process.env,
		readDiscoveryPid,
		isPidAlive,
	});
}

/** On a graceful exit: stop the daemon this instance owns. */
export async function releaseDesktopHub(cliPath: string | undefined, log: Log) {
	return await releaseHubOwnership({
		markerPath: markerPath(),
		selfPid: process.pid,
		hasLiveSessions,
		// Inside the sidecar's 5s exit budget.
		stopHub: stopHubWithCli(cliPath, 3_500),
		log,
	});
}
