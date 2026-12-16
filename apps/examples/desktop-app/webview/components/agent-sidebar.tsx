"use client";

import { AccessModeBadge } from "@/components/access-mode-badge";
import {
	AgentSessionOverview,
	AgentSessionRow,
	AgentSessionRowEditor,
} from "@cline/ui";

import {
	Brain,
	ArrowLeft,
	ArrowRight,
	Blocks,
	ChevronDown,
	CircleUserRound,
	Clock3,
	Cloud,
	Filter,
	FolderTree,
	GitFork,
	Import,
	Info,
	Loader2,
	Mic,
	MoreHorizontal,
	Network,
	NotebookPen,
	PanelLeftOpen,
	Pencil,
	Pin,
	PinOff,
	Plug,
	Plus,
	Radio,
	Route,
	Search,
	Settings,
	ShieldCheck,
	SlidersHorizontal,
	Store,
	Trash2,
	UtensilsCrossed,
	Gauge,
} from "lucide-react";
import {
	type ReactNode,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import type { ProjectTool } from "@/components/project-tools";
import { RogueMarkTile } from "@/components/rogue-mark-tile";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	ContextMenu,
	ContextMenuContent,
	ContextMenuItem,
	ContextMenuLabel,
	ContextMenuSeparator,
	ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
	HoverCard,
	HoverCardContent,
	HoverCardTrigger,
} from "@/components/ui/hover-card";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useSidebar } from "@/components/ui/sidebar";
import { normalizeTitle } from "@/components/utils";
import {
	CUSTOMIZATION_SECTION_LABELS,
	CUSTOMIZATION_SECTIONS,
	SETTINGS_SECTIONS,
	type SettingsSection,
} from "@/components/views/settings/sections";
import { useAccount } from "@/contexts/account-context";
import { useHasConnectedProvider } from "@/hooks/use-has-connected-provider";
import type {
	SessionThread,
	UseSessionHistoryResult,
} from "@/hooks/use-session-history";
import { formatCostUsd, formatTokenCount } from "@/hooks/use-session-history";
import {
	BETA_PRODUCT_NAME,
	isBetaVersion,
	productNameForVersion,
} from "@/lib/app-channel";
import { desktopClient } from "@/lib/desktop-client";
import { needsYouEntries, needsYouReason } from "@/lib/needs-you";
import {
	groupProjectSessions,
	loadPinnedProjects,
	loadProjectOrder,
	loadSidebarViewMode,
	moveProject,
	orderProjectGroups,
	projectHasFolder,
	reconcileProjectOrder,
	savePinnedProjects,
	saveProjectOrder,
	saveSidebarViewMode,
	togglePinnedProject,
} from "@/lib/project-list";
import { summarizeProject } from "@/lib/project-summary";
import {
	ALL_SESSION_SOURCES,
	filterSessionsBySource,
	getSessionSourceLabel,
	getSessionSources,
} from "@/lib/session-history";
import {
	groupScheduledThreads,
	groupThreadsByProject,
	INITIAL_VISIBLE_THREAD_COUNT,
	type SidebarListRow,
	type SidebarScheduleGroup,
	scheduleGroupKey,
	scheduleRunLabel,
	workspaceDisplayName,
} from "@/lib/sidebar-session-organization";
import { cn } from "@/lib/utils";
import { TASK_WORKTREE_DELETE_WARNING } from "@/lib/work-in-selection";
import { isTaskWorktreePath } from "@/lib/workspace-paths";

type Thread = SessionThread;
type AppView = "chat" | "sessions" | "settings";

const filterOptions = ["All", "Running", "Needs you", "Ready", "Blocked"] as const;
type FilterOption = (typeof filterOptions)[number];
type SidebarSortMode = "time" | "project";
/** What a project row hands up when one of its menu entries is chosen. */
export type ProjectToolTarget = { workspacePath: string; label: string };
type SessionCategory = "needs-you" | "pinned" | "scheduled" | "tasks";
type DesktopProcessContext = {
	appVersion?: unknown;
	hub?: {
		error?: unknown;
		status?: unknown;
		url?: unknown;
	};
};
type HubStatus = {
	connected: boolean;
	error: string | null;
	url: string | null;
};

function hubPort(url: string | null): string | null {
	if (!url) {
		return null;
	}
	try {
		return new URL(url).port || null;
	} catch {
		return null;
	}
}

const SETTINGS_SECTION_ICONS = {
	General: SlidersHorizontal,
	Providers: Plug,
	Routing: Route,
	Voice: Mic,
	Memory: Brain,
	Channels: Radio,
	Schedules: Clock3,
	Import: Import,
	Remote: Network,
	Privacy: ShieldCheck,
	Account: CircleUserRound,
	About: Info,
	Customize: Blocks,
	Marketplace: Store,
} satisfies Record<SettingsSection, typeof Settings>;

// The Customize section is the installed inventory, so its nav row reads
// "Installed" (it sits under a "Customize" group header / next to the
// Marketplace row, which supplies the context).
function settingsSectionLabel(section: SettingsSection): string {
	return (
		CUSTOMIZATION_SECTION_LABELS[
			section as keyof typeof CUSTOMIZATION_SECTION_LABELS
		] ?? section
	);
}

function SettingsSectionNavigation({
	activeSection,
	collapsed,
	onSelect,
}: {
	activeSection: SettingsSection;
	collapsed: boolean;
	onSelect: (section: SettingsSection) => void;
}) {
	// Voice input only works with a connected model provider, so its section
	// stays disabled until one is set up (null = catalog still loading).
	const hasConnectedProvider = useHasConnectedProvider();
	const renderSectionButton = (section: SettingsSection) => {
		const Icon = SETTINGS_SECTION_ICONS[section];
		const label = settingsSectionLabel(section);
		const disabled = section === "Voice" && hasConnectedProvider === false;
		const button = (
			<Button
				aria-current={activeSection === section ? "page" : undefined}
				aria-label={label}
				className={cn(
					"min-w-0 justify-start",
					activeSection === section &&
						"bg-surface-hover text-sidebar-foreground",
					collapsed && "size-9 justify-center px-0",
					disabled && !collapsed && "w-full",
				)}
				disabled={disabled}
				key={disabled ? undefined : section}
				onClick={() => onSelect(section)}
				title={label}
				type="button"
				variant="sidebarItem"
			>
				<Icon className="size-4 shrink-0" />
				{!collapsed ? <span className="truncate">{label}</span> : null}
			</Button>
		);
		if (!disabled) {
			return button;
		}
		// Disabled buttons swallow pointer events, so the explanation lives on
		// a wrapping span for the native tooltip to work.
		return (
			<span
				className={cn("block", collapsed && "flex w-full justify-start")}
				key={section}
				title="Configure a model provider to set up voice input"
			>
				{button}
			</span>
		);
	};

	return (
		<nav
			aria-label="Settings sections"
			className={cn(
				"flex h-full min-h-0 flex-col overflow-y-auto overflow-x-hidden",
				collapsed ? "w-full items-start" : "w-full",
			)}
		>
			{!collapsed ? (
				<p className="px-2 pb-2 text-sm font-medium text-muted-foreground">
					Settings
				</p>
			) : null}
			{/* Schedules and Customize already have dedicated rows at the top of
			    the expanded sidebar (Customize's Installed/Marketplace sub-tabs
			    render under that row), so the section nav skips them there.
			    The collapsed sidebar has no action rows and keeps them
			    reachable. */}
			{SETTINGS_SECTIONS.filter(
				(section) => collapsed || section !== "Schedules",
			).map(renderSectionButton)}
			{collapsed ? (
				<>
					<div className="my-2 h-px w-6 shrink-0 bg-sidebar-border" />
					{CUSTOMIZATION_SECTIONS.map(renderSectionButton)}
				</>
			) : null}
		</nav>
	);
}

