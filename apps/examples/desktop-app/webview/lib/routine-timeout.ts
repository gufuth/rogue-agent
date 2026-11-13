export type RoutineTimeoutCheck =
	| { ok: true; seconds: number | undefined }
	| { ok: false; message: string };

/**
 * The routine form's timeout box. Empty means no timeout. Anything typed must
 * be a positive whole number of seconds; otherwise the person is told, and the
 * routine is not saved with a timeout they did not ask for.
 */
export function checkRoutineTimeout(value: unknown): RoutineTimeoutCheck {
	const trimmed = typeof value === "string" ? value.trim() : "";
	if (!trimmed) return { ok: true, seconds: undefined };
	if (!/^\d+$/.test(trimmed) || Number.parseInt(trimmed, 10) <= 0) {
		return {
			ok: false,
			message: "Timeout must be a whole number of seconds above 0, or left empty for no timeout.",
		};
	}
	return { ok: true, seconds: Number.parseInt(trimmed, 10) };
}
