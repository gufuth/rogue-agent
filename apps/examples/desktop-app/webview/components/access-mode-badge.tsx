import { useEffect, useState } from "react";
import { desktopClient } from "@/lib/desktop-client";

export const ACCESS_CHANGED_EVENT = "rogue-access-changed";

type Mode = "full" | "guarded";

/**
 * Always-visible access mode. Full access lets the agent reach local network
 * addresses and run PowerShell with fewer questions, so the current mode is
 * stated in words (not color alone) and one click opens the switch.
 */
export function AccessModeBadge({ onOpen }: { onOpen: () => void }) {
	const [mode, setMode] = useState<Mode | null>(null);

	useEffect(() => {
		let cancelled = false;
		const read = () => {
			desktopClient
				.invoke<{ mode: Mode }>("get_access_settings")
				.then((view) => {
					if (!cancelled) setMode(view.mode);
				})
				.catch(() => undefined);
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

	if (mode === null) return null;
	const full = mode === "full";
	return (
		<button
			aria-label={`Access mode: ${full ? "Full access" : "Guarded"}. Open settings`}
			className="mb-1 flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-[11px] text-muted-foreground hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
			data-mode={mode}
			data-testid="access-mode-badge"
			onClick={onOpen}
			title={
				full
					? "Full access: local network, logged-in browser tools and PowerShell with fewer questions"
					: "Guarded: asks before risky commands and stays off local network addresses"
			}
			type="button"
		>
			<span
				aria-hidden="true"
				className={`size-1.5 shrink-0 rounded-full ${full ? "bg-[var(--ra-risk)]" : "bg-muted-foreground/60"}`}
			/>
			<span className="truncate">{full ? "Full access" : "Guarded"}</span>
		</button>
	);
}
