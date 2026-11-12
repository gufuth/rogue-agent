import { buildToolPresentation, fileChangeLine, readNamesLabel } from "@/components/views/chat/messages/tool-summaries";
import type { ChatMessage } from "@/lib/chat-schema";
import { describeCommandsPlain } from "@/lib/command-plain";
import { isPlanToolName } from "@/lib/plan-state";

/** The text before a "(+12 -3)" tail, so the closed row stays short. */
const withoutCounts = (text: string): string => text.replace(/\s*\(\+\d+(?: -\d+)?\)\s*$/, "");

/**
 * One plain phrase for one finished tool call ("Created index.html",
 * "Started a web server"), or null when there is nothing plain to say. Used to
 * name what a folded "Worked for" row did, so it never reads as a bare count.
 */
export function stepPhrase(message: ChatMessage): string | null {
	if (message.role !== "tool") return null;
	const { toolName, summary, inProgress } = buildToolPresentation(message);
	if (inProgress || isPlanToolName(toolName)) return null;
	const file = fileChangeLine(summary);
	if (file) return withoutCounts(file.text);
	const commands = summary.items.flatMap((item) => (item.type === "command" ? [item.command] : []));
	if (commands.length > 0) return describeCommandsPlain(commands, "done");
	return readNamesLabel(summary);
}

/** The first `max` distinct phrases across the run's successful steps. */
export function workStepNames(messages: readonly ChatMessage[], max = 2): string[] {
	const names: string[] = [];
	for (const message of messages) {
		const phrase = stepPhrase(message);
		if (phrase && !names.includes(phrase)) names.push(phrase);
		if (names.length >= max) break;
	}
	return names;
}
