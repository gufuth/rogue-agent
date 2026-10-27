/**
 * Background commands the agent left running (Rogue Agent).
 *
 * Two kinds end up running after their tool call returned:
 *
 * - "detached": a command the user let keep running ("proceed while
 *   running"); its output goes on into a log file.
 * - "left-running": a command whose shell finished but which started a
 *   process that kept going (`Start-Process`, `cmd /c start`, `cmd &`, a dev
 *   server launched in the background). Nothing captures its output.
 *
 * Each one is recorded as a folder under the temp directory holding an
 * active-command.json marker with the pid and the kernel start token of that
 * pid. The token makes the record safe against pid reuse: a listed process is
 * only reported, and only ever stopped, while the same process generation is
 * alive. The startup reaper in bash.ts retires markers whose process is gone.
 */
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { killTreeWithHelper } from "./windows-kill-tree";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
	type ProcessStartTokenProbeResult,
	probeProcessStartTokenAsync,
} from "../../../runtime/process-start-token";

export const DETACHED_LOG_DIRECTORY_PREFIX = "cline-command-";
export const DETACHED_LOG_FILENAME = "output.log";
export const DETACHED_LOG_ACTIVE_COMMAND_FILENAME = "active-command.json";
export const DETACHED_LOG_COMPLETED_FILENAME = "completed-at";
const MAX_LABEL_CHARS = 500;
const CHILD_LOOKUP_TIMEOUT_MS = 5_000;

export type BackgroundCommandKind = "detached" | "left-running";

/** Extra fields a marker may carry. Old markers without them stay valid. */
export type BackgroundCommandDetails = {
	label?: string;
	cwd?: string;
	sessionId?: string;
	kind?: BackgroundCommandKind;
};

export type BackgroundCommand = {
	/** Marker folder name: the id to stop it by. */
	id: string;
	pid: number;
	kind: BackgroundCommandKind;
	label: string;
	cwd?: string;
	sessionId?: string;
	startedAtMs: number;
	logPath: string;
};

type Probe = (pid: number) => Promise<ProcessStartTokenProbeResult>;

export function clampCommandLabel(label: string | undefined): string | undefined {
	const trimmed = label?.replace(/\s+/g, " ").trim();
	if (!trimmed) return undefined;
	return trimmed.length > MAX_LABEL_CHARS
		? `${trimmed.slice(0, MAX_LABEL_CHARS - 3)}...`
		: trimmed;
}

