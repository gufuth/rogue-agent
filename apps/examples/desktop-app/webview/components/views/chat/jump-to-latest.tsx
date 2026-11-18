"use client";

import {
	MessageScrollerButton,
	useMessageScrollerScrollable,
} from "@cline/ui/components/message-scroller";
import { ArrowDownIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

/** "Jump to latest" or "Jump to latest (3 new)". `new` is how many messages arrived while scrolled away. */
export function jumpToLatestLabel(newCount: number): string {
	return newCount > 0 ? `Jump to latest (${newCount} new)` : "Jump to latest";
}

/**
 * The scroll-to-bottom button. Auto-scroll already pauses when the reader
 * scrolls up (the scroller primitive does that); this adds a plain label and a
 * count of what arrived while they were away.
 */
export function JumpToLatest({ messageCount }: { messageCount: number }) {
	const { end } = useMessageScrollerScrollable();
	const awayAt = useRef<number | null>(null);
	const [, bump] = useState(0);
	useEffect(() => {
		if (end && awayAt.current === null) awayAt.current = messageCount;
		if (!end && awayAt.current !== null) awayAt.current = null;
		bump((n) => n + 1);
	}, [end, messageCount]);
	const newCount =
		end && awayAt.current !== null ? Math.max(0, messageCount - awayAt.current) : 0;
	return (
		<MessageScrollerButton
			style={{
				width: "auto",
				paddingInline: "0.9rem",
				gap: "0.4rem",
				fontSize: "13px",
				opacity: 1,
				background: "var(--calm-s2)",
				color: "var(--calm-t1)",
				borderColor: "var(--calm-line)",
			}}
		>
			<ArrowDownIcon aria-hidden="true" />
			<span data-testid="jump-to-latest-label">{jumpToLatestLabel(newCount)}</span>
		</MessageScrollerButton>
	);
}
