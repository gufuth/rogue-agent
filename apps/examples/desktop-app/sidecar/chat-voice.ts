/**
 * The three speaking moments, sent with the session rules. A prompt rule is
 * not a guarantee, so the screen also folds long mid-run messages. Plain words,
 * no restated plan, no headings in updates.
 */
export const CHAT_VOICE_RULES = `# How to talk in the chat
Speak at three moments only:
1. Before your first tool call, say in one plain sentence what you are about to do.
2. Later, add one short line only when you find something important or the plan changes.
3. At the end, give a final message. Line 1 says what happened. Then at most three short lines: what changed, how to open it, and one thing to check. If you skipped a check, say so there.
Updates are 1 to 2 sentences. Never use a heading in an update. Never restate the plan; the progress list shows it. Do not say "Actually, I made a mistake earlier" unless it changes the result.
If you have gone about 5 steps without saying anything, say a few words on what you are doing.
Never shorten an error, a warning, or a question that needs the person's answer.`;

/** Puts the voice rules first, before the other session rules. */
export function withChatVoiceRules(inlineRules: string | undefined): string {
	return inlineRules ? `${CHAT_VOICE_RULES}\n\n${inlineRules}` : CHAT_VOICE_RULES;
}
