"use client";

import { PanelRight, PanelRightClose } from "lucide-react";
import { Button } from "@/components/ui/button";

/** Top-bar button that opens and closes the right-hand Progress pane. */
export function ProgressPaneToggle({
	open,
	onToggle,
}: {
	open: boolean;
	onToggle: () => void;
}) {
	return (
		<Button
			aria-label={open ? "Hide progress" : "Show progress"}
			aria-pressed={open}
			className="text-muted-foreground hover:text-foreground"
			data-testid="progress-pane-toggle"
			onClick={onToggle}
			size="icon-sm"
			title={
				open
					? "Hide the progress pane."
					: "Show the progress pane: every stage, what the agent is doing now, Stop."
			}
			type="button"
			variant="ghost"
		>
			{open ? <PanelRightClose className="size-4" /> : <PanelRight className="size-4" />}
		</Button>
	);
}
