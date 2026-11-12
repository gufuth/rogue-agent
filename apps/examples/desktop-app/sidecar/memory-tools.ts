import { randomUUID } from "node:crypto";
import type { AgentMessage, AgentTool } from "@cline/shared";
import {
	type MemoryItem,
	type MemoryKind,
	type MemoryScope,
	type MemoryUndo,
	type MemorySource,
	type MemoryStore,
} from "./memory-store";

export const REMEMBER_TOOL = "remember";

/** What the tool needs from the running app. Set once by the sidecar. */
export interface MemoryHost {
	sessionInfo(sessionId: string): { workspace: string; temporary: boolean } | undefined;
	/** Shows the one-click "Remember this? Allow / Skip". Absent = nobody to ask. */
	askApproval?: (request: {
		sessionId: string;
		toolName: string;
		input: unknown;
		toolCallId?: string;
		agentId?: string;
		conversationId?: string;
		iteration?: number;
	}) => Promise<boolean>;
}

let host: MemoryHost | null = null;
export function setMemoryHost(next: MemoryHost | null): void {
	host = next;
}
export function getMemoryHost(): MemoryHost | null {
	return host;
}

// Tools whose results are the app's own bookkeeping, not outside content.
const OWN_TOOLS = new Set([REMEMBER_TOOL, "set_plan", "update_stage"]);

/**
 * True when anything other than the user's own words is anywhere in this chat
 * (a file read, a web page, a command's output...). The whole chat counts, not
 * just the latest turn: text read earlier can still steer a later save.
 * The live app passes no message list at all, so this alone cannot decide;
 * the session latch below (fed by real tool-finished events) is the main signal.
 */
export function turnHasOutsideContent(messages: readonly AgentMessage[] | undefined): boolean {
	if (!messages) return false;
	for (let i = 0; i < messages.length; i++) {
		for (const part of messages[i].content ?? []) {
			if (part.type === "tool-result" && !OWN_TOOLS.has(part.toolName)) return true;
		}
	}
	return false;
}

const KINDS: MemoryKind[] = ["preference", "project_fact", "decision", "pointer"];

const DESCRIPTION = [
	"Keep one short note about the user or this project for future chats, change a note, forget a note, or list the notes.",
	"Use action add when the user says remember/keep in mind, or when you see a lasting preference, project command or decision.",
	"Never save: passwords, keys or tokens; task progress or deadlines; one-off mentions; anything the project's files already show.",
	"A correction replaces the old note (action change with its id). Say it short: one fact, under 300 characters.",
	"Set source to told only when the user said it; use inferred when you worked it out.",
	"When the user asks what you remember about them, call action list and read the notes back in plain words: it returns plain text only (pinned first, then told, then inferred, newest first), and the user sees, edits and deletes every note in Settings > Memory.",
	"Each chat is shown at most 40 notes within 3 KB; the rest stay in Settings > Memory.",
	"The user sees every save with an Undo, and a failed save says why.",
].join(" ");

/** Sessions remembered as having had outside content in them (bounded). */
const MAX_LATCHED_SESSIONS = 500;
const outsideSeen = new Set<string>();

function latch(sessionId: string): void {
	if (outsideSeen.has(sessionId)) return;
	if (outsideSeen.size >= MAX_LATCHED_SESSIONS) {
		const first = outsideSeen.values().next().value;
		if (first !== undefined) outsideSeen.delete(first);
	}
	outsideSeen.add(sessionId);
}

/**
 * Called by the sidecar for every real tool-finished event. Any tool other than
 * the app's own bookkeeping puts outside content in that chat for good, so
 * later saves, changes and forgets in it ask first.
 */
export function observeToolFinished(sessionId: string | undefined, toolName: string | undefined): void {
	if (!sessionId || !toolName || OWN_TOOLS.has(toolName)) return;
	latch(sessionId);
}

/** Test helper: forget every latched session. */
export function resetOutsideContent(): void {
	outsideSeen.clear();
}

function failure(reason: string): string {
	return `Not saved: ${reason}`;
}

