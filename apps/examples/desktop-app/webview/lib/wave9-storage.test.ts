// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatLevelSnapshot, setChatLevel } from "./chat-level";
import { guardedStorage, resetGuardedStorageMemoryForTests } from "./guarded-storage";
import {
	readModelSelectionStorageFromWindow,
	readReasoningSelectionStorageFromWindow,
	writeModelSelectionStorageToWindow,
	writeReasoningSelectionToWindow,
} from "./model-selection";
import { paneOpenSnapshot, setProgressPaneOpen } from "./progress-pane-state";
import { readWorkInFromWindow, writeWorkInToWindow } from "./work-in-selection";

/** Storage that refuses every read and write, like a locked-down profile. */
function blockStorage() {
	const blocked = {
		getItem: () => {
			throw new Error("blocked");
		},
		setItem: () => {
			throw new Error("blocked");
		},
		removeItem: () => {
			throw new Error("blocked");
		},
		clear: () => {},
		key: () => null,
		length: 0,
	};
	vi.stubGlobal("localStorage", blocked);
	Object.defineProperty(window, "localStorage", { value: blocked, configurable: true });
}

let realStorage: Storage;
beforeEach(() => {
	realStorage = window.localStorage;
	resetGuardedStorageMemoryForTests();
});
afterEach(() => {
	Object.defineProperty(window, "localStorage", { value: realStorage, configurable: true });
	vi.unstubAllGlobals();
});

describe("wave 9, item 12: a storage failure neither crashes nor loses the change", () => {
	it("the adapter keeps a value in memory when the browser refuses to store it", () => {
		blockStorage();
		expect(() => guardedStorage.setItem("k", "v")).not.toThrow();
		expect(guardedStorage.getItem("k")).toBe("v");
		guardedStorage.removeItem("k");
		expect(guardedStorage.getItem("k")).toBeNull();
	});

	it("uses real storage when it works", () => {
		guardedStorage.setItem("k2", "v2");
		expect(window.localStorage.getItem("k2")).toBe("v2");
		expect(guardedStorage.getItem("k2")).toBe("v2");
	});

	it("chat level change still applies", () => {
		blockStorage();
		setChatLevel("everything");
		expect(chatLevelSnapshot()).toBe("everything");
	});

	it("progress pane choice still applies", () => {
		blockStorage();
		setProgressPaneOpen(false);
		expect(paneOpenSnapshot()).toBe(false);
		setProgressPaneOpen(true);
		expect(paneOpenSnapshot()).toBe(true);
	});

	it("work-in choice still applies and does not throw", () => {
		blockStorage();
		expect(() => writeWorkInToWindow("worktree")).not.toThrow();
		expect(readWorkInFromWindow()).toBe("worktree");
	});

	it("model, provider and effort choices still apply and do not throw", () => {
		blockStorage();
		expect(() =>
			writeModelSelectionStorageToWindow({
				lastProvider: "cline",
				lastModelByProvider: { cline: "m1" },
			}),
		).not.toThrow();
		expect(readModelSelectionStorageFromWindow().lastProvider).toBe("cline");
		expect(() => writeReasoningSelectionToWindow("cline", "high")).not.toThrow();
		expect(readReasoningSelectionStorageFromWindow()).toEqual({ cline: "high" });
	});
});