export function AgentSidebar({
	canNavigateBack = false,
	canNavigateForward = false,
	newTaskActive = false,
	onHome,
	onNavigateBack,
	onNavigateForward,
	onOpenProjectTool,
	onOpenSearch,
	onSettingsSectionChange,
	setView,
	settingsSection,
	view,
	activeSessionId,
	sessionHistory,
}: {
	canNavigateBack?: boolean;
	canNavigateForward?: boolean;
	/** Highlights the New row while the fresh, not-yet-started task page is showing. */
	newTaskActive?: boolean;
	onHome: () => void;
	onNavigateBack?: () => void;
	onNavigateForward?: () => void;
	/**
	 * Opens a project tool (notes, recipes, trust, privacy). Notes carry the
	 * row's folder; the others apply to every project.
	 */
	onOpenProjectTool?: (tool: ProjectTool, project?: ProjectToolTarget) => void;
	/** Opens the global session search command bar (also bound to Cmd/Ctrl+P). */
	onOpenSearch?: () => void;
	onSettingsSectionChange: (section: SettingsSection) => void;
	setView: (view: AppView) => void;
	settingsSection: SettingsSection;
	view: AppView;
	activeSessionId?: string | null;
	sessionHistory: UseSessionHistoryResult;
}) {
	const { isMobile, setOpen, setOpenMobile, state } = useSidebar();
	const isCollapsed = !isMobile && state === "collapsed";
	const { user, activeOrganization } = useAccount();
	const { displayName, email } = user || {};
	const username = displayName?.split(" ")?.[0] || email?.split("@")?.[0];
	const accountName = username?.trim() || "Rogue Agent Desktop";
	const accountScope = user
		? (activeOrganization?.name ?? "Personal")
		: undefined;
	const accountInitial = accountName.charAt(0).toUpperCase();
	const {
		deleteThread: deleteHistoryThread,
		forkThread: forkHistoryThread,
		hasLoadedHistory,
		isLoadingMore,
		loadOlderSessions,
		mayHaveMoreSessions,
		openThread: openHistoryThread,
		pendingAction,
		renameThread,
		setThreadPinned,
		threads,
		unreadSessionIds,
	} = sessionHistory;
	const activeThread = activeSessionId ?? "";
	const [filter, setFilter] = useState<FilterOption>("All");
	const [sourceFilter, setSourceFilter] = useState(ALL_SESSION_SOURCES);
	// Projects are the default view; the choice is remembered on this computer.
	const [sortMode, setSortMode] = useState<SidebarSortMode>(loadSidebarViewMode);
	const [pinnedProjects, setPinnedProjects] = useState<string[]>(loadPinnedProjects);
	const togglePinnedProjectId = useCallback((projectId: string) => {
		setPinnedProjects((current) => {
			const next = togglePinnedProject(current, projectId);
			savePinnedProjects(next);
			return next;
		});
	}, []);
	// Stable, user-dragged project order; activity never reshuffles it.
	const [projectOrder, setProjectOrder] = useState<string[]>(loadProjectOrder);
	const [draggedProjectId, setDraggedProjectId] = useState<string | null>(null);
	const dropProjectBefore = useCallback(
		(targetId: string | null) => {
			const moved = draggedProjectId;
			setDraggedProjectId(null);
			if (!moved) return;
			setProjectOrder((current) => {
				const next = moveProject(current, moved, targetId);
				saveProjectOrder(next);
				return next;
			});
		},
		[draggedProjectId],
	);
	const [openOlderProjects, setOpenOlderProjects] = useState<Set<string>>(
		() => new Set(),
	);
	const toggleOlderProject = useCallback((projectId: string) => {
		setOpenOlderProjects((current) => {
			const next = new Set(current);
			if (next.has(projectId)) next.delete(projectId);
			else next.add(projectId);
			return next;
		});
	}, []);
	const [showMoreCount, setShowMoreCount] = useState(
		INITIAL_VISIBLE_THREAD_COUNT,
	);
	const [scheduledVisibleCount, setScheduledVisibleCount] = useState(
		INITIAL_VISIBLE_THREAD_COUNT,
	);
	const [collapsedSections, setCollapsedSections] = useState<
		Set<SessionCategory>
	>(() => new Set());
	// Drives the gradient fade under the Sessions header once the list is
	// scrolled, so rows fade out instead of clipping against the header.
	const [sessionListScrolled, setSessionListScrolled] = useState(false);
	// The session-detail hover card is controlled from up here so scrolling
	// the list can dismiss it (Radix gets no pointer events during scroll).
	const [hoverCardThreadId, setHoverCardThreadId] = useState<string | null>(
		null,
	);
	const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
	const [editingTitle, setEditingTitle] = useState("");
	const [deleteConfirmThread, setDeleteConfirmThread] = useState<Thread | null>(
		null,
	);
	const [collapsedProjects, setCollapsedProjects] = useState<Set<string>>(
		() => new Set(),
	);
	// Explicit expand/collapse choices per schedule group. Groups without an
	// entry default to expanded only while they hold the active session, so a
	// run opened from elsewhere (e.g. the Schedules settings page) is visible.
	const [scheduleGroupExpanded, setScheduleGroupExpanded] = useState<
		Map<string, boolean>
	>(() => new Map());
	const [projectVisibleCounts, setProjectVisibleCounts] = useState<
		Record<string, number>
	>({});
	const [appVersion, setAppVersion] = useState<string | null>(null);
	const [hubStatus, setHubStatus] = useState<HubStatus | null>(null);

	const loadProcessContext = useCallback(async () => {
		try {
			const context = await desktopClient.invoke<DesktopProcessContext>(
				"get_process_context",
			);
			const version =
				typeof context?.appVersion === "string"
					? context.appVersion.trim()
					: "";
			setAppVersion(version || null);
			const hubUrl =
				typeof context?.hub?.url === "string"
					? context.hub.url.trim() || null
					: null;
			setHubStatus({
				connected: context?.hub?.status === "connected",
				error:
					typeof context?.hub?.error === "string"
						? context.hub.error.trim() || null
						: null,
				url: hubUrl,
			});
		} catch (error) {
			setHubStatus({
				connected: false,
				error:
					error instanceof Error
						? error.message
						: "Unable to read the background service status.",
				url: null,
			});
		}
	}, []);

	useEffect(() => {
		void loadProcessContext();
	}, [loadProcessContext]);

	const sourceOptions = useMemo(() => getSessionSources(threads), [threads]);
	const filteredThreads = useMemo(() => {
		const filtered = filterSessionsBySource(threads, sourceFilter);
		if (filter === "Running") {
			return filtered.filter((t) => t.status === "running");
		}
		if (filter === "Needs you") {
			return filtered.filter((t) => needsYouReason(t, unreadSessionIds) !== null);
		}
		if (filter === "Ready") {
			return filtered.filter((t) => t.status === "completed");
		}
		if (filter === "Blocked") {
			return filtered.filter((t) => t.status === "failed");
		}
		return filtered;
	}, [filter, sourceFilter, threads, unreadSessionIds]);
	const closeMobileSidebar = useCallback(() => {
		if (isMobile) setOpenMobile(false);
	}, [isMobile, setOpenMobile]);

	const openThread = useCallback(
		(threadId: string) => {
			openHistoryThread(threadId);
			closeMobileSidebar();
		},
		[closeMobileSidebar, openHistoryThread],
	);

	const openHome = useCallback(() => {
		onHome();
		closeMobileSidebar();
	}, [closeMobileSidebar, onHome]);
	const openSessions = useCallback(() => {
		setView("sessions");
		closeMobileSidebar();
	}, [closeMobileSidebar, setView]);
	// The gear is a shortcut to the General settings page rather than a
	// resume-last-section toggle.
	const openSettings = useCallback(() => {
		onSettingsSectionChange("General");
		closeMobileSidebar();
	}, [closeMobileSidebar, onSettingsSectionChange]);
	const openSettingsSection = useCallback(
		(section: SettingsSection) => {
			onSettingsSectionChange(section);
			closeMobileSidebar();
		},
		[closeMobileSidebar, onSettingsSectionChange],
	);
	const navigateBack = useCallback(() => {
		onNavigateBack?.();
	}, [onNavigateBack]);
	const navigateForward = useCallback(() => {
		onNavigateForward?.();
	}, [onNavigateForward]);
	const startRenameThread = useCallback((thread: Thread) => {
		setEditingSessionId(thread.id);
		setEditingTitle(normalizeTitle(thread.title));
	}, []);

	const cancelRenameThread = useCallback(() => {
		setEditingSessionId(null);
		setEditingTitle("");
	}, []);

	const commitRenameThread = useCallback(
		async (thread: Thread) => {
			const renamed = await renameThread(thread.id, editingTitle);
			if (renamed) {
				cancelRenameThread();
			}
		},
		[cancelRenameThread, editingTitle, renameThread],
	);

	const forkThread = useCallback(
		async (thread: Thread) => {
			await forkHistoryThread(thread.id);
		},
		[forkHistoryThread],
	);

	const togglePinned = useCallback(
		async (thread: Thread) => {
			await setThreadPinned(thread.id, !thread.pinned);
		},
		[setThreadPinned],
	);

	const requestDeleteThread = useCallback((thread: Thread) => {
		setDeleteConfirmThread(thread);
	}, []);

	const deleteThread = useCallback(
		async (thread: Thread) => {
			await deleteHistoryThread(thread.id);
			setDeleteConfirmThread(null);
		},
		[deleteHistoryThread],
	);

	const pinnedThreads = useMemo(
		() => filteredThreads.filter((t) => t.pinned),
		[filteredThreads],
	);
	const scheduledThreads = useMemo(
		() => filteredThreads.filter((t) => !t.pinned && t.isScheduled),
		[filteredThreads],
	);
	const taskThreads = useMemo(
		() => filteredThreads.filter((t) => !t.pinned && !t.isScheduled),
		[filteredThreads],
	);
	// Category headers only appear once there is something to categorize;
	// a lone "Tasks" header over the whole list would be noise.
	const showCategorySections =
		pinnedThreads.length > 0 || scheduledThreads.length > 0;
	const showTimeShowMore =
		taskThreads.length > showMoreCount ||
		(filter === "All" && mayHaveMoreSessions);
	// A failed fetch leaves the task count and has-more state unchanged, which
	// are exactly the conditions the page-fill effect fires on; without this
	// halt it would retry a failing request (and re-toast the error) forever.
	// The next explicit "Show more" click clears the halt to retry.
	const pageFillFailedRef = useRef(false);
	// A "Show more" click can outpace the loaded history: showMoreCount counts
	// only Tasks rows while the backend limit counts all sessions, and a
	// fetched batch can consist entirely of pinned or scheduled sessions. Keep
	// growing the history window until the requested Tasks page fills or
	// history runs out, so every click makes visible progress. The
	// isLoadingMore dependency retriggers the check after each fetch settles.
	useEffect(() => {
		if (
			sortMode !== "time" ||
			filter !== "All" ||
			isLoadingMore ||
			!mayHaveMoreSessions ||
			showMoreCount <= INITIAL_VISIBLE_THREAD_COUNT ||
			taskThreads.length >= showMoreCount ||
			pageFillFailedRef.current
		) {
			return;
		}
		void loadOlderSessions().then((loaded) => {
			if (!loaded) {
				pageFillFailedRef.current = true;
			}
		});
	}, [
		filter,
		isLoadingMore,
		loadOlderSessions,
		mayHaveMoreSessions,
		showMoreCount,
		sortMode,
		taskThreads.length,
	]);
	// Pinned threads lead the concatenation, and groupThreadsByProject keeps
	// insertion order, so each project group reads pinned-by-recency first,
	// then the rest by recency.
	const projectGroups = useMemo(
		() =>
			orderProjectGroups(
				groupThreadsByProject([
					...filteredThreads.filter((t) => t.pinned),
					...filteredThreads.filter((t) => !t.pinned),
				]),
				pinnedProjects,
				projectOrder,
			),
		[filteredThreads, pinnedProjects, projectOrder],
	);
	// New projects join the end of the saved order once, then stay put.
	useEffect(() => {
		const next = reconcileProjectOrder(projectGroups, projectOrder);
		if (next.length !== projectOrder.length) {
			saveProjectOrder(next);
			setProjectOrder(next);
		}
	}, [projectGroups, projectOrder]);
	const needsYou = useMemo(
		() => needsYouEntries(filteredThreads, unreadSessionIds),
		[filteredThreads, unreadSessionIds],
	);
	const activeProjectId = useMemo(() => {
		const thread = threads.find((t) => t.id === activeThread);
		if (!thread) return null;
		return (
			groupThreadsByProject([thread])[0]?.id ?? null
		);
	}, [activeThread, threads]);
	const toggleSection = useCallback((section: SessionCategory) => {
		setCollapsedSections((current) => {
			const next = new Set(current);
			if (next.has(section)) next.delete(section);
			else next.add(section);
			return next;
		});
	}, []);
	// Opening a session drops the stored choice for the group that holds it,
	// so a run opened elsewhere is visible even if its group was collapsed
	// earlier. Keyed on the session and group ids rather than the thread list
	// so a history refresh doesn't undo a collapse made while it is open.
	const activeScheduleGroupId = useMemo(() => {
		const thread = threads.find((t) => t.id === activeThread);
		return thread ? scheduleGroupKey(thread) : null;
	}, [activeThread, threads]);
	useEffect(() => {
		if (!activeThread || !activeScheduleGroupId) return;
		setScheduleGroupExpanded((current) => {
			if (!current.has(activeScheduleGroupId)) return current;
			const next = new Map(current);
			next.delete(activeScheduleGroupId);
			return next;
		});
	}, [activeThread, activeScheduleGroupId]);
	const isScheduleGroupExpanded = useCallback(
		(group: SidebarScheduleGroup) =>
			scheduleGroupExpanded.get(group.id) ??
			group.threads.some((thread) => thread.id === activeThread),
		[activeThread, scheduleGroupExpanded],
	);
	const toggleScheduleGroup = useCallback(
		(group: SidebarScheduleGroup) => {
			const expanded = isScheduleGroupExpanded(group);
			setScheduleGroupExpanded((current) => {
				const next = new Map(current);
				next.set(group.id, !expanded);
				return next;
			});
		},
		[isScheduleGroupExpanded],
	);
	const toggleProject = useCallback((project: string) => {
		setCollapsedProjects((current) => {
			const next = new Set(current);
			if (next.has(project)) next.delete(project);
			else next.add(project);
			return next;
		});
	}, []);
	const showMoreForProject = useCallback((project: string) => {
		setProjectVisibleCounts((current) => ({
			...current,
			[project]:
				(current[project] ?? INITIAL_VISIBLE_THREAD_COUNT) +
				INITIAL_VISIBLE_THREAD_COUNT,
		}));
	}, []);

	const filterMenu = (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button
					aria-label="Filter sessions"
					className="m-0! inline-flex size-8 items-center justify-center rounded-md p-0! text-muted-foreground hover:bg-surface-hover hover:text-sidebar-foreground"
					variant="ghost"
					size="icon"
				>
					<Filter className="size-3 stroke-2" />
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="w-36">
				<DropdownMenuLabel>Status</DropdownMenuLabel>
				<DropdownMenuRadioGroup
					onValueChange={(value) => {
						setFilter(value as FilterOption);
						setShowMoreCount(INITIAL_VISIBLE_THREAD_COUNT);
						setScheduledVisibleCount(INITIAL_VISIBLE_THREAD_COUNT);
						setProjectVisibleCounts({});
					}}
					value={filter}
				>
					{filterOptions.map((opt) => (
						<DropdownMenuRadioItem key={opt} value={opt}>
							{opt}
						</DropdownMenuRadioItem>
					))}
				</DropdownMenuRadioGroup>
				{sourceOptions.length > 0 ? (
					<>
						<DropdownMenuSeparator />
						<DropdownMenuLabel>Source</DropdownMenuLabel>
						<DropdownMenuRadioGroup
							onValueChange={(value) => {
								setSourceFilter(value);
								setShowMoreCount(INITIAL_VISIBLE_THREAD_COUNT);
								setScheduledVisibleCount(INITIAL_VISIBLE_THREAD_COUNT);
								setProjectVisibleCounts({});
							}}
							value={sourceFilter}
						>
							<DropdownMenuRadioItem value={ALL_SESSION_SOURCES}>
								All sources
							</DropdownMenuRadioItem>
							{sourceOptions.map((source) => (
								<DropdownMenuRadioItem key={source} value={source}>
									{getSessionSourceLabel(source)}
								</DropdownMenuRadioItem>
							))}
						</DropdownMenuRadioGroup>
					</>
				) : null}
			</DropdownMenuContent>
		</DropdownMenu>
	);
	// A single click flips straight to the other mode (a dropdown here would
	// cost an extra click for a two-option choice); the icon shows the mode
	// the click switches to, not the one currently active.
	const sortToggle = (
		<Button
			aria-label={`Sort sessions: ${sortMode === "time" ? "Time" : "Project"}`}
			className="m-0! inline-flex size-8 items-center justify-center rounded-md p-0! text-muted-foreground hover:bg-surface-hover hover:text-sidebar-foreground"
			onClick={() =>
				setSortMode((current) => {
					const next = current === "time" ? "project" : "time";
					saveSidebarViewMode(next);
					return next;
				})
			}
			size="icon"
			title={
				sortMode === "time"
					? "Showing a time list. Click to show projects."
					: "Showing projects. Click to show a time list."
			}
			variant="ghost"
		>
			{sortMode === "time" ? (
				<FolderTree className="size-3.5" />
			) : (
				<Clock3 className="size-3.5" />
			)}
		</Button>
	);
	const threadItem = (thread: Thread, options?: { nested?: boolean }) => (
		<ThreadItem
			editTitle={editingTitle}
			editing={editingSessionId === thread.id}
			hoverCardOpen={hoverCardThreadId === thread.id}
			isActive={activeThread === thread.id}
			key={thread.id}
			label={options?.nested ? scheduleRunLabel(thread) : undefined}
			nested={options?.nested}
			onHoverCardOpenChange={(open) =>
				setHoverCardThreadId((current) =>
					open ? thread.id : current === thread.id ? null : current,
				)
			}
			onCancelRename={cancelRenameThread}
			onClick={() => openThread(thread.id)}
			onCommitRename={() => void commitRenameThread(thread)}
			onDelete={() => requestDeleteThread(thread)}
			onEditTitleChange={setEditingTitle}
			onFork={() => void forkThread(thread)}
			onRename={() => startRenameThread(thread)}
			onTogglePin={() => void togglePinned(thread)}
			pendingAction={
				pendingAction?.sessionId === thread.id ? pendingAction.action : null
			}
			thread={thread}
			unread={unreadSessionIds.has(thread.id)}
		/>
	);
	// Scheduled runs collapse into one row per schedule; everything else
	// renders as before.
	const listRow = (row: SidebarListRow) => {
		if (row.kind === "thread") {
			return threadItem(row.thread);
		}
		const expanded = isScheduleGroupExpanded(row);
		return (
			<ScheduleGroupRow
				active={row.threads.some((thread) => thread.id === activeThread)}
				expanded={expanded}
				group={row}
				key={row.id}
				onToggle={() => toggleScheduleGroup(row)}
				unread={row.threads.some((thread) => unreadSessionIds.has(thread.id))}
			>
				{row.threads.map((thread) => threadItem(thread, { nested: true }))}
			</ScheduleGroupRow>
		);
	};
	const scheduledRows = useMemo(
		() => groupScheduledThreads(scheduledThreads),
		[scheduledThreads],
	);
	const customizeSectionOpen =
		view === "settings" &&
		(CUSTOMIZATION_SECTIONS as readonly SettingsSection[]).includes(
			settingsSection,
		);
	const timeShowMoreButton = (
		<Button
			className="px-2!"
			disabled={isLoadingMore}
			onClick={() => {
				// Raising the page size is enough: the page-fill effect fetches
				// older history whenever loaded tasks cannot fill the page. An
				// explicit click also retries after a failed fetch halted it.
				pageFillFailedRef.current = false;
				setShowMoreCount(showMoreCount + INITIAL_VISIBLE_THREAD_COUNT);
			}}
			type="button"
			variant="sidebarText"
		>
			{isLoadingMore ? (
				<>
					<Loader2 className="size-3 animate-spin" />
					Loading...
				</>
			) : (
				<>
					Show more
					<ChevronDown className="size-3" />
				</>
			)}
		</Button>
	);
	return (
		<>
			<div className="ra-sidebar flex h-full min-h-0 w-full min-w-0 shrink-0 flex-col overflow-hidden bg-sidebar text-sidebar-foreground">
				<div
					className={cn(
						"flex h-(--window-title-bar-height) shrink-0 items-center justify-end gap-0.5 pr-2 pl-19",
						isCollapsed && "px-0",
					)}
					data-tauri-drag-region
				>
					{!isCollapsed ? (
						<>
							<Button
								aria-label="Previous page"
								className="size-8 text-muted-foreground hover:bg-surface-hover hover:text-sidebar-foreground"
								disabled={!canNavigateBack}
								onClick={navigateBack}
								size="icon"
								title="Previous page"
								type="button"
								variant="ghost"
							>
								<ArrowLeft className="size-4.5" />
							</Button>
							<Button
								aria-label="Next page"
								className="size-8 text-muted-foreground hover:bg-surface-hover hover:text-sidebar-foreground"
								disabled={!canNavigateForward}
								onClick={navigateForward}
								size="icon"
								title="Next page"
								type="button"
								variant="ghost"
							>
								<ArrowRight className="size-4.5" />
							</Button>
						</>
					) : null}
				</div>

				<div
					className={cn(
						"flex h-12 shrink-0 items-center justify-between px-2",
						isCollapsed && "px-1.5",
					)}
				>
					<div className="flex min-w-0 items-center gap-0.5">
						<HoverCard
							closeDelay={100}
							openDelay={0}
							onOpenChange={(open) => {
								if (open) {
									void loadProcessContext();
								}
							}}
						>
							<HoverCardTrigger asChild>
								<button
									aria-label="Rogue Agent home"
									className={cn(
										"flex h-11 min-w-0 shrink items-center gap-2.5 rounded-md pr-2 pl-1 text-sidebar-foreground hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring",
										isCollapsed && "size-9 justify-center p-0",
									)}
									onClick={openHome}
									title="Home"
									type="button"
								>
									<RogueMarkTile className={isCollapsed ? "size-8" : "size-9"} />
									{!isCollapsed ? (
										<span
											className="truncate text-base font-medium"
											data-testid="sidebar-app-name"
										>
											Rogue Agent
										</span>
									) : null}
								</button>
							</HoverCardTrigger>
							<HoverCardContent
								align="start"
								className="w-64 p-3"
								// Clicking the trigger counts as a pointer-down outside the
								// card, which dismisses it — and the button's focus event
								// then reopens it, so the card flashes on every click.
								// Suppress the dismissal; the card still closes on pointer
								// leave like any hover card.
								onPointerDownOutside={(event) => event.preventDefault()}
								side="bottom"
							>
								<p className="text-sm font-medium">
									{productNameForVersion(appVersion)}
								</p>
								<p className="mt-0.5 text-xs text-muted-foreground">
									{appVersion ? `Version ${appVersion}` : "Version unavailable"}
								</p>
								<div className="mt-3 border-border border-t pt-3">
									<div className="flex items-center gap-2 text-xs">
										<span
											aria-hidden="true"
											className={cn(
												"h-2 w-2 shrink-0 rounded-full",
												hubStatus?.connected
													? "bg-primary"
													: "bg-muted-foreground",
											)}
										/>
										<span className="font-medium">
											Background service @{hubPort(hubStatus?.url ?? null) ?? "unknown"}
										</span>
									</div>
									{hubStatus && !hubStatus.connected && (
										<p className="mt-1 text-[11px] text-destructive">
											{hubStatus.error ?? "The background service is not connected."}
										</p>
									)}
								</div>
							</HoverCardContent>
						</HoverCard>
						{!isCollapsed && isBetaVersion(appVersion) ? (
							<Badge
								className="ml-0.5 px-1.5 py-0 text-[10px] uppercase tracking-wide"
								title={`${BETA_PRODUCT_NAME} — beta builds install side by side with the stable app and update from the beta channel`}
								variant="secondary"
							>
								Beta
							</Badge>
						) : null}
					</div>
				</div>

				{!isCollapsed ? (
					<div className="shrink-0 px-2 pb-1">
						<button
							aria-label="Search sessions"
							className="flex h-8 w-full items-center gap-2 rounded-lg border border-sidebar-border/80 bg-background/50 px-2.5 text-xs text-muted-foreground transition-colors hover:border-border hover:bg-surface-hover hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
							onClick={onOpenSearch}
							title="Search sessions (Ctrl+P)"
							type="button"
						>
							<Search className="size-3.5 shrink-0 opacity-75" />
							<span className="flex-1 truncate text-left">Search...</span>
							<kbd className="rounded border border-border/70 bg-surface/60 px-1.5 py-0.5 font-sans text-[10px] font-medium leading-none text-muted-foreground">
								Ctrl+P
							</kbd>
						</button>
					</div>
				) : null}

				{!isCollapsed ? (
					<nav
						aria-label="Sidebar actions"
						className="mt-1 flex shrink-0 flex-col gap-0.5 px-2"
					>
						<Button
							aria-current={newTaskActive ? "page" : undefined}
							aria-label="New chat"
							className={cn(
								newTaskActive && "bg-surface-hover text-sidebar-foreground",
							)}
							onClick={openHome}
							title="Start a new chat"
							type="button"
							variant="sidebarItem"
						>
							<Plus className="size-4 shrink-0" />
							<span className="truncate">New chat</span>
						</Button>
						<Button
							aria-label="Schedule"
							className={cn(
								view === "settings" &&
									settingsSection === "Schedules" &&
									"bg-surface-hover text-sidebar-foreground",
							)}
							onClick={() => openSettingsSection("Schedules")}
							title="Schedules"
							type="button"
							variant="sidebarItem"
						>
							<Clock3 className="size-4 shrink-0" />
							<span className="truncate">Schedule</span>
						</Button>
						<Button
							aria-label="Customize"
							className={cn(
								customizeSectionOpen &&
									"bg-surface-hover-lighter text-sidebar-foreground",
							)}
							onClick={() => openSettingsSection("Customize")}
							title="Customize Rogue Agent with plugins, rules, and more"
							type="button"
							variant="sidebarItem"
						>
							<Blocks className="size-4 shrink-0" />
							<span className="truncate">Customize</span>
						</Button>
						{customizeSectionOpen
							? CUSTOMIZATION_SECTIONS.map((section) => (
									<Button
										aria-current={
											settingsSection === section ? "page" : undefined
										}
										aria-label={settingsSectionLabel(section)}
										className={cn(
											"pl-8!",
											settingsSection === section &&
												"bg-surface-hover text-sidebar-foreground",
										)}
										key={section}
										onClick={() => openSettingsSection(section)}
										title={settingsSectionLabel(section)}
										type="button"
										variant="sidebarItem"
									>
										<span className="truncate">
											{settingsSectionLabel(section)}
										</span>
									</Button>
								))
							: null}
					</nav>
				) : null}

				{isCollapsed ? (
					<div className="mt-2 flex min-h-0 flex-1 flex-col items-start gap-1 px-1.5">
						{view === "settings" ? (
							<SettingsSectionNavigation
								activeSection={settingsSection}
								collapsed
								onSelect={openSettingsSection}
							/>
						) : (
							<>
								<Button
									aria-label="New chat"
									className="size-9 justify-center px-0"
									onClick={openHome}
									title="New chat (Ctrl+N)"
									type="button"
									variant="sidebar"
								>
									<Plus className="size-4" />
								</Button>
								{onOpenSearch ? (
									<Button
										aria-label="Search chats"
										className="size-9 justify-center px-0"
										onClick={onOpenSearch}
										title="Search chats (Ctrl+F)"
										type="button"
										variant="sidebar"
									>
										<Search className="size-4" />
									</Button>
								) : null}
								<Button
									aria-label="Schedules"
									className="size-9 justify-center px-0"
									onClick={() => openSettingsSection("Schedules")}
									title="Schedules"
									type="button"
									variant="sidebar"
								>
									<Clock3 className="size-4" />
								</Button>
								<Button
									aria-label="Settings"
									className="size-9 justify-center px-0"
									onClick={() => openSettingsSection("General")}
									title="Settings"
									type="button"
									variant="sidebar"
								>
									<Settings className="size-4" />
								</Button>
							</>
						)}
						<Button
							aria-label="Expand sidebar"
							className="mt-auto size-9 justify-center px-0"
							onClick={() => setOpen(true)}
							title="Expand sidebar"
							type="button"
							variant="sidebar"
						>
							<PanelLeftOpen className="size-4" />
						</Button>
					</div>
				) : view === "settings" ? (
					<div className="mt-5 min-h-0 flex-1 px-3">
						<SettingsSectionNavigation
							activeSection={settingsSection}
							collapsed={false}
							onSelect={openSettingsSection}
						/>
					</div>
				) : (
					<>
						<div className="mt-4 shrink-0 border-t border-sidebar-border/60 pt-3 pl-4 pr-2">
							<div className="flex h-8 items-center justify-between gap-2">
								<button
									className={cn(
										"min-w-0 truncate text-sm font-medium text-muted-foreground",
										view === "sessions" && "text-sidebar-foreground",
									)}
									onClick={openSessions}
									type="button"
								>
									{sortMode === "time" ? "Sessions" : "Projects"}
								</button>
								<div className="flex shrink-0 items-center gap-0.5">
									{sortToggle}
									{filterMenu}
								</div>
							</div>
						</div>

						<div className="relative mt-1 min-h-0 w-full flex-1">
							<div
								aria-hidden="true"
								className={cn(
									"pointer-events-none absolute inset-x-0 top-0 z-10 h-8 bg-gradient-to-b from-sidebar via-sidebar/70 to-transparent transition-opacity duration-200",
									sessionListScrolled ? "opacity-100" : "opacity-0",
								)}
							/>
							<ScrollArea
								className="h-full min-h-0 w-full min-w-0"
								onScrollCapture={(event) => {
									const target = event.target as HTMLElement | null;
									if (target?.dataset.slot === "scroll-area-viewport") {
										setSessionListScrolled(target.scrollTop > 0);
									}
									setHoverCardThreadId(null);
								}}
							>
								<div className="flex min-w-0 flex-col gap-0.5 pb-3 px-2">
									{/* Empty-state copy is reserved for a definitive zero-
									    session answer from the backend: before the first
									    response (or while a failed fetch is being retried)
									    "No sessions found" would read as lost history. */}
									{!hasLoadedHistory && threads.length === 0 ? (
										<div className="p-4 text-sm text-muted-foreground">
											Loading session history...
										</div>
									) : (
										<>
											{sortMode === "time" && needsYou.length > 0 ? (
												<CategorySection
													collapsed={collapsedSections.has("needs-you")}
													count={needsYou.length}
													label="Needs you"
													onToggle={() => toggleSection("needs-you")}
												>
													{needsYou.map((entry) => threadItem(entry.thread))}
												</CategorySection>
											) : null}
											{sortMode === "time" ? (
												showCategorySections ? (
													<>
														{pinnedThreads.length > 0 ? (
															<CategorySection
																collapsed={collapsedSections.has("pinned")}
																count={pinnedThreads.length}
																label="Pinned"
																onToggle={() => toggleSection("pinned")}
															>
																{pinnedThreads.map((thread) =>
																	threadItem(thread),
																)}
															</CategorySection>
														) : null}
														{scheduledRows.length > 0 ? (
															<CategorySection
																collapsed={collapsedSections.has("scheduled")}
																count={scheduledRows.length}
																label="Scheduled"
																onToggle={() => toggleSection("scheduled")}
															>
																{scheduledRows
																	.slice(0, scheduledVisibleCount)
																	.map(listRow)}
																{scheduledRows.length >
																scheduledVisibleCount ? (
																	<Button
																		className="px-2!"
																		onClick={() =>
																			setScheduledVisibleCount(
																				(current) =>
																					current +
																					INITIAL_VISIBLE_THREAD_COUNT,
																			)
																		}
																		type="button"
																		variant="sidebarText"
																	>
																		Show more
																		<ChevronDown className="size-3" />
																	</Button>
																) : null}
															</CategorySection>
														) : null}
														{taskThreads.length > 0 || showTimeShowMore ? (
															<CategorySection
																collapsed={collapsedSections.has("tasks")}
																count={taskThreads.length}
																label="Tasks"
																onToggle={() => toggleSection("tasks")}
															>
																{taskThreads
																	.slice(0, showMoreCount)
																	.map((thread) => threadItem(thread))}
																{showTimeShowMore ? timeShowMoreButton : null}
															</CategorySection>
														) : null}
													</>
												) : (
													taskThreads
														.slice(0, showMoreCount)
														.map((thread) => threadItem(thread))
												)
											) : (
												projectGroups.map((project) => {
													const visibleCount =
														projectVisibleCounts[project.id] ??
														INITIAL_VISIBLE_THREAD_COUNT;
													const sessionGroups = groupProjectSessions(
														project.threads,
														unreadSessionIds,
													);
													const summary = summarizeProject(
														project.threads,
														unreadSessionIds,
													);
													const doneRows = groupScheduledThreads(
														sessionGroups.doneThisWeek,
													);
													const onlyDone =
														sessionGroups.needsYou.length === 0 &&
														sessionGroups.working.length === 0 &&
														sessionGroups.older.length === 0;
													const olderOpen = openOlderProjects.has(project.id);
													return (
														<ProjectSection
															active={activeProjectId === project.id}
															collapsed={collapsedProjects.has(project.id)}
															dragging={draggedProjectId === project.id}
															hasFolder={projectHasFolder(project)}
															key={project.id}
															label={project.label}
															needsYou={summary.needsYou}
															onDragStart={() => setDraggedProjectId(project.id)}
															onDragEnd={() => setDraggedProjectId(null)}
															onDropBefore={() => dropProjectBefore(project.id)}
															onOpenTool={(tool) =>
																onOpenProjectTool?.(
																	tool,
																	tool === "notes"
																		? {
																				workspacePath: project.workspacePath,
																				label: project.label,
																			}
																		: undefined,
																)
															}
															onTogglePin={() =>
																togglePinnedProjectId(project.id)
															}
															pinned={pinnedProjects.includes(project.id)}
															onToggle={() => toggleProject(project.id)}
														>
															{sessionGroups.needsYou.length > 0 ? (
																<SessionGroupLabel label="Needs you" />
															) : null}
															{groupScheduledThreads(sessionGroups.needsYou).map(
																listRow,
															)}
															{sessionGroups.working.length > 0 ? (
																<SessionGroupLabel label="Working" />
															) : null}
															{groupScheduledThreads(sessionGroups.working).map(
																listRow,
															)}
															{doneRows.length > 0 && !onlyDone ? (
																<SessionGroupLabel label="Done this week" />
															) : null}
															{doneRows.slice(0, visibleCount).map(listRow)}
															{doneRows.length > visibleCount ? (
																<Button
																	className="max-w-full pl-2!"
																	onClick={() => showMoreForProject(project.id)}
																	type="button"
																	variant="sidebarText"
																>
																	<span className="min-w-0 truncate">
																		Show more in {project.label}
																	</span>
																	<ChevronDown className="size-3" />
																</Button>
															) : null}
															{sessionGroups.older.length > 0 ? (
																<SessionGroupLabel
																	count={sessionGroups.older.length}
																	label="Older"
																	onToggle={() => toggleOlderProject(project.id)}
																	open={olderOpen}
																/>
															) : null}
															{olderOpen
																? groupScheduledThreads(sessionGroups.older).map(
																		listRow,
																	)
																: null}
														</ProjectSection>
													);
												})
											)}

											{(sortMode === "time"
												? filteredThreads.length === 0
												: projectGroups.length === 0) && (
												<div className="px-2 py-4 text-sm text-muted-foreground">
													No sessions found in history.
												</div>
											)}
										</>
									)}
									{sortMode === "time" &&
										!showCategorySections &&
										showTimeShowMore &&
										timeShowMoreButton}
									{sortMode === "project" &&
										filter === "All" &&
										mayHaveMoreSessions && (
											<Button
												className="px-2!"
												disabled={isLoadingMore}
												onClick={() => void loadOlderSessions()}
												type="button"
												variant="sidebarText"
											>
												{isLoadingMore ? (
													<>
														<Loader2 className="size-3 animate-spin" />
														Loading...
													</>
												) : (
													<>
														Show more
														<ChevronDown className="size-3" />
													</>
												)}
											</Button>
										)}
								</div>
							</ScrollArea>
						</div>
					</>
				)}

				<div
					className={cn(
						"shrink-0 border-t border-sidebar-border/70 py-3",
						isCollapsed ? "px-1.5" : "px-2",
					)}
				>
					<AccessModeBadge compact={isCollapsed} onOpen={openSettings} />
					{user && !isCollapsed ? (
						<div className="flex min-w-0 items-center gap-2">
							<button
								aria-label="Account settings"
								className={cn(
									"flex min-w-0 flex-1 items-center gap-2.5 rounded-md p-2 text-left text-sidebar-foreground hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring",
									view === "settings" &&
										settingsSection === "Account" &&
										"bg-surface-hover text-sidebar-foreground",
								)}
								onClick={() => openSettingsSection("Account")}
								title={user.email || undefined}
								type="button"
							>
								<span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-sm font-semibold text-primary-foreground">
									{accountInitial}
								</span>
								<span className="flex min-w-0 flex-col leading-tight">
									<span className="truncate text-sm font-medium">
										{accountName}
									</span>
									{accountScope ? (
										<span className="truncate text-[11px] text-muted-foreground">
											{accountScope}
										</span>
									) : null}
								</span>
							</button>
							<Button
								aria-label="Settings"
								className={cn(
									"size-9 shrink-0 justify-center px-0",
									view === "settings" &&
										settingsSection !== "Account" &&
										"bg-surface-hover text-sidebar-foreground",
								)}
								onClick={openSettings}
								title="Settings"
								type="button"
								variant="sidebarItem"
							>
								<Settings className="size-4" />
							</Button>
						</div>
					) : (
						<Button
							aria-label="Settings"
							className={cn(
								"min-w-0 justify-start",
								isCollapsed && "size-9 justify-center px-0",
								view === "settings" &&
									"bg-surface-hover text-sidebar-foreground",
							)}
							onClick={openSettings}
							title="Settings"
							type="button"
							variant="sidebarItem"
						>
							<Settings className="size-4" />
							{!isCollapsed ? "Settings" : null}
						</Button>
					)}
				</div>
			</div>
			<AlertDialog
				open={deleteConfirmThread !== null}
				onOpenChange={(open) => {
					if (!open && pendingAction?.action !== "delete") {
						setDeleteConfirmThread(null);
					}
				}}
			>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>Delete session?</AlertDialogTitle>
						<AlertDialogDescription>
							{deleteConfirmThread?.origin === "cloud"
								? `This deletes "${normalizeTitle(deleteConfirmThread?.title ?? "this session")}" and its cloud workspace.`
								: `This removes "${normalizeTitle(deleteConfirmThread?.title ?? "this session")}" from local history.`}
							{deleteConfirmThread?.origin !== "cloud" &&
							isTaskWorktreePath(deleteConfirmThread?.workspacePath ?? "")
								? ` ${TASK_WORKTREE_DELETE_WARNING}`
								: null}
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel disabled={pendingAction?.action === "delete"}>
							Cancel
						</AlertDialogCancel>
						<AlertDialogAction
							className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
							disabled={
								!deleteConfirmThread || pendingAction?.action === "delete"
							}
							onClick={(event) => {
								event.preventDefault();
								if (deleteConfirmThread) {
									void deleteThread(deleteConfirmThread);
								}
							}}
						>
							{pendingAction?.action === "delete" ? (
								<>
									<Loader2 className="size-4 animate-spin" />
									Deleting...
								</>
							) : (
								"Delete"
							)}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</>
	);
}

