/**
 * Sidecar commands for the per-session Changes panel (Rogue Agent recovery).
 *
 * The journal itself lives in @cline/core (services/file-journal) and is
 * written by whichever process runs the edit tools (sidecar or Hub daemon);
 * both resolve the same `<CLINE_DIR>/data/file-changes` root, so this module
 * reads and reverts from disk. The webview only ever sends a session id and a
 * change id: paths come from the journal, never from the UI.
 */
import type { FileChangeJournal } from "@cline/core";
import { isSafeSessionId } from "./routing-store";

/** Text shown in the diff is capped; the undo itself always uses full bytes. */
export const MAX_DIFF_TEXT_BYTES = 512 * 1024;

export const FILE_CHANGE_COMMANDS = new Set([
	"file_changes_list",
	"file_change_content",
	"file_change_revert",
	"file_changes_revert_all",
]);

type JournalLike = Pick<
	FileChangeJournal,
	"inspect" | "list" | "readBlob" | "revert" | "revertAll"
>;

export type FileChangeDeps = {
	/** `null` = journaling unavailable. Defaults to core's process journal. */
	journal?: JournalLike | null;
};

async function defaultJournal(): Promise<JournalLike | null> {
	try {
		const core = (await import("@cline/core")) as {
			getDefaultFileJournal?: () => JournalLike | undefined;
		};
		return core.getDefaultFileJournal?.() ?? null;
	} catch {
		return null;
	}
}

function looksBinary(bytes: Buffer): boolean {
	const sample = bytes.subarray(0, 8192);
	return sample.includes(0);
}

function toDisplayText(bytes: Buffer | null): {
	text: string | null;
	binary: boolean;
	truncated: boolean;
} {
	if (!bytes) return { text: null, binary: false, truncated: false };
	if (looksBinary(bytes)) return { text: null, binary: true, truncated: false };
	const truncated = bytes.byteLength > MAX_DIFF_TEXT_BYTES;
	const slice = truncated ? bytes.subarray(0, MAX_DIFF_TEXT_BYTES) : bytes;
	return { text: slice.toString("utf8"), binary: false, truncated };
}

function requireChangeId(value: unknown): string {
	if (typeof value !== "string" || !/^[a-z0-9-]{1,64}$/.test(value)) {
		throw new Error("invalid change id");
	}
	return value;
}

/**
 * Returns `undefined` when the command is not one of ours, so the main router
 * can keep going.
 */
export async function handleFileChangeCommand(
	command: string,
	args: Record<string, unknown> | undefined,
	deps: FileChangeDeps = {},
): Promise<unknown> {
	if (!FILE_CHANGE_COMMANDS.has(command)) return undefined;
	const sessionId = args?.sessionId;
	if (!isSafeSessionId(sessionId)) throw new Error("invalid session id");
	const journal =
		deps.journal === undefined ? await defaultJournal() : deps.journal;
	if (!journal) {
		return command === "file_changes_list"
			? { enabled: false, changes: [] }
			: { result: "unavailable" };
	}
	const force = args?.force === true;
	switch (command) {
		case "file_changes_list":
			return { enabled: true, changes: await journal.inspect(sessionId) };
		case "file_change_content": {
			const changeId = requireChangeId(args?.changeId);
			const change = (await journal.list(sessionId)).find(
				(c) => c.id === changeId,
			);
			if (!change) return { result: "not_found" };
			const before = toDisplayText(
				await journal.readBlob(sessionId, change.beforeHash),
			);
			const after = toDisplayText(
				await journal.readBlob(sessionId, change.afterHash),
			);
			return {
				result: "ok",
				path: change.path,
				before: before.text,
				after: after.text,
				binary: before.binary || after.binary,
				truncated: before.truncated || after.truncated,
				beforeAvailable: change.beforeHash === null || change.undoable,
				afterAvailable: change.afterHash === null || change.afterStored,
			};
		}
		case "file_change_revert":
			return await journal.revert(
				sessionId,
				requireChangeId(args?.changeId),
				{ force },
			);
		case "file_changes_revert_all":
			return await journal.revertAll(sessionId, { force });
	}
	return undefined;
}
