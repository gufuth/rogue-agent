/**
 * Wave 15, item 9 (C1): what an MCP server card shows for headers. Header
 * values are often tokens, so the card lists the names only, like env values.
 * The editor still shows the full text when the owner opens it to change it.
 */
export function describeHeadersForDisplay(
	headers?: Record<string, string>,
): string {
	if (!headers) return "";
	return Object.keys(headers)
		.map((name) => `${name}=[HIDDEN]`)
		.join(", ");
}
