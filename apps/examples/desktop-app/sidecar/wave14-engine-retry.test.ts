// Wave 14, item 42, adapted in wave 15 (A3): the Routing "Automatic retry"
// switch also controls the engine's own provider retry, live. The engine runs
// in a separate process, so the switch is now a settings file the engine reads
// at every request, not this process's environment variable.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { setEngineRetry } from "./provider-retry-default";

const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = () => {
	const d = mkdtempSync(join(tmpdir(), "rogue-retry-sc-"));
	dirs.push(d);
	return d;
};
const read = (d: string) =>
	JSON.parse(readFileSync(join(d, "engine-retry.json"), "utf8"));

describe("wave 15: live engine retry switch reaches the engine through a settings file", () => {
	it("on writes enabled true, off writes enabled false", () => {
		const dir = tmp();
		expect(setEngineRetry({ enabled: true }, dir)).toEqual({ enabled: true });
		expect(read(dir)).toEqual({ enabled: true });
		expect(setEngineRetry({ enabled: false }, dir)).toEqual({ enabled: false });
		expect(read(dir)).toEqual({ enabled: false });
	});
	it("does not change this process's environment", () => {
		const before = process.env.ROGUE_PROVIDER_ERROR_RETRY;
		setEngineRetry({ enabled: true }, tmp());
		expect(process.env.ROGUE_PROVIDER_ERROR_RETRY).toBe(before);
	});
	it("refuses anything that is not a yes or no, and writes nothing", () => {
		const dir = tmp();
		expect(() => setEngineRetry({ enabled: "yes" }, dir)).toThrow(/true or false/);
		expect(() => setEngineRetry(undefined, dir)).toThrow(/true or false/);
		expect(() => read(dir)).toThrow();
	});
});
