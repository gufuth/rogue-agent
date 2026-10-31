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

	useEffect(() => {
		let cancelled = false;
		desktopClient
			.invoke<AccessSettingsView>("get_access_settings")
			.then((next) => {
				if (!cancelled) setView(next);
			})
			.catch((e) => {
				if (!cancelled) setError(errorText(e));
			});
		return () => {
			cancelled = true;
		};
	}, []);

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

	const full = view?.mode !== "guarded";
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
				{error ? (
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
