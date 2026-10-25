/**
 * Rogue Agent cloud guard (single central switch).
 *
 * Rogue Agent talks only to the model provider the user chose (OpenRouter or a
 * user-added base URL) plus things the user starts by hand. Everything that
 * belongs to the upstream Cline cloud (account/credits, recommended-models and
 * connector feeds, PostHog feature flags and telemetry, the remote models.dev
 * catalog, the marketplace feed) is hard-off by default.
 *
 * One constant decides it: `ROGUE_OFFLINE_CLOUD`. It is ON unless the
 * environment sets it to 0/false/off. The guard is enforced at the two lowest
 * layers every HTTP client in the process goes through:
 *   1. `globalThis.fetch` (fetch, undici, bun, posthog-node, AI SDK), and
 *   2. `net.Socket.prototype.connect` (node:http/https/tls, OTEL exporters).
 * It is installed as a side effect of importing `@cline/shared` (node entry),
 * so the hub, CLI, sidecar and any worker thread all pick it up.
 *
 * Call sites that can tell cheaply also short-circuit with
 * `isOfflineCloudBlocked(url)` so they never build the request at all.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import net from "node:net";

export const ROGUE_OFFLINE_CLOUD_ENV = "ROGUE_OFFLINE_CLOUD";

/**
 * Hosts (and every subdomain of them) that must never be contacted while the
 * guard is on. `models.dev` can be reached only inside
 * `runUserInitiatedCatalogRefresh`.
 */
export const OFFLINE_CLOUD_BLOCKED_HOSTS: readonly string[] = [
	"cline.bot", // api., app., data., core-api.staging.int., staging-app.
	"cline.github.io", // marketplace catalog
	"models.dev", // remote model catalog (bundled snapshot is used instead)
	"api.workos.com", // Cline sign-in
	"posthog.com", // PostHog cloud (feature flags / telemetry)
	"sentry.io", // Sentry exporters
	"composio.dev", // connectors feed and logos
];

const USER_INITIATED_HOSTS: readonly string[] = ["models.dev"];

export class OfflineCloudBlockedError extends Error {
	readonly host: string;
	constructor(host: string) {
		super(
			`Rogue Agent blocked a connection to ${host}: cloud traffic is off (${ROGUE_OFFLINE_CLOUD_ENV}=0 turns the guard off).`,
		);
		this.name = "OfflineCloudBlockedError";
		this.host = host;
	}
}

/** True unless `ROGUE_OFFLINE_CLOUD` is explicitly 0 / false / off / no. */
export function isOfflineCloudEnabled(
	env: Partial<NodeJS.ProcessEnv> = typeof process === "undefined"
		? {}
		: process.env,
): boolean {
	const value = env[ROGUE_OFFLINE_CLOUD_ENV]?.trim().toLowerCase();
	return !(
		value === "0" ||
		value === "false" ||
		value === "off" ||
		value === "no"
	);
}

function hostMatches(host: string, list: readonly string[]): boolean {
	return list.some((entry) => host === entry || host.endsWith(`.${entry}`));
}

/** Pulls a lowercase hostname out of a URL, Request, URL-like string or bare host. */
export function extractHost(input: unknown): string | undefined {
	let raw: string | undefined;
	if (typeof input === "string") raw = input;
	else if (input instanceof URL) return input.hostname.toLowerCase();
	else if (input && typeof input === "object" && "url" in input) {
		const url = (input as { url?: unknown }).url;
		if (typeof url === "string") raw = url;
	}
	if (!raw) return undefined;
	const trimmed = raw.trim();
	try {
		const parsed = new URL(trimmed).hostname.toLowerCase();
		if (parsed) return parsed;
	} catch {
		// fall through to the bare-host form
	}
	// Bare host (socket connect) such as "api.cline.bot" or "api.cline.bot:443".
	const bare = trimmed.replace(/:\d+$/, "").toLowerCase();
	return /^[a-z0-9.-]+$/.test(bare) ? bare : undefined;
}

const userInitiated = new AsyncLocalStorage<true>();

/**
 * Lets an explicit, user-triggered "refresh model catalog" reach models.dev.
 * Only models.dev is unlocked; Cline hosts stay blocked.
 */
export function runUserInitiatedCatalogRefresh<T>(fn: () => T): T {
	return userInitiated.run(true, fn);
}

/** Whether the guard refuses this host right now. */
export function isOfflineCloudBlockedHost(
	host: string | undefined,
	env?: Partial<NodeJS.ProcessEnv>,
): boolean {
	if (!host || !isOfflineCloudEnabled(env)) return false;
	const normalized = host.toLowerCase();
	if (!hostMatches(normalized, OFFLINE_CLOUD_BLOCKED_HOSTS)) return false;
	if (
		userInitiated.getStore() &&
		hostMatches(normalized, USER_INITIATED_HOSTS)
	) {
		return false;
	}
	return true;
}

/** Whether the guard refuses this URL (string, URL or Request) right now. */
export function isOfflineCloudBlocked(
	input: unknown,
	env?: Partial<NodeJS.ProcessEnv>,
): boolean {
	return isOfflineCloudBlockedHost(extractHost(input), env);
}

/** Throws OfflineCloudBlockedError when the guard refuses the URL. */
export function assertCloudAllowed(input: unknown): void {
	const host = extractHost(input);
	if (isOfflineCloudBlockedHost(host)) {
		throw new OfflineCloudBlockedError(host as string);
	}
}

const INSTALLED = Symbol.for("rogue-agent.cloud-guard.installed");

type FetchFn = typeof fetch;

/** Wraps a fetch implementation so blocked hosts reject before any I/O. */
export function wrapFetchWithCloudGuard(inner: FetchFn): FetchFn {
	const guarded = ((input: Parameters<FetchFn>[0], init?: RequestInit) => {
		try {
			assertCloudAllowed(input);
		} catch (error) {
			return Promise.reject(error);
		}
		return inner(input, init);
	}) as FetchFn;
	// Keep static members (e.g. bun's fetch.preconnect) reachable.
	return Object.assign(guarded, inner);
}

/**
 * Installs the guard on this process. Idempotent. Returns true when it did
 * the install, false when it was already in place.
 */
export function installCloudGuard(): boolean {
	const g = globalThis as Record<symbol, unknown> & { fetch?: FetchFn };
	if (g[INSTALLED]) return false;
	g[INSTALLED] = true;

	if (typeof g.fetch === "function") {
		g.fetch = wrapFetchWithCloudGuard(g.fetch);
	}

	try {
		const proto = net.Socket.prototype as unknown as {
			connect: (...args: unknown[]) => unknown;
		};
		const originalConnect = proto.connect;
		proto.connect = function guardedConnect(
			this: net.Socket,
			...args: unknown[]
		) {
			// connect(options) | connect(port, host?) | connect(path), or the
			// pre-normalized [options, cb] array node's own net.connect passes.
			const first = Array.isArray(args[0]) ? args[0][0] : args[0];
			let host: unknown;
			if (first && typeof first === "object") {
				const options = first as { host?: unknown; servername?: unknown };
				host = options.host ?? options.servername;
			} else if (typeof args[1] === "string") {
				host = args[1];
			}
			if (typeof host === "string" && isOfflineCloudBlockedHost(host)) {
				const error = new OfflineCloudBlockedError(host);
				queueMicrotask(() => this.destroy(error));
				return this;
			}
			return originalConnect.apply(this, args);
		};
	} catch {
		// Runtimes without a patchable net.Socket (browser-style) rely on fetch only.
	}
	return true;
}
