/**
 * Wave 11, item 10: tell the helper (sidecar) the daily limit and today's
 * spend, now and whenever either changes. The helper uses them to refuse the
 * paid requests that start inside it (compaction, team starts). Best effort:
 * if the helper cannot be reached the screen's own limit still applies.
 *
 * Wave 13, item 12: a helper that restarts has no figure, and a helper with no
 * figure blocks nothing. So the figure is sent again whenever the connection
 * comes back, a failed send is retried with a growing pause, sends go one at
 * a time (a newer figure is never overtaken by an older one still in flight),
 * and every send carries an increasing `seq`.
 */
import { onSpendLedgerChange, type SpendLedger } from "./spend-ledger";
import type { createRoutingSettingsStore } from "./settings-store";

type Invoke = (command: string, args: Record<string, unknown>) => Promise<unknown>;

/** Called with true when the helper connection is up, false when it is not. */
export type ConnectionSubscribe = (handler: (connected: boolean) => void) => () => void;

const RETRY_FIRST_MS = 1_000;
const RETRY_MAX_MS = 30_000;

export function mirrorSpendGuard(options: {
	ledger: Pick<SpendLedger, "snapshot">;
	settings: Pick<ReturnType<typeof createRoutingSettingsStore>, "get" | "subscribe">;
	invoke: Invoke;
	subscribeConnection?: ConnectionSubscribe;
}): () => void {
	let seq = 0;
	let inFlight = false;
	let again = false;
	let failures = 0;
	let stopped = false;
	let retryTimer: ReturnType<typeof setTimeout> | null = null;

	const clearRetry = () => {
		if (retryTimer !== null) clearTimeout(retryTimer);
		retryTimer = null;
	};
	const scheduleRetry = () => {
		clearRetry();
		const delay = Math.min(RETRY_MAX_MS, RETRY_FIRST_MS * 2 ** Math.max(0, failures - 1));
		retryTimer = setTimeout(() => {
			retryTimer = null;
			send();
		}, delay);
	};
	const settle = (ok: boolean) => {
		inFlight = false;
		if (stopped) return;
		if (ok) failures = 0;
		else failures += 1;
		if (again) {
			again = false;
			send();
		} else if (!ok) {
			scheduleRetry();
		}
	};
	const send = () => {
		if (stopped) return;
		if (inFlight) {
			// Wait for the one in flight, then send the latest figure.
			again = true;
			return;
		}
		clearRetry();
		let call: Promise<unknown>;
		try {
			const snap = options.ledger.snapshot();
			seq += 1;
			inFlight = true;
			call = Promise.resolve(
				options.invoke("set_spend_guard", {
					day: snap.day,
					todayUsd: snap.todayUsd,
					dailyLimitUsd: options.settings.get().dailySpendLimitUsd,
					seq,
				}),
			);
		} catch {
			// Never let a mirror failure reach the screen.
			settle(false);
			return;
		}
		call.then(
			() => settle(true),
			() => settle(false),
		);
	};
	send();
	const offLedger = onSpendLedgerChange(send);
	const offSettings = options.settings.subscribe(send);
	let offConnection: (() => void) | null = null;
	if (options.subscribeConnection) {
		let last: boolean | null = null;
		offConnection = options.subscribeConnection((connected) => {
			const wasUp = last;
			last = connected;
			// The first report only says where we are; a later up-after-down
			// (or up-after-unknown) means the helper may have restarted.
			if (connected && wasUp !== null && wasUp !== true) send();
		});
	}
	return () => {
		stopped = true;
		clearRetry();
		offLedger();
		offSettings();
		offConnection?.();
	};
}