const BACKGROUND_LAUNCH_HINT =
	/\bStart-Process\b|\bStart-Job\b|(^|[\s;&|(])start(\s+\/b)?\s+["']?\S|\bnohup\b|\bdisown\b|\bsetsid\b|&\s*$|&\s*(;|\n)/im;

/** True when a finished command reads like it launched something that keeps running. */
export function looksLikeBackgroundLaunch(label: string | undefined): boolean {
	return Boolean(label && BACKGROUND_LAUNCH_HINT.test(label));
}

type ParsedMarker = BackgroundCommandDetails & {
	version: 1;
	pid: number;
	processStartToken: string;
	detachedAtMs: number;
};

function parseMarker(text: string): ParsedMarker | undefined {
	try {
		const marker = JSON.parse(text) as Partial<ParsedMarker>;
		if (
			marker.version !== 1 ||
			!Number.isSafeInteger(marker.pid) ||
			(marker.pid ?? 0) <= 0 ||
			typeof marker.processStartToken !== "string" ||
			!marker.processStartToken ||
			typeof marker.detachedAtMs !== "number"
		) {
			return undefined;
		}
		return marker as ParsedMarker;
	} catch {
		return undefined;
	}
}

async function readLiveMarker(
	directory: string,
	probe: Probe,
): Promise<ParsedMarker | undefined> {
	let text: string;
	try {
		text = await readFile(join(directory, DETACHED_LOG_ACTIVE_COMMAND_FILENAME), "utf8");
	} catch {
		return undefined;
	}
	const marker = parseMarker(text);
	if (!marker) return undefined;
	let result: ProcessStartTokenProbeResult;
	try {
		result = await probe(marker.pid);
	} catch {
		return undefined;
	}
	return result.status === "found" && result.token === marker.processStartToken
		? marker
		: undefined;
}

/** Every background command whose exact process is still alive. */
export async function listBackgroundCommands(
	options: { tempDirectory?: string; probe?: Probe } = {},
): Promise<BackgroundCommand[]> {
	const root = options.tempDirectory ?? tmpdir();
	const probe = options.probe ?? probeProcessStartTokenAsync;
	let names: string[];
	try {
		names = (await readdir(root, { withFileTypes: true }))
			.filter(
				(entry) =>
					entry.isDirectory() &&
					entry.name.startsWith(DETACHED_LOG_DIRECTORY_PREFIX),
			)
			.map((entry) => entry.name);
	} catch {
		return [];
	}
	const found = await Promise.all(
		names.map(async (name): Promise<BackgroundCommand | undefined> => {
			const directory = join(root, name);
			const marker = await readLiveMarker(directory, probe);
			if (!marker) return undefined;
			return {
				id: name,
				pid: marker.pid,
				kind: marker.kind ?? "detached",
				label: marker.label ?? `Process ${marker.pid}`,
				cwd: marker.cwd,
				sessionId: marker.sessionId,
				startedAtMs: marker.detachedAtMs,
				logPath: join(directory, DETACHED_LOG_FILENAME),
			};
		}),
	);
	return found
		.filter((item): item is BackgroundCommand => Boolean(item))
		.sort((a, b) => a.startedAtMs - b.startedAtMs);
}

async function killTree(pid: number): Promise<void> {
	if (process.platform === "win32" && (await killTreeWithHelper(pid))) return;
	return new Promise((resolve) => {
		if (process.platform === "win32") {
			const killer = spawn("taskkill.exe", ["/PID", String(pid), "/T", "/F"], {
				stdio: "ignore",
				windowsHide: true,
			});
			const watchdog = setTimeout(() => {
				killer.kill();
				resolve();
			}, CHILD_LOOKUP_TIMEOUT_MS);
			killer.once("error", () => {
				clearTimeout(watchdog);
				resolve();
			});
			killer.once("close", () => {
				clearTimeout(watchdog);
				resolve();
			});
			return;
		}
		try {
			process.kill(-pid, "SIGTERM");
		} catch {
			try {
				process.kill(pid, "SIGTERM");
			} catch {
				// already gone
			}
		}
		resolve();
	});
}

/**
 * Stops one listed background command and everything it started. Refuses
 * unless the recorded process generation is still the one running, so a
 * reused pid is never touched.
 */
export async function stopBackgroundCommand(
	id: string,
	options: { tempDirectory?: string; probe?: Probe } = {},
): Promise<{ stopped: boolean; reason?: string }> {
	if (
		basename(id) !== id ||
		!id.startsWith(DETACHED_LOG_DIRECTORY_PREFIX)
	) {
		return { stopped: false, reason: "Not a background command id." };
	}
	const directory = join(options.tempDirectory ?? tmpdir(), id);
	const probe = options.probe ?? probeProcessStartTokenAsync;
	const marker = await readLiveMarker(directory, probe);
	if (!marker) {
		return { stopped: false, reason: "It is not running anymore." };
	}
	await killTree(marker.pid);
	const after = await probe(marker.pid).catch(
		(): ProcessStartTokenProbeResult => ({ status: "unavailable" }),
	);
	const stillRunning =
		after.status === "found" && after.token === marker.processStartToken;
	if (stillRunning) {
		return { stopped: false, reason: "It did not stop. Try again." };
	}
	await writeFile(join(directory, DETACHED_LOG_COMPLETED_FILENAME), String(Date.now())).catch(
		() => undefined,
	);
	await rm(join(directory, DETACHED_LOG_ACTIVE_COMMAND_FILENAME), { force: true }).catch(
		() => undefined,
	);
	return { stopped: true };
}

/** Live processes whose parent was `parentPid` (Windows) or in its process group. */
export function findChildProcesses(parentPid: number): Promise<number[]> {
	return new Promise((resolve) => {
		const isWindows = process.platform === "win32";
		const file = isWindows ? "powershell.exe" : "ps";
		const args = isWindows
			? [
					"-NoLogo",
					"-NoProfile",
					"-NonInteractive",
					"-Command",
					`Get-CimInstance Win32_Process -Filter "ParentProcessId=${parentPid}" | ForEach-Object { $_.ProcessId }`,
				]
			: ["-A", "-o", "pid=,pgid="];
		execFile(
			file,
			args,
			{ encoding: "utf8", timeout: CHILD_LOOKUP_TIMEOUT_MS, windowsHide: true },
			(error, stdout) => {
				if (error || typeof stdout !== "string") return resolve([]);
				const pids = isWindows
					? stdout.split(/\r?\n/).map((line) => Number(line.trim()))
					: stdout
							.split(/\r?\n/)
							.map((line) => line.trim().split(/\s+/).map(Number))
							.filter(([, pgid]) => pgid === parentPid)
							.map(([pid]) => pid);
				resolve(
					pids.filter(
						(pid) =>
							Number.isSafeInteger(pid) &&
							pid > 0 &&
							pid !== parentPid &&
							pid !== process.pid,
					),
				);
			},
		);
	});
}

function writeMarkerFolder(marker: ParsedMarker & { executionId: string }, note: string) {
	const directory = mkdtempSync(join(tmpdir(), DETACHED_LOG_DIRECTORY_PREFIX));
	writeFileSync(join(directory, DETACHED_LOG_FILENAME), note, "utf8");
	const target = join(directory, DETACHED_LOG_ACTIVE_COMMAND_FILENAME);
	const temporary = `${target}.${randomUUID()}.tmp`;
	writeFileSync(temporary, `${JSON.stringify(marker)}\n`, "utf8");
	try {
		renameSync(temporary, target);
	} finally {
		rmSync(temporary, { force: true });
	}
}

/**
 * After a command's shell exited while processes it started still hold its
 * output open, record those processes so the app can list and stop them.
 */
export async function recordLeftRunningChildren(
	shellPid: number,
	details: Omit<BackgroundCommandDetails, "kind">,
	probe: Probe = probeProcessStartTokenAsync,
): Promise<number> {
	const children = await findChildProcesses(shellPid);
	let recorded = 0;
	for (const pid of children) {
		const result = await probe(pid).catch(
			(): ProcessStartTokenProbeResult => ({ status: "unavailable" }),
		);
		if (result.status !== "found") continue;
		try {
			writeMarkerFolder(
				{
					version: 1,
					executionId: randomUUID(),
					pid,
					processStartToken: result.token,
					detachedAtMs: Date.now(),
					kind: "left-running",
					label: details.label,
					cwd: details.cwd,
					sessionId: details.sessionId,
				},
				"[Started in the background by a command that already finished. Its output is not captured.]\n",
			);
			recorded += 1;
		} catch {
			// Best effort: a missing record only means it is not listed.
		}
	}
	return recorded;
}
