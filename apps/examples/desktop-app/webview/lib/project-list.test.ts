// @vitest-environment jsdom

import { beforeEach, describe, expect, it } from "vitest";
import {
	loadPinnedProjects,
	loadSidebarViewMode,
	orderProjectGroups,
	PINNED_PROJECTS_STORAGE_KEY,
	projectHasFolder,
	SIDEBAR_VIEW_STORAGE_KEY,
	savePinnedProjects,
	saveSidebarViewMode,
	togglePinnedProject,
} from "@/lib/project-list";

const group = (id: string, ...starts: string[]) => ({
	id,
	threads: starts.map((startedAt) => ({ startedAt })),
});

describe("orderProjectGroups", () => {
	it("puts pinned projects first in pin order, then the rest newest first", () => {
		const groups = [
			group("old", "2026-11-01T10:00:00Z"),
			group("new", "2026-11-05T10:00:00Z"),
			group("mid", "2026-11-03T10:00:00Z", "2026-10-01T10:00:00Z"),
			group("pinB", "2026-10-01T10:00:00Z"),
			group("pinA", "2026-09-01T10:00:00Z"),
		];
		expect(
			orderProjectGroups(groups, ["pinA", "pinB"]).map((g) => g.id),
		).toEqual(["pinA", "pinB", "new", "mid", "old"]);
	});

	it("ignores pins for projects that are not in the list", () => {
		expect(
			orderProjectGroups([group("a", "2026-11-01T00:00:00Z")], ["gone"]).map(
				(g) => g.id,
			),
		).toEqual(["a"]);
	});
});

describe("togglePinnedProject", () => {
	it("adds at the end and removes on the second toggle", () => {
		const once = togglePinnedProject(["a"], "b");
		expect(once).toEqual(["a", "b"]);
		expect(togglePinnedProject(once, "a")).toEqual(["b"]);
	});
});

describe("projectHasFolder", () => {
	it("is false for the catch-all group and empty paths", () => {
		expect(projectHasFolder({ id: "__other__", workspacePath: "" })).toBe(
			false,
		);
		expect(projectHasFolder({ id: "x", workspacePath: "  " })).toBe(false);
		expect(
			projectHasFolder({ id: "c:/work/app", workspacePath: "C:/work/app" }),
		).toBe(true);
	});
});

describe("stored choices", () => {
	beforeEach(() => {
		if (typeof window.localStorage?.clear !== "function") {
			Object.defineProperty(window, "localStorage", {
				configurable: true,
				value: window.sessionStorage,
			});
		}
		window.localStorage.clear();
	});

	it("defaults to the project view and remembers a switch to time", () => {
		expect(loadSidebarViewMode()).toBe("project");
		saveSidebarViewMode("time");
		expect(window.localStorage.getItem(SIDEBAR_VIEW_STORAGE_KEY)).toBe("time");
		expect(loadSidebarViewMode()).toBe("time");
	});

	it("round-trips pinned projects and drops junk", () => {
		savePinnedProjects(["a", "b"]);
		expect(loadPinnedProjects()).toEqual(["a", "b"]);
		window.localStorage.setItem(
			PINNED_PROJECTS_STORAGE_KEY,
			JSON.stringify(["a", 3, "", null]),
		);
		expect(loadPinnedProjects()).toEqual(["a"]);
		window.localStorage.setItem(PINNED_PROJECTS_STORAGE_KEY, "{not json");
		expect(loadPinnedProjects()).toEqual([]);
	});
});
