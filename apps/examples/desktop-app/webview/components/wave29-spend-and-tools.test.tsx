// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { SpendMeter } from "./routing-panel";
import { ToolTitle } from "./tool-title";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function mount(node: React.ReactNode) {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	await act(async () => root.render(node));
	return {
		container,
		unmount: async () => {
			await act(async () => root.unmount());
			container.remove();
		},
	};
}

// Wave 29, item 6: normal font and plain words in the top-bar spend readout.
describe("spend readout (wave 29)", () => {
	const spend = {
		todayUsd: 0.011,
		todayEstimatedUsd: 0,
		lifetimeUsd: 0.011,
		lifetimeEstimatedUsd: 0,
	} as never;

	it("uses the normal font and does not say OpenRouter", async () => {
		const { container, unmount } = await mount(
			<SpendMeter dailyLimitUsd={20} spend={spend} totalBudgetUsd={null} />,
		);
		const button = container.querySelector('[data-testid="spend-meter"]') as HTMLElement;
		expect(button.className).not.toContain("font-mono");
		expect(button.textContent).toContain("Spent today: $0.011 of $20");
		expect(button.textContent).not.toMatch(/OpenRouter/i);
		await unmount();
	});

	it("still says so when the figure is an estimate", async () => {
		const { container, unmount } = await mount(
			<SpendMeter
				dailyLimitUsd={20}
				spend={{ ...(spend as object), todayUsd: 0.011, todayEstimatedUsd: 0.011 } as never}
				totalBudgetUsd={null}
			/>,
		);
		const button = container.querySelector('[data-testid="spend-meter"]') as HTMLElement;
		expect(button.textContent).toMatch(/estimated/i);
		await unmount();
	});
});

// Wave 29, item 3: plain tool name big, code name small and on hover.
describe("tool title (wave 29)", () => {
	it("shows the plain name, with the code name small and as a tooltip", async () => {
		const { container, unmount } = await mount(<ToolTitle name="fetch_web_content" />);
		const heading = container.querySelector("h3") as HTMLElement;
		expect(heading.textContent).toContain("Read a web page");
		const code = container.querySelector("[data-testid='tool-code-name']") as HTMLElement;
		expect(code.textContent).toBe("fetch_web_content");
		expect(code.className).toContain("text-xs");
		expect(heading.getAttribute("title")).toBe("fetch_web_content");
		await unmount();
	});

	it("shows an unknown name as spaced words", async () => {
		const { container, unmount } = await mount(<ToolTitle name="do_the_thing" />);
		expect(container.textContent).toContain("Do the thing");
		await unmount();
	});
});
