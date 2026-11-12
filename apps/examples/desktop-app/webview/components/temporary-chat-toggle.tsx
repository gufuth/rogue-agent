import { useSyncExternalStore } from "react";
import {
	armTemporaryChat,
	isTemporaryArmed,
	isTemporarySession,
	subscribeTemporaryChat,
} from "@/lib/temporary-chat";

/**
 * Header switch for Temporary chat. Shown on a chat that has not started yet
 * (click to arm) and, once a temporary chat has started, as a fixed label.
 * An ordinary started chat shows nothing: memory was already on when it began.
 */
export function TemporaryChatToggle({ sessionId }: { sessionId: string | undefined }) {
	const armed = useSyncExternalStore(subscribeTemporaryChat, isTemporaryArmed, () => false);
	const started = sessionId !== undefined && sessionId !== "";
	const temporary = started ? isTemporarySession(sessionId) : armed;
	if (started && !temporary) return null;
	return (
		<button
			aria-label="Temporary chat"
			aria-pressed={temporary}
			className={`flex items-center gap-1 rounded-md px-2 py-1 text-xs transition-colors hover:bg-surface-hover ${temporary ? "text-foreground" : "text-muted-foreground"}`}
			disabled={started}
			onClick={() => armTemporaryChat(!armed)}
			title="A temporary chat does not read memory and does not save anything to it."
			type="button"
		>
			{temporary ? "Temporary chat: not remembered" : "Temporary chat"}
		</button>
	);
}
