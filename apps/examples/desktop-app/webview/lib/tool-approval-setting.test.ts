// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import {
	ASK_BEFORE_TOOLS_STORAGE_KEY,
	autoApproveToolsForNewSession,
	readAskBeforeTools,
	setAskBeforeTools,
} from "./tool-approval-setting";

afterEach(() => {
	vi.restoreAllMocks();
	window.localStorage.clear();
});

describe("ask before running tools", () => {
	it("defaults to off, so new sessions keep auto-approval", () => {
		expect(readAskBeforeTools()).toBe(false);
		expect(autoApproveToolsForNewSession()).toBe(true);
	});

	it("persists on and off", () => {
		expect(setAskBeforeTools(true)).toBe(true);
		expect(window.localStorage.getItem(ASK_BEFORE_TOOLS_STORAGE_KEY)).toBe(
			"true",
		);
		expect(autoApproveToolsForNewSession()).toBe(false);
		expect(setAskBeforeTools(false)).toBe(false);
		expect(
			window.localStorage.getItem(ASK_BEFORE_TOOLS_STORAGE_KEY),
		).toBeNull();
		expect(autoApproveToolsForNewSession()).toBe(true);
	});

	it("treats anything but true as off", () => {
		window.localStorage.setItem(ASK_BEFORE_TOOLS_STORAGE_KEY, "yes");
		expect(readAskBeforeTools()).toBe(false);
	});

	it("falls back to off when storage throws", () => {
		vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
			throw new Error("blocked");
		});
		expect(readAskBeforeTools()).toBe(false);
		expect(autoApproveToolsForNewSession()).toBe(true);
	});
});