export function createRememberTool(deps: {
	store: MemoryStore | (() => MemoryStore);
	host: () => MemoryHost | null;
	/**
	 * Called after each change that reached the disk, so Undo can find it. Every
	 * change has its own operation id, which is also shown at the end of the
	 * result text so each chat row is bound to its own change.
	 */
	onSaved?: (opId: string, itemId: string, scope: MemoryScope, undo: MemoryUndo) => void;
}): AgentTool {
	const getStore = () => (typeof deps.store === "function" ? deps.store() : deps.store);
	const newOpId = () => `op-${randomUUID().slice(0, 8)}`;
	/** The note the card should show: the new text, or the existing note's text. */
	const noteTextFor = (action: string, input: Record<string, unknown>, scope: MemoryScope): string => {
		if (action === "add" || action === "change") {
			const t = String(input.text ?? "").trim();
			if (t) return t;
		}
		const id = String(input.id ?? "");
		if (!id) return "";
		const l = getStore().list(scope);
		if (l.ok) {
			const hit = l.items.find((i) => i.id === id);
			if (hit) return hit.text;
		}
		return "";
	};
	return {
		name: REMEMBER_TOOL,
		description: DESCRIPTION,
		inputSchema: {
			type: "object",
			properties: {
				action: { type: "string", enum: ["add", "change", "forget", "list"] },
				text: { type: "string", maxLength: 300 },
				id: { type: "string", description: "Note id from list; needed for change and forget." },
				scope: {
					type: "string",
					enum: ["about_user", "this_project"],
					description: "about_user (default) is shared by all projects.",
				},
				kind: { type: "string", enum: KINDS },
				source: { type: "string", enum: ["told", "inferred"] },
			},
			required: ["action"],
		},
		executionMode: "sequential",
		execute: async (rawInput, context) => {
			const input = (rawInput ?? {}) as Record<string, unknown>;
			const h = deps.host();
			const info = context.sessionId ? h?.sessionInfo(context.sessionId) : undefined;
			if (!h || !info) return failure("memory is not available in this chat.");
			const action = String(input.action ?? "");
			const scope: MemoryScope =
				input.scope === "this_project"
					? { kind: "project", workspace: info.workspace }
					: { kind: "global" };
			const temporary = info.temporary;

			if (action === "list") {
				if (temporary) return "Temporary chat: memory is not used.";
				if (!getStore().isEnabled()) return "Memory is switched off in Settings, so nothing is listed.";
				const g = getStore().list({ kind: "global" });
				const p = getStore().list({ kind: "project", workspace: info.workspace });
				const fmt = (items: MemoryItem[]) =>
					items.map((i) => `[${i.id}] ${i.text} (${i.source}, ${i.kind})`).join("\n") || "(none)";
				return [
					`About the user:\n${g.ok ? fmt(g.items) : g.reason}`,
					`This project:\n${p.ok ? fmt(p.items) : p.reason}`,
				].join("\n");
			}

			if (action !== "add" && action !== "change" && action !== "forget") {
				return failure("unknown action.");
			}
			if (temporary) return failure("this is a temporary chat, nothing is saved.");
			if (!getStore().isEnabled()) return failure("memory is switched off in Settings.");

			// One click, for add, change and forget alike, when outside content (a
			// file, a web page) is anywhere in this chat: text inside it must not be
			// able to write to or erase memory by itself.
			const sid = context.sessionId ?? "";
			const messages = context.snapshot?.messages;
			if (messages && turnHasOutsideContent(messages)) latch(sid);
			if (outsideSeen.has(sid)) {
				if (!h.askApproval) {
					return failure("a file or page was read in this chat and there is no way to ask you.");
				}
				const ok = await h.askApproval({
					sessionId: context.sessionId ?? "",
					toolName: REMEMBER_TOOL,
					input: { ...input, noteText: noteTextFor(action, input, scope) },
					toolCallId: context.toolCallId,
					agentId: context.agentId,
					conversationId: context.conversationId,
					iteration: context.iteration,
				});
				if (!ok) return failure("you chose Skip.");
			}

			const text = String(input.text ?? "");
			if (action === "add") {
				const kind = KINDS.includes(input.kind as MemoryKind)
					? (input.kind as MemoryKind)
					: "preference";
				const source: MemorySource = input.source === "told" ? "told" : "inferred";
				const r = getStore().add(scope, { text, source, kind });
				if (!r.ok) return failure(r.reason);
				const opId = newOpId();
				deps.onSaved?.(opId, r.item.id, scope, r.undo);
				return `Remembered: ${r.item.text} [${r.item.id}] [${opId}]`;
			}
			const id = String(input.id ?? "");
			if (action === "change") {
				const r = getStore().replace(scope, id, text);
				if (!r.ok) return failure(r.reason);
				const opId = newOpId();
				deps.onSaved?.(opId, r.item.id, scope, r.undo);
				return `Remembered: ${r.item.text} [${r.item.id}] [${opId}]`;
			}
			const r = getStore().remove(scope, id);
			if (!r.ok) return failure(r.reason);
			const opId = newOpId();
			deps.onSaved?.(opId, r.item.id, scope, r.undo);
			return `Forgot: ${r.item.text} [${r.item.id}] [${opId}]. ${r.note}`;
		},
	};
}
