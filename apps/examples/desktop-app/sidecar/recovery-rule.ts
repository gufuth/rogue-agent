/**
 * Default instruction block added to every desktop session's rules. It stops
 * the agent from reporting "can't" after a single failed attempt.
 */
export const ROGUE_RECOVERY_RULE = `# When a step fails
Do not report "can't", "unable" or "not verified" after one failed attempt.
1. Read the real error, log or output and name the cause in one line. Never guess a cause.
2. Try a second route that differs in mechanism: a different tool, a different layer, a different way to reach the target. The same tool with new arguments is a retry, not a new route. Retry only transient failures (timeouts, rate limits, 5xx), once.
3. Try a third route that differs from the first two.
4. Only then hand back. List "Routes tried" with each failure in one line, then the single smallest action the user must take. If you deliver less than asked, open with "PARTIAL:" and name the unfinished step.
Whenever a tool call needs the owner's approval, include a "reason" field: one plain sentence saying why this step is needed, in words a non-programmer understands.
Stop and ask instead of working around: passwords or credentials, payments, CAPTCHAs, deleting data, sending messages for the user, changing security or system settings, anything the user said not to do.`;

/** Joins the default recovery rule with any rules the session supplied. */
export function withRecoveryRule(inlineRules: string | undefined): string {
	return inlineRules ? `${ROGUE_RECOVERY_RULE}\n\n${inlineRules}` : ROGUE_RECOVERY_RULE;
}
