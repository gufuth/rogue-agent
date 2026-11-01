// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	readCharacterLines,
	resetCharacterLinesForTests,
	writeCharacterLines,
} from "./environment";

afterEach(() => {
	vi.restoreAllMocks();
	resetCharacterLinesForTests();
	window.localStorage.removeItem("rogue.characterLines");
});

describe("Occasional character lines switch storage", () => {
	it("saves the choice to localStorage", () => {
		writeCharacterLines(false);
		expect(window.localStorage.getItem("rogue.characterLines")).toBe("off");
		expect(readCharacterLines()).toBe(false);
	});
	it("keeps the choice in memory when storage refuses the write", () => {
		vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
			throw new Error("blocked");
		});
		writeCharacterLines(false);
		// getItem still works and says nothing was saved; the switch must not
		// snap back to on.
		expect(window.localStorage.getItem("rogue.characterLines")).toBeNull();
		expect(readCharacterLines()).toBe(false);
	});
	it("keeps the choice in memory when storage cannot be read either", () => {
		vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
			throw new Error("blocked");
		});
		vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
			throw new Error("blocked");
		});
		expect(readCharacterLines()).toBe(true);
		writeCharacterLines(false);
		expect(readCharacterLines()).toBe(false);
	});
});
