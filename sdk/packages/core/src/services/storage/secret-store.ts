import { createRequire } from "node:module";

/**
 * Rogue Agent: credentials in providers.json are encrypted with Windows DPAPI
 * (current-user scope) instead of being stored as plaintext JSON.
 *
 * Stored form: `dpapi:v1:<base64 ciphertext>`. Plaintext values already on disk
 * are still read (migration) and are re-encrypted by the next write.
 *
 * Only active on Windows under Bun, which is the runtime of the shipped app
 * (bun:ffi calls crypt32.dll). Elsewhere, and when
 * ROGUE_AGENT_PLAINTEXT_SECRETS=1, values pass through unchanged.
 */

const PREFIX = "dpapi:v1:";
// Binds ciphertext to this app so another DPAPI caller running as the same
// user needs the entropy as well. It is not a secret.
const ENTROPY = Buffer.from("rogue-agent/provider-settings/v1", "utf8");

type FfiLib = {
	CryptProtectData: (...args: unknown[]) => number;
	CryptUnprotectData: (...args: unknown[]) => number;
};
type KernelLib = { LocalFree: (ptr: unknown) => unknown };
type BunFfi = {
	dlopen: (
		path: string,
		symbols: Record<string, unknown>,
	) => { symbols: unknown };
	FFIType: Record<string, unknown>;
	ptr: (buf: Buffer | Uint8Array) => number;
	toArrayBuffer: (ptr: number, offset: number, length: number) => ArrayBuffer;
};

let cached:
	| { crypt: FfiLib; kernel: KernelLib; ffi: BunFfi }
	| null
	| undefined;

export function isSecretProtectionActive(): boolean {
	return (
		process.platform === "win32" &&
		typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" &&
		process.env.ROGUE_AGENT_PLAINTEXT_SECRETS !== "1"
	);
}

function load() {
	if (cached !== undefined) return cached;
	try {
		const require = createRequire(import.meta.url);
		const ffi = require("bun:ffi") as BunFfi;
		const t = ffi.FFIType;
		const sig = {
			args: [t.ptr, t.ptr, t.ptr, t.ptr, t.ptr, t.u32, t.ptr],
			returns: t.i32,
		};
		const crypt = ffi.dlopen("crypt32.dll", {
			CryptProtectData: sig,
			CryptUnprotectData: sig,
		}).symbols as FfiLib;
		const kernel = ffi.dlopen("kernel32.dll", {
			LocalFree: { args: [t.ptr], returns: t.ptr },
		}).symbols as KernelLib;
		cached = { crypt, kernel, ffi };
	} catch {
		cached = null;
	}
	return cached;
}

function blob(ffi: BunFfi, data: Buffer): Buffer {
	// DATA_BLOB on x64: DWORD cbData; (4 bytes padding); BYTE* pbData.
	const b = Buffer.alloc(16);
	b.writeUInt32LE(data.length, 0);
	b.writeBigUInt64LE(BigInt(data.length ? ffi.ptr(data) : 0), 8);
	return b;
}

function callDpapi(op: "protect" | "unprotect", input: Buffer): Buffer {
	const api = load();
	if (!api) {
		throw new Error("Windows DPAPI is unavailable (bun:ffi failed to load)");
	}
	const { crypt, kernel, ffi } = api;
	const inBlob = blob(ffi, input);
	const entropyBlob = blob(ffi, ENTROPY);
	const outBlob = Buffer.alloc(16);
	const fn =
		op === "protect" ? crypt.CryptProtectData : crypt.CryptUnprotectData;
	const ok = fn(
		ffi.ptr(inBlob),
		null,
		ffi.ptr(entropyBlob),
		null,
		null,
		0x1, // CRYPTPROTECT_UI_FORBIDDEN
		ffi.ptr(outBlob),
	);
	if (!ok) {
		throw new Error(`DPAPI ${op} failed`);
	}
	const len = outBlob.readUInt32LE(0);
	const address = Number(outBlob.readBigUInt64LE(8));
	const result = Buffer.from(
		new Uint8Array(ffi.toArrayBuffer(address, 0, len)),
	);
	kernel.LocalFree(address);
	return result;
}

export function protectSecret(value: string | undefined): string | undefined {
	if (value === undefined || value === "" || !isSecretProtectionActive()) {
		return value;
	}
	if (value.startsWith(PREFIX)) return value;
	// Fail closed: never fall back to writing plaintext when protection is on.
	return (
		PREFIX + callDpapi("protect", Buffer.from(value, "utf8")).toString("base64")
	);
}

export function unprotectSecret(value: string | undefined): string | undefined {
	if (value === undefined || !value.startsWith(PREFIX)) {
		return value;
	}
	if (!isSecretProtectionActive()) {
		// Cannot decrypt here (other OS/runtime): treat as absent, never expose ciphertext as a key.
		return undefined;
	}
	try {
		return callDpapi(
			"unprotect",
			Buffer.from(value.slice(PREFIX.length), "base64"),
		).toString("utf8");
	} catch {
		// Different Windows user or machine, or a corrupted value: behave as "not set".
		return undefined;
	}
}

type Mapper = (value: string | undefined) => string | undefined;

function mapField<T extends object>(
	obj: T | undefined,
	key: keyof T,
	fn: Mapper,
) {
	if (!obj) return;
	const current = obj[key];
	if (typeof current === "string") {
		const next = fn(current);
		if (next === undefined) delete obj[key];
		else (obj as Record<keyof T, unknown>)[key] = next;
	}
}

/** Applies `fn` to every credential field in the stored provider state (mutates). */
export function mapStoredSecrets(state: unknown, fn: Mapper): void {
	const providers = (
		state as { providers?: Record<string, { settings?: Record<string, any> }> }
	)?.providers;
	if (!providers || typeof providers !== "object") return;
	for (const entry of Object.values(providers)) {
		const s = entry?.settings;
		if (!s) continue;
		mapField(s, "apiKey", fn);
		mapField(s.auth, "apiKey", fn);
		mapField(s.auth, "accessToken", fn);
		mapField(s.auth, "refreshToken", fn);
		mapField(s.aws, "accessKey", fn);
		mapField(s.aws, "secretKey", fn);
		mapField(s.aws, "sessionToken", fn);
		mapField(s.sap, "clientSecret", fn);
	}
}
