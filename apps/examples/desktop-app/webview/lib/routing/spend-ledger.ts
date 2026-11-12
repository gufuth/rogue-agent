/**
 * Spend ledger: USD spent today (local day, all sessions) and over the key's
 * lifetime. Each call is booked at the cost OpenRouter returned for it when
 * present; only calls without one are priced from the model catalog. That
 * catalog-priced part is tracked separately (`*EstimatedUsd`) so the meter
 * can say "from OpenRouter" or "estimated" honestly.
 *
 * Counting rules (bug 17, LIVE_APP_TESTS_6: the lifetime total once exceeded
 * the key's whole OpenRouter usage):
 * - A session's running total only ever adds its increase over the highest
 *   value seen for that session. A dip (session reopened and shown as 0
 *   before hydration, or a partial total) is never re-added.
 * - State is re-read from storage on every observe and snapshot, so two live
 *   ledgers (two windows) cannot re-add from a stale copy of `seen`.
 * - A day roll is written back on read too (bug 16), not only on the next cost.
 *
 * Booking at call completion (LIVE_APP_TESTS_7 new bug 1): `book` adds each
 * call's cost as soon as its usage event arrives, for every session, viewed
 * or not. It advances the session's high-water mark by the same amount, so
 * the viewed session's `observe` (fed the same costs) adds nothing on top;
 * `observe` stays as a catch-up for calls whose event this window missed.
 * Each call is booked once per key, across windows and restarts.
 */
type StorageLike = Pick<Storage, "getItem" | "setItem">;

export const SPEND_LEDGER_SLOT = "rogue.spend-ledger.v1";

export type SpendSnapshot = {
	/** Local date, YYYY-MM-DD, that `todayUsd` belongs to. */
	day: string;
	todayUsd: number;
	lifetimeUsd: number;
	/** Part of todayUsd priced from the catalog (no OpenRouter figure). */
	todayEstimatedUsd: number;
	/** Part of lifetimeUsd priced from the catalog. */
	lifetimeEstimatedUsd: number;
};

type Persisted = SpendSnapshot & {
	/** Highest running total seen per session. */
	seen: Record<string, number>;
	/** Highest catalog-priced running total seen per session. */
	seenEstimated: Record<string, number>;
	/** Keys of calls booked by `book`, newest last (bounded). */
	booked: string[];
	/**
	 * Spend that `observe` counted from a running total and no call has been
	 * booked against yet. A later `book` of the same call uses this up instead
	 * of counting it a second time.
	 */
	observedOnly?: Record<string, number>;
};

/** How many booked call keys are kept for de-duplication. */
export const BOOKED_KEYS_LIMIT = 2000;
/** Differences below this are float noise, never new spend. */
const EPSILON_USD = 1e-9;

type ChangeListener = () => void;
const changeListeners = new Set<ChangeListener>();
/** Notified after any ledger in this window writes a change. */
export function onSpendLedgerChange(listener: ChangeListener): () => void {
	changeListeners.add(listener);
	return () => {
		changeListeners.delete(listener);
	};
}

export function localDay(now: Date): string {
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

const finite = (value: unknown): number | undefined =>
	typeof value === "number" && Number.isFinite(value) && value >= 0
		? value
		: undefined;

const numberMap = (value: unknown): Record<string, number> => {
	if (!value || typeof value !== "object") return {};
	const out: Record<string, number> = {};
	for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
		const n = finite(v);
		if (n !== undefined) out[key] = n;
	}
	return out;
};

/** How the meter should describe today's figure. */
export function spendSourceLabel(
	snapshot: Pick<SpendSnapshot, "todayUsd" | "todayEstimatedUsd"> | null,
): "from OpenRouter" | "estimated" | "partly estimated" {
	if (!snapshot || snapshot.todayUsd <= 0) return "from OpenRouter";
	const estimated = snapshot.todayEstimatedUsd;
	if (estimated <= 0) return "from OpenRouter";
	return estimated >= snapshot.todayUsd - 1e-12 ? "estimated" : "partly estimated";
}