function CategorySection({
	label,
	count,
	collapsed,
	onToggle,
	children,
}: {
	label: string;
	count: number;
	collapsed: boolean;
	onToggle: () => void;
	children: ReactNode;
}) {
	return (
		<div className="mb-1 min-w-0">
			<button
				aria-expanded={!collapsed}
				className="flex h-8 w-full min-w-0 items-center gap-1.5 rounded-md px-1 text-left text-sm font-medium text-sidebar-foreground hover:bg-surface-hover-lighter focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
				onClick={onToggle}
				title={label}
				type="button"
			>
				<ChevronDown
					className={cn(
						"size-3.5 shrink-0 transition-transform",
						collapsed && "-rotate-90",
					)}
				/>
				<span className="block min-w-0 truncate">{label}</span>
				<span className="ml-auto pr-1 text-xs tabular-nums text-muted-foreground">
					{count}
				</span>
			</button>
			{!collapsed ? (
				<div className="flex min-w-0 flex-col gap-0.5">{children}</div>
			) : null}
		</div>
	);
}

function SessionGroupLabel({
	label,
	count,
	open,
	onToggle,
}: {
	label: string;
	count?: number;
	open?: boolean;
	onToggle?: () => void;
}) {
	const text = (
		<span className="truncate">
			{label}
			{count !== undefined ? ` (${count})` : ""}
		</span>
	);
	if (!onToggle) {
		return (
			<div className="px-2 pt-1.5 pb-0.5 text-[11px] leading-4 text-muted-foreground/80">
				{text}
			</div>
		);
	}
	return (
		<button
			aria-expanded={open}
			className="flex min-w-0 items-center gap-1 rounded-md px-2 pt-1.5 pb-0.5 text-left text-[11px] leading-4 text-muted-foreground/80 hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
			onClick={onToggle}
			type="button"
		>
			{text}
			<ChevronDown
				aria-hidden="true"
				className={cn("size-3 shrink-0 transition-transform", !open && "-rotate-90")}
			/>
		</button>
	);
}

