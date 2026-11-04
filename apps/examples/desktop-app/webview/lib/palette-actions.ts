/** Ctrl+K palette: one list of everything the app can do, built from the app's own navigation. */
export type PaletteAction = {
	id: string;
	label: string;
	group: "Do" | "Go to" | "Settings";
	hint?: string;
	/** Extra words that should also find this action. */
	keywords?: string;
};

export function buildPaletteActions(input: {
	settingsSections: readonly string[];
	customizationSections: readonly string[];
	customizationLabels?: Record<string, string>;
	specialists?: readonly { id: string; name: string }[];
	activeSpecialistId?: string | null;
}): PaletteAction[] {
	const actions: PaletteAction[] = [
		{ id: "new-task", label: "New task", group: "Do", hint: "Ctrl+N" },
		{
			id: "search-history",
			label: "Search all session history",
			group: "Do",
			hint: "Ctrl+P",
			keywords: "find messages sessions",
		},
		{
			id: "view:chat",
			label: "Current task",
			group: "Go to",
			keywords: "chat",
		},
		{ id: "view:sessions", label: "All sessions", group: "Go to", keywords: "history" },
	];
	for (const s of input.specialists ?? []) {
		actions.push({
			id: `specialist:${s.id}`,
			label: `Use specialist: ${s.name}`,
			group: "Do",
			hint: input.activeSpecialistId === s.id ? "on" : undefined,
			keywords: "specialist agent profile",
		});
	}
	if (input.activeSpecialistId) {
		actions.push({
			id: "specialist:none",
			label: "Turn off the specialist",
			group: "Do",
			keywords: "specialist agent profile",
		});
	}
	for (const section of input.settingsSections) {
		actions.push({
			id: `settings:${section}`,
			label: section,
			group: "Settings",
			hint: section === "General" ? "Ctrl+," : undefined,
			keywords: "settings",
		});
	}
	for (const section of input.customizationSections) {
		actions.push({
			id: `settings:${section}`,
			label: input.customizationLabels?.[section] ?? section,
			group: "Settings",
			keywords: "settings customize",
		});
	}
	return actions;
}

export function isPaletteShortcut(event: {
	key: string;
	ctrlKey: boolean;
	metaKey: boolean;
	altKey: boolean;
	shiftKey: boolean;
}): boolean {
	return (
		(event.key === "k" || event.key === "K") &&
		(event.ctrlKey || event.metaKey) &&
		!event.altKey &&
		!event.shiftKey
	);
}
