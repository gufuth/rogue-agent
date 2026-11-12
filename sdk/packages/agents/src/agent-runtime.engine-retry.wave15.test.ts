import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
	AgentModel,
	AgentModelEvent,
	AgentModelRequest,
} from "@cline/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AgentRuntime } from "./index";

/**
 * Wave 15, item 3 (A3): the Routing "Automatic retry" switch reaches the engine
 * process through a settings file that the engine reads at every request.
 * Red first.
 */

class FailingThenOkModel implements AgentModel {
	calls = 0;
	async stream(_r: AgentModelRequest): Promise<AsyncIterable<AgentModelEvent>> {
		this.calls += 1;
		const first = this.calls === 1;
		return (async function* () {
			if (first) {
				yield { type: "finish", reason: "error", error: "Provider returned error" } as never;
				return;
			}
			yield { type: "text-delta", text: "ok" } as never;
			yield { type: "finish", reason: "stop" } as never;
		})();
	}
}

let dir: string;
const savedDataDir = process.env.CLINE_DATA_DIR;
const savedRetry = process.env.ROGUE_PROVIDER_ERROR_RETRY;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "rogue-retry-"));
	process.env.CLINE_DATA_DIR = dir;
	delete process.env.ROGUE_PROVIDER_ERROR_RETRY;
});
afterEach(() => {
	if (savedDataDir === undefined) delete process.env.CLINE_DATA_DIR;
	else process.env.CLINE_DATA_DIR = savedDataDir;
	if (savedRetry === undefined) delete process.env.ROGUE_PROVIDER_ERROR_RETRY;
	else process.env.ROGUE_PROVIDER_ERROR_RETRY = savedRetry;
	rmSync(dir, { recursive: true, force: true });
});

function setSetting(enabled: boolean) {
	mkdirSync(join(dir, "settings"), { recursive: true });
	writeFileSync(
		join(dir, "settings", "engine-retry.json"),
		JSON.stringify({ enabled }),
	);
}

describe("wave 15: the engine reads the retry switch at each request", () => {
	it("a switch turned on after the runtime was built is honoured by the next request", async () => {
		const model = new FailingThenOkModel();
		const runtime = new AgentRuntime({ model });
		setSetting(true);
		const result = await runtime.run("hi");
		expect(model.calls).toBeGreaterThan(1);
		expect(result.status).toBe("completed");
	});

	it("a switch turned off is honoured too, even if the environment says on", async () => {
		process.env.ROGUE_PROVIDER_ERROR_RETRY = "1";
		setSetting(false);
		const model = new FailingThenOkModel();
		const runtime = new AgentRuntime({ model });
		await runtime.run("hi");
		expect(model.calls).toBe(1);
	});
});
