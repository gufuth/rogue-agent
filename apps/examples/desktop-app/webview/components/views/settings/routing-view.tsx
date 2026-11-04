"use client";

import { SpendBreakdown } from "./spend-breakdown";
import { Switch } from "@cline/ui";
import { useSyncExternalStore } from "react";
import { Input } from "@/components/ui/input";
import {
	CORE_PROFILES,
	formatPresetPrice,
	QUALITY_PRESET_PROFILES,
} from "@/lib/model-profiles";
import { routingSettingsStore } from "@/lib/routing/settings-store";
import type { RoutingSettings } from "@/lib/routing/types";
import { PageFrame, PageHeader } from "../page-layout";

function useRoutingSettings() {
	const settings = useSyncExternalStore(
		routingSettingsStore.subscribe,
		routingSettingsStore.get,
		routingSettingsStore.serverSnapshot,
	);
	return [settings, routingSettingsStore.set] as const;
}

const toNumber = (raw: string): number | null => {
	if (raw.trim() === "") return null;
	const value = Number(raw);
	return Number.isFinite(value) && value >= 0 ? value : null;
};

const toList = (raw: string) =>
	raw
		.split(",")
		.map((part) => part.trim())
		.filter(Boolean);

function Row({
	title,
	description,
	children,
}: {
	title: string;
	description: string;
	children: React.ReactNode;
}) {
	return (
		<div className="grid grid-cols-[1fr_auto] items-center gap-4 border-b border-border/60 py-4">
			<div>
				<p className="text-sm font-medium">{title}</p>
				<p className="text-xs text-muted-foreground">{description}</p>
			</div>
			<div className="flex items-center gap-2">{children}</div>
		</div>
	);
}

