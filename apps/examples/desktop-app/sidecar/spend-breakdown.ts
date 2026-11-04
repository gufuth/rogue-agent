/**
 * Spend by project, model and tool, read from the saved sessions.
 * A project is the session's workspace folder. A reply's cost is split
 * evenly across the tools it called; a reply with no tool call counts as
 * "(reply only)".
 */
export type SpendRow = { name: string; usd: number };
export type SpendBreakdown = {
	totalUsd: number;
	byProject: SpendRow[];
	byModel: SpendRow[];
	byTool: SpendRow[];
	sessionsRead: number;
};

type SessionInput = { workspaceRoot: string; messages: unknown[] };

export const REPLY_ONLY = "(reply only)";

function add(map: Map<string, number>, name: string, usd: number) {
	map.set(name, (map.get(name) ?? 0) + usd);
}

function rows(map: Map<string, number>): SpendRow[] {
	return [...map.entries()]
		.map(([name, usd]) => ({ name, usd }))
		.sort((a, b) => b.usd - a.usd);
}

export function projectName(workspaceRoot: string): string {
	const slashed = workspaceRoot.split(String.fromCharCode(92)).join("/");
	const last = slashed.split("/").filter(Boolean).pop();
	return last || "(no folder)";
}

export function spendBreakdown(sessions: SessionInput[]): SpendBreakdown {
	const project = new Map<string, number>();
	const model = new Map<string, number>();
	const tool = new Map<string, number>();
	let total = 0;
	for (const session of sessions) {
		const projectLabel = projectName(session.workspaceRoot);
		for (const raw of session.messages) {
			const message = raw as {
				role?: string;
				content?: unknown;
				metrics?: { cost?: unknown };
				modelInfo?: { id?: unknown };
			};
			if (message.role !== "assistant") continue;
			const cost = message.metrics?.cost;
			if (typeof cost !== "number" || !Number.isFinite(cost) || cost <= 0) continue;
			total += cost;
			add(project, projectLabel, cost);
			const modelId = typeof message.modelInfo?.id === "string" ? message.modelInfo.id : "(unknown model)";
			add(model, modelId, cost);
			const tools = Array.isArray(message.content)
				? (message.content as { type?: string; name?: string }[])
						.filter((b) => b?.type === "tool_use" && typeof b.name === "string")
						.map((b) => b.name as string)
				: [];
			if (tools.length === 0) add(tool, REPLY_ONLY, cost);
			else for (const name of tools) add(tool, name, cost / tools.length);
		}
	}
	return {
		totalUsd: total,
		byProject: rows(project),
		byModel: rows(model),
		byTool: rows(tool),
		sessionsRead: sessions.length,
	};
}
