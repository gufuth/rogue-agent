import { describe, expect, it } from "vitest";
import {
	parseArgsText,
	parseHeadersText,
	stringifyArgs,
	stringifyHeaders,
} from "./mcp-form-text";

// Wave 13, item 21: arguments and headers go in and out of the form one per
// line, so a value that contains a comma survives opening and saving a server.

describe("MCP args text", () => {
	it("round-trips an argument that contains a comma", () => {
		const args = ["-y", "--tools=read,write", "@scope/server"];
		expect(parseArgsText(stringifyArgs(args))).toEqual(args);
	});
	it("ignores blank lines and trims the ends", () => {
		expect(parseArgsText("  -y \n\n pkg \r\n")).toEqual(["-y", "pkg"]);
	});
	it("returns an empty list for nothing", () => {
		expect(parseArgsText("   ")).toEqual([]);
		expect(stringifyArgs(undefined)).toBe("");
	});
});

describe("MCP headers text", () => {
	it("round-trips a header value that contains commas and an equals sign", () => {
		const headers = {
			Accept: "text/html,application/json",
			Authorization: "Bearer abc==",
		};
		const parsed = parseHeadersText(stringifyHeaders(headers));
		expect(parsed.errors).toEqual([]);
		expect(parsed.headers).toEqual(headers);
	});
	it("rejects a line with no name or no equals sign, naming the line", () => {
		const parsed = parseHeadersText("Accept=ok\nnot a header\n=novalue");
		expect(parsed.headers).toEqual({ Accept: "ok" });
		expect(parsed.errors).toHaveLength(2);
		expect(parsed.errors[0]).toContain("line 2");
		expect(parsed.errors[1]).toContain("line 3");
	});
	it("rejects a header name with spaces", () => {
		expect(parseHeadersText("Bad Name=1").errors).toHaveLength(1);
	});
	it("returns undefined headers for empty text", () => {
		expect(parseHeadersText("").headers).toBeUndefined();
	});
});
