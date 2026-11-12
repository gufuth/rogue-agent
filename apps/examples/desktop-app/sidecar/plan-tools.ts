import type { AgentTool } from "@cline/shared";
import {
	checkStageLabels,
	MAX_CHANGE_CHARS,
	MAX_LABEL_CHARS,
	MAX_LABEL_WORDS,
	MAX_STAGES,
	PLAN_OK,
	PLAN_TOOL_SET,
	PLAN_TOOL_UPDATE,
	type Plan,
	type PlanResult,
	planRejected,
	setPlan,
	updateStage,
} from "../webview/lib/plan-state";

/**
 * The two plan tools. They hold the plan for each session in memory and run
 * every call through the pure rules in webview/lib/plan-state.ts, so a
 * rejected call (too many stages, two doing, done without evidence) comes
 * back to the model as an error it can fix. The window draws the list by
 * replaying these same calls from the saved transcript, so nothing else needs
 * to be stored. The reply is only "ok", so it costs the model almost nothing.
 */
export function createPlanTools(
	options: { now?: () => number } = {},
): { tools: AgentTool[]; planFor: (sessionId: string) => Plan | null } {
	const now = options.now ?? (() => Date.now());
	const plans = new Map<string, Plan>();

	const run = (
		sessionId: string | undefined,
		apply: (prev: Plan | null) => PlanResult,
	): string => {
		const key = sessionId ?? "";
		const result = apply(plans.get(key) ?? null);
		if (!result.ok) return planRejected(result.error);
		plans.set(key, result.plan);
		return PLAN_OK;
	};

	const setPlanTool: AgentTool = {
		name: PLAN_TOOL_SET,
		description: `Write or replace the stage list the owner sees on screen. Use it for a job with 3 or more steps, not for quick jobs. At most ${MAX_STAGES} stages. Each label is ${MAX_LABEL_WORDS} words or fewer, plain words an owner would say, no file paths or jargon. Sending it again replaces the whole list; give a few words on what changed. Stages with the same label keep their progress.`,
		inputSchema: {
			type: "object",
			properties: {
				stages: {
					type: "array",
					maxItems: MAX_STAGES,
					items: {
						type: "object",
						properties: { label: { type: "string", maxLength: MAX_LABEL_CHARS } },
						required: ["label"],
					},
				},
				explanation: {
					type: "string",
					maxLength: MAX_CHANGE_CHARS,
					description: `A few plain words on why the plan changed (under ${MAX_CHANGE_CHARS} characters). Skip it for the first plan.`,
				},
			},
			required: ["stages"],
		},
		executionMode: "sequential",
		execute: (input, context) =>
			run(context.sessionId, (prev) => {
				const record = (input ?? {}) as Record<string, unknown>;
				// Too-long labels go back to the model to shorten. (Replaying an old
				// transcript clips them instead, so saved plans still draw.)
				const tooLong = checkStageLabels(record.stages);
				if (tooLong) return { ok: false, error: tooLong };
				return setPlan(prev, record, now());
			}),
	};

	const updateStageTool: AgentTool = {
		name: PLAN_TOOL_UPDATE,
		description:
			"Move one stage of the plan. Mark it doing before you start it (only one at a time). Mark it done only with evidence: the file you changed, the test that passed, or the page you checked. Use not_done or blocked with a one-line reason. Do not repeat the plan afterwards; the screen already shows it.",
		inputSchema: {
			type: "object",
			properties: {
				id: { type: "string", description: "Stage id, for example s2." },
				status: { type: "string", enum: ["doing", "done", "not_done", "blocked"] },
				evidence: {
						type: "string",
						description: "Required for done. One short line: a file name (not a path), a test result, or a page you checked.",
					},
				reason: { type: "string", description: "Required for not_done and blocked." },
			},
			required: ["id", "status"],
		},
		executionMode: "sequential",
		execute: (input, context) =>
			run(context.sessionId, (prev) =>
				updateStage(prev, (input ?? {}) as Record<string, unknown>, now()),
			),
	};

	return {
		tools: [setPlanTool, updateStageTool],
		planFor: (sessionId) => plans.get(sessionId) ?? null,
	};
}
