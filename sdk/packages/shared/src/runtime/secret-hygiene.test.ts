import { describe, expect, it } from "vitest";
import {
	isProviderKeyEnvName,
	redactSecretText,
	withoutProviderKeys,
} from "./secret-hygiene";

// Fixtures are assembled at run time so no key-shaped literal sits in the
// source (secret scanners would rightly stop the commit).
const join = (...parts: string[]) => parts.join("");

describe("withoutProviderKeys", () => {
	it("drops provider key variables in any letter case and keeps the rest", () => {
		const env = {
			PATH: "C:\\Windows",
			OPENROUTER_API_KEY: "value-1",
			openai_api_key: "value-2",
			Anthropic_Api_Key: "value-3",
			AWS_PROFILE: "kept on purpose",
			HOME: "C:\\Users\\me",
		};
		expect(withoutProviderKeys(env)).toEqual({
			PATH: "C:\\Windows",
			AWS_PROFILE: "kept on purpose",
			HOME: "C:\\Users\\me",
		});
	});

	it("does not touch the input", () => {
		const env = { OPENROUTER_API_KEY: "k" };
		withoutProviderKeys(env);
		expect(env.OPENROUTER_API_KEY).toBe("k");
	});

	it("knows the names", () => {
		expect(isProviderKeyEnvName("openrouter_api_key")).toBe(true);
		expect(isProviderKeyEnvName("PATH")).toBe(false);
	});
});

describe("redactSecretText", () => {
	const fakeOr = join("sk-", "or-v1-", "a1b2".repeat(16));

	it("masks an OpenRouter key inside text", () => {
		expect(redactSecretText(`key is ${fakeOr} ok`)).toBe(
			"key is [REDACTED] ok",
		);
	});

	it("masks keys inside JSON written to a transcript", () => {
		const json = JSON.stringify({
			content: `set ${join("OPENROUTER", "_API_KEY")}=${"z9".repeat(12)}`,
		});
		const out = redactSecretText(json);
		expect(out).not.toContain("z9z9z9");
		expect(out).toContain("_API_KEY=[REDACTED]");
	});

	it("masks bearer tokens, GitHub tokens, AWS ids and private keys", () => {
		const text = [
			join("Authorization: Bea", "rer ", "q".repeat(32)),
			join("gh", "p_", "x".repeat(36)),
			join("AK", "IA", "ABCDEFGHIJKLMNOP"),
			join("-----BEGIN RSA PRIV", "ATE KEY-----\nMIIE\n-----END RSA PRIV", "ATE KEY-----"),
		].join("\n");
		const out = redactSecretText(text);
		expect(out).not.toMatch(/qqqqqqqq|xxxxxxxx|ABCDEFGHIJKLMNOP|MIIE/);
	});

	it("leaves ordinary code alone", () => {
		const code =
			'const password = form.get("password");\nconst skLearn = "sk-learn";';
		expect(redactSecretText(code)).toBe(code);
	});
});
