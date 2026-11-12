import { execFileSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { resolveSessionDataDir } from "@cline/shared/storage";
import { writeFileAtomicSync } from "./atomic-write";
import type { JsonRecord } from "./types";

// ---------------------------------------------------------------------------
// Workspace root
// ---------------------------------------------------------------------------

export function resolveWorkspaceRoot(launchCwd: string): string {
	const cwd = resolve(launchCwd);
	try {
		const root = execFileSync("git", ["rev-parse", "--show-toplevel"], {
			cwd,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
		})
			.trim()
			.replace(/[\\/]+$/, "");
		return root || cwd;
	} catch {
		return cwd;
	}
}

// ---------------------------------------------------------------------------
// Shared session data directories
// ---------------------------------------------------------------------------

export function sharedSessionDataDir(): string {
	return process.env.CLINE_SESSION_DATA_DIR?.trim() || resolveSessionDataDir();
}

export function sharedSessionArtifactPath(
	sessionId: string,
	suffix: string,
): string {
	return join(sharedSessionDataDir(), sessionId, `${sessionId}.${suffix}`);
}

export function sharedSessionMessagesPath(sessionId: string): string {
	return sharedSessionArtifactPath(sessionId, "messages.json");
}

export function sharedSessionMessagesWritePath(sessionId: string): string {
	return sharedSessionMessagesPath(sessionId);
}

// ---------------------------------------------------------------------------
// Tool approval directory (kept for file cleanup compatibility)
// ---------------------------------------------------------------------------

export function toolApprovalDir(): string {
	return (
		process.env.CLINE_TOOL_APPROVAL_DIR?.trim() ||
		join(sharedSessionDataDir(), "tool-approvals")
	);
}

// MCP settings intentionally have no resolver here: every reader and writer
// must share @cline/shared/storage `resolveMcpSettingsPath()` so the sidecar,
// the hub runtime, and the CLI all agree on one canonical file. A local
// duplicate silently diverged under CLINE_DIR/CLINE_DATA_DIR overrides
// (cline/cline#14152).

// ---------------------------------------------------------------------------
// Session log paths (kanban-style)
// ---------------------------------------------------------------------------

/**
 * Where session logs live. The desktop shell points CLINE_DIR at the app's own
 * data folder (%LOCALAPPDATA%\RogueAgent\cline), so logs go there and never
 * into the shared ~/.cline. Without CLINE_DIR (a plain dev run) the old place
 * is used so tooling keeps working.
 */
function kanbanDataRoot(): string {
	const explicit = process.env.CLINE_KANBAN_DATA_DIR?.trim();
	if (explicit) return explicit;
	const appDir = process.env.CLINE_DIR?.trim();
	if (appDir) return join(appDir, "apps", "kanban");
	return legacyKanbanDataRoot();
}

function legacyKanbanDataRoot(): string {
	return join(homedir(), ".cline", "apps", "kanban");
}

/**
 * One-time copy of session logs an older build wrote under ~/.cline into the
 * app's own folder. Originals are left alone, existing files are never
 * overwritten, and with no old folder (or no app folder) nothing happens.
 */
export function migrateLegacySessionLogs(): { copied: number } {
	const target = join(kanbanDataRoot(), "sessions");
	const source = join(legacyKanbanDataRoot(), "sessions");
	if (resolve(target) === resolve(source) || !existsSync(source)) {
		return { copied: 0 };
	}
	let copied = 0;
	try {
		mkdirSync(target, { recursive: true });
		for (const entry of readdirSync(source, { withFileTypes: true })) {
			if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
			const to = join(target, entry.name);
			if (existsSync(to)) continue;
			copyFileSync(join(source, entry.name), to);
			copied += 1;
		}
	} catch {
		// Old logs are diagnostics only; a failed copy never blocks start-up.
	}
	return { copied };
}

export function sessionLogPath(sessionId: string): string {
	return join(kanbanDataRoot(), "sessions", `${sessionId}.jsonl`);
}

// ---------------------------------------------------------------------------
// Session ID helpers
// ---------------------------------------------------------------------------

export function rootSessionIdFrom(sessionId: string): string {
	return sessionId.split("__")[0] || sessionId;
}

// ---------------------------------------------------------------------------
// Session delete targets
// ---------------------------------------------------------------------------

const SESSION_ID_SEGMENT = "[A-Za-z0-9][A-Za-z0-9._-]{0,127}";
const SESSION_ID_PATTERN = new RegExp(`^${SESSION_ID_SEGMENT}(?:__${SESSION_ID_SEGMENT})*$`);

/**
 * One strict check for a session id before it is ever joined into a path:
 * letters, digits, dot, dash and underscore only, no separators, no leading dot,
 * no dot-dot, bounded length. Child sessions use a double underscore.
 */
export function isSafeSessionId(sessionId: string): boolean {
	return (
		typeof sessionId === "string" &&
		sessionId.length <= 400 &&
		SESSION_ID_PATTERN.test(sessionId) &&
		!sessionId.includes("..")
	);
}

export function assertSafeSessionId(sessionId: string): void {
	if (!isSafeSessionId(sessionId)) {
		throw new Error("That is not a valid session id.");
	}
}

/** True only for a path strictly below the shared session data folder. */
export function isInsideSessionRoot(path: string): boolean {
	const rel = relative(resolve(sharedSessionDataDir()), resolve(path));
	return (
		rel !== "" &&
		rel !== ".." &&
		!rel.startsWith(`..${sep}`) &&
		!isAbsolute(rel)
	);
}

/** True only for a path strictly below the given folder. */
function isInsideFolder(path: string, folder: string): boolean {
	const rel = relative(resolve(folder), resolve(path));
	return (
		rel !== "" &&
		rel !== ".." &&
		!rel.startsWith(`..${sep}`) &&
		!isAbsolute(rel)
	);
}

/**
 * Everything a session delete would remove, worked out before touching disk.
 * Folders and files outside the session data folder are never listed, and the
 * session data folder itself is never listed.
 */
export function sessionDeleteTargets(
	sessionId: string,
	recordedMessagePaths: ReadonlyArray<string | null | undefined>,
): { dirs: string[]; files: string[] } {
	assertSafeSessionId(sessionId);
	const dirs = new Set<string>([join(sharedSessionDataDir(), sessionId)]);
	const files = new Set<string>([
		join(sharedSessionDataDir(), sessionId, `${sessionId}.json`),
	]);
	// A recorded path is only trusted when it sits inside THIS session's own
	// folder. A damaged record that points into another session (or loose in
	// the shared root) is skipped, so one delete can never reach a neighbour.
	const ownFolder = resolve(join(sharedSessionDataDir(), sessionId));
	for (const path of recordedMessagePaths) {
		if (typeof path !== "string" || path.trim().length === 0) continue;
		if (isInsideFolder(path, ownFolder)) files.add(path);
		const folder = dirname(path);
		if (isInsideFolder(folder, ownFolder)) dirs.add(folder);
	}
	return { dirs: [...dirs], files: [...files] };
}

// ---------------------------------------------------------------------------
// Artifact discovery
// ---------------------------------------------------------------------------

export function findArtifactUnderDir(
	dir: string,
	fileName: string,
	maxDepth: number,
): string | null {
	if (!existsSync(dir)) {
		return null;
	}
	const stack: Array<{ dir: string; depth: number }> = [{ dir, depth: 0 }];
	while (stack.length > 0) {
		const current = stack.pop();
		if (!current) {
			break;
		}
		for (const entry of readdirSync(current.dir, { withFileTypes: true })) {
			const path = join(current.dir, entry.name);
			if (entry.isFile() && entry.name === fileName) {
				return path;
			}
			if (entry.isDirectory() && current.depth < maxDepth) {
				stack.push({ dir: path, depth: current.depth + 1 });
			}
		}
	}
	return null;
}

// ---------------------------------------------------------------------------
// Session manifest read/write
// ---------------------------------------------------------------------------

export function readSessionManifest(sessionId: string): JsonRecord | null {
	const path = join(sharedSessionDataDir(), sessionId, `${sessionId}.json`);
	if (!existsSync(path)) {
		return null;
	}
	try {
		return JSON.parse(readFileSync(path, "utf8")) as JsonRecord;
	} catch {
		return null;
	}
}

export function writeSessionManifest(
	sessionId: string,
	manifest: JsonRecord,
): void {
	const path = join(sharedSessionDataDir(), sessionId, `${sessionId}.json`);
	writeFileAtomicSync(path, `${JSON.stringify(manifest, null, 2)}\n`);
}
