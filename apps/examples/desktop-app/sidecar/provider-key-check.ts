/**
 * Checks a provider API key right after it is saved, so a typo shows up in
 * Settings instead of as a failed first chat (KNOWN_ISSUES 7).
 *
 * Only OpenRouter is checked: its `GET /api/v1/key` endpoint describes the
 * key and costs nothing. Other providers report `checked: false`.
 */

export type ProviderKeyCheck =
	| { checked: false }
	| { checked: true; ok: true; message: string }
	| {
			checked: true;
			ok: false;
			/** true only when OpenRouter answered 401. Everything else is "could not check". */
			rejected: boolean;
			message: string;
	  };

// Same wording as webview/lib/run-error.ts, so the key reads the same in
// Settings and in a failed chat.
export const BAD_KEY_MESSAGE =
	"The provider did not accept the API key. Check the API key in Settings → Providers.";

const OPENROUTER_KEY_URL = "https://openrouter.ai/api/v1/key";

type FetchLike = (
	url: string,
	init: { headers: Record<string, string>; signal?: AbortSignal },
) => Promise<{ status: number; json(): Promise<unknown> }>;

export async function checkProviderKey(
	providerId: string,
	apiKey: string,
	fetchImpl: FetchLike = fetch as unknown as FetchLike,
	timeoutMs = 10_000,
): Promise<ProviderKeyCheck> {
	if (providerId !== "openrouter") return { checked: false };
	const key = apiKey.trim();
	if (!key) {
		return {
			checked: true,
			ok: false,
			rejected: false,
			message: "No key entered.",
		};
	}
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	try {
		const response = await fetchImpl(OPENROUTER_KEY_URL, {
			headers: { Authorization: `Bearer ${key}` },
			signal: controller.signal,
		});
		if (response.status === 200) {
			let remaining = "";
			try {
				const body = (await response.json()) as {
					data?: { limit_remaining?: unknown; limit?: unknown };
				};
				const left = body?.data?.limit_remaining;
				if (body?.data && body.data.limit === null) {
						remaining =
							" This key has no spending limit. Set a daily limit on it at openrouter.ai/settings/keys so a runaway task cannot spend freely.";
					} else if (typeof left === "number" && Number.isFinite(left)) {
					remaining = ` This key has $${left.toFixed(2)} of its limit left.`;
				}
			} catch {
				// The status alone answers the question.
			}
			return {
				checked: true,
				ok: true,
				message: `Key works.${remaining}`,
			};
		}
		// Only the status decides. 401 is the one answer that means the key is wrong.
		if (response.status === 401) {
			return {
				checked: true,
				ok: false,
				rejected: true,
				message: BAD_KEY_MESSAGE,
			};
		}
		if (response.status === 429) {
			return {
				checked: true,
				ok: false,
				rejected: false,
				message:
					"OpenRouter is rate limiting right now, so the key could not be checked. It is saved; try a chat.",
			};
		}
		return {
			checked: true,
			ok: false,
			rejected: false,
			message: `OpenRouter answered with error ${response.status}, so the key could not be checked. It is saved.`,
		};
	} catch {
		return {
			checked: true,
			ok: false,
			rejected: false,
			message: controller.signal.aborted
				? "OpenRouter did not answer in time, so the key could not be checked. It is saved."
				: "Could not reach OpenRouter to check the key. It is saved; check your connection.",
		};
	} finally {
		clearTimeout(timer);
	}
}
