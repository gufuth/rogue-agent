// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { CheckpointRestoreDialog } from "./checkpoint-restore-dialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Wave 23, item 4 (f27): when the file check fails the message must say what
// to do next and why it may have happened, not only that Revert is off.
describe("failed file check says what to do (wave 23)", () => {
	it("names the likely cause and the way forward in plain words", async () => {
		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);
		await act(async () => {
			root.render(
				<CheckpointRestoreDialog
					laterMessageCount={2}
					onCancel={() => {}}
					onCompare={() => Promise.reject(new Error("boom"))}
					onConfirm={() => {}}
					runCount={1}
				/>,
			);
		});
		await act(async () => {
			await Promise.resolve();
			await Promise.resolve();
		});
		const text = document.body.textContent ?? "";
		expect(text).toMatch(/very large project|many files/i);
		expect(text).toMatch(/Try again/);
		expect(text).not.toContain("boom");
		await act(async () => root.unmount());
		container.remove();
	});
});
