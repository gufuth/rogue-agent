/**
 * A fetch that connects only to addresses that were already checked.
 *
 * The web guard resolves a host name, checks every answer is public, and
 * then asks for the page. A plain `fetch` resolves the name a second time,
 * so a name that answers "public" to the check and "127.0.0.1" to the
 * request (DNS rebinding, KNOWN_ISSUES 8) could still reach a local service.
 * This fetch hands the connection a fixed lookup that returns only the
 * checked addresses, so the second resolution never happens. TLS still
 * verifies the certificate against the real host name.
 */
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { Readable } from "node:stream";
import {
	createBrotliDecompress,
	createGunzip,
	createInflate,
} from "node:zlib";

export interface PinnedFetchInit {
	headers?: Record<string, string>;
	signal?: AbortSignal;
}

/** A lookup that answers only with the given (already checked) addresses. */
export function pinnedLookup(addresses: string[]): LookupFunction {
	return ((
		_hostname: string,
		options: { all?: boolean } | number | undefined,
		callback: (...args: unknown[]) => void,
	) => {
		const list = addresses
			.filter((address) => isIP(address) !== 0)
			.map((address) => ({ address, family: isIP(address) }));
		if (list.length === 0) {
			callback(Object.assign(new Error("No checked address"), { code: "ENOTFOUND" }));
			return;
		}
		const wantsAll =
			typeof options === "object" && options !== null && options.all === true;
		if (wantsAll) callback(null, list);
		else callback(null, list[0].address, list[0].family);
	}) as unknown as LookupFunction;
}

function decoded(message: IncomingMessage): Readable {
	const encoding = String(message.headers["content-encoding"] ?? "")
		.trim()
		.toLowerCase();
	if (encoding === "gzip" || encoding === "x-gzip")
		return message.pipe(createGunzip());
	if (encoding === "deflate") return message.pipe(createInflate());
	if (encoding === "br") return message.pipe(createBrotliDecompress());
	return message;
}

/** GET `url`, connecting only to `addresses`. Redirects are returned, not followed. */
export function pinnedFetch(
	url: URL,
	addresses: string[],
	init: PinnedFetchInit = {},
): Promise<Response> {
	return new Promise((resolve, reject) => {
		const isHttps = url.protocol === "https:";
		const send = isHttps ? httpsRequest : httpRequest;
		const req = send(
			url,
			{
				method: "GET",
				headers: { "Accept-Encoding": "gzip, deflate, br", ...init.headers },
				lookup: pinnedLookup(addresses),
				...(isHttps ? { servername: url.hostname.replace(/^\[|\]$/g, "") } : {}),
			},
			(message) => {
				const headers = new Headers();
				for (const [name, value] of Object.entries(message.headers)) {
					if (value === undefined) continue;
					if (Array.isArray(value)) for (const v of value) headers.append(name, v);
					else headers.set(name, value);
				}
				const status = message.statusCode ?? 0;
				const noBody =
					status === 204 || status === 304 || (status >= 100 && status < 200);
				// Decompressed length differs from the wire length.
				if (!noBody && headers.has("content-encoding")) {
					headers.delete("content-length");
				}
				const body = noBody
					? null
					: (Readable.toWeb(decoded(message)) as unknown as ReadableStream<Uint8Array>);
				if (noBody) message.resume();
				try {
					resolve(
						new Response(body, {
							status,
							statusText: message.statusMessage ?? "",
							headers,
						}),
					);
				} catch (error) {
					message.destroy();
					reject(error);
				}
			},
		);
		const onAbort = () => {
			req.destroy(Object.assign(new Error("aborted"), { name: "AbortError" }));
		};
		if (init.signal) {
			if (init.signal.aborted) {
				onAbort();
			} else {
				init.signal.addEventListener("abort", onAbort, { once: true });
				req.on("close", () => init.signal?.removeEventListener("abort", onAbort));
			}
		}
		req.on("error", reject);
		req.end();
	});
}
