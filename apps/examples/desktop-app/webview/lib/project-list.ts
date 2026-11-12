/**
 * The sidebar's project list: which projects are pinned, the order rows
 * appear in, and whether the list shows projects or a plain time list.
 * Pure helpers plus small localStorage wrappers that never throw.
 */
import { isChatWorkspacePath } from "@cline/shared/browser";
import { parseTimestamp } from "@/hooks/use-session-history";
import { needsYouReason } from "@/lib/needs-you";

export const PINNED_PROJECTS_STORAGE_KEY = "rogue.sidebar.pinnedProjects.v1";
export const SIDEBAR_VIEW_STORAGE_KEY = "rogue.sidebar.view.v1";
export const PROJECT_ORDER_STORAGE_KEY = "rogue.sidebar.projectOrder.v1";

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

/**
 * The saved project order, kept stable: projects already placed keep their
 * place (even while they have no sessions loaded), and projects seen for the
 * first time go to the end, newest first. Activity never reshuffles the list.
 */
export function reconcileProjectOrder(
	groups: readonly OrderableGroup[],
	savedOrder: readonly string[],
): string[] {
	const known = new Set(savedOrder);
	const fresh = groups
		.filter((group) => !known.has(group.id))
		.sort((a, b) => latestStart(b) - latestStart(a))
		.map((group) => group.id);
	return fresh.length > 0 ? [...savedOrder, ...fresh] : [...savedOrder];
}

/** Pinned projects first, then the rest; both in the user's saved order. */
export function orderProjectGroups<T extends OrderableGroup>(
	groups: readonly T[],
	pinnedIds: readonly string[],
	savedOrder: readonly string[] = [],
): T[] {
	const order = reconcileProjectOrder(groups, savedOrder);
	const rank = new Map(order.map((id, index) => [id, index]));
	const pinned = new Set(pinnedIds);
	return [...groups].sort((a, b) => {
		const pa = pinned.has(a.id);
		const pb = pinned.has(b.id);
		if (pa !== pb) return pa ? -1 : 1;
		return (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0);
	});
}

/** Drag result: put `movedId` just before `targetId` (or last when target is missing). */
export function moveProject(
	order: readonly string[],
	movedId: string,
	targetId: string | null,
): string[] {
	if (movedId === targetId) return [...order];
	const rest = order.filter((id) => id !== movedId);
	const at = targetId === null ? -1 : rest.indexOf(targetId);
	if (at < 0) return [...rest, movedId];
	return [...rest.slice(0, at), movedId, ...rest.slice(at)];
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

function loadIdList(key: string): string[] {
	try {
		const raw = storage()?.getItem(key);
		const parsed: unknown = raw ? JSON.parse(raw) : [];
		return Array.isArray(parsed)
			? parsed.filter((id): id is string => typeof id === "string" && id !== "")
			: [];
	} catch {
		return [];
	}
}

export function loadProjectOrder(): string[] {
	return loadIdList(PROJECT_ORDER_STORAGE_KEY);
}

export function saveProjectOrder(ids: readonly string[]): void {
	try {
		storage()?.setItem(PROJECT_ORDER_STORAGE_KEY, JSON.stringify(ids));
	} catch {
		// Blocked storage: the order lasts for this run only.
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

type GroupableThread = {
	id: string;
	status: string;
	startedAt?: string;
};

export type ProjectSessionGroups<T> = {
	/** Failed in the last day, or an approval or question is open. Never just "finished and unopened". */
	needsYou: T[];
	working: T[];
	/** Everything else that started in the last 7 days. */
	doneThisWeek: T[];
	/** Everything else, older. Collapsed by default. */
	older: T[];
};

const WORKING_STATUSES = new Set(["running", "provisioning", "starting"]);
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** A session with no start time stays in view rather than hiding under Older. */
function isWithinWeek(startedAt: string | undefined, now: number): boolean {
	const started = parseTimestamp(startedAt);
	return !(started > 0) || now - started <= WEEK_MS;
}

/** Splits a project's sessions by what they need from you. Order inside a group is kept. */
export function groupProjectSessions<T extends GroupableThread>(
	threads: readonly T[],
	_unreadSessionIds: ReadonlySet<string>,
	now: number = Date.now(),
	waitingSessionIds?: ReadonlySet<string>,
): ProjectSessionGroups<T> {
	const groups: ProjectSessionGroups<T> = {
		needsYou: [],
		working: [],
		doneThisWeek: [],
		older: [],
	};
	for (const thread of threads) {
		if (WORKING_STATUSES.has(thread.status)) {
			groups.working.push(thread);
		} else if (needsYouReason(thread, now, waitingSessionIds) !== null) {
			groups.needsYou.push(thread);
		} else if (isWithinWeek(thread.startedAt, now)) {
			groups.doneThisWeek.push(thread);
		} else {
			groups.older.push(thread);
		}
	}
	return groups;
}
