"use client";

import { useEffect, useRef, useState } from "react";
import { runAnnouncement } from "@/lib/run-announcement";
import { setTaskbarProgress, taskbarProgressFor } from "@/lib/taskbar-progress";

/** Visually hidden polite status line: "Working", "Finished", "Stopped". */
export function RunAnnouncer({ status }: { status: string }) {
	const previous = useRef<string | null>(null);
	const [text, setText] = useState("");
	useEffect(() => {
		const message = runAnnouncement(previous.current, status);
		previous.current = status;
		if (message) setText(message);
	}, [status]);
	useEffect(() => {
		void setTaskbarProgress(taskbarProgressFor(status));
	}, [status]);
	return (
		<div aria-atomic="true" aria-live="polite" className="sr-only" role="status">
			{text}
		</div>
	);
}
