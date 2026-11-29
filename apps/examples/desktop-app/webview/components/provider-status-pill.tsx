"use client";

import { Check, Copy, Cpu, Globe, RefreshCw, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { desktopClient } from "@/lib/desktop-client";
import {
	CURATED_LOCAL_MODELS,
	isLocalProvider,
	LOCAL_PROVIDER_DEFAULTS,
	type LocalProviderId,
} from "@/lib/local-providers";
import { getDefaultProfile, OPENROUTER_PROVIDER_ID } from "@/lib/model-profiles";
import { cn } from "@/lib/utils";

type HealthState = {
	online: boolean;
	latencyMs?: number;
	models: Array<{
		id: string;
		contextLength?: number;
		loaded?: boolean;
		quantization?: string;
	}>;
	error?: string;
	checkedAt: number;
};

type ProviderStatusPillProps = {
	providerId: string;
	modelId: string;
	onSelectProvider: (providerId: string, modelId?: string) => void;
	onLocalContextWindow?: (contextLength: number | undefined) => void;
	onOpenProviderSettings?: () => void;
};

function shortModelLabel(modelId: string): string {
	const trimmed = modelId.trim();
	if (!trimmed) return "No model";
	const tail = trimmed.split("/").pop() ?? trimmed;
	return tail.length > 26 ? `${tail.slice(0, 24)}…` : tail;
}

function providerShortLabel(providerId: string): string {
	const id = providerId.trim().toLowerCase();
	if (id === "lmstudio") return "Local Fast";
	if (id === "strata") return "Local Heavy";
	if (id === "openrouter") return "Cloud";
	return providerId || "Cloud";
}

export function ProviderStatusPill({
	providerId,
	modelId,
	onSelectProvider,
	onLocalContextWindow,
	onOpenProviderSettings,
}: ProviderStatusPillProps) {
	const [open, setOpen] = useState(false);
	const [checking, setChecking] = useState<LocalProviderId | null>(null);
	const [unloading, setUnloading] = useState(false);
	const [unloadNotice, setUnloadNotice] = useState<string | null>(null);
	const [copiedCmd, setCopiedCmd] = useState(false);
	const [healthByProvider, setHealthByProvider] = useState<
		Partial<Record<LocalProviderId, HealthState>>
	>({});

	const activeLocal = isLocalProvider(providerId);
	const normalizedProvider = providerId.trim().toLowerCase();
	const activeHealth =
		normalizedProvider === "lmstudio" || normalizedProvider === "strata"
			? healthByProvider[normalizedProvider]
			: undefined;

	const checkHealth = useCallback(
		async (target: LocalProviderId) => {
			setChecking(target);
			try {
				const res = await desktopClient.checkLocalProviderHealth({
					providerId: target,
					baseUrl: LOCAL_PROVIDER_DEFAULTS[target].baseUrl,
				});
				const nextModels = res.models ?? [];
				setHealthByProvider((prev) => ({
					...prev,
					[target]: {
						online: res.online,
						latencyMs: res.latencyMs,
						models: nextModels,
						error: res.error,
						checkedAt: Date.now(),
					},
				}));
				if (target === normalizedProvider && onLocalContextWindow) {
					const matched =
						nextModels.find((m) => m.id === modelId) ?? nextModels[0];
					onLocalContextWindow(matched?.contextLength);
				}
			} catch (error) {
				setHealthByProvider((prev) => ({
					...prev,
					[target]: {
						online: false,
						models: [],
						error: error instanceof Error ? error.message : String(error),
						checkedAt: Date.now(),
					},
				}));
			} finally {
				setChecking((prev) => (prev === target ? null : prev));
			}
		},
		[modelId, normalizedProvider, onLocalContextWindow],
	);

	// On-demand only: check active local provider when popover opens (never poll in background).
	useEffect(() => {
		if (!open) return;
		if (normalizedProvider === "lmstudio" || normalizedProvider === "strata") {
			void checkHealth(normalizedProvider);
		}
	}, [open, normalizedProvider, checkHealth]);

	const handleSwitch = async (nextProvider: string, nextModel?: string) => {
		const prevLocal = normalizedProvider;
		if (prevLocal === "lmstudio" && nextProvider !== "lmstudio") {
			void desktopClient.unloadLocalProvider("lmstudio").catch(() => undefined);
		}
		if (nextProvider === OPENROUTER_PROVIDER_ID) {
			onLocalContextWindow?.(undefined);
		}
		onSelectProvider(nextProvider, nextModel);
		if (nextProvider === "lmstudio" || nextProvider === "strata") {
			void checkHealth(nextProvider);
		}
		setOpen(false);
	};

	const handleUnloadVram = async () => {
		setUnloading(true);
		setUnloadNotice(null);
		try {
			const res = await desktopClient.unloadLocalProvider("lmstudio");
			setUnloadNotice(
				res.ok
					? "Graphics memory cleared."
					: res.reason || "Could not clear graphics memory.",
			);
			await checkHealth("lmstudio");
		} catch (error) {
			setUnloadNotice(error instanceof Error ? error.message : String(error));
		} finally {
			setUnloading(false);
		}
	};

	const handleCopyStrataCommand = async () => {
		const strataModel = CURATED_LOCAL_MODELS.find((m) => m.providerId === "strata");
		if (!strataModel?.launchCommand) return;
		try {
			await navigator.clipboard.writeText(strataModel.launchCommand);
			setCopiedCmd(true);
			window.setTimeout(() => setCopiedCmd(false), 1600);
		} catch {
			// Ignore clipboard failures.
		}
	};

	const dotClass = !activeLocal
		? "bg-calm-done"
		: activeHealth === undefined
			? "bg-calm-live"
			: activeHealth.online
				? "bg-calm-done"
				: "bg-[var(--ra-risk)]";

	return (
		<Popover onOpenChange={setOpen} open={open}>
			<PopoverTrigger asChild>
				<Button
					aria-label={`Model provider: ${providerShortLabel(providerId)}, ${modelId}`}
					className="flex h-7 max-w-[230px] items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground hover:bg-surface-hover hover:text-foreground"
					data-testid="provider-status-pill"
					size="sm"
					title="Switch between Cloud (OpenRouter), Local Fast (LM Studio), and Local Heavy (Strata)"
					type="button"
					variant="ghost"
				>
					<span className={cn("size-2 shrink-0 rounded-full", dotClass)} />
					<span className="truncate font-medium text-foreground">
						{providerShortLabel(providerId)}
					</span>
					<span className="hidden truncate opacity-75 sm:inline">
						· {shortModelLabel(modelId)}
					</span>
				</Button>
			</PopoverTrigger>
			<PopoverContent align="end" className="w-84 p-3" data-testid="provider-switcher-popover">
				<div className="flex items-center justify-between border-b border-border pb-2">
					<span className="text-xs font-medium text-foreground">
						Where models run
					</span>
					{activeLocal ? (
						<span className="text-[11px] text-muted-foreground">
							Local · Free
						</span>
					) : (
						<span className="text-[11px] text-muted-foreground">Cloud</span>
					)}
				</div>

				<div className="mt-2 space-y-1.5">
					{/* Provider 1: OpenRouter */}
					<button
						className={cn(
							"flex w-full items-center justify-between rounded-md border px-2.5 py-2 text-left text-xs transition-colors",
							normalizedProvider === OPENROUTER_PROVIDER_ID
								? "border-[var(--accent-7)] bg-[var(--accent-2)] text-foreground"
								: "border-border bg-background/50 text-muted-foreground hover:bg-surface-hover hover:text-foreground",
						)}
						onClick={() =>
							void handleSwitch(
								OPENROUTER_PROVIDER_ID,
								getDefaultProfile().openRouterModelId,
							)
						}
						type="button"
					>
						<div className="flex items-center gap-2">
							<Globe className="size-3.5 text-[var(--accent-11)]" />
							<div>
								<div className="font-medium text-foreground">
									Cloud · OpenRouter
								</div>
								<div className="text-[11px] text-muted-foreground">
									Online · Best quality, uses your API balance
								</div>
							</div>
						</div>
						{normalizedProvider === OPENROUTER_PROVIDER_ID ? (
							<Check className="size-3.5 text-[var(--accent-11)]" />
						) : null}
					</button>

					{/* Provider 2 & 3: LM Studio and Strata */}
					{(["lmstudio", "strata"] as const).map((localId) => {
						const info = LOCAL_PROVIDER_DEFAULTS[localId];
						const health = healthByProvider[localId];
						const isActive = normalizedProvider === localId;
						const curated = CURATED_LOCAL_MODELS.filter(
							(m) => m.providerId === localId,
						);
						const discovered = health?.models ?? [];
						const isChecking = checking === localId;
						const title =
							localId === "lmstudio"
								? "Local Fast · LM Studio"
								: "Local Heavy · Strata";
						const subtitle =
							localId === "lmstudio"
								? "Your graphics card · Free & private"
								: "Graphics card + 64 GB RAM · Giant 125B";
						return (
							<div
								className={cn(
									"rounded-md border p-2 text-xs transition-colors",
									isActive
										? "border-[var(--accent-7)] bg-[var(--accent-2)]"
										: "border-border bg-background/50",
								)}
								key={localId}
							>
								<div className="flex items-center justify-between gap-2">
									<button
										className="flex min-w-0 flex-1 items-center gap-2 text-left"
										onClick={() =>
											void handleSwitch(
												localId,
												discovered[0]?.id ?? curated[0]?.modelId,
											)
										}
										type="button"
									>
										<Cpu className="size-3.5 shrink-0 text-[var(--accent-11)]" />
										<div className="min-w-0">
											<div className="flex items-center gap-1.5 font-medium text-foreground">
												<span>{title}</span>
												<span
													className={cn(
														"size-1.5 rounded-full",
														health === undefined
															? "bg-muted-foreground/50"
															: health.online
																? "bg-calm-done"
																: "bg-[var(--ra-risk)]",
													)}
												/>
												<span className="text-[11px] font-normal text-muted-foreground">
													{health === undefined
														? "Standby"
														: health.online
															? `Online${health.latencyMs ? ` (${health.latencyMs}ms)` : ""}`
															: "Offline"}
												</span>
											</div>
											<div className="truncate text-[11px] text-muted-foreground">
												{subtitle}
											</div>
										</div>
									</button>
									<Button
										aria-label={`Check ${info.shortLabel} status`}
										className="size-6 p-0"
										disabled={isChecking}
										onClick={() => void checkHealth(localId)}
										size="sm"
										title="Check local server status"
										type="button"
										variant="ghost"
									>
										<RefreshCw
											className={cn("size-3", isChecking && "animate-spin")}
										/>
									</Button>
								</div>

								<div className="mt-1.5 space-y-1">
									{curated.map((preset) => {
										const liveMatch = discovered.find((d) => d.id === preset.modelId);
										return (
											<button
												className={cn(
													"flex w-full flex-col rounded px-1.5 py-1 text-left transition-colors hover:bg-surface-hover",
													isActive && modelId === preset.modelId && "bg-surface",
												)}
												key={preset.modelId}
												onClick={() => void handleSwitch(localId, preset.modelId)}
												title={preset.quantNote}
												type="button"
											>
												<div className="flex items-center justify-between gap-2">
													<span className="font-medium text-foreground">
														{preset.displayName}
													</span>
													{liveMatch?.loaded === true ? (
														<span className="text-[10px] text-calm-done">
															Loaded
														</span>
													) : liveMatch?.loaded === false ? (
														<span className="text-[10px] text-muted-foreground">
															Ready
														</span>
													) : null}
												</div>
												<span className="text-[10px] text-muted-foreground">
													{preset.badge}
												</span>
											</button>
										);
									})}
								</div>

								{isActive ? (
									<div className="mt-2 flex items-center justify-between border-t border-border/60 pt-1.5">
										<span className="text-[10px] text-muted-foreground">
											Auto: lean tools · clears idle memory
										</span>
										{localId === "lmstudio" ? (
											<Button
												className="h-6 gap-1 px-2 text-[11px]"
												disabled={unloading}
												onClick={() => void handleUnloadVram()}
												size="sm"
												type="button"
												variant="secondary"
											>
												<Trash2 className="size-3" />
												Free memory
											</Button>
										) : null}
									</div>
								) : null}

								{localId === "strata" && health && !health.online ? (
									<div className="mt-2 border-t border-border/60 pt-1.5">
										<p className="text-[11px] text-[var(--ra-risk)]">
											Strata is offline on 127.0.0.1:8080. Start it with:
										</p>
										<div className="mt-1 flex items-center gap-1">
											<code className="flex-1 truncate rounded bg-background px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
												-t 8 -ctk q8_0 -ctv q8_0 -fa on
											</code>
											<Button
												className="h-6 px-2 text-[10px]"
												onClick={() => void handleCopyStrataCommand()}
												size="sm"
												type="button"
												variant="secondary"
											>
												<Copy className="mr-1 size-3" />
												{copiedCmd ? "Copied" : "Copy"}
											</Button>
										</div>
									</div>
								) : null}
							</div>
						);
					})}
				</div>

				{unloadNotice ? (
					<p className="mt-2 text-[11px] text-muted-foreground">
						{unloadNotice}
					</p>
				) : null}

				{onOpenProviderSettings ? (
					<div className="mt-2 border-t border-border pt-2">
						<Button
							className="h-7 w-full justify-center text-xs"
							onClick={() => {
								setOpen(false);
								onOpenProviderSettings();
							}}
							size="sm"
							type="button"
							variant="ghost"
						>
							Provider settings
						</Button>
					</div>
				) : null}
			</PopoverContent>
		</Popover>
	);
}