function ProjectSection({
	label,
	active = false,
	collapsed,
	dragging = false,
	onDragStart,
	onDragEnd,
	onDropBefore,
	hasFolder = true,
	needsYou = 0,
	pinned = false,
	onOpenTool,
	onTogglePin,
	onToggle,
	children,
}: {
	label: string;
	/** Holds the open session: its menu button stays visible. */
	active?: boolean;
	collapsed: boolean;
	/** False for Chat and "Other": no folder, so no project notes. */
	hasFolder?: boolean;
	/** Sessions in this project waiting on you. */
	needsYou?: number;
	pinned?: boolean;
	/** Plain "about $0.43 today" text, empty when nothing was spent. */
	onOpenTool: (tool: ProjectTool) => void;
	onTogglePin: () => void;
	onToggle: () => void;
	/** Drag a project row onto another to put it just above that one. */
	dragging?: boolean;
	onDragStart?: () => void;
	onDragEnd?: () => void;
	onDropBefore?: () => void;
	children: ReactNode;
}) {
	const [menuOpen, setMenuOpen] = useState(false);
	const [dropTarget, setDropTarget] = useState(false);
	const menuItems = (
		Item: typeof DropdownMenuItem | typeof ContextMenuItem,
		Separator: typeof DropdownMenuSeparator | typeof ContextMenuSeparator,
		Label: typeof DropdownMenuLabel | typeof ContextMenuLabel,
	) => (
		<>
			{hasFolder ? (
				<Item onSelect={() => onOpenTool("notes")}>
					<NotebookPen className="size-4" />
					Project notes
				</Item>
			) : null}
			<Item onSelect={onTogglePin}>
				{pinned ? <PinOff className="size-4" /> : <Pin className="size-4" />}
				{pinned ? "Unpin project" : "Pin project"}
			</Item>
			<Separator />
			<Label className="text-xs font-normal text-muted-foreground">
				All projects
			</Label>
			<Item onSelect={() => onOpenTool("recipes")}>
				<UtensilsCrossed className="size-4" />
				Recipes
			</Item>
			<Item onSelect={() => onOpenTool("trust")}>
				<Gauge className="size-4" />
				Trust
			</Item>
			<Item onSelect={() => onOpenTool("privacy")}>
				<ShieldCheck className="size-4" />
				Privacy
			</Item>
		</>
	);
	return (
		<div
			className={cn(
				"mb-1.5 min-w-0 rounded-md",
				dragging && "opacity-50",
				dropTarget && "shadow-[inset_0_2px_0_0_var(--sidebar-ring)]",
			)}
			data-project-row={label}
			onDragLeave={() => setDropTarget(false)}
			onDragOver={(event) => {
				if (!onDropBefore) return;
				event.preventDefault();
				setDropTarget(true);
			}}
			onDrop={(event) => {
				event.preventDefault();
				setDropTarget(false);
				onDropBefore?.();
			}}
		>
			<ContextMenu>
				<ContextMenuTrigger asChild>
					<div className="group/project relative min-w-0">
						<button
							aria-expanded={!collapsed}
							draggable={Boolean(onDragStart)}
							onDragEnd={onDragEnd}
							onDragStart={(event) => {
								event.dataTransfer.effectAllowed = "move";
								event.dataTransfer.setData("text/plain", label);
								onDragStart?.();
							}}
							className="flex w-full min-w-0 items-start gap-1.5 rounded-md py-1.5 pr-8 pl-1 text-left text-sidebar-foreground hover:bg-surface-hover-lighter focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
							onClick={onToggle}
							title={label}
							type="button"
						>
							<ChevronDown
								aria-hidden="true"
								className={cn(
									"mt-0.5 size-3.5 shrink-0 text-muted-foreground transition-transform",
									collapsed && "-rotate-90",
								)}
							/>
							<span className="flex min-w-0 flex-1 flex-col gap-0.5">
								<span className="flex min-w-0 items-center gap-1.5">
									{pinned ? (
										<Pin
											aria-label="Pinned project"
											className="size-3 shrink-0 fill-current text-muted-foreground"
										/>
									) : null}
									<span className="block min-w-0 truncate text-sm font-medium leading-5">
										{label}
									</span>
									{needsYou > 0 ? (
										<span
											aria-label={`${needsYou} waiting on you`}
											className="size-1.5 shrink-0 rounded-full bg-calm-ask"
											role="img"
											title={`${needsYou} waiting on you`}
										/>
									) : null}
								</span>
							</span>
						</button>
						<DropdownMenu onOpenChange={setMenuOpen}>
							<DropdownMenuTrigger asChild>
								<Button
									aria-label={`${label} options`}
									className={cn(
										"absolute top-1 right-0.5 size-7 justify-center px-0 text-muted-foreground hover:text-sidebar-foreground focus-visible:opacity-100 group-hover/project:opacity-100",
										active || menuOpen ? "opacity-100" : "opacity-0",
									)}
									size="icon"
									title="Project notes, pin, recipes, trust, privacy"
									type="button"
									variant="ghost"
								>
									<MoreHorizontal className="size-4" />
								</Button>
							</DropdownMenuTrigger>
							<DropdownMenuContent align="start" className="w-52" side="right">
								{menuItems(DropdownMenuItem, DropdownMenuSeparator, DropdownMenuLabel)}
							</DropdownMenuContent>
						</DropdownMenu>
					</div>
				</ContextMenuTrigger>
				<ContextMenuContent className="w-52">
					{menuItems(ContextMenuItem, ContextMenuSeparator, ContextMenuLabel)}
				</ContextMenuContent>
			</ContextMenu>
			{!collapsed ? (
				<div className="flex min-w-0 flex-col gap-0.5 pt-0.5 pl-4">{children}</div>
			) : null}
		</div>
	);
}

