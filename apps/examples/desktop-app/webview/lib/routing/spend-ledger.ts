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
};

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

export function createSpendLedger(options: {
	storage: StorageLike | null;
	now?: () => Date;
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
	});
	// Used only when there is no storage (tests, or storage blocked).
	let memory = empty();
	const load = (): Persisted => {
		if (!options.storage) return memory;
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
			};
		} catch {
			return empty();
		}
	};
	const save = (state: Persisted) => {
		memory = state;
		try {
			options.storage?.setItem(SPEND_LEDGER_SLOT, JSON.stringify(state));
		} catch {
			// Best effort.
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
		): SpendSnapshot {
			const state = current();
			const total = finite(sessionTotalUsd);
			if (total === undefined) return toSnapshot(state);
			let changed = false;
			const last = state.seen[sessionId] ?? 0;
			if (total > last) {
				const delta = total - last;
				state.todayUsd += delta;
				state.lifetimeUsd += delta;
				state.seen[sessionId] = total;
				changed = true;
			} else if (state.seen[sessionId] === undefined) {
				state.seen[sessionId] = total;
				changed = true;
			}
			const estimated = finite(sessionEstimatedUsd);
			if (estimated !== undefined) {
				const lastEstimated = state.seenEstimated[sessionId] ?? 0;
				if (estimated > lastEstimated) {
					const delta = estimated - lastEstimated;
					state.todayEstimatedUsd += delta;
					state.lifetimeEstimatedUsd += delta;
					state.seenEstimated[sessionId] = estimated;
					changed = true;
				}
			}
			if (changed) save(state);
			return toSnapshot(state);
		},
		snapshot(): SpendSnapshot {
			return toSnapshot(current());
		},
	};
}

export type SpendLedger = ReturnType<typeof createSpendLedger>;
