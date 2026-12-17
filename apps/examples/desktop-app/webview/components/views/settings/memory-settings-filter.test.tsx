// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemorySettings } from "./memory-settings";

const mockInvoke = vi.fn();

vi.mock("@/lib/desktop-client", () => ({
	desktopClient: {
		invoke: (...args: unknown[]) => mockInvoke(...args),
	},
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	vi.clearAllMocks();
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => {
		root.unmount();
	});
	container.remove();
});

describe("MemorySettings search and Markdown export", () => {
	it("filters memory notes by keyword and exports Markdown", async () => {
		mockInvoke.mockResolvedValueOnce({
			enabled: true,
			about: {
				corrupt: false,
				items: [
					{
						id: "m1",
						text: "Prefers plain English explanations",
						saved_at: Date.now(),
						source: "told",
						kind: "preference",
						pinned: true,
					},
					{
						id: "m2",
						text: "Uses Windows 11 with 64GB RAM",
						saved_at: Date.now(),
						source: "inferred",
						kind: "environment",
						pinned: false,
					},
				],
			},
			projects: [],
			inUse: { used: 2, total: 2 },
		});

		const createObjectURL = vi.fn(() => "blob:mock-md");
		const revokeObjectURL = vi.fn();
		Object.defineProperty(URL, "createObjectURL", { value: createObjectURL, configurable: true });
		Object.defineProperty(URL, "revokeObjectURL", { value: revokeObjectURL, configurable: true });

		await act(async () => {
			root.render(<MemorySettings />);
		});

		expect(container.textContent).toContain("Prefers plain English explanations");

		const input = container.querySelector('[data-testid="memory-search-input"]') as HTMLInputElement;
		expect(input).toBeTruthy();

		await act(async () => {
			const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
			setter?.call(input, "Windows");
			input.dispatchEvent(new Event("input", { bubbles: true }));
			input.dispatchEvent(new Event("change", { bubbles: true }));
		});

		expect(container.textContent).not.toContain("Prefers plain English explanations");
		expect(container.textContent).toContain("Uses Windows 11 with 64GB RAM");

		const mdBtn = container.querySelector('[data-testid="memory-export-md"]') as HTMLButtonElement;
		expect(mdBtn).toBeTruthy();
		await act(async () => {
			mdBtn.click();
		});
		expect(createObjectURL).toHaveBeenCalledTimes(1);
	});
});