export function RoutingSettingsContent() {
	const [settings, save] = useRoutingSettings();
	const patch = (next: Partial<RoutingSettings>) =>
		save({ ...settings, ...next });
	const patchProvider = (next: Partial<RoutingSettings["provider"]>) =>
		save({ ...settings, provider: { ...settings.provider, ...next } });

	return (
		<PageFrame>
			<PageHeader
				description="Which model works on your task, what happens when one fails, and how much you are willing to spend."
				title="Models and spending"
			/>

			<section className="mb-8">
				<h2 className="mb-1 text-sm font-semibold">Quality</h2>
				<p className="mb-3 text-xs text-muted-foreground">
					One choice for new sessions. Prices are what OpenRouter charges per
					million tokens.
				</p>
				<div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Quality">
					{QUALITY_PRESET_PROFILES.map((profile) => {
						const selected = settings.appDefaultProfileId === profile.profileId;
						const label = profile.preset
							? profile.preset.charAt(0).toUpperCase() + profile.preset.slice(1)
							: profile.displayName;
						return (
							<button
								aria-checked={selected}
								className={`rounded-md border p-3 text-left text-sm ${selected ? "border-primary bg-primary/10" : "border-border hover:bg-muted/40"}`}
								key={profile.profileId}
								onClick={() => patch({ appDefaultProfileId: profile.profileId })}
								role="radio"
								type="button"
							>
								<span className="block font-medium">{label}</span>
								<span className="block text-xs text-muted-foreground">
									{profile.displayName}
								</span>
								<span className="mt-1 block text-xs">{formatPresetPrice(profile)}</span>
								<span className="mt-1 block text-xs text-muted-foreground">
									{profile.role}
								</span>
							</button>
						);
					})}
				</div>
			</section>

			<section className="mb-8">
				<h2 className="mb-2 text-sm font-semibold">The three models</h2>
				<ul className="space-y-2 text-sm">
					{CORE_PROFILES.map((profile) => (
						<li key={profile.profileId}>
							<span className="font-medium">{profile.displayName}.</span>{" "}
							<span className="text-muted-foreground">{profile.role}</span>
						</li>
					))}
				</ul>
				<Row
					description="New sessions start on this model. A model you pick inside a session stays with that session and does not change this. The app never swaps models on its own unless you turn on automatic takeover below."
					title="Application default"
				>
					<select
						aria-label="Application default model"
						className="h-8 rounded-md border border-border bg-background px-2 text-sm"
						onChange={(event) =>
							patch({
								appDefaultProfileId: event.target
									.value as RoutingSettings["appDefaultProfileId"],
							})
						}
						value={settings.appDefaultProfileId}
					>
						{[...CORE_PROFILES, ...QUALITY_PRESET_PROFILES].map((profile) => (
							<option key={profile.profileId} value={profile.profileId}>
								{profile.displayName}
							</option>
						))}
					</select>
				</Row>
				<p className="mt-2 text-xs text-muted-foreground">
					Checked live on 2026-10-25 through OpenRouter: all three models
					answered, Kimi, Qwen and DeepSeek each finished a real edit-and-test
					task in the app, Stop works and the spend meter updates.
				</p>
			</section>

			<section className="mb-8">
				<h2 className="mb-1 text-sm font-semibold">Spending</h2>
				<Row
					description="Chat stops and asks you when estimated spend for the day reaches this. Counts every session, resets at local midnight. Empty means no cap."
					title="Daily limit (USD)"
				>
					<Input
						aria-label="Daily spending limit in US dollars"
						className="w-28"
						inputMode="decimal"
						onChange={(event) =>
							patch({ dailySpendLimitUsd: toNumber(event.target.value) })
						}
						placeholder="No cap"
						value={settings.dailySpendLimitUsd ?? ""}
					/>
				</Row>
				<Row
					description="Total budget on your OpenRouter key. Shown next to your running total; it is not enforced by the app."
					title="Key budget (USD)"
				>
					<Input
						aria-label="Total key budget in US dollars"
						className="w-28"
						inputMode="decimal"
						onChange={(event) =>
							patch({ totalBudgetUsd: toNumber(event.target.value) })
						}
						placeholder="None"
						value={settings.totalBudgetUsd ?? ""}
					/>
				</Row>
				<p className="mt-2 text-xs text-muted-foreground">
					Figures are estimates from model prices and the tokens the session
					reports. OpenRouter's own usage figure is the confirmed one; compare it with
					these estimates on your OpenRouter activity page.
				</p>
			</section>

			<SpendBreakdown />

			<section className="mb-8">
				<h2 className="mb-1 text-sm font-semibold">
					When something goes wrong
				</h2>
				<Row
					description="Off by default. When on, the app may switch model once per request after repeated failed repairs or a clear provider refusal, and tells you. You can always switch by hand."
					title="Automatic takeover"
				>
					<Switch
						aria-label="Automatic takeover"
						checked={settings.autoTakeover}
						onCheckedChange={(checked) => patch({ autoTakeover: checked })}
					/>
				</Row>
				<Row
					description="Off by default. After a temporary provider error, resend once on the same model after the provider's wait."
					title="Automatic retry"
				>
					<Switch
						aria-label="Automatic retry"
						checked={settings.autoRetryTransient}
						onCheckedChange={(checked) =>
							patch({ autoRetryTransient: checked })
						}
					/>
				</Row>
			</section>

			<section className="mb-8">
				<h2 className="mb-1 text-sm font-semibold">Provider (OpenRouter)</h2>
				<Row
					description="If one provider of the same model is down, let OpenRouter use another provider of that same model. Never a different model."
					title="Allow provider fallback"
				>
					<Switch
						aria-label="Allow provider fallback"
						checked={settings.provider.allowFallbacks}
						onCheckedChange={(checked) =>
							patchProvider({ allowFallbacks: checked })
						}
					/>
				</Row>
				<Row
					description="Only use providers that do not store or train on your prompts."
					title="Deny data collection"
				>
					<Switch
						aria-label="Deny data collection"
						checked={settings.provider.dataCollection === "deny"}
						onCheckedChange={(checked) =>
							patchProvider({ dataCollection: checked ? "deny" : null })
						}
					/>
				</Row>
				<Row
					description="Zero data retention providers only. May reduce which providers are available."
					title="Zero data retention"
				>
					<Switch
						aria-label="Zero data retention"
						checked={settings.provider.zdr}
						onCheckedChange={(checked) => patchProvider({ zdr: checked })}
					/>
				</Row>
				<Row
					description="Comma-separated provider names to avoid."
					title="Providers to avoid"
				>
					<Input
						aria-label="Providers to avoid"
						className="w-56"
						onChange={(event) =>
							patchProvider({ ignore: toList(event.target.value) })
						}
						placeholder="e.g. SomeProvider"
						defaultValue={settings.provider.ignore.join(", ")}
					/>
				</Row>
				<Row
					description="Comma-separated provider names to try first, in order."
					title="Preferred providers"
				>
					<Input
						aria-label="Preferred providers"
						className="w-56"
						onChange={(event) =>
							patchProvider({ order: toList(event.target.value) })
						}
						placeholder="e.g. Together, Fireworks"
						defaultValue={settings.provider.order.join(", ")}
					/>
				</Row>
				<p className="mt-2 text-xs text-muted-foreground">
					Applies to new requests in OpenRouter sessions. These are sent to
					OpenRouter as request preferences. Not yet checked live: whether
					OpenRouter honors each one for every provider, and provider failover.
				</p>
			</section>
		</PageFrame>
	);
}
