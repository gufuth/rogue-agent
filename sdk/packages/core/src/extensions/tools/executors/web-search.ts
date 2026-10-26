/**
 * Web Search Executor
 *
 * Backs the `search_web` tool. A URL fetch is not a search engine, so this is
 * a separate tool with an explicit, documented provider:
 *
 *  - `duckduckgo` (default): the key-free DuckDuckGo HTML endpoint
 *    (https://html.duckduckgo.com/html/). No account, no key, no charge. It is
 *    an HTML page meant for browsers, not a documented API, so its markup can
 *    change and it can answer with a bot challenge when used heavily. Rogue
 *    Agent does not try to get around a challenge; it reports it.
 *    When DuckDuckGo answers with a bot check or an HTTP refusal, the search is
 *    tried once on Brave Search's public HTML results page
 *    (https://search.brave.com/search), also key-free. That is an automatic
 *    fallback to a different, ordinary results page. It is not a way around a
 *    challenge: if Brave also answers with a challenge, the tool stops and says
 *    so. Turn the fallback off with `ROGUE_WEB_SEARCH_FALLBACK=off`.
 *  - `searxng`: a SearXNG instance the user runs or trusts, JSON output.
 *    Configure with `ROGUE_SEARXNG_URL` (or the `searxngUrl` option). That
 *    address is the user's own setting, so it is exempt from the private
 *    address block that applies to every other web URL.
 *
 * Select the provider with `ROGUE_WEB_SEARCH_PROVIDER` or the `provider`
 * option. Results are web content: they are wrapped as untrusted, and every
 * hit is recorded in the same per-session source ledger as fetched pages.
 */

import type { AgentToolContext } from "@cline/shared";
import type { WebSearchExecutor } from "../types";
import { DEFAULT_WEB_USER_AGENT } from "./web-fetch";
import {
	decodeBody,
	decodeHtmlEntities,
	guardedFetch,
	type HostResolver,
	UNTRUSTED_WEB_NOTICE,
	WebSafetyError,
	WebSourceLedger,
	wrapUntrusted,
} from "./web-safety";

export type WebSearchProvider = "duckduckgo" | "searxng";

export interface WebSearchResultItem {
	title: string;
	url: string;
	snippet: string;
}

export interface WebSearchExecutorOptions {
	/** @default env ROGUE_WEB_SEARCH_PROVIDER or "duckduckgo" */
	provider?: WebSearchProvider;
	/** Base URL of a SearXNG instance. Env: ROGUE_SEARXNG_URL */
	searxngUrl?: string;
	/** @default 10000 */
	timeoutMs?: number;
	/** Maximum results returned. @default 8 */
	maxResults?: number;
	/** @default 1_000_000 */
	maxResponseBytes?: number;
	userAgent?: string;
	/** Try Brave's public results page when DuckDuckGo refuses. Default true; env ROGUE_WEB_SEARCH_FALLBACK=off disables. */
	fallback?: boolean;
	sourceLedger?: WebSourceLedger;
	resolver?: HostResolver;
	fetchImpl?: typeof fetch;
	now?: () => Date;
}

const DDG_ENDPOINT = "https://html.duckduckgo.com/html/";
const BRAVE_ENDPOINT = "https://search.brave.com/search";

function stripTags(html: string): string {
	return decodeHtmlEntities(html.replace(/<[^>]+>/g, ""))
		.replace(/\s+/g, " ")
		.trim();
}

/** DuckDuckGo wraps hits in a /l/?uddg=<encoded target> redirect; unwrap it. */
export function unwrapDuckDuckGoUrl(href: string): string | undefined {
	const raw = decodeHtmlEntities(href.trim());
	let url: URL;
	try {
		url = new URL(raw.startsWith("//") ? `https:${raw}` : raw, DDG_ENDPOINT);
	} catch {
		return undefined;
	}
	const target = url.searchParams.get("uddg");
	const finalUrl =
		target ??
		(url.hostname.endsWith("duckduckgo.com") ? undefined : url.toString());
	if (!finalUrl) return undefined;
	try {
		const parsed = new URL(finalUrl);
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
			return undefined;
		return parsed.toString();
	} catch {
		return undefined;
	}
}

