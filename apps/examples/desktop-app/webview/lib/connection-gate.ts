/**
 * Wave 10, item 7. The full-screen "Connecting..." page belongs to the first
 * load only. Once the app has been ready, losing the connection keeps the
 * conversation, the Stop control and any recovery button on screen; the app
 * shows the connection state beside them instead of replacing them.
 */
export function shouldShowBootScreen(input: {
	ready: boolean;
	everReady: boolean;
}): boolean {
	return !input.ready && !input.everReady;
}
