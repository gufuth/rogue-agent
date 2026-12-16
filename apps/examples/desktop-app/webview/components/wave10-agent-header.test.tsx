// @vitest-environment jsdom
//
// Wave 10, item 10: a change that only removes lines still shows the diff button.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentHeader } from "@/components/agent-header";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	vi.restoreAllMocks();
});

describe("wave 10, item 10: deletion-only diffs keep their header button", () => {
	it("shows an enabled diff button when lines were only removed", async () => {
		const onOpenDiff = vi.fn();
		await act(async () => {
			root.render(
				<AgentHeader
					diff={{ additions: 0, deletions: 7 }}
					onOpenDiff={onOpenDiff}
					status="completed"
					title="A session"
				/>,
			);
		});
		const button = container.querySelector<HTMLButtonElement>("#changes-toggle");
		expect(button).not.toBeNull();
		expect(button?.disabled).toBe(false);
		await act(async () => button?.click());
		expect(onOpenDiff).toHaveBeenCalledOnce();
	});

	it("shows nothing when nothing changed", async () => {
		await act(async () => {
			root.render(
				<AgentHeader
					diff={{ additions: 0, deletions: 0 }}
					status="completed"
					title="A session"
				/>,
			);
		});
		expect(container.querySelector("#diff-stats")).toBeNull();
	});
});
