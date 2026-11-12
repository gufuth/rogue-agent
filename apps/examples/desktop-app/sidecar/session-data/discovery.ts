import { existsSync, readdirSync } from "node:fs";
import { SqliteSessionStore } from "@cline/core";
import { readSessionManifest, sharedSessionDataDir } from "../paths";
import type { JsonRecord } from "../types";
import {
	closeStoreQuietly,
	compareSessionRecordsByStartedAtDesc,
	derivePromptFromMessages,
	parseTimestamp,
	resolveSessionListTitle,
} from "./common";
import { readPersistedChatMessages } from "./messages";

/**
 * Minimal context shape required by discoverChatSessions so both the host
 * backend and the sidecar can call it without pulling in CLI-specific code.
 */
export type DiscoveryChatContext = {
	liveSessions: Map<
		string,
		{
			busy: boolean;
			prompt?: string;
			title?: string;
			messages: unknown[];
			status: string;
			config: JsonRecord;
			startedAt: number;
			endedAt?: number;
		}
	>;
};

function trimKnownString(value: unknown): string | undefined {
	if (typeof value !== "string") {
		return undefined;
	}
	const trimmed = value.trim();
	if (!trimmed) {
		return undefined;
	}
	return trimmed.toLowerCase() === "unknown" ? undefined : trimmed;
}

const ACTIVE_STATUS_WORDS = [
	"run",
	"start",
	"pending",
	"queue",
	"active",
	"progress",
	"busy",
	"resum",
	"wait",
];

/**
 * Status to show for a session read back from disk. A session that was
 * running, starting or waiting when the app last stopped was interrupted, so
 * it shows as cancelled. Failed and cancelled keep their own label; anything
 * else (or nothing stored) is treated as completed.
 */
export function statusForDiskSession(stored: unknown): string {
	const raw = typeof stored === "string" ? stored.trim().toLowerCase() : "";
	if (!raw) return "completed";
	if (raw.includes("cancel") || raw.includes("abort") || raw.includes("interrupt")) {
		return "cancelled";
	}
	if (raw.includes("fail") || raw.includes("error")) return "failed";
	if (ACTIVE_STATUS_WORDS.some((word) => raw.includes(word))) return "cancelled";
	return "completed";
}

export function discoverChatSessions(
	ctx: DiscoveryChatContext,
	limit = 300,
): unknown[] {
	const store = new SqliteSessionStore();
	try {
		return discoverChatSessionsWithStore(ctx, limit, store);
	} finally {
		// Release the database file; an open handle keeps it locked on Windows.
		closeStoreQuietly(store);
	}
}

