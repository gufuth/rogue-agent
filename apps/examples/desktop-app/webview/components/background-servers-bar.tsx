"use client";

import { ChevronDown, ChevronRight, Server, Square } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { describeCommandPlain, FALLBACK_DONE } from "@/lib/command-plain";
import { desktopClient } from "@/lib/desktop-client";
import { cn } from "@/lib/utils";

export type BackgroundServer = {
	id: string;
	pid: number;
	kind: "detached" | "left-running";
	label: string;
	cwd?: string;
	sessionId?: string;
	startedAtMs: number;
	logPath: string;
};

const POLL_MS = 5_000;

/** Plain words for a known command ("Started a web server"); null when unknown, so the raw text still shows. */
function plainServerName(label: string): string | null {
	const text = describeCommandPlain(label);
	return text === FALLBACK_DONE ? null : text;
}

function isTauri(): boolean {
	return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function since(ms: number): string {
	const minutes = Math.max(0, Math.round((Date.now() - ms) / 60_000));
	if (minutes < 1) return "just now";
	if (minutes < 60) return `${minutes} min`;
	const hours = Math.floor(minutes / 60);
	return `${hours} h ${minutes % 60} min`;
}

/**
 * Lists servers and other processes the agent started that are still
 * running, each with a Stop button, and tells the native shell their pids so
 * closing the window can offer to stop them.
 */
export function BackgroundServersBar({ className }: { className?: string }) {
	const [servers, setServers] = useState<BackgroundServer[]>([]);
	const [open, setOpen] = useState(false);
	const [busy, setBusy] = useState<Record<string, boolean>>({});
	const [errors, setErrors] = useState<Record<string, string>>({});
	const lastPids = useRef<string>("");
	// Wave 10: a failed check or sync is shown, with Retry, never swallowed.
	const [checkError, setCheckError] = useState<string | null>(null);

	// Refreshes run one at a time. A request made while one is running is
	// remembered and runs once when it ends, so a slow older answer can never
	// land after a newer one.
	const running = useRef(false);
	const again = useRef(false);

	const refreshOnce = useCallback(async () => {
		let list: BackgroundServer[];
		try {
			const payload = await desktopClient.invoke<{ commands?: BackgroundServer[] }>(
				"list_background_commands",
			);
			list = Array.isArray(payload?.commands) ? payload.commands : [];
		} catch {
			setCheckError("Could not check running servers.");
			return;
		}
		setServers(list);
		setCheckError(null);
		const pids = list.map((item) => item.pid).sort((a, b) => a - b);
		const key = pids.join(",");
		if (key !== lastPids.current && isTauri()) {
			try {
				await desktopClient.invoke("set_background_servers", { pids });
				// Only a sync that worked is remembered, so a failed one is tried again.
				lastPids.current = key;
			} catch {
				setCheckError(
					"Could not tell the app about these servers, so closing the window may not offer to stop them.",
				);
			}
		}
	}, []);

	const refresh = useCallback(async () => {
		if (running.current) {
			again.current = true;
			return;
		}
		running.current = true;
		try {
			do {
				again.current = false;
				await refreshOnce();
			} while (again.current);
		} finally {
			running.current = false;
		}
	}, [refreshOnce]);

	useEffect(() => {
		void refresh();
		const timer = setInterval(() => void refresh(), POLL_MS);
		return () => clearInterval(timer);
	}, [refresh]);

	const stop = useCallback(
		async (id: string) => {
			setBusy((prev) => ({ ...prev, [id]: true }));
			setErrors((prev) => {
				const next = { ...prev };
				delete next[id];
				return next;
			});
			try {
				const result = await desktopClient.invoke<{ stopped: boolean; reason?: string }>(
					"stop_background_command",
					{ id },
				);
				if (!result?.stopped) {
					setErrors((prev) => ({ ...prev, [id]: result?.reason ?? "Could not stop it." }));
				}
			} catch (err) {
				setErrors((prev) => ({
					...prev,
					[id]: err instanceof Error ? err.message : "Could not stop it.",
				}));
			} finally {
				setBusy((prev) => ({ ...prev, [id]: false }));
				void refresh();
			}
		},
		[refresh],
	);

	if (servers.length === 0 && !checkError) return null;

	return (
		<div
			className={cn("mx-auto w-full max-w-3xl px-3 pb-1 text-[12px] text-calm-t3", className)}
			data-testid="background-servers"
		>
			{servers.length > 0 ? (
				<button
					aria-expanded={open}
					className="flex items-center gap-1.5 rounded-md px-2 py-0.5 text-calm-t3 hover:bg-calm-s1 hover:text-calm-t1"
					onClick={() => setOpen((value) => !value)}
					type="button"
				>
					{open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
					<Server className="size-3.5" />
					{servers.length === 1
						? "1 server running"
						: `${servers.length} servers running`}
				</button>
			) : null}
			{checkError ? (
				<p className="flex items-center gap-2 px-2 py-0.5 text-calm-fail" role="alert">
					<span>{checkError}</span>
					<button
						className="rounded-md border px-2 py-0.5 text-xs text-foreground hover:bg-muted/60"
						onClick={() => void refresh()}
						type="button"
					>
						Retry
					</button>
				</p>
			) : null}
			{open ? (
				<ul className="mt-1 divide-y rounded-md border bg-background">
					{servers.map((server) => (
						<li className="flex items-center gap-2 px-2 py-1.5" key={server.id}>
							<div className="min-w-0 flex-1">
								{plainServerName(server.label) ? (
									<>
										<p className="truncate text-sm text-foreground" title={server.label}>
											{plainServerName(server.label)}
										</p>
										{/* Two servers with the same plain name need something to tell them apart. */}
										{servers.filter(
											(other) => plainServerName(other.label) === plainServerName(server.label),
										).length > 1 ? (
											<p className="truncate font-mono text-[11px] text-muted-foreground">
												{server.label}
											</p>
										) : null}
									</>
								) : (
									<p className="truncate font-mono text-xs" title={server.label}>
										{server.label}
									</p>
								)}
								<p className="text-muted-foreground text-xs">
									Running for {since(server.startedAtMs)}
									{server.kind === "left-running"
										? ". Its output isn't being saved."
										: ""}
								</p>
								{errors[server.id] ? (
									<p className="text-calm-fail text-xs">{errors[server.id]}</p>
								) : null}
							</div>
							<button
								aria-label={`Stop ${server.label}`}
								className="flex shrink-0 items-center gap-1 rounded-md border px-2 py-1 text-xs hover:bg-muted/60 disabled:opacity-50"
								disabled={busy[server.id]}
								onClick={() => void stop(server.id)}
								type="button"
							>
								<Square className="size-3" />
								{busy[server.id] ? "Stopping..." : "Stop"}
							</button>
						</li>
					))}
				</ul>
			) : null}
		</div>
	);
}
