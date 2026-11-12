import { isMachineryUserMessage } from "@/components/views/chat/messages/group-messages";
import {
	buildToolPresentation,
	parseToolPayload,
} from "@/components/views/chat/messages/tool-summaries";
import type { ChatMessage } from "@/lib/chat-schema";
import { isPlanToolName } from "@/lib/plan-state";
import { formatElapsed } from "@/lib/run-progress";
import { sumTurnUsage } from "@/lib/turn-usage";

/**
 * What the "Done" card under a finished run says. Every figure is read from
 * the saved messages: the clock from the owner's prompt to the last message,
 * the cost from the usage the messages already carry, the files from the
 * successful edit calls. Null when there is nothing to report (a plain chat
 * answer with no tool work, a run that is still going, or one that stopped
 * without an answer).
 */
export type RunEndSummary = {
	durationMs: number | null;
	costUsd: number | null;
	filesChanged: number;
	/** Lines added and removed across the changed files. */
	additions: number;
	deletions: number;
	/** One plain sentence of what was done: the start of the final answer. */
	sentence: string | null;
	/** Paths of the changed files, used to find a page or folder to open. */
	paths: string[];
	/** A local web address the run started (http://127.0.0.1:4341/), if any. */
	url?: string | null;
	/** id of the owner's prompt this run answers; the card shows once per run. */
	runId: string;
	/** When the last message of the run was saved. */
	endedAt?: number;
};

export function summarizeRunEnd(
	messages: readonly ChatMessage[],
	status: string,
): RunEndSummary | null {
	if (status !== "completed" && status !== "idle") return null;
	let userIndex = -1;
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i] as ChatMessage;
		if (m.role === "user" && !isMachineryUserMessage(m)) {
			userIndex = i;
			break;
		}
	}
	if (userIndex < 0) return null;
	const run = messages.slice(userIndex + 1);
	const last = [...run].reverse().find((m) => m.role !== "status");
	if (!last || last.role !== "assistant" || !last.content.trim()) return null;

	const files = new Set<string>();
	let additions = 0;
	let deletions = 0;
	let steps = 0;
	for (const m of run) {
		if (m.role !== "tool") continue;
		const toolName = m.meta?.toolName || parseToolPayload(m.content)?.toolName;
		if (isPlanToolName(toolName)) continue;
		steps++;
		const { payload, summary, inProgress } = buildToolPresentation(m);
		if (inProgress || payload?.isError || summary.failed === true) continue;
		for (const item of summary.items) {
			if (
				item.type === "file" &&
				(item.additions !== undefined ||
					item.deletions !== undefined ||
					item.newText !== undefined ||
					item.hunks !== undefined)
			) {
				files.add(item.path);
				additions += item.additions ?? 0;
				deletions += item.deletions ?? 0;
			}
		}
	}
	if (steps === 0) return null;

	const start = (messages[userIndex] as ChatMessage).createdAt;
	const end = last.createdAt;
	const durationMs =
		Number.isFinite(start) && Number.isFinite(end) && end >= start ? end - start : null;
	const usage = sumTurnUsage(run);
	return {
		durationMs,
		costUsd: usage?.costUsd ?? null,
		filesChanged: files.size,
		additions,
		deletions,
		sentence: firstSentence(last.content),
		paths: [...files],
		url: findLocalUrl(run),
		runId: (messages[userIndex] as ChatMessage).id,
	};
}

const LOCAL_URL_G =
	/https?:\/\/(?:127\.0\.0\.1|localhost):\d{2,5}(?:\/[A-Za-z0-9._~!$&*+,;=:@%/-]*)?/gi;

/**
 * Wave 8, item 1: one clean local address, or null. Control characters and
 * escape text (a newline written out as backslash and n) end the address, so
 * the text "http://127.0.0.1:4342/" followed by an escaped newline and "16"
 * gives "http://127.0.0.1:4342/". Trailing punctuation is dropped.
 */
export function cleanLocalUrl(raw: string): string | null {
	const cut = raw.replace(/[\u0000-\u001f\u007f][\s\S]*$/, "");
	const hit = [...cut.matchAll(LOCAL_URL_G)][0]?.[0];
	if (!hit) return null;
	const url = hit.replace(/[.,;:]+$/, "");
	return /^https?:\/\/(?:127\.0\.0\.1|localhost):\d{2,5}(?:\/[^\s\\]*)?$/i.test(url) ? url : null;
}

