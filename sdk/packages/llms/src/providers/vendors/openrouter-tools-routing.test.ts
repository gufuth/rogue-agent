import { describe, expect, it } from "vitest";
import { withToolCapableOpenRouterProviders } from "./openai-compatible";

describe("OpenRouter tool-capable provider routing", () => {
	it("asks for providers that support every parameter when tools are sent", () => {
		const out = withToolCapableOpenRouterProviders({
			model: "x",
			tools: [{ type: "function", function: { name: "run" } }],
		});
		expect(out.provider).toEqual({ require_parameters: true });
	});

	it("leaves requests without tools unchanged", () => {
		const body = { model: "x", messages: [] };
		expect(withToolCapableOpenRouterProviders(body)).toBe(body);
		const empty = { model: "x", tools: [] };
		expect(withToolCapableOpenRouterProviders(empty)).toBe(empty);
	});

	it("does not override an explicit provider setting", () => {
		const out = withToolCapableOpenRouterProviders({
			tools: [{}],
			provider: { order: ["a"] },
		});
		expect(out.provider).toEqual({ order: ["a"] });
	});
});
