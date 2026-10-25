/**
 * Tool results carry their own failure flag: `{ success: false, error }`.
 * The tool-call-end event does not always repeat the failure as a top-level
 * `error`, so a failed edit used to be stored as a plain result and drawn as a
 * success ("Edited file +1 -1") although nothing changed on disk. Anything that
 * decides "did this tool fail" should read the output through this helper.
 */
export function toolOutputFailure(output: unknown): string | undefined {
	if (!output || typeof output !== "object" || Array.isArray(output)) {
		return undefined;
	}
	const record = output as { success?: unknown; error?: unknown };
	if (record.success !== false) return undefined;
	return typeof record.error === "string" && record.error.trim()
		? record.error
		: undefined;
}
