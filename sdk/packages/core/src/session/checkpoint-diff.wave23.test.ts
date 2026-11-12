import { describe, expect, it } from "vitest";
import { mapWithLimit } from "./checkpoint-diff";

// Wave 23, item 4 (f27): comparing a checkpoint on a 6000-file turn started a
// git process and a file read for every changed file at once. The work must
// run a few at a time.
describe("mapWithLimit", () => {
	it("never runs more than the limit at once and keeps the order", async () => {
		let running = 0;
		let peak = 0;
		const items = Array.from({ length: 200 }, (_, i) => i);
		const out = await mapWithLimit(items, 8, async (n) => {
			running += 1;
			peak = Math.max(peak, running);
			await new Promise((r) => setTimeout(r, 1));
			running -= 1;
			return n * 2;
		});
		expect(peak).toBeLessThanOrEqual(8);
		expect(out).toEqual(items.map((n) => n * 2));
	});

	it("passes an error through", async () => {
		await expect(
			mapWithLimit([1, 2, 3], 2, async (n) => {
				if (n === 2) throw new Error("bad");
				return n;
			}),
		).rejects.toThrow("bad");
	});

	it("handles an empty list", async () => {
		expect(await mapWithLimit([], 4, async (n: number) => n)).toEqual([]);
	});
});