function ScheduleGroupRow({
	group,
	expanded,
	active,
	unread,
	onToggle,
	children,
}: {
	group: SidebarScheduleGroup;
	expanded: boolean;
	/** One of the runs is the open session; the header shows it while collapsed. */
	active: boolean;
	unread: boolean;
	onToggle: () => void;
	children: ReactNode;
}) {
	const running = group.threads.some((thread) => thread.status === "running");
	const statusDotClass = running
		? "bg-calm-live"
		: unread
			? "bg-calm-ask"
			: "";
	const runCount = group.threads.length;
	return (
		<div className="min-w-0">
			<button
				aria-expanded={expanded}
				className={cn(
					"grid h-8 w-full max-w-full min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-1 overflow-hidden rounded-md px-2 text-left text-sm font-normal",
					active && !expanded
						? "bg-surface-hover text-sidebar-foreground"
						: "text-sidebar-foreground/80 hover:bg-surface-hover",
				)}
				onClick={onToggle}
				title={group.label}
				type="button"
			>
				<span className="flex max-w-full min-w-0 items-center gap-1.5 overflow-hidden">
					<ChevronDown
						className={cn(
							"size-3 shrink-0 text-muted-foreground transition-transform",
							!expanded && "-rotate-90",
						)}
					/>
					<Clock3
						aria-label="Scheduled"
						className="size-3 shrink-0 text-muted-foreground"
					/>
					<span className="block min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap text-sm font-normal leading-tight">
						{group.label}
					</span>
				</span>
				<span className="flex shrink-0 items-center gap-1.5 text-xs tabular-nums text-muted-foreground">
					{statusDotClass ? (
						<span
							aria-label={running ? "Running" : "Finished, not opened yet"}
							className={cn("size-1.5 rounded-full", statusDotClass)}
							data-testid="group-state-dot"
							role="img"
							title={running ? "Running" : "Finished, not opened yet"}
						/>
					) : null}
					<span>
						{runCount} {runCount === 1 ? "run" : "runs"}
					</span>
				</span>
			</button>
			{expanded ? (
				<div className="ml-4 flex min-w-0 flex-col gap-0.5 border-l border-sidebar-border/70 pl-1">
					{children}
				</div>
			) : null}
		</div>
	);
}

