/**
 * Spend ledger: estimated USD spent today (local day, all sessions) and over
 * the key's lifetime. Costs are catalog price x tokens as reported by the
 * session, so they are ESTIMATES; OpenRouter's own figure is the confirmed
 * one and is not read here (needs a live key).
 */
type StorageLike = Pick<Storage, "getItem" | "setItem">;

export const SPEND_LEDGER_SLOT = "rogue.spend-ledger.v1";

export type SpendSnapshot = {
	/** Local date, YYYY-MM-DD, that `todayUsd` belongs to. */
	day: string;
	todayUsd: number;
	lifetimeUsd: number;
};

type Persisted = SpendSnapshot & { seen: Record<string, number> };

export function localDay(now: Date): string {
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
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
		seen: {},
	});
	const load = (): Persisted => {
		try {
			const raw = options.storage?.getItem(SPEND_LEDGER_SLOT);
			if (!raw) return empty();
			const p = JSON.parse(raw) as Partial<Persisted>;
			if (typeof p.todayUsd !== "number" || typeof p.lifetimeUsd !== "number") {
				return empty();
			}
			return {
				day: typeof p.day === "string" ? p.day : localDay(now()),
				todayUsd: p.todayUsd,
				lifetimeUsd: p.lifetimeUsd,
				seen: p.seen && typeof p.seen === "object" ? p.seen : {},
			};
		} catch {
			return empty();
		}
	};
	let state = load();
	const save = () => {
		try {
			options.storage?.setItem(SPEND_LEDGER_SLOT, JSON.stringify(state));
		} catch {
			// Best effort.
		}
	};
	const rollDay = () => {
		const today = localDay(now());
		if (state.day !== today) state = { ...state, day: today, todayUsd: 0 };
	};
	return {
		/**
		 * Feed a session's running total. Only the increase since the last call
		 * is added, so re-reporting the same total never double counts.
		 */
		observe(sessionId: string, sessionTotalUsd: number): SpendSnapshot {
			rollDay();
			if (Number.isFinite(sessionTotalUsd) && sessionTotalUsd >= 0) {
				const last = state.seen[sessionId] ?? 0;
				const delta =
					sessionTotalUsd >= last ? sessionTotalUsd - last : sessionTotalUsd;
				if (delta > 0) {
					state.todayUsd += delta;
					state.lifetimeUsd += delta;
				}
				state.seen[sessionId] = sessionTotalUsd;
				save();
			}
			return this.snapshot();
		},
		snapshot(): SpendSnapshot {
			rollDay();
			return {
				day: state.day,
				todayUsd: state.todayUsd,
				lifetimeUsd: state.lifetimeUsd,
			};
		},
	};
}

export type SpendLedger = ReturnType<typeof createSpendLedger>;
