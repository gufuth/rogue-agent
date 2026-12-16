import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { desktopClient } from "@/lib/desktop-client";

/** Mirrors the sidecar BrowserSettingsView. */
export interface BrowserSettingsView {
	chromeReady: boolean;
	ownProfileExists: boolean;
	ownProfilePath?: string;
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function BrowserSettings() {
	const [view, setView] = useState<BrowserSettingsView | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [note, setNote] = useState<string | null>(null);

	const refresh = useCallback(async () => {
		try {
			setView(await desktopClient.invoke<BrowserSettingsView>("get_browser_settings"));
			setError(null);
		} catch (e) {
			setError(errorText(e));
		}
	}, []);

	useEffect(() => {
		void refresh();
	}, [refresh]);

	const clear = async () => {
		setBusy(true);
		setNote(null);
		try {
			setView(await desktopClient.invoke<BrowserSettingsView>("clear_browser_data"));
			setNote("Erased. The agent's own browser starts fresh.");
		} catch (e) {
			setError(errorText(e));
		} finally {
			setBusy(false);
		}
	};

	const clearCacheOnly = async () => {
		setBusy(true);
		setNote(null);
		try {
			setView(await desktopClient.invoke<BrowserSettingsView>("clear_browser_cache"));
			setNote("Browser cache cleared. Saved logins and cookies were kept.");
		} catch (e) {
			setError(errorText(e));
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="flex flex-col gap-3 border-b py-4" data-testid="browser-settings">
			<div className="flex flex-col gap-1">
				<p className="text-base font-semibold text-foreground">Browser</p>
				<p className="text-sm text-muted-foreground">
					Rogue Agent has its own private browser. It can also work in a new tab of your own Chrome, where you are already signed in.
				</p>
				{error ? (
					<p className="text-xs text-destructive" role="alert">
						Could not read the browser status: {error}
					</p>
				) : null}
			</div>

			<div className="flex flex-col gap-1">
				<p className="text-sm font-medium text-foreground">
					Your Chrome: {view === null ? "checking…" : view.chromeReady ? "ready" : "not switched on"}
				</p>
				{view && !view.chromeReady ? (
					<p className="text-xs text-muted-foreground">
						One-time setup: open Chrome, type chrome://inspect/#remote-debugging in the address bar, and turn on remote debugging. Leave Chrome open. The first time the agent uses your Chrome, Chrome asks you to click Allow.
					</p>
				) : (
					<p className="text-xs text-muted-foreground">
						Ask the agent to "use my Chrome". It opens its own tab and closes it when done.
					</p>
				)}
				<div className="flex flex-wrap items-center gap-2">
					<Button
						aria-label="Check Chrome again"
						className="min-h-8"
						onClick={() => void refresh()}
						size="sm"
						type="button"
						variant="ghost"
					>
						Check again
					</Button>
					{view && !view.chromeReady ? (
						<Button
							className="min-h-8"
							onClick={() => {
								void navigator.clipboard?.writeText("chrome://inspect/#remote-debugging");
								setNote("Copied chrome://inspect/#remote-debugging to clipboard.");
							}}
							size="sm"
							type="button"
							variant="outline"
						>
							Copy inspect URL
						</Button>
					) : null}
				</div>
			</div>

			<div className="flex flex-col gap-1">
				<p className="text-sm font-medium text-foreground">The agent's own browser data</p>
				<p className="text-xs text-muted-foreground">
					Holds any sites you signed in to there. Erasing it signs you out of them. Your own Chrome is not touched.
				</p>
				{view?.ownProfilePath ? (
					<p className="break-all text-xs text-muted-foreground">
						Folder: {view.ownProfilePath}
					</p>
				) : null}
				<div className="flex flex-wrap items-center gap-2">
					<Button
						aria-label="Clear browser cache (keeps logins)"
						className="min-h-8 shrink-0"
						disabled={busy || view === null || !view.ownProfileExists}
						onClick={() => void clearCacheOnly()}
						size="sm"
						type="button"
						variant="outline"
					>
						Clear cache (keeps logins)
					</Button>
					<Button
						aria-label="Clear the agent's browser data"
						className="min-h-8 shrink-0"
						disabled={busy || view === null || !view.ownProfileExists}
						onClick={() => void clear()}
						size="sm"
						type="button"
						variant="ghost"
					>
						Clear all data (signs out)
					</Button>
					<p className="text-xs text-muted-foreground" role="status">
						{note ?? (view && !view.ownProfileExists ? "Nothing saved." : "")}
					</p>
				</div>
			</div>
		</div>
	);
}
