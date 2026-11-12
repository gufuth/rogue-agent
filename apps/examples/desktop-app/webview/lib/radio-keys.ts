/**
 * Wave 12, item 1: keyboard use of the custom radio groups. A radio group is
 * one stop in the Tab order (the selected radio, or the first one when none is
 * selected). Arrow keys move to the next or previous radio and select it, and
 * Home and End jump to the ends, as in a native radio group.
 */
import type { KeyboardEvent } from "react";

/** 0 for the radio that holds the Tab stop, -1 for the others. */
export function radioTabIndex(index: number, selectedIndex: number): 0 | -1 {
	const stop = selectedIndex >= 0 ? selectedIndex : 0;
	return index === stop ? 0 : -1;
}

/** The index to move to for a key, or null when the key is not a radio key. */
export function nextRadioIndex(
	key: string,
	index: number,
	count: number,
): number | null {
	if (count <= 0) return null;
	switch (key) {
		case "ArrowRight":
		case "ArrowDown":
			return (index + 1) % count;
		case "ArrowLeft":
		case "ArrowUp":
			return (index - 1 + count) % count;
		case "Home":
			return 0;
		case "End":
			return count - 1;
		default:
			return null;
	}
}

/**
 * Key handler for one radio. `select` runs for the radio that receives focus,
 * and focus moves to it.
 */
export function onRadioKeyDown(
	event: KeyboardEvent<HTMLElement>,
	index: number,
	count: number,
	select: (nextIndex: number) => void,
): void {
	const next = nextRadioIndex(event.key, index, count);
	if (next === null) return;
	event.preventDefault();
	const group = event.currentTarget.closest('[role="radiogroup"]');
	const radios = group?.querySelectorAll<HTMLElement>('[role="radio"]');
	radios?.[next]?.focus();
	select(next);
}
