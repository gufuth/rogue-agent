import { existsSync, readFileSync, renameSync } from "node:fs";
import { basename } from "node:path";
import { writeFileAtomicSync } from "../atomic-write";
import {
	getUserRunSpan,
	projectSessionMessagesForDisplay,
	resolveMessageDisplayRole,
} from "@cline/core";
import {
	isGeneratedMedia,
	type MessageWithMetadata,
	redactSecretText,
	validateImageMedia,
} from "@cline/shared";
import {
	readSessionManifest,
	sharedSessionMessagesPath,
	sharedSessionMessagesWritePath,
} from "../paths";
import type { JsonRecord, SidecarContext } from "../types";
import { readChildSessionMessages } from "./agents";
import {
	parseF64Value,
	parseU64Value,
	stringifyMessageContent,
} from "./common";

type ChatTurnResult = {
	usage?: {
		inputTokens?: number;
		outputTokens?: number;
		cacheReadTokens?: number;
		cacheWriteTokens?: number;
		totalCost?: number;
	};
	inputTokens?: number;
	outputTokens?: number;
	totalCost?: number;
};

const nowMs = () => Date.now();

function resolveMessageCreatedAt(
	message: JsonRecord,
	fallbackCreatedAt: number,
): number {
	return (
		parseU64Value(message.ts) ??
		parseU64Value(message.createdAt) ??
		fallbackCreatedAt
	);
}

/** Same words as the live line in webview/lib/model-guard-notices.ts. */
export const PLAIN_TEXT_TOOL_CALL_STATUS_TEXT =
	"The model wrote a tool call as text instead of running it.";
const PLAIN_TEXT_TOOL_CALL_REASON = "plain_text_tool_call";

function readMessageMetadata(message: JsonRecord): JsonRecord | undefined {
	return message.metadata && typeof message.metadata === "object"
		? (message.metadata as JsonRecord)
		: undefined;
}

function extractStoredMessageMeta(message: JsonRecord): JsonRecord | undefined {
	const metadata = readMessageMetadata(message);
	if (!metadata) {
		return undefined;
	}
	const hookEventName =
		typeof metadata.kind === "string" ? "history_notice" : undefined;
	const messageKind =
		typeof metadata.kind === "string" ? metadata.kind : undefined;
	const displayRole =
		typeof metadata.displayRole === "string" ? metadata.displayRole : undefined;
	const reason =
		typeof metadata.reason === "string" ? metadata.reason : undefined;
	const userRunSpan =
		typeof metadata.userRunSpan === "number" &&
		Number.isInteger(metadata.userRunSpan) &&
		metadata.userRunSpan >= 0
			? metadata.userRunSpan
			: undefined;
	if (
		!hookEventName &&
		!messageKind &&
		!displayRole &&
		!reason &&
		userRunSpan === undefined
	) {
		return undefined;
	}
	return {
		hookEventName,
		messageKind,
		displayRole,
		reason,
		userRunSpan,
	};
}

function extractMessageUsageMeta(message: JsonRecord): JsonRecord | undefined {
	const metrics =
		message.metrics && typeof message.metrics === "object"
			? (message.metrics as JsonRecord)
			: undefined;
	const modelInfo =
		message.modelInfo && typeof message.modelInfo === "object"
			? (message.modelInfo as JsonRecord)
			: undefined;
	const inputTokens = parseU64Value(metrics?.inputTokens);
	const outputTokens = parseU64Value(metrics?.outputTokens);
	const cacheReadTokens = parseU64Value(metrics?.cacheReadTokens);
	const cacheWriteTokens = parseU64Value(metrics?.cacheWriteTokens);
	const totalCost = parseF64Value(metrics?.cost);
	// Rogue Agent: part of the cost priced from the catalog, and reasoning
	// tokens (billed as output, kept apart from outputTokens by the SDK).
	const estimatedCost = parseF64Value(metrics?.estimatedCost);
	const reasoningTokens = parseU64Value(metrics?.reasoningTokenCount);
	const servedBy = trimNonEmptyString(metrics?.servedBy);
	const providerId =
		(typeof message.providerId === "string" && message.providerId) ||
		(typeof modelInfo?.provider === "string" ? modelInfo.provider : undefined);
	const modelId =
		(typeof message.modelId === "string" && message.modelId) ||
		(typeof modelInfo?.id === "string" ? modelInfo.id : undefined);
	if (
		inputTokens === undefined &&
		outputTokens === undefined &&
		cacheReadTokens === undefined &&
		cacheWriteTokens === undefined &&
		totalCost === undefined &&
		!providerId &&
		!servedBy &&
		!modelId
	) {
		return undefined;
	}
	return {
		inputTokens,
		outputTokens,
		cacheReadTokens,
		cacheWriteTokens,
		totalCost,
		...(estimatedCost !== undefined ? { estimatedCost } : {}),
		...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
		...(servedBy ? { servedBy } : {}),
		providerId,
		modelId,
	};
}