/** Pull title/url/snippet triples out of the DuckDuckGo HTML results page. */
export function parseDuckDuckGoHtml(html: string): WebSearchResultItem[] {
	const out: WebSearchResultItem[] = [];
	const starts: number[] = [];
	const startRe = /<div[^>]*class="[^"]*\bresult\b[^"]*"[^>]*>/gi;
	for (const m of html.matchAll(startRe)) starts.push(m.index as number);
	for (let i = 0; i < starts.length; i++) {
		const block = html.slice(starts[i] as number, starts[i + 1] ?? html.length);
		const head = block.slice(0, 200);
		if (/result--ad\b/.test(head)) continue; // sponsored
		const a =
			/<a[^>]*class="[^"]*\bresult__a\b[^"]*"[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/i.exec(
				block,
			);
		if (!a) continue;
		const url = unwrapDuckDuckGoUrl(a[1] as string);
		if (!url) continue;
		const snip =
			/<(?:a|div|td)[^>]*class="[^"]*\bresult__snippet\b[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|td)>/i.exec(
				block,
			);
		out.push({
			title: stripTags(a[2] as string),
			url,
			snippet: snip ? stripTags(snip[1] as string) : "",
		});
	}
	return out;
}

/** Pull title/url/snippet out of Brave Search's public HTML results page. */
export function parseBraveHtml(html: string): WebSearchResultItem[] {
	const out: WebSearchResultItem[] = [];
	const starts: number[] = [];
	const startRe = /<div[^>]*class="snippet\b[^"]*"[^>]*data-type="web"[^>]*>/gi;
	for (const m of html.matchAll(startRe)) starts.push(m.index as number);
	for (let i = 0; i < starts.length; i++) {
		const block = html.slice(starts[i] as number, starts[i + 1] ?? html.length);
		const a = /<a[^>]*href="(https?:\/\/[^"]+)"/i.exec(block);
		if (!a) continue;
		let url: string;
		try {
			url = new URL(decodeHtmlEntities(a[1] as string)).toString();
		} catch {
			continue;
		}
		const title =
			/<div[^>]*class="[^"]*\bsearch-snippet-title\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(
				block,
			) ?? /<div[^>]*class="title\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(block);
		const snip = /<div[^>]*class="content\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(
			block,
		);
		out.push({
			title: title ? stripTags(title[1] as string) : "",
			url,
			snippet: snip ? stripTags(snip[1] as string) : "",
		});
	}
	return out;
}

/** Plain, actionable text for when every key-free route refused. No bypass is attempted. */
export function searchBlockedMessage(
	why: string,
	fallbackTried: boolean,
): string {
	return [
		"Web search is blocked right now.",
		`${why.trim()}${fallbackTried ? "" : " The Brave fallback is switched off."}`.trim(),
		"Rogue Agent does not try to get past a bot check.",
		"What you can do: (1) ask the user for the page address and use fetch_web_content on it; (2) wait a few minutes and search again; (3) ask the user to set up a SearXNG server they trust: set ROGUE_WEB_SEARCH_PROVIDER=searxng and ROGUE_SEARXNG_URL=<its address> (see CONFIG_GUIDE.md).",
	].join(" ");
}

function looksLikeBotChallenge(html: string): boolean {
	return /anomaly|captcha|unusual traffic|challenge-form|verify you are (a )?human/i.test(
		html,
	);
}

