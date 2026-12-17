import { type AgentTool, createTool } from "@cline/shared";
import { defaultMcpToolNameTransform } from "./name-transform";
import type { CreateMcpToolsOptions, McpToolDescriptor } from "./types";

function defaultMcpDescription(
	serverName: string,
	tool: McpToolDescriptor,
): string {
	const base = tool.description?.trim();
	if (base) {
		return base;
	}
	return `Execute MCP tool "${tool.name}" from server "${serverName}".`;
}

export async function createMcpTools(
	options: CreateMcpToolsOptions,
): Promise<AgentTool[]> {
	const descriptors = await options.provider.listTools(options.serverName);
	const nameTransform = options.nameTransform ?? defaultMcpToolNameTransform;

	return descriptors.map((descriptor) => {
		const agentToolName = nameTransform({
			serverName: options.serverName,
			toolName: descriptor.name,
		});

		return createTool({
			name: agentToolName,
			resultPolicy: "cache-oversized",
			description: defaultMcpDescription(options.serverName, descriptor),
			inputSchema: descriptor.inputSchema,
			timeoutMs: options.timeoutMs,
			retryable: options.retryable,
			maxRetries: options.maxRetries,
			execute: async (input: unknown, context) =>
				options.provider.callTool({
					serverName: options.serverName,
					toolName: descriptor.name,
					arguments:
						input && typeof input === "object" && !Array.isArray(input)
							? (input as Record<string, unknown>)
							: undefined,
					context,
				}),
		});
	});
}

export const LOCAL_MCP_META_TOOL_THRESHOLD = 8;

/**
 * Compact 2-tool proxy (`mcp_search` + `mcp_invoke`) for local LLM sessions when
 * >8 MCP tools are loaded, keeping schemas out of the 32K KV cache until needed.
 */
export function createLocalMcpMetaTools(tools: readonly AgentTool[]): AgentTool[] {
	const byName = new Map<string, AgentTool>();
	for (const tool of tools) {
		byName.set(tool.name, tool);
	}

	const searchTool = createTool({
		name: "mcp_search",
		resultPolicy: "cache-oversized",
		description:
			"Search available MCP tools by keyword and inspect their input schemas before calling mcp_invoke.",
		inputSchema: {
			type: "object",
			properties: {
				query: {
					type: "string",
					description: "Keyword or tool name fragment to search (leave empty to list all).",
				},
			},
			additionalProperties: false,
		},
		execute: async (input: unknown) => {
			const query =
				input &&
				typeof input === "object" &&
				typeof (input as { query?: unknown }).query === "string"
					? (input as { query: string }).query.trim().toLowerCase()
					: "";
			const matches = tools
				.filter(
					(t) =>
						!query ||
						t.name.toLowerCase().includes(query) ||
						(t.description ?? "").toLowerCase().includes(query),
				)
				.slice(0, 15)
				.map((t) => ({
					name: t.name,
					description: t.description,
					inputSchema: t.inputSchema,
				}));
			return JSON.stringify(
				{ totalLoaded: tools.length, matches },
				null,
				2,
			);
		},
	});

	const invokeTool = createTool({
		name: "mcp_invoke",
		resultPolicy: "cache-oversized",
		description:
			"Run a loaded MCP tool found via mcp_search using its exact toolName and arguments object.",
		inputSchema: {
			type: "object",
			properties: {
				toolName: {
					type: "string",
					description: "Exact MCP tool name returned by mcp_search.",
				},
				arguments: {
					type: "object",
					description: "Arguments matching the tool's inputSchema.",
					additionalProperties: true,
				},
			},
			required: ["toolName"],
			additionalProperties: false,
		},
		execute: async (input: unknown, context) => {
			const record =
				input && typeof input === "object" && !Array.isArray(input)
					? (input as { toolName?: unknown; arguments?: unknown })
					: {};
			const toolName =
				typeof record.toolName === "string" ? record.toolName.trim() : "";
			const target = byName.get(toolName);
			if (!target) {
				throw new Error(
					`Unknown MCP tool "${toolName}". Call mcp_search first to list valid tool names.`,
				);
			}
			return target.execute(record.arguments ?? {}, context);
		},
	});

	return [searchTool, invokeTool];
}
