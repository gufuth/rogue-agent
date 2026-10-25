/**
 * What the Telemetry switch shows. Reports are sent only when BOTH the stored
 * opt-out flag is off AND the environment says `ROGUE_AGENT_TELEMETRY=1`
 * (sidecar/observability.ts) and an exporter endpoint is configured. The
 * stored flag alone defaults to "reports on", which made the switch read ON
 * while nothing was ever sent. The view reports the effective state instead.
 */
export type TelemetryView<T extends { telemetryOptOut: boolean }> = T & {
	/** True when this install is able to send reports at all. */
	telemetryAvailable: boolean;
};

export function telemetryView<T extends { telemetryOptOut: boolean }>(
	settings: T,
	env: Record<string, string | undefined> = process.env,
): TelemetryView<T> {
	const telemetryAvailable = env.ROGUE_AGENT_TELEMETRY === "1";
	return {
		...settings,
		telemetryOptOut: settings.telemetryOptOut || !telemetryAvailable,
		telemetryAvailable,
	};
}
