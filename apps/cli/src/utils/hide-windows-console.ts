// Rogue Agent: on Windows every child process this CLI (and the hub daemon it
// hosts) starts opens a flashing console window unless `windowsHide` is set.
// Many spawn sites do not set it, so default it here, once, before anything
// else loads. An explicit `windowsHide` at a call site still wins.
import { createRequire } from "node:module";

if (process.platform === "win32") {
	const cp = createRequire(import.meta.url)(
		"node:child_process",
	) as typeof import("node:child_process");

	const isOptions = (value: unknown): value is Record<string, unknown> =>
		typeof value === "object" && value !== null && !Array.isArray(value);

	const withHiddenWindow = (args: unknown[]): unknown[] => {
		const out = [...args];
		let end = out.length;
		while (end > 0 && typeof out[end - 1] === "function") end--;
		const last = end > 0 ? out[end - 1] : undefined;
		// out[0] is the command; options never sit at index 0.
		if (end > 1 && isOptions(last)) {
			if (!("windowsHide" in last)) out[end - 1] = { ...last, windowsHide: true };
		} else {
			out.splice(end, 0, { windowsHide: true });
		}
		return out;
	};

	for (const name of [
		"spawn",
		"spawnSync",
		"exec",
		"execSync",
		"execFile",
		"execFileSync",
	] as const) {
		const original = cp[name] as (...a: unknown[]) => unknown;
		if (typeof original !== "function") continue;
		const patched = function (this: unknown, ...a: unknown[]) {
			return original.apply(this, withHiddenWindow(a));
		};
		// Keep util.promisify(exec/execFile) working.
		for (const key of Object.getOwnPropertySymbols(original)) {
			(patched as unknown as Record<symbol, unknown>)[key] = (
				original as unknown as Record<symbol, unknown>
			)[key];
		}
		try {
			(cp as unknown as Record<string, unknown>)[name] = patched;
		} catch {
			// Read-only export: leave this one alone.
		}
	}
}
