/**
 * Text form of MCP server arguments and headers: one entry per line.
 *
 * They used to be comma separated, which silently split any value that had a
 * comma in it (`--tools=read,write`, `Accept=text/html,application/json`) the
 * moment a server was opened and saved. One per line has no such character to
 * trip on. Wave 13, item 21.
 */

const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;

function lines(text: string): string[] {
	return text.split(/\r?\n/);
}

export function parseArgsText(text: string): string[] {
	return lines(text)
		.map((line) => line.trim())
		.filter((line) => line.length > 0);
}

export function stringifyArgs(args?: readonly string[]): string {
	return (args ?? []).join("\n");
}

export function parseHeadersText(text: string): {
	headers: Record<string, string> | undefined;
	errors: string[];
} {
	const headers: Record<string, string> = {};
	const errors: string[] = [];
	lines(text).forEach((raw, index) => {
		const line = raw.trim();
		if (line.length === 0) return;
		const at = line.indexOf("=");
		const name = at > 0 ? line.slice(0, at).trim() : "";
		if (at <= 0 || !name || !HEADER_NAME.test(name)) {
			errors.push(
				`Header line ${index + 1} must look like Name=value, with no spaces in the name.`,
			);
			return;
		}
		headers[name] = line.slice(at + 1).trim();
	});
	return {
		headers: Object.keys(headers).length > 0 ? headers : undefined,
		errors,
	};
}

export function stringifyHeaders(headers?: Record<string, string>): string {
	if (!headers) return "";
	return Object.entries(headers)
		.map(([name, value]) => `${name}=${value}`)
		.join("\n");
}
