/**
 * Pacing for the occasional character lines (copy decisions v3, Tier A).
 * Pure rules plus one small localStorage record; nothing leaves the machine
 * and nothing here is telemetry. Every counter counts a line that was really
 * on screen: the caller records an exposure only after the line has been
 * visible for EXPOSURE_MS with the window focused.
 *
 * - Once per id per session, at most SESSION_CAP lines per session, and at
 *   least SPACING_MS between two lines in a session (by display time).
 * - At most DAY_CAP lines per calendar day across the app.
 * - Scheduled runs: none.
 * - Warm-up: none in the first WARMUP_MS of a run, and none until
 *   WARMUP_CALLS tool calls of the run have completed.
 * - Per-id lifetime decay (the ladder below), reset after RESET_AFTER_MS with
 *   no line shown.
 */

export const PACING_KEY = "rogue.flavorPacing";
export const DAY_CAP = 5;
export const SESSION_CAP = 2;
export const SPACING_MS = 90_000;
export const WARMUP_MS = 45_000;
export const WARMUP_CALLS = 3;
export const EXPOSURE_MS = 1500;
export const RESET_AFTER_MS = 21 * 24 * 60 * 60 * 1000;
const MAX_SESSIONS = 50;
const MAX_WORKSPACES = 200;

/** Ian's three favourites: always for their first five views. */
export const FAVOURITE_IDS: ReadonlySet<string> = new Set([
	"S25-01",
	"S26-01",
	"S29-01",
]);

export type PacingState = {
	v: 1;
	/** Local calendar day (YYYY-MM-DD) the day count belongs to. */
	day: string;
	dayCount: number;
	/** When any line was last shown, for the 21-day reset. */
	lastShownAt: number | null;
	/** Lifetime views per id. */
	views: Record<string, number>;
	/** Rendered lines per session, append-only. */
	sessions: Record<string, { id: string; at: number }[]>;
	/** Workspaces that have already had their first run. */
	workspaces: string[];
	/** Day the sign-off quip last showed. */
	signoffDay: string | null;
	/** Day "Connection restored" last showed. */
	restoredDay: string | null;
};

export function localDay(now: number): string {
	const date = new Date(now);
	const month = String(date.getMonth() + 1).padStart(2, "0");
	const day = String(date.getDate()).padStart(2, "0");
	return `${date.getFullYear()}-${month}-${day}`;
}

export function freshPacing(now: number): PacingState {
	return {
		v: 1,
		day: localDay(now),
		dayCount: 0,
		lastShownAt: null,
		views: {},
		sessions: {},
		workspaces: [],
		signoffDay: null,
		restoredDay: null,
	};
}

/** Day rollover and the 21-day decay reset, applied before any decision. */
export function normalizePacing(state: PacingState, now: number): PacingState {
	let next = state;
	const today = localDay(now);
	if (next.day !== today) next = { ...next, day: today, dayCount: 0 };
	if (next.lastShownAt !== null && now - next.lastShownAt > RESET_AFTER_MS) {
		next = { ...next, views: {}, lastShownAt: null };
	}
	return next;
}

/**
 * Chance that view number `nextView` (1-based) of an id is shown. Views 1-3
 * always, 4-10 one in three, 11-25 one in eight, 26+ one in twenty, never
 * zero. The favourites show for views 1-5, then follow the same ladder.
 */
export function decayChance(nextView: number, favourite: boolean): number {
	if (favourite && nextView <= 5) return 1;
	if (nextView <= 3) return 1;
	if (nextView <= 10) return 1 / 3;
	if (nextView <= 25) return 1 / 8;
	return 1 / 20;
}

export type QuipRequest = {
	sessionId: string;
	id: string;
	now: number;
	scheduled: boolean;
	/** Apply the 45 s / 3-call warm-up (tool lines only). */
	warmup?: { runStartedAt: number; completedCalls: number } | null;
};

