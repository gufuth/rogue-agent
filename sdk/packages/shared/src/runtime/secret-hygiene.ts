/**
 * Keeping provider keys out of places they do not belong:
 *
 * - `withoutProviderKeys` removes model-provider API key variables from the
 *   environment handed to commands the agent runs, so a command (or a model
 *   told to print its environment) cannot read them.
 * - `redactSecretText` masks key-shaped strings before a transcript or log
 *   line is written to disk.
 *
 * Redaction here is high-confidence only: vendor key prefixes, bearer
 * tokens, private-key blocks, JWTs, and assignments to the provider key
 * variable names below. It does not mask generic `password=` text, because
 * transcripts hold source code where that pattern is ordinary.
 */

/**
 * Environment variables that hold model-provider API keys. Cloud credentials
 * (AWS_*, GOOGLE_APPLICATION_CREDENTIALS, AZURE_* other than the OpenAI key)
 * are left alone: users run cloud CLIs through the agent on purpose, and
 * removing those would break that without a way to opt back in.
 */
export const PROVIDER_KEY_ENV_NAMES: readonly string[] = [
	"OPENROUTER_API_KEY",
	"ANTHROPIC_API_KEY",
	"OPENAI_API_KEY",
	"GEMINI_API_KEY",
	"GOOGLE_API_KEY",
	"GOOGLE_GENERATIVE_AI_API_KEY",
	"MISTRAL_API_KEY",
	"GROQ_API_KEY",
	"XAI_API_KEY",
	"DEEPSEEK_API_KEY",
	"TOGETHER_API_KEY",
	"FIREWORKS_API_KEY",
	"PERPLEXITY_API_KEY",
	"COHERE_API_KEY",
	"CEREBRAS_API_KEY",
	"MOONSHOT_API_KEY",
	"DASHSCOPE_API_KEY",
	"AZURE_OPENAI_API_KEY",
	"CLINE_API_KEY",
];

const PROVIDER_KEY_SET = new Set(
	PROVIDER_KEY_ENV_NAMES.map((name) => name.toUpperCase()),
);

/** True for a provider key variable name, in any letter case (Windows env names are case-insensitive). */
export function isProviderKeyEnvName(name: string): boolean {
	return PROVIDER_KEY_SET.has(name.toUpperCase());
}

/** A copy of `env` without provider key variables. */
export function withoutProviderKeys<T extends Record<string, string | undefined>>(
	env: T,
): T {
	const out: Record<string, string | undefined> = {};
	for (const [name, value] of Object.entries(env)) {
		if (!isProviderKeyEnvName(name)) out[name] = value;
	}
	return out as T;
}

export const SECRET_MASK = "[REDACTED]";

const SECRET_PATTERNS: RegExp[] = [
	/\bsk-or-v1-[A-Za-z0-9_-]{8,}/g,
	/\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}/g,
	/\b(?:ghp|gho|ghs|ghu|github_pat)_[A-Za-z0-9_]{16,}/g,
	/\bAKIA[0-9A-Z]{16}\b/g,
	/\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
	/\bAIza[0-9A-Za-z_-]{30,}/g,
	/\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/gi,
	/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
	/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
	new RegExp(
		`\\b(${PROVIDER_KEY_ENV_NAMES.join("|")})(["']?\\s*[:=]\\s*["']?)[^\\s"',;}]{8,}`,
		"gi",
	),
];

/** Mask key-shaped strings. Cheap no-op for text with nothing to mask. */
export function redactSecretText(text: string): string {
	if (!text) return text;
	let out = text;
	for (const pattern of SECRET_PATTERNS) {
		pattern.lastIndex = 0;
		out = out.replace(pattern, (_match, name?: string, sep?: string) =>
			typeof name === "string" && typeof sep === "string"
				? `${name}${sep}${SECRET_MASK}`
				: SECRET_MASK,
		);
	}
	return out;
}
