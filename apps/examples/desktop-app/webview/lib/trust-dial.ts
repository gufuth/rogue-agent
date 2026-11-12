/**
 * One trust dial in plain words. Three steps built from two real settings:
 * "ask before running commands and edits" (this browser) and the access mode
 * (Guarded or Full access, saved by the sidecar).
 */
export type TrustStep = "ask" | "guarded" | "go";
export type AccessMode = "guarded" | "full";

export type TrustStepInfo = {
	id: TrustStep;
	label: string;
	/** What the agent may do at this step, in one plain sentence. */
	says: string;
	/** Who this step suits, in one plain line. */
	bestFor: string;
};

export const TRUST_STEPS: readonly TrustStepInfo[] = [
	{
		id: "ask",
		label: "Ask me first",
		says: "The agent waits for your OK before every command and every edit.",
		bestFor: "Best for: a new project, or anything you want to watch step by step.",
	},
	{
		id: "guarded",
		label: "Guarded",
		says: "The agent works on its own, but risky commands are blocked and local network addresses stay off limits.",
		bestFor: "Best for: everyday work you want to leave running.",
	},
	{
		id: "go",
		label: "Go",
		says: "The agent works on its own with full access: local network, your logged-in browser tools and PowerShell.",
		bestFor: "Best for: work you trust it with, when you want it fast.",
	},
];

export function trustStepFor(input: {
	ask: boolean;
	mode: AccessMode;
}): TrustStep {
	if (input.ask) return "ask";
	return input.mode === "full" ? "go" : "guarded";
}

export function settingsForTrustStep(step: TrustStep): {
	ask: boolean;
	mode: AccessMode;
} {
	if (step === "ask") return { ask: true, mode: "guarded" };
	if (step === "guarded") return { ask: false, mode: "guarded" };
	return { ask: false, mode: "full" };
}

/**
 * Things the agent should never do without asking you, in every step.
 * `checked` is true only where the program itself stops and asks (the safety
 * floor in the core, which also applies in Go). The rest rely on the agent
 * being told to ask, and the screen says so.
 */
export type NeverItem = { text: string; checked: boolean };

export const NEVER_WITHOUT_YOU: readonly NeverItem[] = [
	{ text: "Delete folders outside the project", checked: true },
	{ text: "Change protected files and settings", checked: true },
	{ text: "Wipe a disk or read your saved passwords and keys", checked: true },
	{ text: "Send anything to other people", checked: false },
	{ text: "Publish or push your work online", checked: false },
	{ text: "Install software", checked: false },
];

export const NEVER_NOTICE =
	"Some actions always ask you first, in every step, even in Go. Tick means the program itself stops and asks. No tick means the agent is told to ask you first.";