function trimNonEmptyString(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function extractImageBlock(
	record: JsonRecord,
): { mediaType: string; data: string } | undefined {
	const mediaType = trimNonEmptyString(record.mediaType);
	const data = trimNonEmptyString(record.data);
	if (!data) {
		return undefined;
	}
	const validation = validateImageMedia(mediaType, data);
	return validation.ok
		? { mediaType: validation.mediaType, data: validation.base64 }
		: undefined;
}

export type PersistedChatInspection =
	| { status: "missing" }
	| { status: "ok"; messages: MessageWithMetadata[] }
	| { status: "corrupt"; path: string; reason: string };

/** Tells a chat with no saved history apart from one whose file is damaged. */
export function inspectPersistedChatMessages(
	sessionId: string,
): PersistedChatInspection {
	const path = sharedSessionMessagesPath(sessionId);
	if (!existsSync(path)) {
		return { status: "missing" };
	}
	try {
		const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
		// Wave 14: valid JSON with the wrong shape is damage, not an empty chat.
		const list = Array.isArray(parsed)
			? parsed
			: parsed && typeof parsed === "object"
				? (parsed as { messages?: unknown }).messages
				: undefined;
		if (!Array.isArray(list)) {
			throw new Error("the saved history does not have a list of messages");
		}
		for (const [index, entry] of list.entries()) {
			if (
				!entry ||
				typeof entry !== "object" ||
				Array.isArray(entry) ||
				typeof (entry as { role?: unknown }).role !== "string"
			) {
				throw new Error(`message ${index + 1} is not a chat message`);
			}
		}
		return { status: "ok", messages: list as MessageWithMetadata[] };
	} catch (error) {
		return {
			status: "corrupt",
			path,
			reason: error instanceof Error ? error.message : String(error),
		};
	}
}

export function readPersistedChatMessages(
	sessionId: string,
): MessageWithMetadata[] | null {
	const result = inspectPersistedChatMessages(sessionId);
	return result.status === "ok" ? result.messages : null;
}

export class HistoryUnreadableError extends Error {
	constructor(
		readonly keptCopy: string,
		readonly reason: string,
	) {
		super(
			`This chat's saved history is damaged and could not be read (${reason}). Nothing was deleted: a copy was kept as ${keptCopy}. Start a new chat, or send that file to whoever maintains the app.`,
		);
		this.name = "HistoryUnreadableError";
	}
}

/**
 * Read a chat's saved history so the chat can be resumed. A missing history
 * means a new chat (undefined). A damaged one is moved aside, never left in
 * place for an empty chat to overwrite, and reported with a plain message.
 */
export function readChatHistoryForResume(
	sessionId: string,
): MessageWithMetadata[] | undefined {
	const result = inspectPersistedChatMessages(sessionId);
	if (result.status === "missing") return undefined;
	if (result.status === "ok") return result.messages;
	const kept = `${result.path}.corrupt-${Date.now().toString(36)}`;
	renameSync(result.path, kept);
	throw new HistoryUnreadableError(basename(kept), result.reason);
}

export function persistUsageInMessages(
	messages: unknown[],
	config: JsonRecord,
	result: ChatTurnResult,
): unknown[] {
	const next = [...messages];
	let assistantIndex = -1;
	for (let i = next.length - 1; i >= 0; i -= 1) {
		const item = next[i];
		if (!item || typeof item !== "object") {
			continue;
		}
		if (
			(item as JsonRecord).role === "assistant" &&
			readMessageMetadata(item as JsonRecord)?.displayOnly !== true
		) {
			assistantIndex = i;
			break;
		}
	}
	if (assistantIndex < 0) {
		return next;
	}

	const assistantMessage = next[assistantIndex];
	if (!assistantMessage || typeof assistantMessage !== "object") {
		return next;
	}

	const record = { ...(assistantMessage as JsonRecord) };
	const metrics =
		record.metrics && typeof record.metrics === "object"
			? { ...(record.metrics as JsonRecord) }
			: {};
	const inputTokens = result.usage?.inputTokens ?? result.inputTokens;
	const outputTokens = result.usage?.outputTokens ?? result.outputTokens;
	const cacheReadTokens = result.usage?.cacheReadTokens;
	const cacheWriteTokens = result.usage?.cacheWriteTokens;
	const totalCost = result.usage?.totalCost ?? result.totalCost;
	if (typeof inputTokens === "number") {
		metrics.inputTokens = inputTokens;
	}
	if (typeof outputTokens === "number") {
		metrics.outputTokens = outputTokens;
	}
	if (typeof cacheReadTokens === "number") {
		metrics.cacheReadTokens = cacheReadTokens;
	}
	if (typeof cacheWriteTokens === "number") {
		metrics.cacheWriteTokens = cacheWriteTokens;
	}
	if (
		typeof totalCost === "number" &&
		Number.isFinite(totalCost) &&
		totalCost >= 0
	) {
		metrics.cost = totalCost;
	}
	record.metrics = metrics;
	const modelInfo =
		record.modelInfo && typeof record.modelInfo === "object"
			? { ...(record.modelInfo as JsonRecord) }
			: {};
	const modelId =
		trimNonEmptyString(modelInfo.id) ?? trimNonEmptyString(config.model);
	const providerId =
		trimNonEmptyString(modelInfo.provider) ??
		trimNonEmptyString(config.provider);
	delete record.providerId;
	delete record.modelId;
	if (modelId && providerId) {
		record.modelInfo = {
			...modelInfo,
			id: modelId,
			provider: providerId,
		};
	}
	if (!record.ts) {
		record.ts = nowMs();
	}
	next[assistantIndex] = record;
	return next;
}

function buildToolPayloadJson(
	toolName: string,
	input: unknown,
	result: unknown,
	isError: boolean,
): string {
	return JSON.stringify({
		toolName,
		input,
		result,
		isError,
	});
}

function normalizeRole(role: unknown): string {
	switch (role) {
		case "user":
		case "assistant":
		case "tool":
		case "system":
		case "status":
		case "error":
			return String(role);
		default:
			return "assistant";
	}
}

type StoredCheckpointEntry = {
	ref: string;
	createdAt: number;
	runCount: number;
	kind?: "stash" | "commit";
};

function readCheckpointEntriesByRunCount(
	sessionId: string,
): Map<number, StoredCheckpointEntry> {
	const metadata = readSessionManifest(sessionId)?.metadata;
	if (!metadata || typeof metadata !== "object") {
		return new Map();
	}
	const checkpoint = (metadata as JsonRecord).checkpoint;
	if (!checkpoint || typeof checkpoint !== "object") {
		return new Map();
	}
	const history = (checkpoint as JsonRecord).history;
	if (!Array.isArray(history)) {
		return new Map();
	}
	const entries = new Map<number, StoredCheckpointEntry>();
	for (const item of history) {
		if (!item || typeof item !== "object") {
			continue;
		}
		const entry = item as JsonRecord;
		if (
			typeof entry.ref !== "string" ||
			typeof entry.createdAt !== "number" ||
			typeof entry.runCount !== "number"
		) {
			continue;
		}
		entries.set(entry.runCount, {
			ref: entry.ref,
			createdAt: entry.createdAt,
			runCount: entry.runCount,
			kind:
				entry.kind === "stash" || entry.kind === "commit"
					? entry.kind
					: undefined,
		});
	}
	return entries;
}

export function readSessionMessagesSync(
	ctx: Pick<SidecarContext, "liveSessions">,
	sessionId: string,
	maxMessages = 800,
	/** Explicit authoritative source for remote sessions; bypasses local disk. */
	sourceMessages?: unknown[],
): unknown[] {
	const isRemoteRead = sourceMessages !== undefined;
	const persisted = isRemoteRead
		? (sourceMessages as MessageWithMetadata[])
		: (readPersistedChatMessages(sessionId) ??
			// A child agent's transcript is not stored under its own session
			// directory — it lives beside the root session's artifacts — so opening a
			// subagent session has to resolve the path recorded on its row.
			readChildSessionMessages(sessionId));
	const messages =
		persisted && persisted.length > 0
			? persisted
			: isRemoteRead
				? []
				: (ctx.liveSessions.get(sessionId)?.messages ?? []);
	const max = Math.max(1, maxMessages);
	const start = Math.max(0, messages.length - max);
	const displayMessages = projectSessionMessagesForDisplay(
		messages.slice(start),
	).map((entry) => ({
		message: entry.message,
		sourceIndex: start + entry.sourceIndex,
	}));
	const baseTs = nowMs() - messages.length;
	const out: JsonRecord[] = [];
	// Remote artifacts belong to the SSH host. Never decorate them with a
	// same-id local session's live transcript or checkpoint metadata.
	const checkpointsByRunCount = isRemoteRead
		? new Map<number, StoredCheckpointEntry>()
		: readCheckpointEntriesByRunCount(sessionId);
	const pendingToolMessages = new Map<string, [number, string, unknown]>();
	let userRunCount = 0;
	for (let idx = 0; idx < start; idx += 1) {
		const rawMessage = messages[idx];
		if (!rawMessage || typeof rawMessage !== "object") {
			continue;
		}
		const message = rawMessage as unknown as JsonRecord;
		const metadata = readMessageMetadata(message);
		userRunCount += getUserRunSpan({
			role: normalizeRole(message.role),
			content: message.content,
			metadata,
		});
	}

	let previousCreatedAt: number | undefined;
	for (const projectedMessage of displayMessages) {
		const idx = projectedMessage.sourceIndex;
		const rawMessage = projectedMessage.message;
		if (!rawMessage || typeof rawMessage !== "object") {
			continue;
		}
		const message = rawMessage as unknown as JsonRecord;
		const storedCreatedAt = resolveMessageCreatedAt(message, baseTs + idx);
		// Provider activity projects to messages immediately before its owning
		// assistant answer. Give projected messages a stable chronological order
		// even when they share the source timestamp: the webview sorts timestamp
		// ties by id, which would otherwise put the answer before its tool card.
		let partCreatedAt =
			previousCreatedAt === undefined
				? storedCreatedAt
				: Math.max(storedCreatedAt, previousCreatedAt + 1);
		const nextPartCreatedAt = () => {
			const value = partCreatedAt;
			partCreatedAt += 1;
			previousCreatedAt = value;
			return value;
		};
		let textMeta = extractMessageUsageMeta(message);
		const storedMeta = extractStoredMessageMeta(message);
		if (storedMeta) {
			textMeta = { ...(textMeta ?? {}), ...storedMeta };
		}
		const metadata = readMessageMetadata(message);
		const userRunSpan = getUserRunSpan({
			role: normalizeRole(message.role),
			content: message.content,
			metadata,
		});
		userRunCount += userRunSpan;
		const role = resolveMessageDisplayRole({
			role: normalizeRole(message.role),
			metadata,
		});
		if (role === "user" && userRunSpan !== 1) {
			textMeta = {
				...(textMeta ?? {}),
				userRunSpan,
			};
		}
		if (userRunSpan === 1 && role === "user") {
			textMeta = {
				...(textMeta ?? {}),
				runCount: userRunCount,
			};
			const checkpoint = checkpointsByRunCount.get(userRunCount);
			if (checkpoint) {
				textMeta = {
					...(textMeta ?? {}),
					checkpoint,
				};
			}
		} else if (userRunCount > 0) {
			// This also anchors truncated histories whose visible window starts
			// with an assistant/tool/system message. The webview can then number
			// a newly appended optimistic user message from the absolute count.
			textMeta = {
				...(textMeta ?? {}),
				runCount: userRunCount,
			};
		}
		const messageIdBase =
			(typeof message.id === "string" && message.id.trim()) ||
			`history_message_${idx}`;
		// Rogue Agent build 24: the runtime saves its corrective nudge with
		// reason "plain_text_tool_call". Put the status line back in front of
		// it, so a reopened chat still says the model wrote a tool call as text
		// (Build 23 showed it live only).
		if (metadata?.reason === PLAIN_TEXT_TOOL_CALL_REASON) {
			out.push({
				id: `${messageIdBase}_guard`,
				sessionId,
				role: "status",
				content: PLAIN_TEXT_TOOL_CALL_STATUS_TEXT,
				createdAt: nextPartCreatedAt(),
				meta: { messageKind: PLAIN_TEXT_TOOL_CALL_REASON },
			});
			// The nudge itself is an instruction to the model, not chat text.
			// Measured in the first Build 24 install: a reopened chat showed it
			// as a grey "[SYSTEM] Your last message contained..." line. The model
			// still gets it from the saved history; only the display skips it.
			continue;
		}
		const contentBlocks = Array.isArray(message.content)
			? (message.content as unknown[])
			: null;

		if (!contentBlocks) {
			const content = stringifyMessageContent(message.content);
			if (!content.trim()) {
				continue;
			}
			out.push({
				id: messageIdBase,
				sessionId,
				role,
				content,
				createdAt: nextPartCreatedAt(),
				meta: textMeta,
			});
			continue;
		}

		const textParts: string[] = [];
		const images: Array<{ id: string; mediaType: string; data: string }> = [];
		const reasoningParts: string[] = [];
		let reasoningRedacted = false;
		let textSegmentIndex = 0;
		let reasoningSegmentIndex = 0;
		// The text row pushed since the last reasoning flush. Reasoning that
		// streamed alongside it (the classic [thinking, text] shape) attaches
		// there instead of becoming a separate row.
		let reasoningTextTarget: JsonRecord | undefined;
		const outStartIndex = out.length;
		const flushTextParts = () => {
			if (textParts.length === 0) {
				return;
			}
			const joined = textParts.join("\n");
			textParts.length = 0;
			if (!joined.trim()) {
				return;
			}
			const textRow: JsonRecord = {
				id: `${messageIdBase}_text_${textSegmentIndex}`,
				sessionId,
				role,
				content: joined,
				createdAt: nextPartCreatedAt(),
				// A persisted user message can project into more than one text
				// segment around tool blocks. Only its first segment represents
				// the run; later segments must not acquire a fallback ordinal in
				// the webview.
				meta: textMeta ?? (role === "user" ? { userRunSpan: 0 } : undefined),
			};
			out.push(textRow);
			reasoningTextTarget = textRow;
			textSegmentIndex += 1;
			textMeta = undefined;
		};
		const flushReasoningParts = () => {
			const reasoning = reasoningParts.join("\n").trim();
			const redacted = reasoningRedacted;
			reasoningParts.length = 0;
			reasoningRedacted = false;
			// Consumed per flush: reasoning must only attach to a text row from
			// its own segment, never to one emitted before an earlier tool call.
			const target = reasoningTextTarget;
			reasoningTextTarget = undefined;
			if (!reasoning && !redacted) {
				return;
			}
			if (target) {
				if (reasoning) {
					const existing =
						typeof target.reasoning === "string" && target.reasoning
							? `${target.reasoning}\n`
							: "";
					target.reasoning = `${existing}${reasoning}`;
				}
				if (redacted) {
					target.reasoningRedacted = true;
				}
				return;
			}
			out.push({
				id: `${messageIdBase}_reasoning_${reasoningSegmentIndex}`,
				sessionId,
				role,
				content: "",
				reasoning: reasoning || undefined,
				reasoningRedacted: redacted || undefined,
				createdAt: nextPartCreatedAt(),
				meta: textMeta,
			});
			reasoningSegmentIndex += 1;
			textMeta = undefined;
		};

		for (let blockIdx = 0; blockIdx < contentBlocks.length; blockIdx += 1) {
			const block = contentBlocks[blockIdx];
			if (!block || typeof block !== "object") {
				const line = stringifyMessageContent(block);
				if (line.trim()) {
					textParts.push(line);
				}
				continue;
			}
			const record = block as JsonRecord;
			const blockType = typeof record.type === "string" ? record.type : "";
			if (blockType === "tool_use") {
				flushTextParts();
				// Everything the model emitted in this message — thinking
				// included — happened before the tool executed. Flushing the
				// reasoning here keeps the thinking row ahead of the tool row
				// (matching the live-stream order) so the webview never attaches
				// pre-tool reasoning to a later answer, which would drag the
				// work summary's duration anchor back before the tool ran.
				flushReasoningParts();
				const toolName =
					typeof record.name === "string" ? record.name : "tool_call";
				const toolUseId = typeof record.id === "string" ? record.id : "";
				const input = record.input ?? null;
				const outIndex = out.length;
				out.push({
					id: `${messageIdBase}_tool_use_${blockIdx}`,
					sessionId,
					role: "tool",
					content: buildToolPayloadJson(toolName, input, null, false),
					createdAt: nextPartCreatedAt(),
					meta: {
						toolName,
						...(toolUseId ? { toolCallId: toolUseId } : {}),
						hookEventName: "history_tool_use",
					},
				});
				if (toolUseId.trim()) {
					pendingToolMessages.set(toolUseId, [outIndex, toolName, input]);
				}
				continue;
			}
			if (blockType === "tool_result") {
				flushTextParts();
				const toolUseId =
					typeof record.tool_use_id === "string" ? record.tool_use_id : "";
				const result = record.content ?? null;
				const isError = Boolean(record.is_error);
				const existing = pendingToolMessages.get(toolUseId);
				if (existing) {
					const [outIndex, toolName, input] = existing;
					const target = out[outIndex];
					if (target) {
						target.content = buildToolPayloadJson(
							toolName,
							input,
							result,
							isError,
						);
						target.meta = {
							...(target.meta && typeof target.meta === "object"
								? (target.meta as JsonRecord)
								: {}),
							toolName,
							...(toolUseId ? { toolCallId: toolUseId } : {}),
							hookEventName: "history_tool_result",
						};
					}
					pendingToolMessages.delete(toolUseId);
				} else {
					out.push({
						id: `${messageIdBase}_tool_result_${blockIdx}`,
						sessionId,
						role: "tool",
						content: buildToolPayloadJson("tool_result", null, result, isError),
						createdAt: nextPartCreatedAt(),
						meta: {
							toolName: "tool_result",
							...(toolUseId ? { toolCallId: toolUseId } : {}),
							hookEventName: "history_tool_result",
						},
					});
				}
				continue;
			}
			if (blockType === "thinking") {
				const thinking =
					typeof record.thinking === "string" ? record.thinking : "";
				if (thinking.trim()) {
					reasoningParts.push(thinking);
				}
				continue;
			}
			if (blockType === "redacted_thinking") {
				reasoningRedacted = true;
				continue;
			}
			if (blockType === "image") {
				const image = extractImageBlock(record);
				if (image) {
					images.push({
						id: `${messageIdBase}_image_${blockIdx}`,
						...image,
					});
				}
				continue;
			}
			if (blockType === "media" && isGeneratedMedia(record.media)) {
				flushTextParts();
				out.push({
					id: `${messageIdBase}_media_${blockIdx}`,
					sessionId,
					role,
					content: "",
					media: [record.media],
					createdAt: nextPartCreatedAt(),
					meta: textMeta,
				});
				textMeta = undefined;
				continue;
			}
			const line = stringifyMessageContent(block);
			if (line.trim()) {
				textParts.push(line);
			}
		}

		flushTextParts();
		if (images.length > 0) {
			const target = out
				.slice(outStartIndex)
				.find((item) => item.role === role);
			if (target) {
				target.images = images;
			} else {
				out.push({
					id: `${messageIdBase}_images`,
					sessionId,
					role,
					content: "",
					images,
					createdAt: nextPartCreatedAt(),
					meta: textMeta,
				});
				textMeta = undefined;
			}
		}
		flushReasoningParts();
		if (textMeta && out[outStartIndex]) {
			out[outStartIndex].meta = {
				...(typeof out[outStartIndex].meta === "object"
					? (out[outStartIndex].meta as JsonRecord)
					: {}),
				...textMeta,
			};
		}
	}

	return out;
}

/**
 * Where the shared masking changed a text, as [start, end) pairs in the
 * original. Found by lining the original up against the masked copy, so the
 * list of key shapes stays in one place (the shared masking function).
 */
export function maskedRanges(original: string): Array<[number, number]> {
	const masked = redactSecretText(original);
	const ranges: Array<[number, number]> = [];
	if (masked === original) return ranges;
	let i = 0;
	let j = 0;
	while (i < original.length && j < masked.length) {
		if (original[i] === masked[j]) {
			i += 1;
			j += 1;
			continue;
		}
		if (!masked.startsWith("[REDACTED]", j)) break;
		const after = masked.slice(j + "[REDACTED]".length);
		const probe = after.slice(0, 12);
		let end = original.length;
		if (probe) {
			const found = original.indexOf(probe, i + 1);
			if (found >= 0) end = found;
		}
		ranges.push([i, end]);
		i = end;
		j += "[REDACTED]".length;
	}
	return ranges;
}

const NON_TEXT_KEYS = new Set([
	"role",
	"type",
	"id",
	"name",
	"toolCallId",
	"tool_use_id",
	"toolUseId",
	"model",
	"provider",
	"mediaType",
	"ts",
]);

type TextSlot = {
	holder: Record<string, unknown> | unknown[];
	key: string | number;
};

/** Every free-text string in the messages, in reading order. */
function collectTextSlots(
	node: unknown,
	out: TextSlot[],
	seen: Set<object> = new Set(),
): void {
	if (!node || typeof node !== "object" || seen.has(node)) return;
	seen.add(node);
	const holder = node as Record<string, unknown> | unknown[];
	const keys = Array.isArray(holder)
		? holder.map((_, i) => i)
		: Object.keys(holder);
	for (const key of keys) {
		if (typeof key === "string" && NON_TEXT_KEYS.has(key)) continue;
		const value = (holder as Record<string | number, unknown>)[key];
		if (typeof value === "string") out.push({ holder, key });
		else collectTextSlots(value, out, seen);
	}
}

/**
 * Wave 14: mask the whole transcript, not one message at a time. The text of
 * every message is read as one stream, so a key that was cut across two
 * messages is still found and removed from both. Returns a masked copy.
 */
export function maskTranscriptSecrets(messages: unknown[]): unknown[] {
	const copy = structuredClone(messages);
	const slots: TextSlot[] = [];
	collectTextSlots(copy, slots);
	const texts = slots.map(
		(slot) =>
			(slot.holder as Record<string | number, unknown>)[slot.key] as string,
	);
	const ranges = maskedRanges(texts.join(""));
	if (ranges.length === 0) return copy;
	let offset = 0;
	slots.forEach((slot, index) => {
		const text = texts[index] as string;
		const start = offset;
		const end = offset + text.length;
		offset = end;
		let next = "";
		let cursor = 0;
		for (const [from, to] of ranges) {
			if (to <= start || from >= end) continue;
			const localFrom = Math.max(from, start) - start;
			const localTo = Math.min(to, end) - start;
			next += text.slice(cursor, localFrom);
			// The mask goes in the piece where the key starts.
			if (from >= start) next += "[REDACTED]";
			cursor = localTo;
		}
		next += text.slice(cursor);
		(slot.holder as Record<string | number, unknown>)[slot.key] = next;
	});
	return copy;
}

export function persistSessionMessages(
	sessionId: string,
	persistedMessages: unknown[],
) {
	const writePath = sharedSessionMessagesWritePath(sessionId);
	writeFileAtomicSync(
		writePath,
		JSON.stringify(
			{
				messages: maskTranscriptSecrets(persistedMessages),
				ts: nowMs(),
			},
			null,
			2,
		),
	);
}

/** Async compatibility for existing sidecar callers. */
export async function readSessionMessages(
	ctx: Pick<SidecarContext, "liveSessions">,
	sessionId: string,
	maxMessages = 800,
	sourceMessages?: unknown[],
): Promise<unknown[]> {
	return readSessionMessagesSync(ctx, sessionId, maxMessages, sourceMessages);
}
