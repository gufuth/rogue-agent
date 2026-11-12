import { useEffect, useState } from "react";
import { Switch } from "@cline/ui";
import { ACCESS_CHANGED_EVENT } from "@/components/access-mode-badge";
import { desktopClient } from "@/lib/desktop-client";

interface AccessSettingsView {
	mode: "full" | "guarded";
	envOverride: boolean;
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function AccessSettings() {
	const [view, setView] = useState<AccessSettingsView | null>(null);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const [readFailed, setReadFailed] = useState(false);
	const [attempt, setAttempt] = useState(0);

	useEffect(() => {
		let cancelled = false;
		desktopClient
			.invoke<AccessSettingsView>("get_access_settings")
			.then((next) => {
				if (cancelled) return;
				setView(next);
				setReadFailed(false);
			})
			.catch((e) => {
				if (cancelled) return;
				setReadFailed(true);
				setError(errorText(e));
			});
		return () => {
			cancelled = true;
		};
	}, [attempt]);

	const change = async (full: boolean) => {
		setSaving(true);
		setError(null);
		try {
			setView(
				await desktopClient.invoke<AccessSettingsView>("set_access_settings", {
					mode: full ? "full" : "guarded",
				}),
			);
			window.dispatchEvent(new Event(ACCESS_CHANGED_EVENT));
		} catch (e) {
			setError(errorText(e));
		} finally {
			setSaving(false);
		}
	};

	// An unknown mode is never drawn as "Full access".
	const full = view?.mode === "full";
	return (
		<div
			className="flex py-4 items-center justify-between gap-5 border-b max-[720px]:flex-col max-[720px]:items-stretch"
			data-testid="access-settings"
		>
			<div className="flex flex-col gap-1">
				<p className="text-base font-semibold text-foreground">Full access</p>
				<p className="text-sm text-muted-foreground">
					On: the agent can open local and private web addresses, use your
					logged-in browser tools and run PowerShell with fewer questions. Off:
					it stays out of local network addresses and asks before risky commands.
				</p>
				{view?.envOverride ? (
					<p className="text-xs text-muted-foreground">
						A setting on this computer (ROGUE_ACCESS_MODE) is choosing this, so the
						switch will not take effect.
					</p>
				) : null}
				{view === null && !readFailed ? (
					<p className="text-xs text-muted-foreground" role="status">
						Checking the current setting...
					</p>
				) : null}
				{view === null && readFailed ? (
					<p className="flex items-center gap-2 text-xs text-destructive" role="alert">
						<span>Could not read the current setting. {error}</span>
						<button
							className="rounded-md border border-border px-2 py-0.5 text-foreground hover:bg-surface-hover"
							onClick={() => {
								setError(null);
								setReadFailed(false);
								setAttempt((n) => n + 1);
							}}
							type="button"
						>
							Retry
						</button>
					</p>
				) : null}
				{error && !(view === null && readFailed) ? (
					<p className="text-xs text-destructive" role="alert">
						{error}
					</p>
				) : null}
			</div>
			<Switch
				aria-label="Full access"
				checked={full}
				disabled={saving || view === null}
				onCheckedChange={(checked) => void change(checked)}
			/>
		</div>
	);
}
