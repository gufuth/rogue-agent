/**
 * How many messages a chat restore takes out of the chat: everything said after
 * the checkpoint's prompt. The prompt itself stays, so it is not counted.
 * Tool and error messages count too (they are visible rows that leave the chat);
 * status and system notes do not.
 */
const COUNTED_ROLES = new Set(["user", "assistant", "tool", "error"]);

export function countMessagesAfter(
	messages: ReadonlyArray<{ id: string; role: string }>,
	messageId: string,
): number {
	const start = messages.findIndex((message) => message.id === messageId);
	if (start < 0) return 0;
	let count = 0;
	for (let index = start + 1; index < messages.length; index++) {
		if (COUNTED_ROLES.has(messages[index].role)) count++;
	}
	return count;
}