/** Whether a quip may show now. `random` is rolled once per decision. */
export function quipAllowed(
	state: PacingState,
	request: QuipRequest,
	random: () => number = Math.random,
): boolean {
	if (request.scheduled) return false;
	const current = normalizePacing(state, request.now);
	if (current.dayCount >= DAY_CAP) return false;
	const shown = current.sessions[request.sessionId] ?? [];
	if (shown.length >= SESSION_CAP) return false;
	if (shown.some((entry) => entry.id === request.id)) return false;
	const last = shown.at(-1);
	if (last && request.now - last.at < SPACING_MS) return false;
	const { warmup } = request;
	if (warmup) {
		if (!Number.isFinite(warmup.runStartedAt)) return false;
		if (request.now - warmup.runStartedAt < WARMUP_MS) return false;
		if (warmup.completedCalls < WARMUP_CALLS) return false;
	}
	const nextView = (current.views[request.id] ?? 0) + 1;
	return random() < decayChance(nextView, FAVOURITE_IDS.has(request.id));
}

/** Append one exposure. Returns the new state; the input is not changed. */
export function recordQuip(
	state: PacingState,
	{ sessionId, id, now }: { sessionId: string; id: string; now: number },
): PacingState {
	const current = normalizePacing(state, now);
	const sessions = { ...current.sessions };
	sessions[sessionId] = [...(sessions[sessionId] ?? []), { id, at: now }];
	const ids = Object.keys(sessions);
	if (ids.length > MAX_SESSIONS) {
		ids
			.sort(
				(a, b) =>
					(sessions[a].at(-1)?.at ?? 0) - (sessions[b].at(-1)?.at ?? 0),
			)
			.slice(0, ids.length - MAX_SESSIONS)
			.forEach((key) => delete sessions[key]);
	}
	return {
		...current,
		dayCount: current.dayCount + 1,
		lastShownAt: now,
		views: { ...current.views, [id]: (current.views[id] ?? 0) + 1 },
		sessions,
	};
}

// ---- storage: localStorage behind try/catch with an in-memory fallback ----

let memory: PacingState | null = null;
let storageBroken = false;

function isPacingState(value: unknown): value is PacingState {
	if (!value || typeof value !== "object") return false;
	const record = value as Record<string, unknown>;
	return (
		record.v === 1 &&
		typeof record.day === "string" &&
		typeof record.dayCount === "number" &&
		typeof record.views === "object" &&
		record.views !== null &&
		typeof record.sessions === "object" &&
		record.sessions !== null &&
		Array.isArray(record.workspaces)
	);
}

export function readPacing(now: number = Date.now()): PacingState {
	if (!storageBroken) {
		try {
			const raw = window.localStorage.getItem(PACING_KEY);
			if (raw) {
				const parsed: unknown = JSON.parse(raw);
				if (isPacingState(parsed)) return normalizePacing(parsed, now);
			}
			return normalizePacing(memory ?? freshPacing(now), now);
		} catch {
			// Fall through to the in-memory copy.
		}
	}
	return normalizePacing(memory ?? freshPacing(now), now);
}

export function writePacing(state: PacingState): void {
	memory = state;
	if (storageBroken) return;
	try {
		window.localStorage.setItem(PACING_KEY, JSON.stringify(state));
	} catch {
		// Storage is blocked or full: keep counting in memory until reload.
		storageBroken = true;
	}
}

/** Read, change and write the record in one step. */
export function updatePacing(
	change: (state: PacingState) => PacingState,
	now: number = Date.now(),
): PacingState {
	const next = change(readPacing(now));
	writePacing(next);
	return next;
}

/**
 * Note that a run started in `workspace`. Returns true only for the first run
 * ever seen there (the only run that may say it is mapping the codebase).
 */
export function noteWorkspaceRun(
	workspace: string,
	now: number = Date.now(),
): boolean {
	const key = workspace.trim();
	if (!key) return false;
	const state = readPacing(now);
	if (state.workspaces.includes(key)) return false;
	writePacing({
		...state,
		workspaces: [...state.workspaces, key].slice(-MAX_WORKSPACES),
	});
	return true;
}

/** Test helper: forget every counter, in storage and in memory. */
export function resetPacingForTests(): void {
	memory = null;
	storageBroken = false;
	try {
		window.localStorage.removeItem(PACING_KEY);
	} catch {
		// Nothing to clear.
	}
}
