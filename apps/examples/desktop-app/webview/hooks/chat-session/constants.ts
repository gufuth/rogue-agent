import { CLINE_DEFAULT_MODEL_ID } from "@cline/shared/browser";
import type { ChatSessionConfig } from "@/lib/chat-schema";
import {
	getDefaultProfile,
	OPENROUTER_PROVIDER_ID,
	resolveNewSessionModel,
} from "@/lib/model-profiles";
import {
	type ExecutionTarget,
	readExecutionTargetFromWindow,
	readModelSelectionStorageFromWindow,
} from "@/lib/model-selection";
import { routingSettingsStore } from "@/lib/routing/settings-store";
import { autoApproveToolsForNewSession } from "@/lib/tool-approval-setting";
import {
	LOCAL_WORKSPACE_ENVIRONMENT_ID,
	readWorkspaceSelectionFromWindow,
} from "@/lib/workspace-paths";

export const CHAT_TRANSPORT_UNAVAILABLE_MESSAGE =
	"Chat connection is unavailable. Reopen the app window to restore realtime chat.";
export const CHAT_WS_ENDPOINT_RETRY_ATTEMPTS = 60;
export const CHAT_WS_ENDPOINT_RETRY_DELAY_MS = 100;
export const CHAT_WS_RECONNECT_BASE_DELAY_MS = 300;
export const CHAT_WS_RECONNECT_MAX_DELAY_MS = 3000;
export const CHAT_WS_REQUEST_TIMEOUT_MS = 120000;
export { OAUTH_PROVIDER_IDS as OAUTH_MANAGED_PROVIDERS } from "@/lib/provider-connection";

export const DEFAULT_CHAT_CONFIG: ChatSessionConfig = {
	sessionId: undefined,
	executionTarget: "local",
	repoUrl: undefined,
	workspaceRoot: "",
	cwd: "",
	environmentId: LOCAL_WORKSPACE_ENVIRONMENT_ID,
	// New sessions start on OpenRouter with the default profile (DeepSeek Flash) (model directive).
	provider: OPENROUTER_PROVIDER_ID,
	model: getDefaultProfile().openRouterModelId,
	apiKey: process.env.CLINE_API_KEY || "",
	mode: "act",
	systemPrompt: undefined,
	maxIterations: undefined,
	thinking: undefined,
	reasoningEffort: undefined,
	enableTools: true,
	autoApproveTools: true,
	missionStepInterval: undefined,
	missionTimeIntervalMs: undefined,
};

export function getInitialChatConfig(
	environmentId: string,
	options?: { executionTarget?: ExecutionTarget },
): ChatSessionConfig {
	const workspaceSelection = readWorkspaceSelectionFromWindow(environmentId);
	// New sessions start on the application default, never on the last pick.
	const resolved = resolveNewSessionModel({
		appDefaultProfileId: routingSettingsStore.get().appDefaultProfileId,
	});
	const provider = resolved.provider;
	const model = resolved.model;

	const local: ChatSessionConfig = {
		...DEFAULT_CHAT_CONFIG,
		environmentId,
		provider,
		model,
		workspaceRoot: workspaceSelection.lastWorkspace,
		cwd: workspaceSelection.lastWorkspace,
		// Settings > General "Ask before running commands and edits".
		autoApproveTools: autoApproveToolsForNewSession(),
	};
	// Cloud preferences apply only to the local environment.
	const executionTarget =
		options?.executionTarget ??
		(environmentId === LOCAL_WORKSPACE_ENVIRONMENT_ID
			? readExecutionTargetFromWindow()
			: "local");
	if (executionTarget !== "cloud") {
		return local;
	}
	return {
		...local,
		executionTarget: "cloud",
		// Cloud sessions run on the Cline service catalog, not OpenRouter.
		provider: "cline",
		model:
			readModelSelectionStorageFromWindow("cloud").lastModelByProvider.cline ||
			CLINE_DEFAULT_MODEL_ID,
		workspaceRoot: "",
		cwd: "",
	};
}