function ThreadItem({
	thread,
	editTitle,
	editing,
	hoverCardOpen,
	isActive,
	label,
	nested = false,
	onClick,
	onHoverCardOpenChange,
	onCancelRename,
	onCommitRename,
	onEditTitleChange,
	onRename,
	onTogglePin,
	onFork,
	onDelete,
	pendingAction,
	unread,
}: {
	thread: Thread;
	editTitle: string;
	editing: boolean;
	hoverCardOpen: boolean;
	isActive: boolean;
	/** Row text when it should not be the session title (a run inside a schedule group). */
	label?: string;
	/** Rendered inside a schedule group: the group already shows the clock. */
	nested?: boolean;
	onClick: () => void;
	onHoverCardOpenChange: (open: boolean) => void;
	onCancelRename: () => void;
	onCommitRename: () => void;
	onEditTitleChange: (title: string) => void;
	onRename: () => void;
	onTogglePin: () => void;
	onFork: () => void;
	onDelete: () => void;
	pendingAction: "rename" | "fork" | "delete" | null;
	unread: boolean;
}) {
	const title = normalizeTitle(thread.title);
	const rowText = label ?? title;
	const overviewTitle = getSessionOverviewTitle(title);
	const pending = pendingAction !== null;
	const infoItems = getSessionOverviewItems(thread);

	if (editing) {
		return (
			<AgentSessionRowEditor active={isActive}>
				<EditableSessionTitle
					disabled={pendingAction === "rename"}
					onCancel={onCancelRename}
					onChange={onEditTitleChange}
					onCommit={onCommitRename}
					value={editTitle}
				/>
				{pendingAction === "rename" ? (
					<Loader2 className="size-3 shrink-0 animate-spin text-muted-foreground" />
				) : null}
			</AgentSessionRowEditor>
		);
	}

	return (
		<ContextMenu>
			<HoverCard
				closeDelay={100}
				onOpenChange={onHoverCardOpenChange}
				open={hoverCardOpen}
				openDelay={0}
			>
				<ContextMenuTrigger asChild>
					<HoverCardTrigger asChild>
						<AgentSessionRow
							active={isActive}
							disabled={pending}
							status={
								pending
									? "pending"
									: thread.status === "provisioning"
										? "provisioning"
										: thread.status === "running"
											? "running"
											: "idle"
							}
							unread={unread}
							label={rowText}
							timestamp={
								thread.time ? (
									<span className="text-xs text-muted-foreground/80">
										{thread.time}
									</span>
								) : undefined
							}
							onSelect={onClick}
							leading={
								<>
									{thread.origin === "cloud" ? (
										<Cloud
											aria-label="Cloud session"
											className="size-3 shrink-0 text-muted-foreground"
										/>
									) : null}
									{thread.isScheduled && !nested ? (
										<Clock3
											aria-label="Scheduled"
											className="size-3 shrink-0 text-muted-foreground"
										/>
									) : null}
								</>
							}
							pinnedIndicator={
								thread.pinned ? (
									<Pin aria-label="Pinned" className="size-3 fill-current" />
								) : null
							}
							action={
								<Button
									aria-label={`Delete ${title}`}
									className="absolute top-1/2 right-0.5 size-8 -translate-y-1/2 justify-center px-0 text-muted-foreground opacity-0 group-hover/row:opacity-100 hover:text-destructive focus-visible:opacity-100"
									disabled={pending}
									onClick={(event) => {
										event.stopPropagation();
										onDelete();
									}}
									size="icon"
									title="Delete session"
									type="button"
									variant="ghost"
								>
									<Trash2 className="size-3.5" />
								</Button>
							}
						/>
					</HoverCardTrigger>
				</ContextMenuTrigger>
				<HoverCardContent
					align="start"
					avoidCollisions={false}
					className="w-72 p-3"
					// Same flash-on-click suppression as the logo hover card: a
					// click on the row is a pointer-down outside the card, and the
					// dismiss + refocus cycle makes the card blink.
					onPointerDownOutside={(event) => event.preventDefault()}
					side="right"
					sideOffset={8}
				>
					<AgentSessionOverview title={overviewTitle} items={infoItems} />
				</HoverCardContent>
			</HoverCard>
			<SessionContextMenuContent
				allowPin={thread.origin !== "cloud"}
				allowFork={thread.origin !== "cloud"}
				onDelete={onDelete}
				onFork={onFork}
				onRename={onRename}
				onTogglePin={onTogglePin}
				pendingAction={pendingAction}
				pinned={Boolean(thread.pinned)}
			/>
		</ContextMenu>
	);
}

