/**
 * Project notes: the workspace's AGENTS.md, which the agent reads every
 * session. The file has two parts: the owner's notes, and a "Learned" part
 * the agent may add short lessons to. The owner can see, edit or empty it.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";

export const LEARNED_MARKER = "<!-- rogue:learned -->";
export const LEARNED_HEADING = "## Learned by the agent";
const LEARNED_HELP =
	"The agent may add short, lasting lessons about this project below. Edit or delete anything here.";

export type ProjectNotes = { yours: string; learned: string; path: string; exists: boolean };

export function splitNotes(text: string): { yours: string; learned: string } {
	const at = text.indexOf(LEARNED_MARKER);
	if (at === -1) return { yours: text.trim(), learned: "" };
	let yours = text.slice(0, at).trim();
	if (yours.endsWith(LEARNED_HEADING)) {
		yours = yours.slice(0, -LEARNED_HEADING.length).trim();
	}
	let learned = text.slice(at + LEARNED_MARKER.length).trim();
	if (learned.startsWith(LEARNED_HELP)) learned = learned.slice(LEARNED_HELP.length).trim();
	return { yours, learned };
}

export function joinNotes(yours: string, learned: string): string {
	const top = yours.trim();
	const bottom = learned.trim();
	if (!bottom) return top ? `${top}\n` : "";
	return `${top ? `${top}\n\n` : ""}${LEARNED_HEADING}\n${LEARNED_MARKER}\n${LEARNED_HELP}\n\n${bottom}\n`;
}

function notesPath(workspaceRoot: string): string {
	if (!workspaceRoot || !isAbsolute(workspaceRoot)) {
		throw new Error("Open a project folder first.");
	}
	return join(workspaceRoot, "AGENTS.md");
}

export function readProjectNotes(workspaceRoot: string): ProjectNotes {
	const path = notesPath(workspaceRoot);
	if (!existsSync(path)) return { yours: "", learned: "", path, exists: false };
	return { ...splitNotes(readFileSync(path, "utf8")), path, exists: true };
}

export function writeProjectNotes(
	workspaceRoot: string,
	args: { yours?: unknown; learned?: unknown },
): ProjectNotes {
	const path = notesPath(workspaceRoot);
	const yours = typeof args.yours === "string" ? args.yours : "";
	const learned = typeof args.learned === "string" ? args.learned : "";
	mkdirSync(dirname(path), { recursive: true });
	const temp = `${path}.rogue-tmp`;
	writeFileSync(temp, joinNotes(yours, learned), "utf8");
	renameSync(temp, path);
	return readProjectNotes(workspaceRoot);
}
