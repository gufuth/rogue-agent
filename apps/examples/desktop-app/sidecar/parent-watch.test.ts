import { afterEach, describe, expect, it, vi } from "vitest";
import {
	isProcessAlive,
	shouldExitForParent,
	startParentWatch,
} from "./parent-watch";

describe("wave 20, item 3: the sidecar leaves when the app that started it is gone", () => {
	it("stays while the parent is alive", () => {
		expect(shouldExitForParent({ parentPid: 4000, parentAlive: true })).toBe(
			false,
		);
	});

	it("leaves when the parent is gone", () => {
		expect(shouldExitForParent({ parentPid: 4000, parentAlive: false })).toBe(
			true,
		);
	});

	it("never leaves when it has no real parent to watch (started by hand, pid 0 or 1)", () => {
		for (const parentPid of [0, 1, -1, Number.NaN, undefined]) {
			expect(shouldExitForParent({ parentPid, parentAlive: false })).toBe(false);
		}
	});

	it("reads 'no such process' as gone and 'not allowed' as still alive", () => {
		const gone = Object.assign(new Error("no"), { code: "ESRCH" });
		const denied = Object.assign(new Error("no"), { code: "EPERM" });
		expect(
			isProcessAlive(1, () => {
				throw gone;
			}),
		).toBe(false);
		expect(
			isProcessAlive(1, () => {
				throw denied;
			}),
		).toBe(true);
		expect(isProcessAlive(1, () => true)).toBe(true);
	});
});

describe("wave 20, item 3: the poll", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it("calls onParentGone once after the parent disappears, and not before", () => {
		vi.useFakeTimers();
		let alive = true;
		const onParentGone = vi.fn();
		const stop = startParentWatch({
			parentPid: 4000,
			intervalMs: 3000,
			isAlive: () => alive,
			onParentGone,
		});
		vi.advanceTimersByTime(9000);
		expect(onParentGone).not.toHaveBeenCalled();
		alive = false;
		vi.advanceTimersByTime(3000);
		expect(onParentGone).toHaveBeenCalledTimes(1);
		vi.advanceTimersByTime(30000);
		expect(onParentGone).toHaveBeenCalledTimes(1);
		stop();
	});

	it("does nothing at all when there is no parent to watch", () => {
		vi.useFakeTimers();
		const onParentGone = vi.fn();
		const stop = startParentWatch({
			parentPid: 1,
			intervalMs: 3000,
			isAlive: () => false,
			onParentGone,
		});
		vi.advanceTimersByTime(60000);
		expect(onParentGone).not.toHaveBeenCalled();
		stop();
	});
});
