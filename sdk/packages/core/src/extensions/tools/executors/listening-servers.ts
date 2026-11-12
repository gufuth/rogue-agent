/**
 * Servers found by the operating system, not by the tool that started them
 * (Rogue Agent).
 *
 * The shell tool records what it leaves running. A server started some other
 * way (an MCP tool, a script that starts a script) leaves no record. This
 * looks at the machine instead: any program that is listening on a network
 * port and sits below the app's own processes was started by the agent, no
 * matter which tool did it.
 */
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { killTreeWithHelper } from "./windows-kill-tree";

const LOOKUP_TIMEOUT_MS = 15_000;
const MAX_LABEL = 300;

export type ProcessRow = {
	pid: number;
	ppid: number;
	name: string;
	commandLine: string;
	created: string;
};
export type ListenerRow = { pid: number; port: number };

export type ListeningServer = {
	/** `listen-<pid>-<created>`: the created part guards against pid reuse. */
	id: string;
	pid: number;
	ports: number[];
	label: string;
	created: string;
	/** The server's own pid plus every parent above it up to the app. */
	ancestors: number[];
};

/** Pure: which listeners belong to the agent. Exported for tests. */
export function pickListeningServers(
	processes: ProcessRow[],
	listeners: ListenerRow[],
	roots: number[],
): ListeningServer[] {
	const byPid = new Map(processes.map((p) => [p.pid, p]));
	const rootSet = new Set(roots.filter((r) => r > 0));
	const found = new Map<number, ListeningServer>();
	for (const listener of listeners) {
		const own = byPid.get(listener.pid);
		if (!own || rootSet.has(own.pid)) continue;
		const chain: number[] = [];
		let cursor: ProcessRow | undefined = own;
		let belongs = false;
		for (let hops = 0; cursor && hops < 64; hops++) {
			if (chain.includes(cursor.pid)) break;
			chain.push(cursor.pid);
			if (rootSet.has(cursor.ppid)) {
				belongs = true;
				break;
			}
			cursor = byPid.get(cursor.ppid);
		}
		if (!belongs) continue;
		const known = found.get(own.pid);
		if (known) {
			if (!known.ports.includes(listener.port)) known.ports.push(listener.port);
			continue;
		}
		const command = (own.commandLine || own.name).replace(/\s+/g, " ").trim();
		found.set(own.pid, {
			id: `listen-${own.pid}-${own.created}`,
			pid: own.pid,
			ports: [listener.port],
			label: command.length > MAX_LABEL ? `${command.slice(0, MAX_LABEL - 3)}...` : command,
			created: own.created,
			ancestors: chain,
		});
	}
	return [...found.values()]
		.map((s) => ({ ...s, ports: [...s.ports].sort((a, b) => a - b) }))
		.sort((a, b) => a.pid - b.pid);
}

const SCRIPT = `
$procs = @(Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ p = [int]$_.ProcessId; pp = [int]$_.ParentProcessId; n = [string]$_.Name; c = [string]$_.CommandLine; t = if ($_.CreationDate) { [string]$_.CreationDate.ToUniversalTime().Ticks } else { '0' } } })
$listen = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | ForEach-Object { [pscustomobject]@{ p = [int]$_.OwningProcess; o = [int]$_.LocalPort } })
[pscustomobject]@{ procs = $procs; listen = $listen } | ConvertTo-Json -Compress -Depth 4
`;

function runLookup(): Promise<{ processes: ProcessRow[]; listeners: ListenerRow[] } | undefined> {
	return new Promise((resolve) => {
		execFile(
			"powershell.exe",
			["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", SCRIPT],
			{ encoding: "utf8", timeout: LOOKUP_TIMEOUT_MS, windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
			(error, stdout) => {
				if (error || typeof stdout !== "string") return resolve(undefined);
				try {
					const data = JSON.parse(stdout) as {
						procs?: Array<{ p: number; pp: number; n: string; c: string | null; t: string }>;
						listen?: Array<{ p: number; o: number }>;
					};
					const arr = <T,>(v: T[] | T | undefined): T[] => (Array.isArray(v) ? v : v ? [v] : []);
					resolve({
						processes: arr(data.procs).map((r) => ({
							pid: r.p,
							ppid: r.pp,
							name: r.n,
							commandLine: r.c ?? "",
							created: r.t,
						})),
						listeners: arr(data.listen).map((r) => ({ pid: r.p, port: r.o })),
					});
				} catch {
					resolve(undefined);
				}
			},
		);
	});
}

/** The Hub daemon runs the agent's tools; its pid is in the owner marker. */
export async function readHubPid(dataDir: string | undefined): Promise<number | undefined> {
	if (!dataDir) return undefined;
	try {
		const text = await readFile(join(dataDir, "locks", "hub", "rogue-hub-owner.json"), "utf8");
		const pid = (JSON.parse(text) as { hubPid?: number }).hubPid;
		return Number.isSafeInteger(pid) && (pid ?? 0) > 0 ? pid : undefined;
	} catch {
		return undefined;
	}
}

const CACHE_MS = 8_000;
let cache: { key: string; at: number; value: Promise<ListeningServer[]> } | undefined;

/**
 * Servers the agent left listening on a port. Empty off Windows or on error.
 * The scan costs a few seconds, so one result is shared for a short while
 * (the screen asks every 5 s); `fresh` skips the share.
 */
export async function listListeningServers(options: {
	roots: number[];
	fresh?: boolean;
}): Promise<ListeningServer[]> {
	if (process.platform !== "win32") return [];
	const key = options.roots.join(",");
	if (!options.fresh && cache && cache.key === key && Date.now() - cache.at < CACHE_MS) {
		return cache.value;
	}
	const value = (async () => {
		const lookup = await runLookup();
		return lookup ? pickListeningServers(lookup.processes, lookup.listeners, options.roots) : [];
	})();
	cache = { key, at: Date.now(), value };
	return value;
}

/** Stops one discovered server (and what it started) if it is still the same one. */
export async function stopListeningServer(
	id: string,
	options: { roots: number[] },
): Promise<{ stopped: boolean; reason?: string }> {
	if (!/^listen-\d+-\d+$/.test(id)) return { stopped: false, reason: "Not a server id." };
	const current = (await listListeningServers({ ...options, fresh: true })).find((s) => s.id === id);
	if (!current) return { stopped: false, reason: "It is not running anymore." };
	if (!(await killTreeWithHelper(current.pid))) {
		await new Promise<void>((resolve) =>
			execFile("taskkill.exe", ["/PID", String(current.pid), "/T", "/F"], { windowsHide: true }, () =>
				resolve(),
			),
		);
	}
	const after = (await listListeningServers({ ...options, fresh: true })).find((s) => s.id === id);
	return after ? { stopped: false, reason: "It did not stop. Try again." } : { stopped: true };
}
