import { describe, expect, it, vi } from "vitest";
import { runTitleRename } from "./rename-title-flow";

describe("runTitleRename", () => {
	it("wave 30: reports the failure and still rejects so the editor stays open", async () => {
		const failure = new Error("disk full");
		const onFailure = vi.fn();
		await expect(
			runTitleRename(async () => {
				throw failure;
			}, onFailure),
		).rejects.toBe(failure);
		expect(onFailure).toHaveBeenCalledWith(failure);
	});

	it("does not report anything when the rename works", async () => {
		const onFailure = vi.fn();
		await runTitleRename(async () => {}, onFailure);
		expect(onFailure).not.toHaveBeenCalled();
	});
});