export function getSessionOverviewTitle(title: string): string {
	const firstLine = title.split(/\r?\n/, 1)[0] ?? "";
	return normalizeTitle(firstLine);
}

export function getSessionOverviewItems(
	thread: SessionThread,
): Array<[string, string, string?]> {
	// Updated time is already visible in the sidebar item.
	const workspacePath = thread.workspacePath || thread.codebase;
	const items: Array<[string, string | null | undefined, string?]> = [
		["Schedule", thread.scheduleName],
		["Run", thread.scheduleRunNumber ? String(thread.scheduleRunNumber) : null],
		[
			thread.origin === "cloud" ? "Repository" : "Workspace",
			thread.origin === "cloud"
				? thread.repoUrl
				: workspaceDisplayName(workspacePath),
			workspacePath || undefined,
		],
		["Branch", thread.gitBranch],
		["Provider", thread.provider],
		["Model", thread.model],
		["Tokens", formatTokenCount(thread.inputTokens, thread.outputTokens)],
		["Cost", formatCostUsd(thread.totalCostUsd)],
		["Source", thread.source],
	];
	return items.filter((item): item is [string, string, string?] =>
		Boolean(item[1]),
	);
}

function EditableSessionTitle({
	value,
	disabled,
	onChange,
	onCommit,
	onCancel,
}: {
	value: string;
	disabled: boolean;
	onChange: (value: string) => void;
	onCommit: () => void;
	onCancel: () => void;
}) {
	const inputRef = useRef<HTMLInputElement>(null);

	useEffect(() => {
		const input = inputRef.current;
		if (!input) {
			return;
		}
		input.focus();
		input.setSelectionRange(0, 0);
		input.scrollLeft = 0;
	}, []);

	return (
		<Input
			ref={inputRef}
			className="h-6 max-w-full min-w-0 bg-background px-1.5 py-0 text-sm"
			disabled={disabled}
			onBlur={() => {
				if (!disabled) {
					onCommit();
				}
			}}
			onChange={(event) => onChange(event.target.value)}
			onClick={(event) => event.stopPropagation()}
			onKeyDown={(event) => {
				if (event.key === "Enter") {
					event.preventDefault();
					onCommit();
				}
				if (event.key === "Escape") {
					event.preventDefault();
					onCancel();
				}
			}}
			value={value}
		/>
	);
}

