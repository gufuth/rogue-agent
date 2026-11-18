// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RunErrorText } from "./run-error-text";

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
});

describe("RunErrorText", () => {
	it("shows plain words first and the raw text only inside Details", async () => {
		await act(async () =>
			root.render(
				<RunErrorText text="The run failed: TypeError: The socket connection was closed unexpectedly. For more information, pass `verbose: true` in the second argument to fetch() (ECONNRESET)" />,
			),
		);
		const message = container.querySelector("[data-testid=run-error-message]");
		expect(message?.textContent).toContain("connection to the model provider dropped");
		expect(message?.textContent).not.toContain("verbose");
		const details = container.querySelector("details");
		expect(details?.open).toBe(false);
		expect(details?.textContent).toContain("verbose: true");
		expect(details?.querySelector("summary")?.textContent).toBe("Details");
	});

	it("renders an unrecognised error as before, with no Details", async () => {
		await act(async () => root.render(<RunErrorText text="The run failed: Request failed" />));
		expect(container.querySelector("[data-testid=run-error-message]")?.textContent).toBe(
			"The run failed: Request failed",
		);
		expect(container.querySelector("[data-testid=run-error-copy]")?.textContent).toBe(
			"Copy report",
		);
		expect(container.querySelector("details")).toBeNull();
	});
});
