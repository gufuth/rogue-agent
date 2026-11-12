"use client";

import { useEffect, useState } from "react";
import {
	createSpendLedger,
	onSpendLedgerChange,
	SPEND_LEDGER_SLOT,
	type SpendSnapshot,
} from "@/lib/routing/spend-ledger";

function browserStorage(): Storage | null {
	try {
		return typeof window === "undefined" ? null : window.localStorage;
	} catch {
		return null;
	}
}

/**
 * Today's spend from the same ledger the bar above the chat reads. It updates
 * when any call is booked in this window, and when another window writes the
 * ledger.
 */
export function useSpendToday(): SpendSnapshot | null {
	const [snapshot, setSnapshot] = useState<SpendSnapshot | null>(null);
	useEffect(() => {
		const ledger = createSpendLedger({ storage: browserStorage(), shared: true });
		const refresh = () => setSnapshot(ledger.snapshot());
		refresh();
		const off = onSpendLedgerChange(refresh);
		const onStorage = (event: StorageEvent) => {
			if (event.key === SPEND_LEDGER_SLOT) refresh();
		};
		window.addEventListener("storage", onStorage);
		return () => {
			off();
			window.removeEventListener("storage", onStorage);
		};
	}, []);
	return snapshot;
}
