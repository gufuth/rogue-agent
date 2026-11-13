import { describe, expect, it } from "vitest";
import { countMessagesAfter } from "./checkpoint-later-count";
import { checkRoutineTimeout } from "./routine-timeout";

// Wave 27, item 5: the restore warning counts what the person sees leave the
// chat, tool and error messages included.
describe("restore warning count (wave 27)", () => {
	const msg = (id: string, role: string) => ({ id, role }) as never;
	it("counts user, assistant, tool and error messages after the checkpoint prompt", () => {
		const messages = [
			msg("p", "user"),
			msg("a", "assistant"),
			msg("t", "tool"),
			msg("e", "error"),
			msg("u", "user"),
		];
		expect(countMessagesAfter(messages, "p")).toBe(4);
	});
	it("does not count the prompt itself, status notes, or an unknown id", () => {
		const messages = [msg("p", "user"), msg("s", "status"), msg("x", "system"), msg("t", "tool")];
		expect(countMessagesAfter(messages, "p")).toBe(1);
		expect(countMessagesAfter(messages, "nope")).toBe(0);
	});
});

// Wave 27, item 4: a typed timeout that is not a positive whole number is an
// error the person sees, never silently "no timeout".
describe("routine timeout field (wave 27)", () => {
	it("empty means no timeout", () => {
		expect(checkRoutineTimeout("")).toEqual({ ok: true, seconds: undefined });
		expect(checkRoutineTimeout("   ")).toEqual({ ok: true, seconds: undefined });
	});
	it("a positive whole number is kept", () => {
		expect(checkRoutineTimeout(" 300 ")).toEqual({ ok: true, seconds: 300 });
	});
	it("zero, negative, fractional and non-numeric values are rejected with a plain message", () => {
		for (const bad of ["0", "-5", "abc", "12abc", "1.5", "1e3", "NaN"]) {
			const r = checkRoutineTimeout(bad);
			expect(r.ok).toBe(false);
			if (!r.ok) expect(r.message).toMatch(/timeout/i);
		}
	});
});
