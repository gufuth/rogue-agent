// Wave 14, item 40: a broken MCP server cannot make the helper hold unbounded
// input while it waits for a message end that never comes.
import { describe, expect, it } from "vitest";
import {
	FramedMessageParser,
	MCP_MAX_HEADER_BYTES,
	MCP_MAX_MESSAGE_BYTES,
	NewlineMessageParser,
} from "./client";

describe("wave 14: MCP input buffer ceilings", () => {
	it("a frame that declares a huge length is refused at once", () => {
		const parser = new FramedMessageParser();
		expect(() =>
			parser.push(Buffer.from("Content-Length: 99999999999\r\n\r\n{")),
		).toThrow(/too large/i);
	});

	it("a header that never ends is refused", () => {
		const parser = new FramedMessageParser();
		expect(() =>
			parser.push(Buffer.alloc(MCP_MAX_HEADER_BYTES + 1, 0x61)),
		).toThrow(/too large|header/i);
	});

	it("one endless line is refused", () => {
		const parser = new NewlineMessageParser();
		expect(() =>
			parser.push(Buffer.alloc(MCP_MAX_MESSAGE_BYTES + 1, 0x61)),
		).toThrow(/too large/i);
	});

	it("normal messages still pass", () => {
		const n = new NewlineMessageParser();
		expect(n.push(Buffer.from('{"a":1}\n{"b":2}\n'))).toEqual([
			'{"a":1}',
			'{"b":2}',
		]);
		const f = new FramedMessageParser();
		expect(f.push(Buffer.from('Content-Length: 7\r\n\r\n{"a":1}'))).toEqual([
			'{"a":1}',
		]);
	});
});
