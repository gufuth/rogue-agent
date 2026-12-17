import { existsSync } from "node:fs";
import { join } from "node:path";
import { redactSecretText } from "@cline/shared";

export interface HandoffMessageInput {
	role?: string;
	content?: unknown;
	text?: string;
}

export interface BuildEscalationHandoffInput {
	workspaceRoot?: string;
	goal?: string;
	messages?: readonly HandoffMessageInput[];
	maxChars?: number;
}

export type BuildEscalationHandoffResult =
	| { blocked: true; reason: string }
	| { blocked: false; brief: string; charCount: number; truncated: boolean };

const DEFAULT_MAX_HANDOFF_CHARS = 8_000;

export function stripThinkingAndReasoning(text: string): string {
	return text
		.replace(/<think>[\s\S]*?<\/think>/gi, "")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

function extractMessageText(msg: HandoffMessageInput): string {
	if (typeof msg.text === "string" && msg.text.trim()) {
		return stripThinkingAndReasoning(msg.text);
	}
	if (typeof msg.content === "string") {
		return stripThinkingAndReasoning(msg.content);
	}
	if (Array.isArray(msg.content)) {
		const parts: string[] = [];
		for (const part of msg.content) {
			if (!part || typeof part !== "object") continue;
			const record = part as Record<string, unknown>;
			// Drop reasoning / thinking blocks from handoff briefs
			if (record.type === "thinking" || record.type === "reasoning") continue;
			if (typeof record.text === "string" && record.text.trim()) {
				parts.push(stripThinkingAndReasoning(record.text));
			}
		}
		return parts.join("\n").trim();
	}
	return "";
}

/**
 * Build a compact (~2K-token / <=8,000-char) Markdown handoff brief for
 * escalating a local session to a cloud model, stripping `<think>` blocks,
 * redacting secrets, and blocking when `.rogue-local-only` is present.
 */
export function buildEscalationHandoff(
	input: BuildEscalationHandoffInput,
): BuildEscalationHandoffResult {
	const workspaceRoot = input.workspaceRoot?.trim();
	if (workspaceRoot && existsSync(join(workspaceRoot, ".rogue-local-only"))) {
		return {
			blocked: true,
			reason:
				"This folder has a .rogue-local-only file, so cloud escalation is blocked to keep data local.",
		};
	}

	const requestedMax =
		typeof input.maxChars === "number" && Number.isFinite(input.maxChars)
			? input.maxChars
			: DEFAULT_MAX_HANDOFF_CHARS;
	const maxChars = Math.max(
		500,
		Math.min(DEFAULT_MAX_HANDOFF_CHARS, requestedMax),
	);
	const goalText = stripThinkingAndReasoning(input.goal ?? "").slice(0, 600);
	const messages = input.messages ?? [];

	const recentLines: string[] = [];
	const tail = messages.slice(-10);
	for (const msg of tail) {
		const clean = extractMessageText(msg);
		if (!clean) continue;
		const role = msg.role === "assistant" ? "Assistant" : "User";
		const compact = clean.length > 700 ? `${clean.slice(0, 700)}…` : clean;
		recentLines.push(`- **${role}:** ${compact.replace(/\r?\n+/g, " ")}`);
	}

	const sections = [
		"# Escalation Brief",
		goalText ? `## Goal\n${goalText}` : "",
		recentLines.length > 0
			? `## Recent Context\n${recentLines.join("\n")}`
			: "## Recent Context\nNo prior messages.",
	].filter(Boolean);

	const redacted = redactSecretText(sections.join("\n\n"));
	const truncated = redacted.length > maxChars;
	const brief = truncated
		? `${redacted.slice(0, maxChars - 24)}\n\n…[trimmed to budget]`
		: redacted;

	return {
		blocked: false,
		brief,
		charCount: brief.length,
		truncated,
	};
}
