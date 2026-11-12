/**
 * Short instruction block added to every desktop session's rules. Wording
 * follows the Codex and Gemini plan-tool text (one stage in progress, no
 * jumping from pending to done, do not repeat the plan), plus the evidence
 * rule. The tools enforce the same rules in code.
 */
export const ROGUE_PLAN_RULE = `# The stage list
For a job with 3 or more steps, call set_plan once with at most 8 stages, in plain words an owner would use. Skip the plan for quick jobs.
Each stage label is 8 words or fewer, short plain words, no file paths, no jargon ("Set up the page", not a sentence about files). The owner reads these on screen.
Exactly one stage is "doing" at a time. Call update_stage to mark a stage doing before you start it. Do not jump a stage from pending to done, and do not mark several done after the fact.
Mark a stage done only with evidence: the file you changed, the test that passed, or the page you checked. Evidence is one short line, a file name not a full path. If you cannot show evidence, it is not done.
If a stage fails or is no longer needed, mark it not_done with a one-line reason. If the plan changes, call set_plan again with a few words of explanation.
Do not repeat the plan in your reply; the screen already shows it. Before you finish, every stage is done or not_done.`;

/** Adds the stage-list rule after any rules the session already has. */
export function withPlanRule(rules: string | undefined): string {
	return rules ? `${rules}\n\n${ROGUE_PLAN_RULE}` : ROGUE_PLAN_RULE;
}
