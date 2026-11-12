import { type SetStateAction, useCallback, useRef, useState } from "react";

/**
 * The files chosen for the next message of one thread. When `store` is given
 * (the app keeps one above the chat panes, like the typed-text drafts) the
 * files outlive the pane: opening another thread or the Sessions view and
 * coming back keeps them. Wave 13, item 22.
 */
export function usePendingAttachments(
	store?: Map<string, File[]>,
	threadId?: string,
) {
	const [files, setFiles] = useState<File[]>(() =>
		store && threadId !== undefined ? (store.get(threadId) ?? []) : [],
	);
	const currentFiles = useRef(files);
	// Resolve edits synchronously so stale send callbacks merge the latest draft.
	const updateFiles = useCallback(
		(update: SetStateAction<File[]>) => {
			const next =
				typeof update === "function" ? update(currentFiles.current) : update;
			currentFiles.current = next;
			if (store && threadId !== undefined) {
				if (next.length > 0) store.set(threadId, next);
				else store.delete(threadId);
			}
			setFiles(next);
		},
		[store, threadId],
	);
	return [files, updateFiles] as const;
}
