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

/**
 * Deleting goes to the Recycle Bin so the owner can get a file back. This is a
 * rule the agent is told, not a lock: the program itself still refuses deletes
 * that reach a whole drive, the home folder, Desktop or Documents.
 */
export const ROGUE_DELETE_RULE = `# Deleting files
Do not delete files for good. Move them to the Recycle Bin so the owner can get them back. On Windows use:
powershell -NoProfile -Command "Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile('C:\\full\\path\\file.txt','OnlyErrorDialogs','SendToRecycleBin')"
For a folder use DeleteDirectory with the same options. Name one file or folder at a time. Never delete a whole drive, the home folder, Desktop or Documents.`;

/** Adds the stage-list and deleting rules after any rules the session already has. */
export function withPlanRule(rules: string | undefined): string {
	const own = `${ROGUE_PLAN_RULE}\n\n${ROGUE_DELETE_RULE}`;
	return rules ? `${rules}\n\n${own}` : own;
}
