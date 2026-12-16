"use client";

import { QualityPicker } from "@/components/quality-picker";
import { SpendBreakdown } from "./spend-breakdown";
import { Switch } from "@cline/ui";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Input } from "@/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { CORE_PROFILES, QUALITY_PRESET_PROFILES } from "@/lib/model-profiles";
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

// "invalid" is its own answer: a typo must never turn into "no limit".
const parseAmount = (raw: string): number | null | "invalid" => {
	if (raw.trim() === "") return null;
	const value = Number(raw);
	return Number.isFinite(value) && value >= 0 ? value : "invalid";
};

function AmountField({
	ariaLabel,
	placeholder,
	saved,
	onCommit,
}: {
	ariaLabel: string;
	placeholder: string;
	saved: number | null;
	onCommit: (value: number | null) => void;
}) {
	const [draft, setDraft] = useState(saved === null ? "" : String(saved));
	const [invalid, setInvalid] = useState(false);
	useEffect(() => {
		if (!invalid) setDraft(saved === null ? "" : String(saved));
	}, [saved, invalid]);
	return (
		<div className="flex flex-col items-end gap-1">
			<Input
				aria-invalid={invalid || undefined}
				aria-label={ariaLabel}
				className="w-28"
				inputMode="decimal"
				onBlur={() => {
					setInvalid(false);
					setDraft(saved === null ? "" : String(saved));
				}}
				onChange={(event) => {
					const raw = event.target.value;
					setDraft(raw);
					const parsed = parseAmount(raw);
					if (parsed === "invalid") {
						setInvalid(true);
						return;
					}
					setInvalid(false);
					onCommit(parsed);
				}}
				placeholder={placeholder}
				value={draft}
			/>
			{invalid ? (
				<p className="text-xs text-destructive" role="alert">
					That is not a valid amount. Enter a number, or leave it empty. Your saved value is unchanged.
				</p>
			) : null}
		</div>
	);
}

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
					One choice for new chats. Prices are what OpenRouter charges for every million words' worth of text the AI reads or writes.
				</p>
				<QualityPicker />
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
					description="New chats start with this AI model. If you pick a different one inside a chat, only that chat changes. The app never swaps models by itself unless you turn on Switch models if one fails below."
					title="Default model"
				>
					<Select
						onValueChange={(value) =>
							patch({
								appDefaultProfileId: value as RoutingSettings["appDefaultProfileId"],
							})
						}
						value={settings.appDefaultProfileId}
					>
						<SelectTrigger
							aria-label="Application default model"
							className="h-8 w-72 text-sm"
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{[...CORE_PROFILES, ...QUALITY_PRESET_PROFILES].map((profile) => (
								<SelectItem key={profile.profileId} value={profile.profileId}>
									{profile.displayName}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</Row>
				<p className="mt-2 text-xs text-muted-foreground">
					New chats use the model above unless you switch models inside a chat.
				</p>
			</section>

			<section className="mb-8">
				<h2 className="mb-1 text-sm font-semibold">Spending</h2>
				<Row
					description="The app pauses and asks you once today's estimated spending reaches this amount, and does not start new work in the last 10% before it. It counts every chat and starts over at midnight. Leave empty for no limit."
					title="Daily limit (USD)"
				>
					<AmountField ariaLabel="Daily spending limit in US dollars" onCommit={(value) => patch({ dailySpendLimitUsd: value })} placeholder="No cap" saved={settings.dailySpendLimitUsd} />
				</Row>
				<Row
					description="The total you've put on your OpenRouter account. It's shown next to what you've spent so far. The app doesn't stop you at this number."
					title="Total budget (USD)"
				>
					<AmountField ariaLabel="Total key budget in US dollars" onCommit={(value) => patch({ totalBudgetUsd: value })} placeholder="None" saved={settings.totalBudgetUsd} />
				</Row>
				<p className="mt-2 text-xs text-muted-foreground">
					These are estimates worked out from model prices and how much text each chat used. OpenRouter's own number is the real one. You can compare the two on your OpenRouter activity page.
				</p>
			</section>

			<SpendBreakdown />

			<section className="mb-8">
				<h2 className="mb-1 text-sm font-semibold">
					When something goes wrong
				</h2>
				<Row
					description="Off by default. When on, the app can switch to another AI model once, if the first one keeps failing. It tells you when it does. You can always switch by hand."
					title="Switch models if one fails"
				>
					<Switch
						aria-label="Automatic takeover"
						checked={settings.autoTakeover}
						onCheckedChange={(checked) => patch({ autoTakeover: checked })}
					/>
				</Row>
				<Row
					description="Off by default. If the AI service has a short hiccup, try the same request once more on the same model after it asks you to wait."
					title="Try again after a hiccup"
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
				<h2 className="mb-1 text-sm font-semibold">Which companies run the AI</h2>
				<Row
					description="Several companies can run the same AI model. If one is down, let OpenRouter use another that runs the same model. It never swaps to a different model."
					title="Use a backup company"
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
					description="Only use companies that don't keep your messages or train their AI on them."
					title="Don't let companies keep my data"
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
					description="Only use companies that promise to delete your messages right away. This can shrink the list of companies it can pick from."
					title="Delete my data right away"
				>
					<Switch
						aria-label="Zero data retention"
						checked={settings.provider.zdr}
						onCheckedChange={(checked) => patchProvider({ zdr: checked })}
					/>
				</Row>
				<Row
					description="Companies you never want used. Separate names with commas."
					title="Companies to avoid"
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
					description="Companies to try first, in this order. Separate names with commas."
					title="Companies to try first"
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
					These apply to new requests in chats that use OpenRouter. They're sent to OpenRouter as preferences. Not tested live yet: whether every company follows each one, and whether the backup switch works.
				</p>
			</section>
		</PageFrame>
	);
}
