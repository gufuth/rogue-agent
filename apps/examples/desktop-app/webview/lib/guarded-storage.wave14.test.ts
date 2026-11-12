// @vitest-environment jsdom
// Wave 14, item 23: a removal that storage refuses must still hide the old value.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	guardedStorage,
	resetGuardedStorageMemoryForTests,
} from "./guarded-storage";

afterEach(() => {
	vi.restoreAllMocks();
	resetGuardedStorageMemoryForTests();
	window.localStorage.clear();
});

describe("wave 14: guarded storage removal", () => {
	it("a refused removal does not bring the older stored value back", () => {
		window.localStorage.setItem("k", "old");
		vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
			throw new Error("full");
		});
		vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
			throw new Error("blocked");
		});
		guardedStorage.setItem("k", "new");
		expect(guardedStorage.getItem("k")).toBe("new");
		guardedStorage.removeItem("k");
		expect(guardedStorage.getItem("k")).toBeNull();
	});

	it("a later write after a removal is read back", () => {
		window.localStorage.setItem("k", "old");
		vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
			throw new Error("blocked");
		});
		guardedStorage.removeItem("k");
		expect(guardedStorage.getItem("k")).toBeNull();
		vi.restoreAllMocks();
		guardedStorage.setItem("k", "again");
		expect(guardedStorage.getItem("k")).toBe("again");
	});
});
