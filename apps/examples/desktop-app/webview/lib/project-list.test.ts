// @vitest-environment jsdom

import { beforeEach, describe, expect, it } from "vitest";
import {
	groupProjectSessions,
	loadPinnedProjects,
	loadProjectOrder,
	loadSidebarViewMode,
	moveProject,
	orderProjectGroups,
	PROJECT_ORDER_STORAGE_KEY,
	reconcileProjectOrder,
	saveProjectOrder,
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
	it("puts pinned projects first; with no saved order, newest first", () => {
		const groups = [
			group("old", "2026-11-01T10:00:00Z"),
			group("new", "2026-11-05T10:00:00Z"),
			group("mid", "2026-11-03T10:00:00Z", "2026-10-01T10:00:00Z"),
			group("pinB", "2026-10-01T10:00:00Z"),
			group("pinA", "2026-09-01T10:00:00Z"),
		];
		expect(
			orderProjectGroups(groups, ["pinA", "pinB"]).map((g) => g.id),
		).toEqual(["pinB", "pinA", "new", "mid", "old"]);
	});

	it("keeps the saved order even when an older project gets new activity", () => {
		const groups = [
			group("busy", "2026-11-07T10:00:00Z"),
			group("quiet", "2026-11-01T10:00:00Z"),
		];
		expect(
			orderProjectGroups(groups, [], ["quiet", "busy"]).map((g) => g.id),
		).toEqual(["quiet", "busy"]);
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

describe("reconcileProjectOrder", () => {
	it("keeps known ids in place and appends new projects newest first", () => {
		const groups = [
			group("a", "2026-11-01T00:00:00Z"),
			group("n1", "2026-11-02T00:00:00Z"),
			group("n2", "2026-11-04T00:00:00Z"),
		];
		expect(reconcileProjectOrder(groups, ["gone", "a"])).toEqual([
			"gone",
			"a",
			"n2",
			"n1",
		]);
	});
});

describe("moveProject", () => {
	it("puts the dragged project just above the target", () => {
		expect(moveProject(["a", "b", "c", "d"], "d", "b")).toEqual([
			"a",
			"d",
			"b",
			"c",
		]);
		expect(moveProject(["a", "b", "c"], "a", "c")).toEqual(["b", "a", "c"]);
	});

	it("moves to the end with no target and ignores a drop on itself", () => {
		expect(moveProject(["a", "b", "c"], "a", null)).toEqual(["b", "c", "a"]);
		expect(moveProject(["a", "b"], "a", "a")).toEqual(["a", "b"]);
	});
});

describe("groupProjectSessions", () => {
	const now = Date.parse("2026-11-07T12:00:00Z");
	const t = (id: string, status: string, startedAt: string) => ({
		id,
		status,
		startedAt,
	});
	it("sorts sessions by what they need from you", () => {
		const groups = groupProjectSessions(
			[
				t("run", "running", "2026-11-07T11:00:00Z"),
				t("fail", "failed", "2026-11-07T10:00:00Z"),
				t("unread", "completed", "2026-11-06T10:00:00Z"),
				t("done", "completed", "2026-11-05T10:00:00Z"),
				t("old", "completed", "2026-10-20T10:00:00Z"),
				t("unreadRunning", "running", "2026-11-07T11:30:00Z"),
			],
			new Set(["unread", "unreadRunning"]),
			now,
		);
		expect(groups.needsYou.map((x) => x.id)).toEqual(["fail", "unread"]);
		expect(groups.working.map((x) => x.id)).toEqual(["run", "unreadRunning"]);
		expect(groups.doneThisWeek.map((x) => x.id)).toEqual(["done"]);
		expect(groups.older.map((x) => x.id)).toEqual(["old"]);
	});
});

describe("saved project order", () => {
	beforeEach(() => {
		if (typeof window.localStorage?.clear !== "function") {
			Object.defineProperty(window, "localStorage", {
				configurable: true,
				value: window.sessionStorage,
			});
		}
		window.localStorage.clear();
	});
	it("round-trips and drops junk", () => {
		saveProjectOrder(["a", "b"]);
		expect(loadProjectOrder()).toEqual(["a", "b"]);
		window.localStorage.setItem(PROJECT_ORDER_STORAGE_KEY, '["x", 3, ""]');
		expect(loadProjectOrder()).toEqual(["x"]);
	});
});
