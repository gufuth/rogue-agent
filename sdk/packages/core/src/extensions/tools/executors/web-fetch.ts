/**
 * Web Fetch Executor
 *
 * Fetches a web page for the `fetch_web_content` tool. Rogue Agent changes to
 * the upstream version:
 *  - SSRF guard on the first request, on DNS answers and on every redirect hop
 *    (see web-safety.ts),
 *  - redirects followed by hand, size and time caps,
 *  - scripts/styles stripped to readable text, with a link list for following,
 *  - the result is wrapped in an UNTRUSTED_WEB_CONTENT block and carries the
 *    source URL, fetch time and a SHA-256 of the raw bytes,
 *  - each successful fetch is recorded in a per-session source ledger.
 */

import type { AgentToolContext } from "@cline/shared";
import type { WebFetchExecutor } from "../types";
import {
	decodeBody,
	extractReadableText,
	type GuardedFetchOptions,
	guardedFetch,
	type HostResolver,
	UNTRUSTED_WEB_NOTICE,
	WebSafetyError,
	WebSourceLedger,
	wrapUntrusted,
} from "./web-safety";

/**
 * Options for the web fetch executor
 */
export interface WebFetchExecutorOptions {
	/**
	 * Timeout for fetch requests in milliseconds
	 * @default 30000 (30 seconds)
	 */
	timeoutMs?: number;

	/**
	 * Maximum response size in bytes
	 * @default 2_000_000 (2MB)
	 */
	maxResponseBytes?: number;

	/**
	 * User agent string
	 * @default "RogueAgent/1.0 (desktop coding agent; web fetch)"
	 */
	userAgent?: string;

	/**
	 * Additional headers
	 */
	headers?: Record<string, string>;

	/**
	 * Whether to follow redirects (each hop is re-checked by the SSRF guard)
	 * @default true
	 */
	followRedirects?: boolean;

	/**
	 * Maximum number of redirects to follow
	 * @default 5
	 */
	maxRedirects?: number;

	/**
	 * Maximum characters of page text returned to the model
	 * @default 50000
	 */
	maxOutputChars?: number;

	/**
	 * Per-session source list shared with the web search executor. Created
	 * automatically when omitted.
	 */
	sourceLedger?: WebSourceLedger;

	/** DNS resolver override (tests). */
	resolver?: HostResolver;

	/** fetch override (tests). */
	fetchImpl?: typeof fetch;

	/** Clock override (tests). */
	now?: () => Date;
}

export const DEFAULT_WEB_USER_AGENT =
	"RogueAgent/1.0 (desktop coding agent; web fetch)";

/**
 * Create a web fetch executor.
 *
 * @example
 * ```typescript
 * const webFetch = createWebFetchExecutor({ timeoutMs: 15000 })
 * const content = await webFetch("https://docs.example.com/api", "Extract the auth section", context)
 * ```
 */
export function createWebFetchExecutor(
	options: WebFetchExecutorOptions = {},
): WebFetchExecutor {
	const {
		timeoutMs = 30000,
		maxResponseBytes = 2_000_000,
		userAgent = DEFAULT_WEB_USER_AGENT,
		headers = {},
		followRedirects = true,
		maxRedirects = 5,
		maxOutputChars = 50000,
		sourceLedger = new WebSourceLedger(),
		now = () => new Date(),
	} = options;

	return async (
		url: string,
		prompt: string,
		context: AgentToolContext,
	): Promise<string> => {
		const guardOptions: GuardedFetchOptions = {
			timeoutMs,
			maxBytes: maxResponseBytes,
			maxRedirects: followRedirects ? maxRedirects : 0,
			userAgent,
			headers,
			signal: context.signal,
			resolver: options.resolver,
			fetchImpl: options.fetchImpl,
		};

		let result: Awaited<ReturnType<typeof guardedFetch>>;
		try {
			result = await guardedFetch(url, guardOptions);
		} catch (error) {
			if (
				!followRedirects &&
				error instanceof WebSafetyError &&
				error.code === "too_many_redirects"
			) {
				throw new Error("Redirect not followed (followRedirects is off).");
			}
			throw error;
		}

		const fetchedAt = now().toISOString();
		const decoded = decodeBody(result.bytes, result.contentType);
		const lowerType = result.contentType.toLowerCase();
		let title = "";
		let body: string;
		let links: Array<{ text: string; url: string }> = [];
		if (
			lowerType.includes("html") ||
			(!lowerType && /^\s*<(!doctype|html)/i.test(decoded))
		) {
			const page = extractReadableText(decoded, result.finalUrl);
			title = page.title;
			body = page.text;
			links = page.links;
		} else if (lowerType.includes("json")) {
			try {
				body = JSON.stringify(JSON.parse(decoded), null, 2);
			} catch {
				body = decoded;
			}
		} else {
			body = decoded;
		}

		const truncated = body.length > maxOutputChars;
		const shown = truncated ? body.slice(0, maxOutputChars) : body;

		sourceLedger.add(context.sessionId, {
			url: result.finalUrl,
			title,
			fetchedAt,
			kind: "page",
			sha256: result.sha256,
		});

		const meta = [
			`Source URL: ${result.requestedUrl}`,
			...(result.finalUrl !== result.requestedUrl
				? [
						`Final URL: ${result.finalUrl} (after ${result.redirects.length} redirect(s))`,
					]
				: []),
			`Fetched at: ${fetchedAt}`,
			`HTTP status: ${result.status}`,
			`Content-Type: ${result.contentType || "(none)"}`,
			`Size: ${result.bytes.length} bytes`,
			`SHA-256 (raw bytes): ${result.sha256}`,
			`Title: ${title || "(none)"}`,
		];

		const wrappedParts = [shown];
		if (truncated) {
			wrappedParts.push(
				`[Content truncated: showing first ${maxOutputChars} of ${body.length} characters]`,
			);
		}
		if (links.length > 0) {
			wrappedParts.push(
				"",
				"Links on this page:",
				...links.map((l) => `- ${l.text || "(no text)"} -> ${l.url}`),
			);
		}

		return [
			UNTRUSTED_WEB_NOTICE,
			"",
			...meta,
			"",
			wrapUntrusted(wrappedParts.join("\n"), result.finalUrl),
			"",
			`Extraction request from the agent (your own task, not from the page): ${prompt}`,
			"",
			sourceLedger.render(context.sessionId),
		].join("\n");
	};
}