function discoverChatSessionsWithStore(
	ctx: DiscoveryChatContext,
	limit: number,
	store: SqliteSessionStore,
): unknown[] {
	const out: JsonRecord[] = [];
	for (const [sessionId, session] of ctx.liveSessions.entries()) {
		if (session.config.executionTarget === "cloud") {
			continue;
		}
		const prompt =
			session.prompt?.trim() || derivePromptFromMessages(session.messages);
		// Runtime startup status is not evidence that a user has started a turn.
		if (!prompt) {
			continue;
		}
		const resolvedTitle = resolveSessionListTitle({
			sessionId,
			metadata: session.title ? { title: session.title } : undefined,
			prompt,
			messages: session.messages,
		});
		const persistedMetadata = store.get(sessionId)?.metadata;
		out.push({
			sessionId,
			status: session.status,
			provider: session.config.provider ?? "",
			model: session.config.model ?? "",
			cwd: session.config.cwd ?? session.config.workspaceRoot ?? "",
			workspaceRoot: session.config.workspaceRoot ?? "",
			prompt,
			startedAt: String(session.startedAt),
			endedAt: session.endedAt ? String(session.endedAt) : undefined,
			metadata: {
				...(persistedMetadata ?? {}),
				title: resolvedTitle,
			},
		});
	}

	const base = sharedSessionDataDir();
	if (existsSync(base)) {
		for (const entry of readdirSync(base, { withFileTypes: true })) {
			if (!entry.isDirectory()) {
				continue;
			}
			const sessionId = entry.name.trim();
			if (!sessionId || out.some((item) => item.sessionId === sessionId)) {
				continue;
			}
			// Skip subagent / team-task child sessions — they are shown
			// under their parent, not as top-level sidebar entries.
			if (sessionId.includes("__teamtask__") || sessionId.includes("__sub__")) {
				continue;
			}
			const row = store.get(sessionId);
			if (!row) {
				// A folder with no database row may be a lost row, an unfinished
				// migration or a session still being created. Reading the sidebar
				// must never delete it: hide it and leave the files alone.
				continue;
			}
			const manifest = readSessionManifest(sessionId) ?? {};
			// Skip sessions explicitly marked as subagent.
			if (manifest.source === "subagent") {
				continue;
			}
			const provider = trimKnownString(manifest.provider);
			const model = trimKnownString(manifest.model);
			if (!provider || !model) {
				continue;
			}
			const messages = readPersistedChatMessages(sessionId) ?? [];
			if (messages.length === 0) {
				continue;
			}
			const metadata =
				manifest.metadata && typeof manifest.metadata === "object"
					? { ...(manifest.metadata as JsonRecord) }
					: undefined;
			const prompt = derivePromptFromMessages(messages);
			if (!prompt) continue;
			const resolvedTitle = resolveSessionListTitle({
				sessionId,
				metadata,
				prompt,
				messages,
			});
			out.push({
				sessionId,
				status: statusForDiskSession(
					(row as { status?: unknown }).status ?? manifest.status,
				),
				provider,
				model,
				cwd: manifest.cwd ?? "",
				workspaceRoot:
					manifest.workspace_root ??
					manifest.workspaceRoot ??
					manifest.cwd ??
					"",
				prompt,
				startedAt: String(
					manifest.started_at ?? manifest.startedAt ?? Date.now(),
				),
				endedAt:
					(manifest.ended_at ?? manifest.endedAt)
						? String(manifest.ended_at ?? manifest.endedAt)
						: undefined,
				metadata: {
					...(metadata ?? {}),
					title: resolvedTitle,
				},
			});
		}
	}

	out.sort(compareSessionRecordsByStartedAtDesc);
	return out.slice(0, Math.max(1, limit));
}

export function mergeDiscoveredSessionLists(
	chat: unknown[],
	cli: unknown[],
	limit: number,
): unknown[] {
	const merged = new Map<string, JsonRecord>();
	for (const item of [...chat, ...cli]) {
		if (!item || typeof item !== "object") {
			continue;
		}
		const sessionId = String(
			(item as JsonRecord).sessionId ?? (item as JsonRecord).session_id ?? "",
		).trim();
		const key = JSON.stringify([
			(item as JsonRecord).environmentId ?? "local",
			sessionId,
		]);
		if (!sessionId || merged.has(key)) {
			continue;
		}
		const normalized = item as JsonRecord;
		merged.set(key, {
			...normalized,
			sessionId,
			startedAt:
				normalized.startedAt ?? normalized.started_at ?? String(Date.now()),
			endedAt: normalized.endedAt ?? normalized.ended_at,
			workspaceRoot:
				normalized.workspaceRoot ??
				normalized.workspace_root ??
				normalized.cwd ??
				"",
		});
	}
	const activityTime = (record: JsonRecord) =>
		Math.max(
			...[
				record.lastActivityAt,
				record.updatedAt,
				record.endedAt,
				record.startedAt,
			].map((value) => parseTimestamp(value as string | number | undefined)),
		);
	return Array.from(merged.values())
		.sort(
			(left, right) =>
				activityTime(right) - activityTime(left) ||
				compareSessionRecordsByStartedAtDesc(left, right),
		)
		.slice(0, limit);
}
