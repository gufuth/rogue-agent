/**
 * A transcript row or the end-of-run card asks the app to open the Changes
 * panel. The app shell listens (page.tsx); rows only fire the event, so no
 * handler has to be passed down through the whole message list.
 */
export const OPEN_CHANGES_EVENT = "rogue:open-changes";

export function requestOpenChanges(): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(new CustomEvent(OPEN_CHANGES_EVENT));
}
