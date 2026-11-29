"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	type ChangeDeltaCache,
	type JournalDiffSummary,
	loadJournalState,
} from "@/lib/journal-diff-summary";
import { createFileChangesClient, type FileChangeView } from "@/lib/file-changes";

const POLL_MS = 4000;

/**
 * "+N -M" for the header chip, from the edit journal (see
 * lib/journal-diff-summary). `null` means the journal has nothing for this
 * session, and the caller keeps showing its tool-call based figure.
 * `refresh()` re-reads at once (called after an undo).
 */
export function useJournalDiffSummary(
	sessionId: string | null | undefined,
	enabled: boolean,
	injected?: ReturnType<typeof createFileChangesClient>,
) {
	const client = useMemo(
		() => injected ?? createFileChangesClient(),
		[injected],
	);
	const [summary, setSummary] = useState<JournalDiffSummary | null>(null);
	const [changes, setChanges] = useState<FileChangeView[]>([]);
	const cache = useRef<ChangeDeltaCache>(new Map());
	const current = useRef<string | null | undefined>(sessionId);
	current.current = sessionId;

	const refresh = useCallback(async () => {
		const id = sessionId;
		if (!id || !enabled) return;
		try {
			const next = await loadJournalState(client, id, cache.current);
			if (current.current === id) {
				setSummary(next.summary);
				setChanges(next.changes);
			}
		} catch {
			// Keep the last figure; the next poll tries again.
		}
	}, [client, enabled, sessionId]);

	useEffect(() => {
		cache.current = new Map();
		setSummary(null);
		setChanges([]);
		if (!sessionId || !enabled) return;
		void refresh();
		const onVisible = () => {
			if (document.visibilityState === "visible") {
				void refresh();
			}
		};
		const timer = window.setInterval(onVisible, POLL_MS);
		document.addEventListener("visibilitychange", onVisible);
		return () => {
			window.clearInterval(timer);
			document.removeEventListener("visibilitychange", onVisible);
		};
	}, [sessionId, enabled, refresh]);

	return { summary, changes, refresh };
}
