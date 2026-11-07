/**
 * The sidebar's project list: which projects are pinned, the order rows
 * appear in, and whether the list shows projects or a plain time list.
 * Pure helpers plus small localStorage wrappers that never throw.
 */
import { isChatWorkspacePath } from "@cline/shared/browser";
import { parseTimestamp } from "@/hooks/use-session-history";

export const PINNED_PROJECTS_STORAGE_KEY = "rogue.sidebar.pinnedProjects.v1";
export const SIDEBAR_VIEW_STORAGE_KEY = "rogue.sidebar.view.v1";

export type SidebarViewMode = "project" | "time";

type OrderableGroup = {
	id: string;
	threads: readonly { startedAt?: string }[];
};

function latestStart(group: OrderableGroup): number {
	let latest = Number.NEGATIVE_INFINITY;
	for (const thread of group.threads) {
		const started = parseTimestamp(thread.startedAt);
		if (started > latest) latest = started;
	}
	return latest;
}

/** Pinned projects first (in the order they were pinned), then the rest by most recent session. */
export function orderProjectGroups<T extends OrderableGroup>(
	groups: readonly T[],
	pinnedIds: readonly string[],
): T[] {
	const pinRank = new Map(pinnedIds.map((id, index) => [id, index]));
	return [...groups].sort((a, b) => {
		const pa = pinRank.get(a.id);
		const pb = pinRank.get(b.id);
		if (pa !== undefined || pb !== undefined) {
			if (pa === undefined) return 1;
			if (pb === undefined) return -1;
			return pa - pb;
		}
		return latestStart(b) - latestStart(a);
	});
}

export function togglePinnedProject(
	pinnedIds: readonly string[],
	projectId: string,
): string[] {
	return pinnedIds.includes(projectId)
		? pinnedIds.filter((id) => id !== projectId)
		: [...pinnedIds, projectId];
}

/**
 * Project notes live in a real folder. The Chat group (no folder) and the
 * catch-all "Other" group have none, so they get no Notes entry.
 */
export function projectHasFolder(group: {
	id: string;
	workspacePath: string;
}): boolean {
	const path = group.workspacePath.trim();
	return group.id !== "__other__" && path !== "" && !isChatWorkspacePath(path);
}

function storage(): Storage | null {
	try {
		return typeof window === "undefined" ? null : window.localStorage;
	} catch {
		return null;
	}
}

export function loadPinnedProjects(): string[] {
	try {
		const raw = storage()?.getItem(PINNED_PROJECTS_STORAGE_KEY);
		const parsed: unknown = raw ? JSON.parse(raw) : [];
		return Array.isArray(parsed)
			? parsed.filter((id): id is string => typeof id === "string" && id !== "")
			: [];
	} catch {
		return [];
	}
}

export function savePinnedProjects(ids: readonly string[]): void {
	try {
		storage()?.setItem(PINNED_PROJECTS_STORAGE_KEY, JSON.stringify(ids));
	} catch {
		// Private window or blocked storage: the pin lasts for this run only.
	}
}

/** Projects are the default; the time list is kept for people who switch to it. */
export function loadSidebarViewMode(): SidebarViewMode {
	try {
		return storage()?.getItem(SIDEBAR_VIEW_STORAGE_KEY) === "time"
			? "time"
			: "project";
	} catch {
		return "project";
	}
}

export function saveSidebarViewMode(mode: SidebarViewMode): void {
	try {
		storage()?.setItem(SIDEBAR_VIEW_STORAGE_KEY, mode);
	} catch {
		// Same as above: remembered for this run only.
	}
}
