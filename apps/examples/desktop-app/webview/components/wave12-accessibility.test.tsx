// @vitest-environment jsdom
//
// Wave 12, item 1: keyboard and screen-reader use of the settings controls.
// Radio groups answer arrow keys, provider fields have names tied to their
// inputs, pickers close on Escape and hand focus back, and chat text follows
// the app zoom.

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QualityPicker } from "@/components/quality-picker";
import { ProjectTools } from "@/components/project-tools";
import { AddProviderContent } from "@/components/views/settings/add-provider";
import { ConfigFieldRow } from "@/components/views/settings/provider-list-view";
import { CheckpointRestoreDialog } from "@/components/views/chat/checkpoint-restore-dialog";
import { WelcomeWorkspaceControls } from "@/components/views/chat/welcome-workspace-controls";
import { resetGuardedStorageMemoryForTests } from "@/lib/guarded-storage";

const desktopMocks = vi.hoisted(() => ({
	invoke: vi.fn(),
	subscribe: vi.fn(() => () => undefined),
	subscribeTransportState: vi.fn(() => () => undefined),
	isTauriAvailable: vi.fn(() => false),
	openExternalUrl: vi.fn(),
}));
vi.mock("@/lib/desktop-client", () => ({
	desktopClient: desktopMocks,
	isTauriAvailable: desktopMocks.isTauriAvailable,
	openExternalUrl: desktopMocks.openExternalUrl,
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	vi.stubGlobal(
		"ResizeObserver",
		class {
			observe() {}
			unobserve() {}
			disconnect() {}
		},
	);
	Element.prototype.scrollIntoView = vi.fn();
	if (typeof window.localStorage?.clear !== "function") {
		Object.defineProperty(window, "localStorage", {
			configurable: true,
			value: window.sessionStorage,
		});
	}
	window.localStorage.clear();
	resetGuardedStorageMemoryForTests();
	desktopMocks.invoke.mockReset();
	desktopMocks.invoke.mockImplementation(async (command: string) => {
		if (command === "get_access_settings" || command === "set_access_settings") {
			return { mode: "ask" };
		}
		return [];
	});
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	vi.unstubAllGlobals();
});

function radios(): HTMLElement[] {
	return Array.from(document.body.querySelectorAll<HTMLElement>('[role="radio"]'));
}

async function press(el: Element, key: string) {
	await act(async () => {
		el.dispatchEvent(
			new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
		);
	});
}

describe("radio groups answer arrow keys", () => {
	it("Quality: one Tab stop, arrows move and choose, Home and End jump", async () => {
		await act(async () => root.render(<QualityPicker />));
		const all = radios();
		expect(all.length).toBeGreaterThanOrEqual(3);
		expect(all.filter((r) => r.tabIndex === 0)).toHaveLength(1);
		const selected = all.findIndex(
			(r) => r.getAttribute("aria-checked") === "true",
		);
		const start = selected >= 0 ? selected : 0;
		all[start].focus();
		await press(all[start], "ArrowRight");
		const next = (start + 1) % all.length;
		expect(document.activeElement).toBe(radios()[next]);
		expect(radios()[next].getAttribute("aria-checked")).toBe("true");
		await press(radios()[next], "End");
		expect(document.activeElement).toBe(radios()[all.length - 1]);
		await press(radios()[all.length - 1], "Home");
		expect(document.activeElement).toBe(radios()[0]);
	});

	it("Trust level: arrows move focus and choose the next level", async () => {
		await act(async () => {
			root.render(
				<ProjectTools onClose={vi.fn()} projectLabel="app" tool="trust" />,
			);
		});
		const all = radios();
		expect(all.length).toBeGreaterThanOrEqual(2);
		expect(all.filter((r) => r.tabIndex === 0)).toHaveLength(1);
		all[0].focus();
		await press(all[0], "ArrowDown");
		expect(document.activeElement).toBe(radios()[1]);
		await press(radios()[1], "ArrowUp");
		expect(document.activeElement).toBe(radios()[0]);
	});

	it("Restore dialog: arrows move among the four modes", async () => {
		await act(async () => {
			root.render(
				<CheckpointRestoreDialog
					laterMessageCount={2}
					onCancel={vi.fn()}
					onConfirm={vi.fn()}
					open
					runCount={1}
				/>,
			);
		});
		const all = Array.from(
			document.body.querySelectorAll<HTMLElement>('[role="radio"]'),
		);
		expect(all).toHaveLength(4);
		expect(all.filter((r) => r.tabIndex === 0)).toHaveLength(1);
		const from = all[0];
		from.focus();
		await press(from, "ArrowRight");
		const after = Array.from(
			document.body.querySelectorAll<HTMLElement>('[role="radio"]'),
		);
		expect(document.activeElement).toBe(after[1]);
		expect(after[1].getAttribute("aria-checked")).toBe("true");
	});
});

describe("provider fields have names", () => {
	it("every field in Add provider has an accessible name and linked help", async () => {
		await act(async () => {
			root.render(
				<AddProviderContent
					existingProviderIds={[]}
					onBack={vi.fn()}
					onSave={vi.fn(async () => undefined)}
				/>,
			);
		});
		const fields = Array.from(
			container.querySelectorAll<HTMLElement>("input, select, textarea"),
		).filter((el) => (el as HTMLInputElement).type !== "hidden");
		expect(fields.length).toBeGreaterThanOrEqual(6);
		const unnamed = fields.filter((el) => {
			const labelled = el.getAttribute("aria-label");
			const byId = el.getAttribute("aria-labelledby");
			const forLabel =
				el.id && container.querySelector(`label[for="${el.id}"]`);
			return !(labelled || byId || forLabel);
		});
		expect(
			unnamed.map(
				(el) => el.getAttribute("placeholder") ?? el.tagName.toLowerCase(),
			),
		).toEqual([]);
		const ids = fields.map((el) => el.id).filter(Boolean);
		expect(new Set(ids).size).toBe(ids.length);
	});

	it("a duplicate provider id is announced on the field itself", async () => {
		await act(async () => {
			root.render(
				<AddProviderContent
					existingProviderIds={["taken"]}
					onBack={vi.fn()}
					onSave={vi.fn(async () => undefined)}
				/>,
			);
		});
		const idField = container.querySelector<HTMLInputElement>(
			"input:not([type]), input[type='text']",
		);
		expect(idField).not.toBeNull();
		await act(async () => {
			const setter = Object.getOwnPropertyDescriptor(
				HTMLInputElement.prototype,
				"value",
			)?.set;
			setter?.call(idField, "taken");
			idField?.dispatchEvent(new Event("input", { bubbles: true }));
		});
		// The field points at its own error text when there is one.
		const described = idField?.getAttribute("aria-describedby");
		const invalid = idField?.getAttribute("aria-invalid");
		expect(described !== null || invalid !== null).toBe(true);
	});
});

describe("provider settings fields have names", () => {
	const provider = {
		id: "acme",
		name: "Acme",
		models: null,
		color: "#000",
		letter: "A",
		enabled: true,
	} as never;
	const render = async (field: never) =>
		act(async () => {
			root.render(
				<ConfigFieldRow
					field={field}
					onCommit={vi.fn()}
					onDraftChange={vi.fn()}
					onToggleShown={vi.fn()}
					provider={provider}
					shown={false}
					value={undefined}
				/>,
			);
		});

	it("a text field is named by its label and described by its help text", async () => {
		await render({
			path: "baseUrl",
			label: "Base URL",
			type: "url",
			description: "Where requests are sent.",
		} as never);
		const input = container.querySelector("input") as HTMLInputElement;
		const label = document.getElementById(
			input.getAttribute("aria-labelledby") ?? "",
		);
		expect(label?.textContent).toBe("Base URL");
		const help = document.getElementById(
			input.getAttribute("aria-describedby") ?? "",
		);
		expect(help?.textContent).toBe("Where requests are sent.");
	});

	it("a select is named by its label too", async () => {
		await render({
			path: "region",
			label: "Region",
			type: "select",
			options: [{ label: "EU", value: "eu" }],
		} as never);
		const select = container.querySelector("select") as HTMLSelectElement;
		const label = document.getElementById(
			select.getAttribute("aria-labelledby") ?? "",
		);
		expect(label?.textContent).toBe("Region");
	});
});

describe("pickers close on Escape and give focus back", () => {
	it("the workspace controls close their menu on Escape and refocus the button", async () => {
		await act(async () => {
			root.render(
				<WelcomeWorkspaceControls
					cloudBranch="main"
					cloudEnabled={false}
					currentBranch="main"
					executionTarget="local"
					onCloudBranchChange={vi.fn()}
					onListCloudBranches={vi.fn()}
					onListCloudRepositories={vi.fn()}
					onListGitBranches={vi.fn(async () => ({ branches: ["main"] }) as never)}
					onOpenExternalUrl={vi.fn()}
					onPickWorkspaceDirectory={vi.fn(async () => null)}
					onRefreshWorkspaces={vi.fn(async () => undefined)}
					onRepoUrlChange={vi.fn()}
					onSelectChat={vi.fn()}
					onSignIn={vi.fn()}
					onSwitchGitBranch={vi.fn(async () => true as never)}
					onSwitchWorkspace={vi.fn(async () => true)}
					repoUrl=""
					signedIn={false}
					signingIn={false}
					workspaceRoot="C:/work/app"
					workspaces={["C:/work/app", "C:/work/other"]}
				/>,
			);
		});
		const trigger = container.querySelector<HTMLElement>(
			'[aria-haspopup="menu"]',
		);
		expect(trigger).not.toBeNull();
		await act(async () => trigger?.click());
		expect(
			container.querySelector('[aria-haspopup][aria-expanded="true"]'),
		).not.toBeNull();
		await press(document.body, "Escape");
		expect(
			container.querySelector('[aria-haspopup][aria-expanded="true"]'),
		).toBeNull();
		expect(document.activeElement).toBe(trigger);
	});
});

describe("chat text follows the app zoom", () => {
	const css = readFileSync(
		join(__dirname, "..", "app", "calm-tokens.css"),
		"utf8",
	);

	it("calm-tokens.css sets no fixed pixel font sizes", () => {
		const fixed = css.match(/font-size:\s*[\d.]+px/g) ?? [];
		expect(fixed).toEqual([]);
	});

	it("the scale unit makes 13px at the 15px default grow to 17.33px at the 20px maximum", () => {
		const unit = css.match(/--calm-u:\s*calc\(1rem\s*\/\s*15\)/);
		expect(unit).not.toBeNull();
		const at = (rootPx: number, n: number) => n * (rootPx / 15);
		expect(at(15, 13)).toBe(13);
		expect(at(20, 13)).toBeCloseTo(17.33, 1);
	});

	it("message components use the scale, not fixed pixel text sizes", () => {
		const dir = join(__dirname, "views", "chat", "messages");
		const offenders: string[] = [];
		for (const name of readdirSync(dir)) {
			if (!name.endsWith(".tsx") || name.includes(".test.")) continue;
			const text = readFileSync(join(dir, name), "utf8");
			for (const hit of text.match(/text-\[\d+(\.\d+)?px\]/g) ?? []) {
				offenders.push(`${name}: ${hit}`);
			}
		}
		expect(offenders).toEqual([]);
	});
});
