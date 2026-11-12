"use client";

import { useSyncExternalStore } from "react";
import {
	formatPresetPrice,
	QUALITY_PRESET_PROFILES,
} from "@/lib/model-profiles";
import { onRadioKeyDown, radioTabIndex } from "@/lib/radio-keys";
import { routingSettingsStore } from "@/lib/routing/settings-store";

/** Best / Balanced / Budget with the price under each. One choice for new sessions. */
export function QualityPicker() {
	const settings = useSyncExternalStore(
		routingSettingsStore.subscribe,
		routingSettingsStore.get,
		routingSettingsStore.serverSnapshot,
	);
	return (
		<div
			aria-label="Quality"
			className="grid gap-2 sm:grid-cols-3"
			role="radiogroup"
		>
			{QUALITY_PRESET_PROFILES.map((profile, index) => {
					const choose = (at: number) =>
						routingSettingsStore.set({
							...settings,
							appDefaultProfileId: QUALITY_PRESET_PROFILES[at].profileId,
						});
				const selected = settings.appDefaultProfileId === profile.profileId;
				const label = profile.preset
					? profile.preset.charAt(0).toUpperCase() + profile.preset.slice(1)
					: profile.displayName;
				return (
					<button
						aria-checked={selected}
						className={`rounded-md border p-3 text-left text-sm ${selected ? "border-primary bg-primary/10" : "border-border hover:bg-muted/40"}`}
						key={profile.profileId}
						onClick={() => choose(index)}
						onKeyDown={(event) =>
							onRadioKeyDown(event, index, QUALITY_PRESET_PROFILES.length, choose)
						}
						role="radio"
						tabIndex={radioTabIndex(
							index,
							QUALITY_PRESET_PROFILES.findIndex(
								(p) => p.profileId === settings.appDefaultProfileId,
							),
						)}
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
	);
}
