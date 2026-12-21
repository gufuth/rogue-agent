import { describe, expect, it } from "vitest";
import { describeRunFailure, formatRunError } from "./run-error";

describe("formatRunError", () => {
	it.each([
		"API key expired",
		"The run failed because the API key expired",
		"The run failed: Unauthorized",
	])("adds guidance exactly once for %s", (detail) => {
		const auth = { providerId: "openrouter" };
		const formatted = formatRunError(detail, "openrouter", auth);
		expect(formatted).toContain("Settings → Providers");
		expect(formatted.match(/The run failed/g)).toHaveLength(1);
		expect(formatRunError(formatted, "openrouter", auth)).toBe(formatted);
	});
	it.each(["User not found.", "The run failed: User not found."])(
		"turns OpenRouter's unknown-key body %s into plain key wording",
		(detail) => {
			const auth = { providerId: "openrouter" };
			const formatted = formatRunError(detail, "openrouter", auth);
			expect(formatted).not.toMatch(/user not found/i);
			expect(formatted).toContain("did not accept the API key");
			expect(formatted).toContain("Settings → Providers");
		},
	);
	it("reads the same for the saved error (no auth facts) and the live one, so only one shows", () => {
		// Live Build 25: the saved bubble had no providerAuth and said "Sign in
		// again using your provider's authentication method", the live error
		// said "Check your model connection", and both were shown.
		const live = formatRunError("User not found.", "openrouter", {
			providerId: "openrouter",
		});
		const saved = formatRunError("User not found.", "openrouter");
		expect(saved).toBe(live);
		expect(saved).not.toMatch(/Sign in again/);
		expect(formatRunError(live, "openrouter")).toBe(live);
	});
	it("gives a 500 with only 'Internal Server Error' a plain line, raw text under Details", () => {
		const failure = describeRunFailure("The run failed: Internal Server Error");
		expect(failure.message).toContain("had a problem on its side");
		expect(failure.details).toBe("Internal Server Error");
	});
	it("does not suggest changing credentials for a token limit", () => {
		expect(
			formatRunError("The run failed: maximum context tokens exceeded"),
		).not.toContain("Settings");
	});
});

it.each([
	"session expired",
	"not logged in",
	"Please /login",
	"Please authenticate",
])("preserves CLI guidance for %s", (detail) => {
	const auth = { providerId: "claude-code", localCli: { command: "claude" } };
	const text = formatRunError(detail, "claude-code", auth);
	expect(text).toContain("`claude` CLI");
	expect(text).not.toContain("Settings");
	expect(formatRunError(text, "claude-code", auth)).toBe(text);
});

it("uses neutral guidance when restored errors have no auth metadata", () => {
	const text = formatRunError("session expired", "claude-code");
	expect(text).toContain("your provider's authentication method");
	expect(text).not.toContain("Settings");
	expect(formatRunError(text, "claude-code")).toBe(text);
});

describe("describeRunFailure", () => {
  const raw =
    "The run failed: TypeError: The socket connection was closed unexpectedly. For more information, pass `verbose: true` in the second argument to fetch() (ECONNRESET)";

  it("turns the dropped-connection developer text into one plain sentence", () => {
    const out = describeRunFailure(raw);
    expect(out.message).toContain("connection to the model provider dropped");
    expect(out.message).toContain("send the message again");
    expect(out.message).not.toMatch(/verbose|fetch\(\)|TypeError|ECONNRESET/);
    expect(out.details).toContain("pass `verbose: true`");
    expect(out.details?.startsWith("The run failed")).toBe(false);
  });

  it.each([
    ["The run failed: 429 Too Many Requests", "limiting requests"],
    ["The run failed: 402 Payment Required", "out of credit"],
    ["The run failed: 503 Service Unavailable", "problem on its side"],
    ["The run failed: request timed out after 60000ms", "took too long"],
    ["The run failed: TypeError: x is not a function", "inside the app"],
    [
      "The run failed: Cannot connect to API: Unable to connect. Is the computer able to access the url?: TypeError: Unable to connect. Is the computer able to access the url? (ConnectionRefused)",
      "local model server is offline",
    ],
    [
      "Stopped because thinking exceeded the local reasoning budget without producing an answer.",
      "got stuck thinking",
    ],
    [
      "Stopped because the model repeated itself while thinking.",
      "got stuck thinking",
    ],
  ])("explains %s", (text, fragment) => {
    const out = describeRunFailure(text);
    expect(out.message).toContain(fragment);
    expect(out.details).toBeDefined();
  });

  it("leaves ordinary and credential messages alone", () => {
    expect(describeRunFailure("The run failed: Request failed")).toEqual({
      message: "The run failed: Request failed",
    });
    const cred = formatRunError("API key expired", "openrouter", {
      providerId: "openrouter",
    });
    expect(describeRunFailure(cred).details).toBeUndefined();
  });
});
