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
};

export const TRUST_STEPS: readonly TrustStepInfo[] = [
	{
		id: "ask",
		label: "Ask me first",
		says: "The agent waits for your OK before every command and every edit.",
	},
	{
		id: "guarded",
		label: "Guarded",
		says: "The agent works on its own, but risky commands are blocked and local network addresses stay off limits.",
	},
	{
		id: "go",
		label: "Go",
		says: "The agent works on its own with full access: local network, your logged-in browser tools and PowerShell.",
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
