import { describe, expect, it } from "vitest";
import { FramedMessageParser } from "./client";

function frame(body: string): Buffer {
	const bytes = Buffer.from(body, "utf8");
	return Buffer.concat([
		Buffer.from(`Content-Length: ${bytes.byteLength}\r\n\r\n`, "ascii"),
		bytes,
	]);
}

describe("FramedMessageParser (Content-Length is a byte count)", () => {
	it("returns a plain ASCII frame", () => {
		const parser = new FramedMessageParser();
		expect(parser.push(frame('{"id":1}'))).toEqual(['{"id":1}']);
	});

	it("reads multi-byte bodies (accents, CJK, emoji) without stalling", () => {
		const parser = new FramedMessageParser();
		const bodies = [
			JSON.stringify({ text: "café crème brûlée" }),
			JSON.stringify({ text: "你好，世界" }),
			JSON.stringify({ text: "party 🎉🚀 time" }),
		];
		const out = parser.push(Buffer.concat(bodies.map(frame)));
		expect(out).toEqual(bodies);
	});

	it("does not consume part of the next frame after a multi-byte body", () => {
		const parser = new FramedMessageParser();
		const first = JSON.stringify({ text: "你好" });
		const second = JSON.stringify({ id: 2 });
		const out = parser.push(Buffer.concat([frame(first), frame(second)]));
		expect(out).toEqual([first, second]);
	});

	it("handles a frame split across pushes, including inside a multi-byte character", () => {
		const body = JSON.stringify({ text: "🎉 你好 café" });
		const whole = frame(body);
		// Try every possible split point, which includes cuts inside the header,
		// inside the separator, and in the middle of a multi-byte character.
		for (let cut = 1; cut < whole.length; cut += 1) {
			const parser = new FramedMessageParser();
			const first = parser.push(whole.subarray(0, cut));
			const second = parser.push(whole.subarray(cut));
			expect([...first, ...second]).toEqual([body]);
		}
	});

	it("keeps parsing a second frame that arrives byte by byte", () => {
		const parser = new FramedMessageParser();
		const a = JSON.stringify({ a: "é" });
		const b = JSON.stringify({ b: "你" });
		const all = Buffer.concat([frame(a), frame(b)]);
		const out: string[] = [];
		for (const byte of all) {
			out.push(...parser.push(Buffer.from([byte])));
		}
		expect(out).toEqual([a, b]);
	});

	it("still rejects a header without Content-Length", () => {
		const parser = new FramedMessageParser();
		expect(() => parser.push(Buffer.from("X-Other: 1\r\n\r\n{}"))).toThrow(
			/Content-Length/,
		);
	});
});
