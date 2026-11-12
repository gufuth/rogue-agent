"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useOptionalWorkspaceRoot } from "@/contexts/workspace-context";
import { desktopClient, openExternalUrl } from "@/lib/desktop-client";
import { requestOpenChanges } from "@/lib/open-changes";
import { cleanLocalUrl, type RunEndSummary, resultTarget } from "@/lib/run-end";

/**
 * The one home for the finished-run buttons: Open the result, See what
 * changed, Roll back. They live in the pane's "What it made" card, or in the
 * thin status line when the pane is closed, and nowhere else.
 */
export function RunEndActions({
	summary,
	onRollBack,
}: {
	summary: RunEndSummary;
	onRollBack?: () => void;
}) {
	const workspaceRoot = useOptionalWorkspaceRoot();
	const url = summary.url ? cleanLocalUrl(summary.url) : null;
	const target = url ?? resultTarget(summary.paths ?? [], workspaceRoot);
	const [openError, setOpenError] = useState<string | null>(null);
	const openResult = async () => {
		if (!target) return;
		setOpenError(null);
		try {
			if (url) await openExternalUrl(url);
			else await desktopClient.invoke("open_local_path", { path: target });
		} catch {
			setOpenError("Could not open it. You can find it in the Changes list.");
		}
	};
	return (
		<div className="flex flex-wrap items-center gap-x-2 gap-y-1" data-testid="run-end-actions">
			{target ? (
				<Button
					data-testid="open-result"
					onClick={() => void openResult()}
					size="sm"
					title={
						url
							? `Open the page this run started: ${url}`
							: "Open what was made: the page in your browser, or the folder it is in."
					}
					type="button"
				>
					{url ? "Open the page" : "Open folder"}
				</Button>
			) : null}
			{summary.filesChanged > 0 || target ? (
				<Button
					className="text-calm-t2 hover:text-calm-t1"
					data-testid="see-changes"
					onClick={requestOpenChanges}
					size="sm"
					title="Open the list of every file this run changed, with what was added or removed."
					type="button"
					variant="ghost"
				>
					See what changed
				</Button>
			) : null}
			{onRollBack ? (
				<Button
					className="text-calm-t2 hover:text-calm-t1"
					data-testid="roll-back"
					onClick={onRollBack}
					size="sm"
					title="Go back to how things were before this run. You see which files change before anything happens."
					type="button"
					variant="ghost"
				>
					Roll back
				</Button>
			) : null}
			{openError ? (
				<p className="w-full text-xs text-calm-fail" role="alert">
					{openError}
				</p>
			) : null}
		</div>
	);
}
