/**
 * Wave 20, item 3: the sidecar leaves when the app that started it is gone.
 *
 * Killing the app by its process id leaves the sidecar (`cline-cli run`)
 * running forever, idle, holding its port; the next launch then starts a
 * second one. Windows does not hand an orphan to a new parent, so the pid
 * recorded at start stays the app's pid. We poll it every few seconds.
 *
 * Only the sidecar leaves. The Hub daemon is a separate process and is not
 * touched here: it keeps finishing running jobs on purpose.
 */

export const PARENT_WATCH_INTERVAL_MS = 3_000;

/** A pid we can sensibly watch: a real process id above the system ones. */
function watchable(pid: unknown): pid is number {
	return typeof pid === "number" && Number.isInteger(pid) && pid > 1;
}

/**
 * Pure decision. Leave only when there is a real parent to watch and it is
 * gone. No parent (started by hand, pid 0 or 1) means never leave.
 */
export function shouldExitForParent(input: {
	parentPid: number | undefined;
	parentAlive: boolean;
}): boolean {
	return watchable(input.parentPid) && !input.parentAlive;
}

/** `kill(pid, 0)` sends nothing: "no such process" is gone, "not allowed" is alive. */
export function isProcessAlive(
	pid: number,
	kill: (pid: number, signal: 0) => unknown = (p, s) => process.kill(p, s),
): boolean {
	try {
		kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException)?.code !== "ESRCH";
	}
}

/**
 * Wave 23 (f28): the poll below runs on the main thread, so a long synchronous
 * job (scanning a 6000-file repo) starves it and a dead app is never noticed;
 * the process then sat at 100% CPU for minutes. This second watch runs in its
 * own thread, which a busy main thread cannot starve. It gives the main thread
 * a moment to leave on its own, then ends the whole process. Skipped where
 * threads or blob scripts are unavailable (the poll still runs).
 */
function startThreadWatch(pid: number, intervalMs: number): () => void {
	try {
		const g = globalThis as unknown as {
			Worker?: new (url: string) => { terminate: () => void; unref?: () => void };
			Blob?: new (parts: string[], opts?: { type: string }) => unknown;
			URL?: { createObjectURL?: (blob: unknown) => string };
		};
		if (!g.Worker || !g.Blob || !g.URL?.createObjectURL) return () => undefined;
		const source = `
const parentPid = ${Math.trunc(pid)};
const selfPid = process.pid;
let armed = false;
setInterval(() => {
  if (armed) return;
  try { process.kill(parentPid, 0); } catch (e) {
    if (e && e.code === "ESRCH") {
      armed = true;
      setTimeout(() => { try { process.kill(selfPid, "SIGKILL"); } catch (_) {} }, 1500);
    }
  }
}, ${Math.max(100, Math.trunc(intervalMs))});
`;
		const url = g.URL.createObjectURL(new g.Blob([source], { type: "text/javascript" }));
		const worker = new g.Worker(url);
		worker.unref?.();
		return () => worker.terminate();
	} catch {
		return () => undefined;
	}
}

/** Polls the parent; calls `onParentGone` once and stops. Returns a stop function. */
export function startParentWatch(options: {
	parentPid: number | undefined;
	intervalMs?: number;
	isAlive?: (pid: number) => boolean;
	onParentGone: () => void;
}): () => void {
	const { parentPid, onParentGone } = options;
	if (!watchable(parentPid)) {
		return () => undefined;
	}
	const isAlive = options.isAlive ?? ((pid) => isProcessAlive(pid));
	let done = false;
	// Only when watching the real parent (tests inject a fake `isAlive`).
	const stopThread = options.isAlive
		? () => undefined
		: startThreadWatch(parentPid, options.intervalMs ?? PARENT_WATCH_INTERVAL_MS);
	const timer = setInterval(() => {
		if (done) {
			return;
		}
		if (shouldExitForParent({ parentPid, parentAlive: isAlive(parentPid) })) {
			done = true;
			clearInterval(timer);
			onParentGone();
		}
	}, options.intervalMs ?? PARENT_WATCH_INTERVAL_MS);
	// Never keep the process alive just for the watch.
	(timer as { unref?: () => void }).unref?.();
	return () => {
		done = true;
		clearInterval(timer);
		stopThread();
	};
}
