import { describe, expect, it } from "vitest";
import { checkProviderKey } from "./provider-key-check";

const reply = (status: number, body: unknown = {}) => async () => ({
	status,
	json: async () => body,
});

describe("checkProviderKey", () => {
	it("only checks OpenRouter", async () => {
		expect(await checkProviderKey("anthropic", "x", reply(200))).toEqual({
			checked: false,
		});
	});

	it("says a working key works", async () => {
		const result = await checkProviderKey(
			"openrouter",
			"some-key",
			reply(200, { data: { limit_remaining: 12.5 } }),
		);
		expect(result).toEqual({
			checked: true,
			ok: true,
			message: "Key works. This key has $12.50 of its limit left.",
		});
	});

	it("gives a plain error for a refused key", async () => {
		const result = await checkProviderKey("openrouter", "bad", reply(401));
		expect(result).toMatchObject({ checked: true, ok: false });
		expect((result as { message: string }).message).toContain(
			"did not accept this key",
		);
	});

	it("does not call the network for an empty key", async () => {
		let called = false;
		const result = await checkProviderKey("openrouter", "  ", async () => {
			called = true;
			return { status: 200, json: async () => ({}) };
		});
		expect(called).toBe(false);
		expect(result).toMatchObject({ ok: false, message: "No key entered." });
	});

	it("sends the key only as a bearer header to OpenRouter", async () => {
		let seen: { url: string; auth: string } | null = null;
		await checkProviderKey("openrouter", "k1", async (url, init) => {
			seen = { url, auth: init.headers.Authorization };
			return { status: 200, json: async () => ({}) };
		});
		expect(seen).toEqual({
			url: "https://openrouter.ai/api/v1/key",
			auth: "Bearer k1",
		});
	});

	it("reports a network failure without blaming the key", async () => {
		const result = await checkProviderKey("openrouter", "k", async () => {
			throw new Error("offline");
		});
		expect((result as { message: string }).message).toContain(
			"Could not reach OpenRouter",
		);
	});
});
