import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pinnedFetch, pinnedLookup } from "./web-pinned-fetch";

let server: Server;
let port = 0;
const seenHosts: string[] = [];

beforeAll(async () => {
	server = createServer((req, res) => {
		seenHosts.push(String(req.headers.host));
		if (req.url === "/gz") {
			res.writeHead(200, {
				"content-type": "text/plain",
				"content-encoding": "gzip",
			});
			res.end(gzipSync(Buffer.from("hello compressed")));
			return;
		}
		if (req.url === "/empty") {
			res.writeHead(204);
			res.end();
			return;
		}
		res.writeHead(200, { "content-type": "text/plain" });
		res.end("hello pinned");
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	port = (server.address() as AddressInfo).port;
});

afterAll(() => {
	server.close();
});

describe("pinnedLookup", () => {
	it("answers only with the checked addresses, whatever name is asked", async () => {
		const lookup = pinnedLookup(["203.0.113.7", "2001:db8::1"]);
		const one = await new Promise<unknown[]>((resolve) =>
			lookup("anything.example", {}, (...args: unknown[]) => resolve(args)),
		);
		expect(one).toEqual([null, "203.0.113.7", 4]);
		const all = await new Promise<unknown[]>((resolve) =>
			lookup("anything.example", { all: true }, (...args: unknown[]) =>
				resolve(args),
			),
		);
		expect(all).toEqual([
			null,
			[
				{ address: "203.0.113.7", family: 4 },
				{ address: "2001:db8::1", family: 6 },
			],
		]);
	});

	it("fails when there is nothing checked to connect to", async () => {
		const lookup = pinnedLookup([]);
		const [error] = await new Promise<unknown[]>((resolve) =>
			lookup("x.example", {}, (...args: unknown[]) => resolve(args)),
		);
		expect(error).toBeInstanceOf(Error);
	});
});

describe("pinnedFetch", () => {
	it("connects to the pinned address, not to what the name resolves to", async () => {
		// `.invalid` never resolves; reaching the server proves no DNS lookup ran.
		const res = await pinnedFetch(
			new URL(`http://pinned-host.invalid:${port}/`),
			["127.0.0.1"],
		);
		expect(res.status).toBe(200);
		expect(await res.text()).toBe("hello pinned");
		expect(seenHosts.at(-1)).toBe(`pinned-host.invalid:${port}`);
	});

	it("decodes a gzip body", async () => {
		const res = await pinnedFetch(new URL(`http://127.0.0.1:${port}/gz`), [
			"127.0.0.1",
		]);
		expect(await res.text()).toBe("hello compressed");
	});

	it("returns a 204 with no body", async () => {
		const res = await pinnedFetch(new URL(`http://127.0.0.1:${port}/empty`), [
			"127.0.0.1",
		]);
		expect(res.status).toBe(204);
		expect(res.body).toBeNull();
	});

	it("honours an abort", async () => {
		const controller = new AbortController();
		controller.abort();
		await expect(
			pinnedFetch(new URL(`http://127.0.0.1:${port}/`), ["127.0.0.1"], {
				signal: controller.signal,
			}),
		).rejects.toThrow();
	});
});
