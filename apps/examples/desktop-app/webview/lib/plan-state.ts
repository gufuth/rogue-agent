/**
 * Stage list for a run: pure rules, no imports.
 *
 * The agent has two small tools, set_plan and update_stage. The sidecar runs
 * them through these functions (so the rules live in code, not only in the
 * prompt), and the webview replays the same tool calls from the transcript
 * to draw the list. Because the transcript is saved with the session, the
 * list survives a reload or a resume.
 *
 * What the harness decides, never the model: how many stages, which one is
 * "doing", when a stage started and ended, whether "done" has evidence, and
 * when the plan may be out of date.
 */

export type StageStatus = "pending" | "doing" | "done" | "not_done" | "blocked";

export type Stage = {
	id: string;
	label: string;
	status: StageStatus;
	/** Required to reach "done": the file, test, page or output that shows it. */
	evidence?: string;
	/** Required for "not_done" and "blocked": one plain line. */
	reason?: string;
	startedAt?: number;
	endedAt?: number;
};

export type Plan = {
	stages: Stage[];
	/** Counts every accepted set_plan; the first plan is 1. */
	version: number;
	/** Next stage number to hand out, so ids stay unique across replacements. */
	nextId: number;
	/** One short line shown when the owner clicks "Plan updated"; undefined for the first plan. */
	changeNote?: string;
	/** Last time set_plan or update_stage was accepted. */
	updatedAt: number;
};

export type PlanResult =
	| { ok: true; plan: Plan }
	| { ok: false; error: string };

export const MAX_STAGES = 8;
/** A stage label is a short phrase an owner could say out loud. */
export const MAX_LABEL_CHARS = 48;
export const MAX_LABEL_WORDS = 8;
export const MAX_NOTE_CHARS = 240;
/** The "Plan updated" note is one short line. */
export const MAX_CHANGE_CHARS = 60;
/** The plan may be out of date after this many other tool calls... */
export const STALE_AFTER_TOOL_CALLS = 10;
/** ...or this long, while tool calls keep coming and the plan has not moved. */
export const STALE_AFTER_MS = 4 * 60_000;

export const PLAN_TOOL_SET = "set_plan";
export const PLAN_TOOL_UPDATE = "update_stage";

const STATUSES: readonly StageStatus[] = [
	"pending",
	"doing",
	"done",
	"not_done",
	"blocked",
];

export function isPlanToolName(name: string | undefined): boolean {
	const n = (name ?? "").toLowerCase();
	return n === PLAN_TOOL_SET || n === PLAN_TOOL_UPDATE;
}

const clean = (value: unknown, max: number): string =>
	typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";

