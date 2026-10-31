/**
 * Built-in Executor Implementations
 *
 * This module provides ready-to-use implementations of the tool executors
 * using Node.js built-in modules. These can be used directly or as references
 * for custom implementations.
 */

import type { ToolExecutors } from "../types";
import {
	type ApplyPatchExecutorOptions,
	createApplyPatchExecutor,
} from "./apply-patch";
import { createShellExecutor, type ShellExecutorOptions } from "./bash";
import {
	createBrowserExecutor,
	type BrowserExecutorOptions,
} from "./web-browser";
import { createEditorExecutor, type EditorExecutorOptions } from "./editor";
import {
	createFileReadExecutor,
	type FileReadExecutorOptions,
} from "./file-read";
import { createSearchExecutor, type SearchExecutorOptions } from "./search";
import {
	createWebFetchExecutor,
	type WebFetchExecutorOptions,
} from "./web-fetch";
import { WebSourceLedger } from "./web-safety";
import {
	createWebSearchExecutor,
	type WebSearchExecutorOptions,
} from "./web-search";

// Re-export individual executors and their options types
export {
	type ApplyPatchExecutorOptions,
	computePatchChanges,
	createApplyPatchExecutor,
	type PatchFileChange,
} from "./apply-patch";
export { PATCH_MARKERS, PatchActionType } from "./apply-patch-parser";
export {
	CommandExitError,
	CommandSpawnError,
	CommandTerminationError,
	createShellExecutor,
	type ShellExecutorOptions,
} from "./bash";
export { createEditorExecutor, type EditorExecutorOptions } from "./editor";
export {
	type BrowserExecutorOptions,
	createBrowserExecutor,
	findBrowserPath,
} from "./web-browser";
export {
	createFileReadExecutor,
	type FileReadExecutorOptions,
} from "./file-read";
export {
	RunCommandExecutionController,
	type RunningCommandRegistration,
} from "./run-command-execution-controller";
export { createSearchExecutor, type SearchExecutorOptions } from "./search";
export {
	createWebFetchExecutor,
	type WebFetchExecutorOptions,
} from "./web-fetch";
export { WebSourceLedger } from "./web-safety";
export {
	createWebSearchExecutor,
	readBraveApiKey,
	type WebSearchExecutorOptions,
	type WebSearchProvider,
} from "./web-search";
export {
	BRAVE_KEY_FILE,
	readWebSearchSettings,
	type SaveWebSearchSettingsInput,
	saveWebSearchSettings,
	validateSearxngUrl,
	WEB_SEARCH_SETTINGS_FILE,
	type WebSearchSettings,
	type WebSearchSettingsView,
} from "./web-search-settings";

/**
 * Options for creating default executors
 */
export interface DefaultExecutorsOptions {
	fileRead?: FileReadExecutorOptions;
	search?: SearchExecutorOptions;
	bash?: ShellExecutorOptions;
	webFetch?: WebFetchExecutorOptions;
	webSearch?: WebSearchExecutorOptions;
	browser?: BrowserExecutorOptions;
	applyPatch?: ApplyPatchExecutorOptions;
	editor?: EditorExecutorOptions;
}

/**
 * Create the default shell executor for the current platform.
 *
 * This is factored out from {@link createDefaultExecutors} so host integrations
 * can reuse the SDK's cross-platform shell selection while supplying their own
 * tool wrapper.
 */
export function createDefaultShellExecutor(options: ShellExecutorOptions = {}) {
	return createShellExecutor(options);
}

/**
 * Create all default executors with optional configuration
 *
 * @example
 * ```typescript
 * import { createDefaultTools, createDefaultExecutors } from "@cline/core"
 *
 * const executors = createDefaultExecutors({
 *   bash: { timeoutMs: 60000 },
 *   search: { maxResults: 50 },
 * })
 *
 * const tools = createDefaultTools({
 *   executors,
 *   cwd: "/path/to/project",
 * })
 * ```
 */
export function createDefaultExecutors(
	options: DefaultExecutorsOptions = {},
): ToolExecutors {
	// One ledger shared by fetch and search so a session has one source list.
	const sourceLedger =
		options.webFetch?.sourceLedger ??
		options.webSearch?.sourceLedger ??
		new WebSourceLedger();
	return {
		readFile: createFileReadExecutor(options.fileRead),
		search: createSearchExecutor(options.search),
		bash: createDefaultShellExecutor(options.bash),
		webFetch: createWebFetchExecutor({
			...options.webFetch,
			sourceLedger: options.webFetch?.sourceLedger ?? sourceLedger,
		}),
		webSearch: createWebSearchExecutor({
			...options.webSearch,
			sourceLedger: options.webSearch?.sourceLedger ?? sourceLedger,
		}),
		browser: createBrowserExecutor({
			...options.browser,
			sourceLedger: options.browser?.sourceLedger ?? sourceLedger,
		}),
		applyPatch: createApplyPatchExecutor(options.applyPatch),
		editor: createEditorExecutor(options.editor),
	};
}