/** Every clean local address in a piece of text, in order. */
function localUrlsIn(text: string): string[] {
	const out: string[] = [];
	for (const m of text.matchAll(LOCAL_URL_G)) {
		const url = cleanLocalUrl(m[0]);
		if (url) out.push(url);
	}
	return out;
}

/**
 * The address THIS run's page lives at. The final answer wins (it says the
 * real one, even after an earlier try on a busy port); else the last address a
 * result of this run mentions. Nothing known means null: no address, no button.
 * `run` is only the messages after the owner's latest prompt, so an earlier
 * job's address can never leak in.
 */
export function findLocalUrl(run: readonly ChatMessage[]): string | null {
	const last = [...run].reverse().find((m) => m.role === "assistant");
	const fromAnswer = last ? localUrlsIn(last.content).at(-1) : undefined;
	if (fromAnswer) return fromAnswer;
	for (let i = run.length - 1; i >= 0; i--) {
		const m = run[i] as ChatMessage;
		if (m.role !== "tool") continue;
		const hit = localUrlsIn(m.content).at(-1);
		if (hit) return hit;
	}
	return null;
}

/** The first sentence of the final answer, without markup, clipped to one line. */
export function firstSentence(text: string, max = 140): string | null {
	const flat = text
		.replace(/```[\s\S]*?```/g, " ")
		.replace(/[*_`#>]/g, "")
		.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
		.replace(/\s+/g, " ")
		.trim();
	if (!flat) return null;
	// Skip a bare "Done." and take the first sentence that says something.
	const sentences = flat.match(/[^.!?]+[.!?]+(?=\s|$)|[^.!?]+$/g) ?? [flat];
	const sentence = (sentences.find((x) => x.trim().split(/\s+/).length >= 4) ?? sentences[0] ?? flat).trim();
	return sentence.length > max ? `${sentence.slice(0, max - 3).trimEnd()}...` : sentence;
}

/**
 * What "Open the result" should open: the first web page among the changed
 * files, else the folder that holds them. Null when nothing is known.
 */
export function resultTarget(paths: readonly string[], workspaceRoot?: string | null): string | null {
	const abs = (p: string): string | null => {
		if (/^[A-Za-z]:[\\/]/.test(p) || p.startsWith("/")) return p;
		return workspaceRoot ? `${workspaceRoot.replace(/[\\/]+$/, "")}/${p}` : null;
	};
	const html = paths.find((p) => /\.html?$/i.test(p));
	if (html) return abs(html);
	const first = paths[0] ? abs(paths[0]) : null;
	if (!first) return null;
	const cut = Math.max(first.lastIndexOf("/"), first.lastIndexOf("\\"));
	return cut > 0 ? first.slice(0, cut) : null;
}

/** "Saved just now", "Saved 2 min ago", "Saved 3 h ago". */
export function savedAgo(endedAt: number | undefined, now: number): string | null {
	if (endedAt === undefined || !Number.isFinite(endedAt) || now < endedAt) return null;
	const min = Math.floor((now - endedAt) / 60_000);
	if (min < 1) return "Saved just now";
	if (min < 60) return `Saved ${min} min ago`;
	const h = Math.floor(min / 60);
	return h < 48 ? `Saved ${h} h ago` : `Saved ${Math.floor(h / 24)} days ago`;
}

/** "$0.04", or three decimals under a cent so a tiny run does not read as free. */
export function formatEndCost(costUsd: number): string {
	return `$${costUsd.toFixed(costUsd > 0 && costUsd < 0.01 ? 3 : 2)}`;
}

/** "Done · 2:10 · $0.04 · 3 files changed". */
export function endCardText(summary: RunEndSummary): string {
	const parts = ["Done"];
	if (summary.durationMs !== null) parts.push(formatElapsed(summary.durationMs));
	// Money is shown once, in the Progress pane; the Done card stays free of it.
	if (summary.filesChanged > 0) {
		parts.push(
			`${summary.filesChanged} ${summary.filesChanged === 1 ? "file" : "files"} changed`,
		);
	}
	return parts.join(" · ");
}

/** "Done in 1:30" (just "Done" when the time is not known). */
export function doneInText(summary: RunEndSummary): string {
	return summary.durationMs !== null ? `Done in ${formatElapsed(summary.durationMs)}` : "Done";
}
