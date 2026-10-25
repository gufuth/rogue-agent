/**
 * Secret redaction for anything that leaves the live session: routing events,
 * handoff packages, diagnostics. Conservative on purpose: a false positive
 * hides a harmless string, a false negative leaks a key.
 */

const REDACTED = "[REDACTED]";

const PATTERNS: RegExp[] = [
	// OpenRouter and OpenAI-style keys.
	/\bsk-or-v1-[A-Za-z0-9_-]{8,}/g,
	/\bsk-[A-Za-z0-9_-]{16,}/g,
	// Other common vendor prefixes.
	/\b(?:ghp|gho|ghs|ghu|github_pat)_[A-Za-z0-9_]{16,}/g,
	/\bAKIA[0-9A-Z]{16}\b/g,
	/\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
	/\bAIza[0-9A-Za-z_-]{30,}/g,
	// Authorization headers and bearer tokens.
	/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
	/\bAuthorization["']?\s*[:=]\s*["']?[^\s"',}]{8,}/gi,
	// key=value / "key": "value" for secret-like names.
	/\b(?:api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|secret|password|passwd|client[_-]?secret)["']?\s*[:=]\s*["']?[^\s"',}&]{4,}/gi,
	// PEM blocks.
	/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
	// JWT-shaped tokens.
	/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
];

export function redactSecrets(text: string): string {
	let out = text;
	for (const pattern of PATTERNS) {
		out = out.replace(pattern, REDACTED);
	}
	return out;
}

const SECRET_KEY =
	/(?:api[_-]?key|token|secret|password|authorization|credential)/i;

/** Redacts string values everywhere and blanks values under secret-looking keys. */
export function redactDeep<T>(value: T, depth = 0): T {
	if (depth > 12) return REDACTED as unknown as T;
	if (typeof value === "string") return redactSecrets(value) as unknown as T;
	if (Array.isArray(value)) {
		return value.map((item) => redactDeep(item, depth + 1)) as unknown as T;
	}
	if (value && typeof value === "object") {
		const out: Record<string, unknown> = {};
		for (const [key, inner] of Object.entries(
			value as Record<string, unknown>,
		)) {
			out[key] =
				SECRET_KEY.test(key) && typeof inner === "string" && inner.length > 0
					? REDACTED
					: redactDeep(inner, depth + 1);
		}
		return out as T;
	}
	return value;
}

export function truncate(text: string, max: number): string {
	return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

export function safeText(text: string, max = 300): string {
	return truncate(redactSecrets(text).replace(/\s+/g, " ").trim(), max);
}