/**
 * The one in-memory record used by `shared` ledgers when there is no storage
 * (or the store refuses). The routing engine, the meter and the background
 * booker are separate consumers; without this each would count on its own.
 */
let sharedMemory: Persisted | null = null;
export function resetSharedSpendMemoryForTests(): void {
	sharedMemory = null;
}

export function createSpendLedger(options: {
	storage: StorageLike | null;
	now?: () => Date;
	/** Keep the in-memory record in one place shared by every `shared` ledger. */
	shared?: boolean;
}) {
	const now = options.now ?? (() => new Date());
	const empty = (): Persisted => ({
		day: localDay(now()),
		todayUsd: 0,
		lifetimeUsd: 0,
		todayEstimatedUsd: 0,
		lifetimeEstimatedUsd: 0,
		seen: {},
		seenEstimated: {},
		booked: [],
	});
	// The copy used when there is no storage, and the source of truth once the
	// store has refused a read or a write: reading a stale stored copy then
	// would silently lose spend.
	let ownMemory = empty();
	const getMemory = (): Persisted =>
		options.shared ? (sharedMemory ??= empty()) : ownMemory;
	const setMemory = (state: Persisted) => {
		if (options.shared) sharedMemory = state;
		else ownMemory = state;
	};
	// No storage at all means nothing is saved, and the meter says so.
	let saving = options.storage != null;
	const load = (): Persisted => {
		if (!options.storage || !saving) {
			// Take a copy so callers never edit the kept state half way.
			return structuredClone(getMemory());
		}
		try {
			const raw = options.storage.getItem(SPEND_LEDGER_SLOT);
			if (!raw) return empty();
			const p = JSON.parse(raw) as Partial<Persisted>;
			const todayUsd = finite(p.todayUsd);
			const lifetimeUsd = finite(p.lifetimeUsd);
			if (todayUsd === undefined || lifetimeUsd === undefined) return empty();
			return {
				day: typeof p.day === "string" ? p.day : localDay(now()),
				todayUsd,
				lifetimeUsd,
				todayEstimatedUsd: finite(p.todayEstimatedUsd) ?? 0,
				lifetimeEstimatedUsd: finite(p.lifetimeEstimatedUsd) ?? 0,
				seen: numberMap(p.seen),
				seenEstimated: numberMap(p.seenEstimated),
				booked: Array.isArray(p.booked)
					? p.booked.filter((k): k is string => typeof k === "string")
					: [],
				observedOnly: numberMap(p.observedOnly),
			};
		} catch {
			// The store could not be read (or held garbage). Keep counting from
			// what this window knows instead of starting again from zero.
			saving = false;
			return structuredClone(getMemory());
		}
	};
	const save = (state: Persisted) => {
		setMemory(state);
		try {
			if (options.storage) {
				options.storage.setItem(SPEND_LEDGER_SLOT, JSON.stringify(state));
				saving = true;
			} else {
				saving = false;
			}
		} catch {
			// The store refused the write. From here this window is the record,
			// and the person is told spend history is not being saved.
			saving = false;
		}
		for (const listener of changeListeners) {
			try {
				listener();
			} catch {
				// A broken listener must not stop the ledger.
			}
		}
	};
	/** Load, roll the day if needed, and persist the roll. */
	const current = (): Persisted => {
		const state = load();
		const today = localDay(now());
		if (state.day === today) return state;
		const rolled = {
			...state,
			day: today,
			todayUsd: 0,
			todayEstimatedUsd: 0,
		};
		save(rolled);
		return rolled;
	};
	const toSnapshot = (state: Persisted): SpendSnapshot => ({
		day: state.day,
		todayUsd: state.todayUsd,
		lifetimeUsd: state.lifetimeUsd,
		todayEstimatedUsd: state.todayEstimatedUsd,
		lifetimeEstimatedUsd: state.lifetimeEstimatedUsd,
	});
	return {
		/**
		 * Feed a session's running total (and the catalog-priced part of it).
		 * Only the increase over the highest total seen for the session is
		 * added, so re-reporting or a temporary dip never double counts.
		 */
		observe(
			sessionId: string,
			sessionTotalUsd: number,
			sessionEstimatedUsd?: number,
			// `live: false` means no run in this window produced the total (a
			// reopened chat showing its saved history). Such a total has no date,
			// so it is remembered as the starting point and never spent "today".
			observeOptions?: { live?: boolean },
		): SpendSnapshot {
			const state = current();
			const total = finite(sessionTotalUsd);
			if (total === undefined) return toSnapshot(state);
			const live = observeOptions?.live !== false;
			let changed = false;
			const last = state.seen[sessionId] ?? 0;
			if (total > last + EPSILON_USD) {
				const delta = total - last;
				if (live) {
					state.todayUsd += delta;
					state.lifetimeUsd += delta;
					const observedOnly = state.observedOnly ?? {};
					observedOnly[sessionId] = (observedOnly[sessionId] ?? 0) + delta;
					state.observedOnly = observedOnly;
				}
				state.seen[sessionId] = total;
				changed = true;
			} else if (state.seen[sessionId] === undefined) {
				state.seen[sessionId] = total;
				changed = true;
			}
			const estimated = finite(sessionEstimatedUsd);
			if (estimated !== undefined) {
				const lastEstimated = state.seenEstimated[sessionId] ?? 0;
				if (estimated > lastEstimated + EPSILON_USD) {
					const delta = estimated - lastEstimated;
					if (live) {
						state.todayEstimatedUsd += delta;
						state.lifetimeEstimatedUsd += delta;
					}
					state.seenEstimated[sessionId] = estimated;
					changed = true;
				}
			}
			if (changed) save(state);
			return toSnapshot(state);
		},
		/**
		 * Book one finished call's cost (and its catalog-priced part) now,
		 * whether or not its session is on screen. `callKey` identifies the
		 * call; a key already booked adds nothing.
		 */
		book(
			sessionId: string,
			callKey: string,
			costUsd: number,
			estimatedUsd?: number,
		): SpendSnapshot {
			const state = current();
			const cost = finite(costUsd);
			if (!sessionId || !callKey || cost === undefined || cost <= 0) {
				return toSnapshot(state);
			}
			if (state.booked.includes(callKey)) return toSnapshot(state);
			// This call is the record. Whatever `observe` already counted for the
			// session from a running total covers it first, so it is not added twice.
			const observedOnly = state.observedOnly ?? {};
			const alreadyCounted = Math.min(cost, observedOnly[sessionId] ?? 0);
			if (alreadyCounted > 0) {
				observedOnly[sessionId] = (observedOnly[sessionId] ?? 0) - alreadyCounted;
				state.observedOnly = observedOnly;
			}
			const added = cost - alreadyCounted;
			state.todayUsd += added;
			state.lifetimeUsd += added;
			state.seen[sessionId] = (state.seen[sessionId] ?? 0) + added;
			const estimated = finite(estimatedUsd);
			if (estimated !== undefined && estimated > 0) {
				const part = Math.min(estimated, cost);
				const partAdded = cost > 0 ? part * (added / cost) : 0;
				state.todayEstimatedUsd += partAdded;
				state.lifetimeEstimatedUsd += partAdded;
				state.seenEstimated[sessionId] =
					(state.seenEstimated[sessionId] ?? 0) + partAdded;
			}
			state.booked.push(callKey);
			if (state.booked.length > BOOKED_KEYS_LIMIT) {
				state.booked.splice(0, state.booked.length - BOOKED_KEYS_LIMIT);
			}
			save(state);
			return toSnapshot(state);
		},
		snapshot(): SpendSnapshot {
			return toSnapshot(current());
		},
		/** False once the store has refused a read or write: history is not being saved. */
		isSaving(): boolean {
			return saving;
		},
	};
}

export type SpendLedger = ReturnType<typeof createSpendLedger>;
