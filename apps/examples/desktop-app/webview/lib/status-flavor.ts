import { normalizeDisplayValue } from "@/components/views/chat/messages/tool-summaries";
import { asRecord, exitedZero, singleCommand } from "./step-status";

/**
 * Character lines for the run strip. A flavor has two halves: the factual
 * half goes in the status detail (inside the live region, so screen readers
 * get the fact) and the quip half goes in a separate aria-hidden line under
 * it. Every flavor is earned by one observed tool call and is classified from
 * an exact allowlist; a miss just leaves the plain step label. Nothing here
 * runs in approval, error, listening, Stopping, a provider retry or the
 * reasoning count-up; the caller enforces that.
 */

export const FLAVORS = {
	recon: {
		id: "S24-01",
		factual: "Mapping the codebase.",
		quip: "A little reconnaissance.",
	},
	history: {
		id: "S25-01",
		factual: "Checking commit history.",
		quip: "The past has paperwork.",
	},
	branch: {
		id: "S26-01",
		factual: "Branch created.",
		quip: "Best to keep things compartmentalized.",
	},
	diff: {
		id: "S27-01",
		factual: "Reviewing the diff.",
		quip: "Two stories to reconcile.",
	},
	tests: {
		id: "S29-01",
		factual: "Tests passed.",
		quip: "The alibi holds.",
	},
	restored: {
		id: "S33-01",
		factual: "Connection restored.",
		quip: "The line is clear again.",
	},
	unused: {
		id: "S34-01",
		factual: "Reviewing unused code.",
		quip: "Some of it has tenure.",
	},
	todo: {
		id: "S35-01",
		factual: "Reading the TODOs.",
		quip: "Optimism, in writing.",
	},
	deps: {
		id: "S36-01",
		factual: "Mapping dependencies.",
		quip: "Everyone owes somebody.",
	},
	logs: {
		id: "S37-01",
		factual: "Reading the logs.",
		quip: "At least somebody kept notes.",
	},
	build: {
		id: "S38-01",
		factual: "Reviewing build warnings.",
		quip: "They've formed a committee.",
	},
	notes: {
		id: "S39-01",
		factual: "Drafting release notes.",
		quip: "The official version of events.",
	},
	branches: {
		id: "S40-01",
		factual: "Reviewing stale branches.",
		quip: "Nobody filed an exit form.",
	},
	compare: {
		id: "S41-01",
		factual: "Comparing versions.",
		quip: "Memory is a poor witness.",
	},
	done: {
		id: "S09-01",
		factual: "The result is above.",
		quip: "No victory lap.",
	},
} as const;

export type FlavorKey = keyof typeof FLAVORS;
export type Flavor = (typeof FLAVORS)[FlavorKey];

/** Minimum gap between two flavor lines in one run. */
export const FLAVOR_SPACING_MS = 90_000;
/** A flavor line is never longer than this, so it stays on one line. */
export const FLAVOR_MAX_CHARS = 90;

