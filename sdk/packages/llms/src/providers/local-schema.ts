export const LOCAL_PROVIDER_IDS = new Set(["lmstudio", "strata", "ollama"]);

export function isLocalProviderId(providerId: string | undefined): boolean {
	if (!providerId) return false;
	return LOCAL_PROVIDER_IDS.has(providerId.trim().toLowerCase());
}

const LOCAL_DESCRIPTION_MAX_CHARS = 220;

function trimDescription(text: string): string {
	const compact = text.replace(/\s+/g, " ").trim();
	if (compact.length <= LOCAL_DESCRIPTION_MAX_CHARS) return compact;
	const slice = compact.slice(0, LOCAL_DESCRIPTION_MAX_CHARS - 1);
	const lastSpace = slice.lastIndexOf(" ");
	return `${(lastSpace > 80 ? slice.slice(0, lastSpace) : slice).trimEnd()}…`;
}

function isNullSchema(node: unknown): boolean {
	return (
		Boolean(node) &&
		typeof node === "object" &&
		!Array.isArray(node) &&
		(node as Record<string, unknown>).type === "null"
	);
}

function collapseNullableUnion(
	branches: unknown[],
): Record<string, unknown> | undefined {
	if (branches.length !== 2) return undefined;
	const nonNull = branches.filter((item) => !isNullSchema(item));
	if (nonNull.length !== 1) return undefined;
	const target = nonNull[0];
	return target && typeof target === "object" && !Array.isArray(target)
		? (target as Record<string, unknown>)
		: undefined;
}

function transformSchemaNode(node: unknown): unknown {
	if (Array.isArray(node)) {
		return node.map(transformSchemaNode);
	}
	if (!node || typeof node !== "object") {
		return node;
	}

	const input = node as Record<string, unknown>;

	for (const unionKey of ["anyOf", "oneOf"] as const) {
		const rawBranches = input[unionKey];
		if (Array.isArray(rawBranches)) {
			const collapsed = collapseNullableUnion(rawBranches);
			if (collapsed) {
				const merged: Record<string, unknown> = {
					...collapsed,
				};
				if (typeof input.description === "string" && !merged.description) {
					merged.description = input.description;
				}
				return transformSchemaNode(merged);
			}
		}
	}

	const out: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(input)) {
		if (key === "$schema" || key === "additionalItems") {
			continue;
		}
		if (key === "description" && typeof value === "string") {
			out.description = trimDescription(value);
			continue;
		}
		if (
			key === "exclusiveMinimum" &&
			value === 0 &&
			input.type === "integer"
		) {
			out.minimum = 1;
			continue;
		}
		out[key] = transformSchemaNode(value);
	}

	if (
		out.type === "object" &&
		out.properties &&
		typeof out.properties === "object" &&
		out.additionalProperties === undefined
	) {
		out.additionalProperties = false;
	}

	return out;
}

/**
 * Normalizes a JSON Schema for strict local GGUF constrained samplers
 * (LM Studio / llama.cpp / Strata): collapses `[T, null]` unions, replaces
 * integer `exclusiveMinimum: 0` with `minimum: 1`, enforces
 * `additionalProperties: false` on objects, and compacts long descriptions.
 */
export function normalizeToolSchemaForLocalModel(
	schema: Record<string, unknown>,
): Record<string, unknown> {
	const transformed = transformSchemaNode(schema);
	if (
		transformed &&
		typeof transformed === "object" &&
		!Array.isArray(transformed)
	) {
		return transformed as Record<string, unknown>;
	}
	return schema;
}
