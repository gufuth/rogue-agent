import { useEffect, useState } from "react";
import { desktopClient } from "@/lib/desktop-client";

export const ACCESS_CHANGED_EVENT = "rogue-access-changed";

type Mode = "full" | "guarded";

/**
 * Always-visible access mode. Full access lets the agent reach local network
 * addresses and run PowerShell with fewer questions, so the current mode is
 * stated in words (not color alone) and one click opens the switch.
 */
export function AccessModeBadge({
	onOpen,
	compact = false,
}: {
	onOpen: () => void;
	/** Dot only, for the collapsed sidebar. The state is still in the label. */
	compact?: boolean;
}) {
	const [mode, setMode] = useState<Mode | null>(null);
	// Wave 10: a failed read is said out loud, never silence.
	const [readFailed, setReadFailed] = useState(false);

	useEffect(() => {
		let cancelled = false;
		const read = () => {
			desktopClient
				.invoke<{ mode: Mode }>("get_access_settings")
				.then((view) => {
					if (cancelled) return;
					setMode(view.mode);
					setReadFailed(false);
				})
				.catch(() => {
					if (!cancelled) setReadFailed(true);
				});
		};
		read();
		window.addEventListener(ACCESS_CHANGED_EVENT, read);
		window.addEventListener("focus", read);
		return () => {
			cancelled = true;
			window.removeEventListener(ACCESS_CHANGED_EVENT, read);
			window.removeEventListener("focus", read);
		};
	}, []);

	if (mode === null && !readFailed) return null;
	const full = mode === "full";
	const name =
		mode === null ? "Access mode unknown" : full ? "Full access" : "Guarded";
	const stale = readFailed && mode !== null;
	const label = stale ? `${name} (may be out of date)` : name;
	return (
		<button
			aria-label={
				mode === null
					? "Access mode unknown. Open settings"
					: `Access mode: ${name}${stale ? ", may be out of date" : ""}. Open settings`
			}
			className={
				compact
					? "mb-1 flex size-9 items-center justify-center rounded-md text-muted-foreground hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
					: "mb-1 flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-[11px] text-muted-foreground hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
			}
			data-mode={mode ?? "unknown"}
			data-testid="access-mode-badge"
			onClick={onOpen}
			title={
				mode === null
					? "The app could not read the access mode. Open settings to check it."
					: stale
						? "The last read of the access mode failed, so this may be out of date."
						: full
							? "Full access: local network, logged-in browser tools and PowerShell with fewer questions"
							: "Guarded: asks before risky commands and stays off local network addresses"
			}
			type="button"
		>
			<span
				aria-hidden="true"
				className={`size-1.5 shrink-0 rounded-full ${mode === null ? "bg-[var(--ra-risk)]" : full ? "bg-[var(--ra-risk)]" : "bg-muted-foreground/60"}`}
			/>
			{compact ? null : <span className="truncate">{label}</span>}
		</button>
	);
}
