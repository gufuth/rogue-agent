// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CheckpointRestoreDialog } from "./checkpoint-restore-dialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Wave 28 (f33): a slow file check must not look hung. After 5 seconds the
// dialog says it is still working because the project is large.
describe("slow file check says it is still working (wave 28)", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("shows plain 'Checking files...' at first and a still-checking line after 5 seconds", async () => {
		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);
		let finish: (value: { files: never[]; total: number }) => void = () => {};
		const pending = new Promise<{ files: never[]; total: number }>((resolve) => {
			finish = resolve;
		});
		await act(async () => {
			root.render(
				<CheckpointRestoreDialog
					laterMessageCount={1}
					onCancel={() => {}}
					onCompare={() => pending as never}
					onConfirm={() => {}}
					runCount={1}
				/>,
			);
		});
		expect(document.body.textContent).toContain("Checking files...");
		expect(document.body.textContent).not.toMatch(/Still checking/i);

		await act(async () => {
			vi.advanceTimersByTime(4000);
		});
		expect(document.body.textContent).not.toMatch(/Still checking/i);

		await act(async () => {
			vi.advanceTimersByTime(1500);
		});
		expect(document.body.textContent).toMatch(/Still checking/i);
		expect(document.body.textContent).toMatch(/large project/i);

		await act(async () => {
			finish({ files: [], total: 0 });
			await Promise.resolve();
		});
		expect(document.body.textContent).not.toMatch(/Still checking/i);
		expect(document.body.textContent).toContain("No files change");

		await act(async () => root.unmount());
		container.remove();
	});
});
