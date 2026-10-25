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

async function hasLiveSessions(): Promise<boolean> {
	const record = await readDiscovery();
	return record?.url ? await hubHasLiveSessions(record) : false;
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
