/**
 * Review card (Rogue Agent wave 2, R1): a plain summary of what the agent
 * changed, grouped by file, with flags on changes worth a second look. Pure
 * functions over the edit journal; the panel fetches the contents.
 */
import {
	displayPath,
	type FileChangeContent,
	type FileChangeView,
	isActiveChange,
} from "@/lib/file-changes";
import { lineDelta } from "@/lib/journal-diff-summary";

export type ReviewFlagKind =
	| "secret"
	| "dependencies"
	| "pipeline"
	| "deleted"
	| "big"
	| "interrupted"
	| "edited_after";

export type ReviewFlag = { kind: ReviewFlagKind; path: string; text: string };

export type ReviewFile = {
	path: string;
	label: string;
	created: boolean;
	deleted: boolean;
	edits: number;
	/** Identifies the content reviewed: changes when the file is edited again. */
	revision: string;
	additions: number;
	deletions: number;
	flags: ReviewFlag[];
};

export type ReviewCard = {
	files: ReviewFile[];
	flags: ReviewFlag[];
	additions: number;
	deletions: number;
	headline: string;
};

export const BIG_CHANGE_LINES = 200;

const SECRET =
	/(^|\/)(\.env(\..+)?|.*\.(pem|key|p12|pfx)|id_(rsa|ed25519)|credentials(\.json)?|\.npmrc|\.netrc)$/i;
const DEPENDENCIES =
	/(^|\/)(package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.toml|Cargo\.lock|requirements[^/]*\.txt|pyproject\.toml|poetry\.lock|go\.mod|go\.sum|Gemfile(\.lock)?)$/i;
const PIPELINE =
	/(^|\/)(\.github\/workflows\/.+|\.gitlab-ci\.yml|Dockerfile|docker-compose[^/]*\.ya?ml|Jenkinsfile|azure-pipelines\.ya?ml)$/i;

function slash(path: string): string {
	return path.split("\\").join("/");
}

export function flagsForPath(path: string): ReviewFlag[] {
	const p = slash(path);
	const out: ReviewFlag[] = [];
	if (SECRET.test(p)) {
		out.push({
			kind: "secret",
			path,
			text: "Looks like a file that holds secrets or keys.",
		});
	}
	if (DEPENDENCIES.test(p)) {
		out.push({
			kind: "dependencies",
			path,
			text: "Changes which packages the project uses.",
		});
	}
	if (PIPELINE.test(p)) {
		out.push({
			kind: "pipeline",
			path,
			text: "Changes how the project builds or deploys.",
		});
	}
	return out;
}

function plural(n: number, one: string, many: string): string {
	return `${n} ${n === 1 ? one : many}`;
}

export function buildReviewCard(
	changes: readonly FileChangeView[],
	contents: ReadonlyMap<string, FileChangeContent>,
	cwd?: string,
): ReviewCard {
	const byPath = new Map<string, ReviewFile>();
	const order: string[] = [];
	// Oldest first, so a create followed by edits reads as a new file.
	const active = changes
		.filter(isActiveChange)
		.sort((a, b) => a.seq - b.seq);
	for (const change of active) {
		const key = slash(change.path).toLowerCase();
		let file = byPath.get(key);
		if (!file) {
			file = {
				path: change.path,
				label: displayPath(change.path, cwd),
				created: change.op === "create",
				deleted: false,
				edits: 0,
				revision: "",
				additions: 0,
				deletions: 0,
				flags: flagsForPath(change.path),
			};
			byPath.set(key, file);
			order.push(key);
		}
		file.edits += 1;
		file.revision = file.revision ? `${file.revision}+${change.id}` : change.id;
		file.deleted = change.op === "delete";
		const content = contents.get(change.id);
		if (content?.result === "ok" && !content.binary) {
			const d = lineDelta(content.before, content.after);
			file.additions += d.additions;
			file.deletions += d.deletions;
		} else {
			file.additions += change.op === "delete" ? 0 : 1;
			file.deletions += change.op === "delete" ? 1 : 0;
		}
		if (change.status === "uncertain") {
			file.flags.push({
				kind: "interrupted",
				path: change.path,
				text: "An edit here was interrupted. Check the file.",
			});
		}
		if (change.diskState === "modified") {
			file.flags.push({
				kind: "edited_after",
				path: change.path,
				text: "The file changed again after the agent's edit.",
			});
		}
	}
	const files = order.map((k) => byPath.get(k) as ReviewFile);
	for (const file of files) {
		if (file.deleted) {
			file.flags.push({
				kind: "deleted",
				path: file.path,
				text: "The agent deleted this file.",
			});
		}
		if (file.additions + file.deletions >= BIG_CHANGE_LINES) {
			file.flags.push({
				kind: "big",
				path: file.path,
				text: `A large change: ${file.additions + file.deletions} lines.`,
			});
		}
		const seen = new Set<string>();
		file.flags = file.flags.filter(
			(f) => !seen.has(f.kind) && seen.add(f.kind),
		);
	}
	const additions = files.reduce((n, f) => n + f.additions, 0);
	const deletions = files.reduce((n, f) => n + f.deletions, 0);
	const flags = files.flatMap((f) => f.flags);
	return {
		files,
		flags,
		additions,
		deletions,
		headline: headlineFor(files, additions, deletions, flags.length),
	};
}

function headlineFor(
	files: readonly ReviewFile[],
	additions: number,
	deletions: number,
	flagCount: number,
): string {
	if (files.length === 0) return "The agent has not changed any files yet.";
	const created = files.filter((f) => f.created && !f.deleted).length;
	const deleted = files.filter((f) => f.deleted).length;
	const edited = files.length - created - deleted;
	const parts: string[] = [];
	if (created) parts.push(`${created} new`);
	if (edited) parts.push(`${edited} edited`);
	if (deleted) parts.push(`${deleted} deleted`);
	const base = `Changed ${plural(files.length, "file", "files")} (${parts.join(", ")}): ${additions} lines added, ${deletions} removed.`;
	return flagCount > 0
		? `${base} ${plural(flagCount, "thing", "things")} worth a look.`
		: base;
}
