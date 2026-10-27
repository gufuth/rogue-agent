import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The webview opens live voice sockets itself (webview/lib/streaming-transcription.ts),
// so connect-src must name each streaming voice host exactly, and nothing wider.

const appRoot = join(__dirname, "..");
const sdkRoot = join(appRoot, "..", "..", "..", "sdk", "packages", "llms", "src");

const VOICE_HOST_BY_TRANSPORT: Record<string, string> = {
	"openai-native": "wss://api.openai.com",
	"vercel-ai-gateway": "wss://ai-gateway.vercel.sh",
	elevenlabs: "wss://api.elevenlabs.io",
};

function connectSrc(): string[] {
	const conf = JSON.parse(
		readFileSync(join(appRoot, "src-tauri", "tauri.conf.json"), "utf8"),
	) as { app: { security: { csp: Record<string, string> } } };
	return conf.app.security.csp["connect-src"].split(/\s+/).filter(Boolean);
}

function streamingTransports(): string[] {
	const source = readFileSync(
		join(sdkRoot, "providers", "model-operations.ts"),
		"utf8",
	);
	const block = source.slice(
		source.indexOf("BUILTIN_TRANSCRIPTION_TRANSPORTS = {"),
		source.indexOf("} as const satisfies"),
	);
	const found: string[] = [];
	for (const match of block.matchAll(
		/^\t"?([a-z0-9-]+)"?: \{[^}]*?modes: \[([^\]]*)\]/gms,
	)) {
		if (match[2].includes('"streaming"')) found.push(match[1]);
	}
	return found.sort();
}

describe("webview CSP connect-src", () => {
	it("lists one wss host for every streaming voice transport the SDK offers", () => {
		expect(streamingTransports()).toEqual(
			Object.keys(VOICE_HOST_BY_TRANSPORT).sort(),
		);
		const sources = connectSrc();
		for (const host of Object.values(VOICE_HOST_BY_TRANSPORT)) {
			expect(sources).toContain(host);
		}
	});

	it("matches the SDK's default voice hosts", () => {
		const source = readFileSync(join(sdkRoot, "transcription.ts"), "utf8");
		for (const host of Object.values(VOICE_HOST_BY_TRANSPORT)) {
			expect(source).toContain(host.replace("wss://", "https://"));
		}
	});

	it("allows no remote http(s), no wildcard host and no bare scheme", () => {
		const local = /^(https?|wss?):\/\/(127\.0\.0\.1|localhost)(:\*)?$/;
		for (const source of connectSrc()) {
			if (["'self'", "ipc:", "http://ipc.localhost"].includes(source)) continue;
			if (local.test(source)) continue;
			expect(source, source).toMatch(/^wss:\/\/[a-z0-9.-]+$/);
			expect(source).not.toContain("*");
		}
		expect(connectSrc()).not.toContain("wss:");
		expect(connectSrc()).not.toContain("https:");
	});

	it("keeps remote hosts out of every other directive", () => {
		const conf = JSON.parse(
			readFileSync(join(appRoot, "src-tauri", "tauri.conf.json"), "utf8"),
		) as { app: { security: { csp: Record<string, string> } } };
		for (const [name, value] of Object.entries(conf.app.security.csp)) {
			if (name === "connect-src") continue;
			expect(value, name).not.toMatch(/wss:\/\/|https:\/\/(?!asset)/);
		}
	});
});