export function parseSearxngJson(json: string): WebSearchResultItem[] {
	let data: unknown;
	try {
		data = JSON.parse(json);
	} catch {
		throw new Error(
			"SearXNG did not return JSON. Check the instance allows format=json.",
		);
	}
	const results = (data as { results?: unknown }).results;
	if (!Array.isArray(results)) return [];
	const items: WebSearchResultItem[] = [];
	for (const r of results) {
		if (!r || typeof r !== "object") continue;
		const rec = r as Record<string, unknown>;
		const url = typeof rec.url === "string" ? rec.url : "";
		if (!/^https?:\/\//i.test(url)) continue;
		items.push({
			title: typeof rec.title === "string" ? rec.title : "",
			url,
			snippet: typeof rec.content === "string" ? rec.content : "",
		});
	}
	return items;
}

export function createWebSearchExecutor(
	options: WebSearchExecutorOptions = {},
): WebSearchExecutor {
	const env = typeof process === "undefined" ? {} : process.env;
	const envProvider = env.ROGUE_WEB_SEARCH_PROVIDER?.trim().toLowerCase();
	const provider: WebSearchProvider =
		options.provider ?? (envProvider === "searxng" ? "searxng" : "duckduckgo");
	const searxngUrl = options.searxngUrl ?? env.ROGUE_SEARXNG_URL?.trim();
	const timeoutMs = options.timeoutMs ?? 10000;
	const defaultMax = options.maxResults ?? 8;
	const maxBytes = options.maxResponseBytes ?? 1_000_000;
	const userAgent = options.userAgent ?? DEFAULT_WEB_USER_AGENT;
	const fallbackOn =
		options.fallback ??
		env.ROGUE_WEB_SEARCH_FALLBACK?.trim().toLowerCase() !== "off";
	const ledger = options.sourceLedger ?? new WebSourceLedger();
	const now = options.now ?? (() => new Date());

	return async (
		query: string,
		maxResults: number | undefined,
		context: AgentToolContext,
	): Promise<string> => {
		const q = query.trim();
		if (!q) throw new Error("Search query is empty.");
		if (q.length > 500)
			throw new Error("Search query is too long (500 characters max).");
		const limit = Math.min(
			Math.max(Math.trunc(maxResults ?? defaultMax), 1),
			20,
		);

		let items: WebSearchResultItem[];
		let providerLabel: string;
		if (provider === "searxng") {
			if (!searxngUrl) {
				throw new Error(
					"Search provider is searxng but no instance is configured. Set ROGUE_SEARXNG_URL, or unset ROGUE_WEB_SEARCH_PROVIDER to use DuckDuckGo.",
				);
			}
			providerLabel = `searxng (${searxngUrl})`;
			const target = new URL("/search", searxngUrl);
			target.searchParams.set("q", q);
			target.searchParams.set("format", "json");
			const controller = new AbortController();
			const timer = setTimeout(() => controller.abort(), timeoutMs);
			const onAbort = () => controller.abort();
			context.signal?.addEventListener("abort", onAbort);
			try {
				const response = await (options.fetchImpl ?? fetch)(target.toString(), {
					headers: { "User-Agent": userAgent, Accept: "application/json" },
					signal: controller.signal,
				});
				if (!response.ok)
					throw new Error(`SearXNG returned HTTP ${response.status}`);
				const text = await response.text();
				if (text.length > maxBytes)
					throw new Error("SearXNG response too large.");
				items = parseSearxngJson(text);
			} finally {
				clearTimeout(timer);
				context.signal?.removeEventListener("abort", onAbort);
			}
		} else {
			const fetchPage = async (endpoint: string) => {
				const target = new URL(endpoint);
				target.searchParams.set("q", q);
				if (endpoint === BRAVE_ENDPOINT)
					target.searchParams.set("source", "web");
				const result = await guardedFetch(target.toString(), {
					timeoutMs,
					maxBytes,
					maxRedirects: 2,
					userAgent,
					signal: context.signal,
					resolver: options.resolver,
					fetchImpl: options.fetchImpl,
				});
				return decodeBody(result.bytes, result.contentType);
			};
			// null = this route refused or showed a bot check (reason added to `why`).
			let why = "";
			const tryRoute = async (
				endpoint: string,
				parse: (html: string) => WebSearchResultItem[],
				name: string,
			): Promise<WebSearchResultItem[] | null> => {
				try {
					const html = await fetchPage(endpoint);
					const found = parse(html);
					if (found.length === 0 && looksLikeBotChallenge(html)) {
						why += `${name} showed a bot check. `;
						return null;
					}
					return found;
				} catch (error) {
					if (error instanceof WebSafetyError && error.code === "http_error") {
						why += `${name} refused the request (${error.message}). `;
						return null;
					}
					throw error;
				}
			};
			let found = await tryRoute(
				DDG_ENDPOINT,
				parseDuckDuckGoHtml,
				"DuckDuckGo",
			);
			providerLabel = "DuckDuckGo HTML endpoint (no key)";
			if (found === null && fallbackOn) {
				found = await tryRoute(BRAVE_ENDPOINT, parseBraveHtml, "Brave Search");
				providerLabel =
					"Brave Search HTML page (no key; DuckDuckGo refused first)";
			}
			if (found === null)
				throw new Error(searchBlockedMessage(why, fallbackOn));
			items = found;
		}

		const fetchedAt = now().toISOString();
		items = items.slice(0, limit);
		for (const item of items) {
			ledger.add(context.sessionId, {
				url: item.url,
				title: item.title,
				fetchedAt,
				kind: "search_result",
			});
		}

		const list =
			items.length === 0
				? "No results found."
				: items
						.map(
							(it, i) =>
								`${i + 1}. ${it.title || "(no title)"}\n   URL: ${it.url}\n   Snippet: ${it.snippet || "(none)"}`,
						)
						.join("\n");

		return [
			UNTRUSTED_WEB_NOTICE,
			"",
			`Search query: ${q}`,
			`Provider: ${providerLabel}`,
			`Searched at: ${fetchedAt}`,
			`Results: ${items.length}`,
			"Results are only a pointer: open a page with fetch_web_content before relying on it.",
			"",
			wrapUntrusted(list, "search results"),
			"",
			ledger.render(context.sessionId),
		].join("\n");
	};
}