// Anything that chains, pipes, redirects, substitutes or spans lines is not a
// single plain command, so it never earns a line.
const COMPOUND = /[|&;<>`$(){}\n\r]/;
const REF = "[A-Za-z0-9_][A-Za-z0-9_./-]*";
const ARG = String.raw`[A-Za-z0-9_./\\:@-]+`;

const RECON = new RegExp(String.raw`^(?:ls|dir|tree)(?:\s+${ARG})*$`);
const HISTORY = /^git\s+(?:log|show|blame)(?:\s|$)/;
const BRANCH = new RegExp(
	String.raw`^git\s+(?:(?:switch\s+-c|checkout\s+-b)\s+${REF}(?:\s+${REF})?|branch\s+${REF})$`,
);
const BRANCH_REVIEW = new RegExp(
	String.raw`^git\s+branch\s+(?:-a|--all|--merged(?:\s+${REF})?|--no-merged(?:\s+${REF})?)$`,
);
const DIFF = /^git\s+diff(?:\s|$)/;
const TESTS = [
	/^(?:bun|npm|pnpm|yarn)\s+(?:run\s+)?test(?:\s|$)/,
	/^(?:npx\s+|bunx\s+)?(?:vitest|jest)(?:\s|$)/,
	/^(?:python3?\s+-m\s+)?pytest(?:\s|$)/,
	/^cargo\s+test(?:\s|$)/,
	/^go\s+test(?:\s|$)/,
];
const UNUSED =
	/^(?:(?:npx|bunx)\s+)?(?:knip|ts-prune|depcheck|vulture)(?:\s|$)/;
const DEPS_COMMAND =
	/^(?:npm\s+(?:ls|list)|bun\s+pm\s+ls|pnpm\s+(?:ls|list)|yarn\s+list|pip\s+(?:list|freeze)|cargo\s+tree)(?:\s|$)/;
const BUILD = [
	/^(?:bun|npm|pnpm|yarn)\s+(?:run\s+)?build(?:\s|$)/,
	/^cargo\s+build(?:\s|$)/,
	/^(?:npx\s+)?tsc(?:\s|$)/,
	/^go\s+build(?:\s|$)/,
];
// rg/grep for the TODO family. The pattern may be quoted and use an
// alternation bar, so this is matched before the compound check; the regex
// itself allows only these tokens, so nothing else can ride along.
const TODO_TOKEN = String.raw`(?:TODO|FIXME|HACK|XXX)`;
const TODO = new RegExp(
	String.raw`^(?:rg|grep)(?:\s+-[A-Za-z-]+)*\s+["']?${TODO_TOKEN}(?:\|${TODO_TOKEN})*["']?(?:\s+${ARG})*$`,
);

const DEPS_FILE = /(?:^|[/\\])(?:package\.json|package-lock\.json|bun\.lockb?|pnpm-lock\.yaml|yarn\.lock|requirements[\w.-]*\.txt|Cargo\.lock|poetry\.lock)$/i;
const LOG_FILE = /(?:\.log$|(?:^|[/\\])logs?[/\\])/i;
const NOTES_FILE = /(?:^|[/\\])(?:RELEASE[_-]?NOTES|CHANGELOG)(?:\.[A-Za-z]+)?$/i;

function toolName(call: { toolName: string | undefined }): string {
	return (call.toolName ?? "").toLowerCase();
}

function positionalCount(command: string): number {
	return command
		.trim()
		.split(/\s+/)
		.slice(2)
		.filter((token) => !token.startsWith("-")).length;
}

/** Which flavor a plain shell command would earn, ignoring its outcome. */
export function classifyFlavorCommand(command: string): FlavorKey | null {
	const text = command.trim();
	if (!text) return null;
	if (TODO.test(text)) return "todo";
	if (COMPOUND.test(text)) return null;
	if (HISTORY.test(text)) return "history";
	if (BRANCH.test(text)) return "branch";
	if (BRANCH_REVIEW.test(text)) return "branches";
	if (DIFF.test(text)) return positionalCount(text) >= 2 ? "compare" : "diff";
	if (TESTS.some((pattern) => pattern.test(text))) return "tests";
	if (UNUSED.test(text)) return "unused";
	if (DEPS_COMMAND.test(text)) return "deps";
	if (BUILD.some((pattern) => pattern.test(text))) return "build";
	if (RECON.test(text)) return "recon";
	return null;
}

function collectPaths(value: unknown, out: string[], depth = 0): void {
	if (depth > 4 || value == null) return;
	if (typeof value === "string") {
		out.push(value);
		return;
	}
	if (Array.isArray(value)) {
		for (const item of value) collectPaths(item, out, depth + 1);
		return;
	}
	const record = asRecord(value);
	if (!record) return;
	for (const [key, inner] of Object.entries(record)) {
		if (/path|file|name/i.test(key) || typeof inner === "object") {
			collectPaths(inner, out, depth + 1);
		}
	}
}

function targetPaths(input: unknown): string[] {
	const paths: string[] = [];
	collectPaths(normalizeDisplayValue(input), paths);
	return paths;
}

/** True when no record in the result reports a failure. */
function notFailed(result: unknown): boolean {
	if (result == null) return true;
	const normalized = normalizeDisplayValue(result);
	const records = Array.isArray(normalized) ? normalized : [normalized];
	return records.every((entry) => {
		const record = asRecord(entry);
		return !record || (record.success !== false && !record.error);
	});
}

function resultMentionsWarning(result: unknown): boolean {
	const normalized = normalizeDisplayValue(result);
	const text = typeof normalized === "string" ? normalized : JSON.stringify(normalized);
	return /\bwarn(?:ing)?s?\b/i.test(text ?? "");
}

// Flavors that describe an inspection in progress, so they may show while the
// call runs. Everything else waits for a confirmed exit 0.
const INSPECTION: ReadonlySet<FlavorKey> = new Set([
	"recon",
	"history",
	"diff",
	"unused",
	"todo",
	"deps",
	"branches",
	"compare",
]);

/**
 * The flavor this one tool call would earn, or null. `isFirstCall` is true
 * for the first tool call of the run (the only call that can map the repo).
 */
export function flavorKeyForToolCall(
	call: {
		toolName: string | undefined;
		input: unknown;
		result: unknown;
		isError?: boolean;
	},
	isFirstCall = false,
): FlavorKey | null {
	if (call.isError) return null;
	const name = toolName(call);
	if (name === "run_commands") {
		const command = singleCommand(call.input);
		if (command === null) return null;
		const key = classifyFlavorCommand(command);
		if (key === null) return null;
		if (key === "recon" && !isFirstCall) return null;
		if (key === "build") {
			return exitedZero(call.result) && resultMentionsWarning(call.result)
				? key
				: null;
		}
		if (INSPECTION.has(key)) {
			return call.result == null || exitedZero(call.result) ? key : null;
		}
		return exitedZero(call.result) ? key : null;
	}
	if (name === "read_files" || name === "editor" || name === "apply_patch") {
		if (!notFailed(call.result)) return null;
		const paths = targetPaths(call.input);
		if (paths.length === 0) return null;
		if (paths.some((path) => NOTES_FILE.test(path))) return "notes";
		if (name !== "read_files") return null;
		if (paths.some((path) => DEPS_FILE.test(path))) return "deps";
		if (paths.some((path) => LOG_FILE.test(path))) return "logs";
	}
	return null;
}

/**
 * Walk one run's tool calls in order and return the flavor the LAST call may
 * show. Each id shows at most once per run, and two flavor lines are always at
 * least FLAVOR_SPACING_MS apart (by the time each call started).
 */
export function pickFlavor(
	entries: readonly { key: FlavorKey | null; at: number }[],
): Flavor | null {
	const seen = new Set<FlavorKey>();
	let lastShownAt: number | null = null;
	let last: FlavorKey | null = null;
	for (const { key, at } of entries) {
		const shown =
			key !== null &&
			!seen.has(key) &&
			(lastShownAt === null || at - lastShownAt >= FLAVOR_SPACING_MS);
		if (shown && key) {
			seen.add(key);
			lastShownAt = at;
		}
		last = shown ? key : null;
	}
	return last ? FLAVORS[last] : null;
}

/** Guard for the one-line, 90-character rule on the quip half. */
export function flavorFits(flavor: Flavor): boolean {
	return flavor.quip.length <= FLAVOR_MAX_CHARS;
}