/** A Windows path or ~ path with no spaces, as it appears in free text. */
const PATH_IN_TEXT = /(?:[A-Za-z]:[\\/]|~[\\/])[^\s"'`)\],;]*/g;

/** Replace each file path in a sentence with just its file or folder name. */
export function stripPaths(text: string): string {
	return text.replace(PATH_IN_TEXT, (path) => {
		const trimmed = path.replace(/[\\/]+$/, "");
		return trimmed.split(/[\\/]/).filter(Boolean).pop() ?? path;
	});
}

/**
 * A label as the owner sees it: no file paths, at most 8 words and 48
 * characters, clipped with "..." rather than cut mid-word. Used when a plan is
 * stored and again at display time, so old transcripts with long labels read
 * cleanly too.
 */
export function shortLabel(
	text: string,
	maxChars = MAX_LABEL_CHARS,
	maxWords = MAX_LABEL_WORDS,
): string {
	const flat = stripPaths(text).replace(/\s+/g, " ").trim();
	if (!flat) return "";
	const words = flat.split(" ");
	let out = words.slice(0, maxWords).join(" ");
	let clipped = words.length > maxWords;
	if (out.length > maxChars) {
		const cut = out.slice(0, maxChars - 3);
		const lastSpace = cut.lastIndexOf(" ");
		out = (lastSpace > maxChars / 2 ? cut.slice(0, lastSpace) : cut).trimEnd();
		clipped = true;
	}
	return clipped ? `${out.replace(/[.,;:]+$/, "")}...` : out;
}

/**
 * The message the model gets back when it writes a stage label that is too
 * long, so it retries with a short one. Only the live tool uses this; replaying
 * an old transcript clips with shortLabel instead of rejecting.
 */
export function checkStageLabels(stages: unknown): string | null {
	if (!Array.isArray(stages)) return null;
	for (const item of stages) {
		const raw =
			typeof item === "string" ? item : (item as { label?: unknown } | null)?.label;
		if (typeof raw !== "string") continue;
		const text = raw.replace(/\s+/g, " ").trim();
		if (text.length > MAX_LABEL_CHARS || text.split(" ").length > MAX_LABEL_WORDS) {
			return `Label too long: "${text.slice(0, 40)}". Use ${MAX_LABEL_WORDS} words or fewer and under ${MAX_LABEL_CHARS} characters, with no file paths.`;
		}
	}
	return null;
}

const stageName = (stage: Stage): string => `"${stage.label}"`;

function labelsOf(input: unknown): string[] | null {
	if (!Array.isArray(input)) return null;
	const labels: string[] = [];
	for (const item of input) {
		const label =
			typeof item === "string"
				? shortLabel(item)
				: shortLabel(String((item as { label?: unknown } | null)?.label ?? ""));
		if (!label) return null;
		labels.push(label);
	}
	return labels;
}

/** "Plan changed: added X. Removed Y." Compares labels, case-insensitive. */
export function diffPlanLabels(before: readonly string[], after: readonly string[]): string {
	const key = (s: string) => s.toLowerCase();
	const beforeKeys = new Set(before.map(key));
	const afterKeys = new Set(after.map(key));
	const added = after.filter((l) => !beforeKeys.has(key(l)));
	const removed = before.filter((l) => !afterKeys.has(key(l)));
	const parts: string[] = [];
	if (added.length) parts.push(`Added: ${added.join("; ")}.`);
	if (removed.length) parts.push(`Removed: ${removed.join("; ")}.`);
	if (!parts.length) {
		const reordered = before.length === after.length && before.some((l, i) => key(l) !== key(after[i]));
		parts.push(reordered ? "Reordered the stages." : "Same stages.");
	}
	return parts.join(" ");
}

/**
 * Replace the whole plan. A stage whose label matches an old one keeps its id,
 * and keeps its progress if it was done or in progress. Anything else starts
 * over as pending: a new plan is a new attempt.
 */
export function setPlan(
	prev: Plan | null,
	input: { stages?: unknown; explanation?: unknown },
	now: number,
): PlanResult {
	const labels = labelsOf(input.stages);
	if (!labels || labels.length === 0) {
		return { ok: false, error: "Send 1 to 8 stages, each with a non-empty label." };
	}
	if (labels.length > MAX_STAGES) {
		return {
			ok: false,
			error: `Too many stages (${labels.length}). Use at most ${MAX_STAGES}; merge small steps.`,
		};
	}
	const oldByLabel = new Map<string, Stage>();
	for (const stage of prev?.stages ?? []) {
		oldByLabel.set(stage.label.toLowerCase(), stage);
	}
	let nextId = prev?.nextId ?? 1;
	const used = new Set<string>();
	let doingSeen = false;
	const stages: Stage[] = labels.map((label) => {
		const old = oldByLabel.get(label.toLowerCase());
		if (old && !used.has(old.id)) {
			used.add(old.id);
			const carry = old.status === "done" || old.status === "doing";
			if (carry && !(old.status === "doing" && doingSeen)) {
				if (old.status === "doing") doingSeen = true;
				return { ...old, label };
			}
			return { id: old.id, label, status: "pending" };
		}
		return { id: `s${nextId++}`, label, status: "pending" };
	});
	const explanation = shortLabel(
		typeof input.explanation === "string" ? input.explanation : "",
		MAX_CHANGE_CHARS,
		12,
	);
	let changeNote: string | undefined;
	if (prev) {
		// One short line: the model's own reason if it gave one, else what moved.
		const diff = diffPlanLabels(
			prev.stages.map((s) => s.label),
			stages.map((s) => s.label),
		);
		changeNote = explanation || shortLabel(diff, MAX_CHANGE_CHARS, 12);
	}
	return {
		ok: true,
		plan: {
			stages,
			version: (prev?.version ?? 0) + 1,
			nextId,
			...(changeNote ? { changeNote } : {}),
			updatedAt: now,
		},
	};
}

/** Move one stage. Enforces: one doing, evidence for done, no skipping. */
export function updateStage(
	prev: Plan | null,
	input: { id?: unknown; status?: unknown; evidence?: unknown; reason?: unknown },
	now: number,
): PlanResult {
	if (!prev || prev.stages.length === 0) {
		return { ok: false, error: "There is no plan yet. Call set_plan first." };
	}
	const id = clean(input.id, 40);
	const target = prev.stages.find((s) => s.id === id);
	if (!target) {
		return {
			ok: false,
			error: `No stage "${id}". Stage ids are: ${prev.stages.map((s) => s.id).join(", ")}.`,
		};
	}
	const status = input.status as StageStatus;
	if (!STATUSES.includes(status)) {
		return { ok: false, error: `Status must be one of: ${STATUSES.join(", ")}.` };
	}
	const evidence = clean(input.evidence, MAX_NOTE_CHARS);
	const reason = clean(input.reason, MAX_NOTE_CHARS);
	const from = target.status;

	if (status === "pending") {
		return { ok: false, error: "A stage cannot go back to pending. Use set_plan to change the plan." };
	}
	if (from === "done") {
		return { ok: false, error: `Stage ${stageName(target)} is already done and stays done.` };
	}
	if (status === from) {
		return { ok: false, error: `Stage ${stageName(target)} is already ${status}.` };
	}
	let next: Stage;
	if (status === "doing") {
		const other = prev.stages.find((s) => s.status === "doing" && s.id !== id);
		if (other) {
			return {
				ok: false,
				error: `Stage ${stageName(other)} is still in progress. Only one stage can be doing; finish or park it first.`,
			};
		}
		next = { ...target, status, startedAt: target.startedAt ?? now, endedAt: undefined, reason: undefined };
	} else if (status === "done") {
		if (from !== "doing") {
			return {
				ok: false,
				error: `Stage ${stageName(target)} is ${from}. Mark it doing first; do not jump to done.`,
			};
		}
		if (!evidence) {
			return {
				ok: false,
				error: "Done needs evidence: the file you changed, the test that passed, or the page you checked.",
			};
		}
		next = { ...target, status, evidence, endedAt: now, reason: undefined };
	} else {
		if (!reason) {
			return { ok: false, error: `${status === "blocked" ? "Blocked" : "Not done"} needs a one-line reason.` };
		}
		next = {
			...target,
			status,
			reason,
			endedAt: status === "not_done" ? now : undefined,
		};
	}
	return {
		ok: true,
		plan: {
			...prev,
			stages: prev.stages.map((s) => (s.id === id ? next : s)),
			updatedAt: now,
		},
	};
}

/**
 * The plan as it stands when the run ends: anything still pending or doing
 * did not get done, and says so. Blocked stages stay blocked.
 */
export function finalizePlan(plan: Plan, now: number): Plan {
	return {
		...plan,
		stages: plan.stages.map((s) =>
			s.status === "pending" || s.status === "doing"
				? {
						...s,
						status: "not_done" as const,
						reason: s.reason ?? "The run ended before this stage finished.",
						endedAt: now,
					}
				: s,
		),
	};
}

export type PlanCounts = {
	total: number;
	done: number;
	notDone: number;
	blocked: number;
	/** 1-based position of the stage in progress, else the next pending one. */
	currentIndex: number | null;
};

export function planCounts(plan: Plan): PlanCounts {
	const count = (status: StageStatus) => plan.stages.filter((s) => s.status === status).length;
	let idx = plan.stages.findIndex((s) => s.status === "doing");
	if (idx < 0) idx = plan.stages.findIndex((s) => s.status === "pending");
	return {
		total: plan.stages.length,
		done: count("done"),
		notDone: count("not_done"),
		blocked: count("blocked"),
		currentIndex: idx >= 0 ? idx + 1 : null,
	};
}

export function currentStage(plan: Plan): Stage | null {
	return (
		plan.stages.find((s) => s.status === "doing") ??
		plan.stages.find((s) => s.status === "pending") ??
		null
	);
}

/** True when work keeps happening but nobody has touched the plan. */
export function isPlanStale(input: {
	plan: Plan;
	now: number;
	toolCallsSincePlanUpdate: number;
}): boolean {
	const open = input.plan.stages.some((s) => s.status === "pending" || s.status === "doing");
	if (!open || input.toolCallsSincePlanUpdate <= 0) return false;
	return (
		input.toolCallsSincePlanUpdate >= STALE_AFTER_TOOL_CALLS ||
		input.now - input.plan.updatedAt >= STALE_AFTER_MS
	);
}

// ---------------------------------------------------------------------------
// Replay: rebuild the plan, and which tool calls ran under which stage, from
// the saved transcript.
// ---------------------------------------------------------------------------

export type ReplayMessage = {
	id?: string;
	role: string;
	content: string;
	createdAt: number;
	meta?: { toolCallId?: string; toolName?: string } | undefined;
};

export type StageToolCall = {
	id: string;
	toolName: string;
	at: number;
	/** Plain label for the row; set by the caller's describe function. */
	label: string;
	done: boolean;
	failed: boolean;
};

export type PlanReplay = {
	plan: Plan | null;
	/** Tool calls tagged with the stage that was doing when they started. */
	callsByStage: Record<string, StageToolCall[]>;
	/** Other tool calls since the plan last changed (feeds the stale chip). */
	toolCallsSincePlanUpdate: number;
	/** When the user's latest prompt was sent; the plan is current only if newer. */
	lastUserAt: number | null;
};

type ParsedTool = {
	toolName: string;
	input: unknown;
	hasResult: boolean;
	resultText: string;
	isError: boolean;
};

function parseJson(value: unknown): unknown {
	if (typeof value !== "string") return value;
	const t = value.trim();
	if (!(t.startsWith("{") || t.startsWith("["))) return value;
	try {
		return JSON.parse(t) as unknown;
	} catch {
		return value;
	}
}

function textOfResult(result: unknown): string {
	const r = parseJson(result);
	if (typeof r === "string") return r;
	if (r && typeof r === "object") {
		const rec = r as Record<string, unknown>;
		if (typeof rec.output === "string") return rec.output;
		if (typeof rec.error === "string") return rec.error;
		if (typeof rec.result === "string") return rec.result;
	}
	return "";
}

// Streaming re-renders replay the whole transcript for every token; messages
// that did not change are parsed once.
const parseCache = new WeakMap<object, { content: string; parsed: ParsedTool | null }>();

function parseToolMessage(message: ReplayMessage): ParsedTool | null {
	const hit = parseCache.get(message);
	if (hit && hit.content === message.content) return hit.parsed;
	const parsed = parseToolMessageUncached(message);
	parseCache.set(message, { content: message.content, parsed });
	return parsed;
}

function parseToolMessageUncached(message: ReplayMessage): ParsedTool | null {
	let payload: { toolName?: unknown; input?: unknown; result?: unknown; isError?: unknown };
	try {
		payload = JSON.parse(message.content);
	} catch {
		return null;
	}
	if (!payload || typeof payload !== "object") return null;
	const toolName =
		(typeof payload.toolName === "string" && payload.toolName) || message.meta?.toolName || "";
	if (!toolName) return null;
	const hasResult = payload.result !== undefined && payload.result !== null;
	return {
		toolName,
		input: parseJson(payload.input),
		hasResult,
		resultText: textOfResult(payload.result),
		isError: payload.isError === true,
	};
}

/** The text a plan tool returns when it accepted the call. */
export const PLAN_OK = "ok";
export const planRejected = (error: string): string => `rejected: ${error}`;

export function replayPlan(
	messages: readonly ReplayMessage[],
	describe: (toolName: string, input: unknown) => string = (n) => n,
): PlanReplay {
	let plan: Plan | null = null;
	const callsByStage: Record<string, StageToolCall[]> = {};
	let since = 0;
	let lastUserAt: number | null = null;
	const seenCalls = new Map<string, StageToolCall>();

	for (const m of messages) {
		if (m.role === "user") {
			lastUserAt = m.createdAt;
			continue;
		}
		if (m.role !== "tool") continue;
		const tool = parseToolMessage(m);
		if (!tool) continue;

		if (isPlanToolName(tool.toolName)) {
			// Only a finished, accepted call changes the list.
			if (!tool.hasResult || !/^ok\b/i.test(tool.resultText.trim()) || tool.isError) continue;
			const input = (tool.input ?? {}) as Record<string, unknown>;
			const result: PlanResult =
				tool.toolName.toLowerCase() === PLAN_TOOL_SET
					? setPlan(plan, input, m.createdAt)
					: updateStage(plan, input, m.createdAt);
			if (result.ok) {
				plan = result.plan;
				since = 0;
			}
			continue;
		}

		const callId = m.meta?.toolCallId || m.id || `${tool.toolName}-${m.createdAt}`;
		const existing = seenCalls.get(callId);
		if (existing) {
			existing.done = tool.hasResult;
			existing.failed = tool.isError;
			continue;
		}
		since += 1;
		const active = plan?.stages.find((s) => s.status === "doing");
		const call: StageToolCall = {
			id: callId,
			toolName: tool.toolName,
			at: m.createdAt,
			label: describe(tool.toolName, tool.input),
			done: tool.hasResult,
			failed: tool.isError,
		};
		seenCalls.set(callId, call);
		if (active) (callsByStage[active.id] ??= []).push(call);
	}
	return { plan, callsByStage, toolCallsSincePlanUpdate: since, lastUserAt };
}

/** Seconds a stage has been or was in progress, else null. */
export function stageDurationMs(stage: Stage, now: number): number | null {
	if (stage.startedAt === undefined) return null;
	return Math.max(0, (stage.endedAt ?? now) - stage.startedAt);
}
