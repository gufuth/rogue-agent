import { describe, expect, it } from "vitest";
import {
	isLocalProviderId,
	normalizeToolSchemaForLocalModel,
} from "./local-schema";

describe("local-schema", () => {
	it("identifies local provider ids", () => {
		expect(isLocalProviderId("lmstudio")).toBe(true);
		expect(isLocalProviderId("strata")).toBe(true);
		expect(isLocalProviderId("ollama")).toBe(true);
		expect(isLocalProviderId("openrouter")).toBe(false);
		expect(isLocalProviderId(undefined)).toBe(false);
	});

	it("collapses nullable anyOf, sets additionalProperties: false, and normalizes exclusiveMinimum", () => {
		const raw = {
			$schema: "https://json-schema.org/draft/2020-12/schema",
			type: "object",
			properties: {
				path: { type: "string", description: "File path" },
				start_line: {
					anyOf: [
						{ type: "integer", exclusiveMinimum: 0 },
						{ type: "null" },
					],
					description: "Optional start line",
				},
			},
			required: ["path"],
		};

		const normalized = normalizeToolSchemaForLocalModel(raw);
		expect(normalized.$schema).toBeUndefined();
		expect(normalized.additionalProperties).toBe(false);
		const props = normalized.properties as Record<string, Record<string, unknown>>;
		expect(props.start_line.anyOf).toBeUndefined();
		expect(props.start_line.type).toBe("integer");
		expect(props.start_line.minimum).toBe(1);
		expect(props.start_line.exclusiveMinimum).toBeUndefined();
		expect(props.start_line.description).toBe("Optional start line");
	});
});