function SessionContextMenuContent({
	allowPin,
	allowFork,
	pinned,
	onRename,
	onTogglePin,
	onFork,
	onDelete,
	pendingAction,
}: {
	allowPin: boolean;
	allowFork: boolean;
	pinned: boolean;
	onRename: () => void;
	onTogglePin: () => void;
	onFork: () => void;
	onDelete: () => void;
	pendingAction: "rename" | "fork" | "delete" | null;
}) {
	const pending = pendingAction !== null;
	return (
		<ContextMenuContent className="w-40">
			{allowPin ? (
				<ContextMenuItem disabled={pending} onSelect={onTogglePin}>
					<Pin className={cn("size-4", pinned && "fill-current")} />
					{pinned ? "Unpin" : "Pin"}
				</ContextMenuItem>
			) : null}
			<ContextMenuItem disabled={pending} onSelect={onRename}>
				{pendingAction === "rename" ? (
					<Loader2 className="size-4 animate-spin" />
				) : (
					<Pencil className="size-4" />
				)}
				{pendingAction === "rename" ? "Renaming..." : "Rename"}
			</ContextMenuItem>
			{allowFork ? (
				<ContextMenuItem disabled={pending} onSelect={onFork}>
					{pendingAction === "fork" ? (
						<Loader2 className="size-4 animate-spin" />
					) : (
						<GitFork className="size-4" />
					)}
					{pendingAction === "fork" ? "Forking..." : "Fork"}
				</ContextMenuItem>
			) : null}
			<ContextMenuItem
				disabled={pending}
				onSelect={onDelete}
				variant="destructive"
			>
				{pendingAction === "delete" ? (
					<Loader2 className="size-4 animate-spin" />
				) : (
					<Trash2 className="size-4" />
				)}
				{pendingAction === "delete" ? "Deleting..." : "Delete"}
			</ContextMenuItem>
		</ContextMenuContent>
	);
}
