/**
 * "What leaves this machine": a plain list built from how the app is wired.
 * Each line names where it goes and what is in it.
 */
export type PrivacyNote = { title: string; text: string };

export function buildPrivacyNotes(input: {
	telemetryAvailable: boolean;
	providerName?: string;
}): PrivacyNote[] {
	const provider =
		input.providerName?.trim() || "your model provider (OpenRouter by default)";
	return [
		{
			title: `Sent to ${provider}`,
			text: "What you type, the files and command output the agent reads for the task, and the replies. This is the only thing that has to leave for the agent to work.",
		},
		{
			title: "Usage reports",
			text: input.telemetryAvailable
				? "On for this install. Reports go to the endpoint set for it."
				: "Off. This install sends no usage reports.",
		},
		{
			title: "Updates",
			text: "No update server is set. Any update must carry the maker's signature, checked against a public key built into the app, or it is refused.",
		},
		{
			title: "Web search",
			text: "Only if you turn it on: the search words go to the search service you chose.",
		},
		{
			title: "Tool servers you add",
			text: "They run on this computer. What they send out depends on the server, so add only ones you trust.",
		},
		{
			title: "Stays on this computer",
			text: "Your saved sessions, project notes, recipes and settings.",
		},
	];
}
