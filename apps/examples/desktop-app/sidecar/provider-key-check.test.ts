import { describe, expect, it } from "vitest";
import { BAD_KEY_MESSAGE, checkProviderKey } from "./provider-key-check";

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

	it("warns when the key has no spending limit", async () => {
		const result = await checkProviderKey(
			"openrouter",
			"some-key",
			reply(200, { data: { limit: null, limit_remaining: null } }),
		);
		expect(result).toMatchObject({ checked: true, ok: true });
		expect((result as { message: string }).message).toContain(
			"no spending limit",
		);
	});

	it("gives a plain error for a refused key", async () => {
		const result = await checkProviderKey("openrouter", "bad", reply(401));
		expect(result).toMatchObject({
			checked: true,
			ok: false,
			rejected: true,
			message: BAD_KEY_MESSAGE,
		});
		expect(BAD_KEY_MESSAGE).toContain("did not accept the API key");
	});

	it("does not call a 403, 429 or 500 a bad key (status only)", async () => {
		for (const status of [403, 429, 500, 503]) {
			const result = await checkProviderKey("openrouter", "k", reply(status));
			expect(result).toMatchObject({ ok: false, rejected: false });
		}
	});

	it("ignores any message text in a 401 body", async () => {
		const result = await checkProviderKey(
			"openrouter",
			"k",
			reply(401, { error: { message: "something else entirely" } }),
		);
		expect(result).toMatchObject({ rejected: true, message: BAD_KEY_MESSAGE });
	});

	it("never puts the key in the message or the error", async () => {
		const down = await checkProviderKey("openrouter", "sk-secret-123", async () => {
			throw new Error("offline sk-secret-123");
		});
		expect(JSON.stringify(down)).not.toContain("sk-secret-123");
		const bad = await checkProviderKey("openrouter", "sk-secret-123", reply(401));
		expect(JSON.stringify(bad)).not.toContain("sk-secret-123");
	});

	it("does not call the network for an empty key", async () => {
		let called = false;
		const result = await checkProviderKey("openrouter", "  ", async () => {
			called = true;
			return { status: 200, json: async () => ({}) };
		});
		expect(called).toBe(false);
		expect(result).toMatchObject({
			ok: false,
			rejected: false,
			message: "No key entered.",
		});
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
