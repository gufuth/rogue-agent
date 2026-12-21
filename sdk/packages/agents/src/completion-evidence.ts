import { findUnbackedActionClaim } from "./unbacked-action-claim";

export interface RunEvidenceLedger {
	editedFiles: Set<string>;
	verifiedAfterLastEdit: boolean;
	successfulEdits: number;
	successfulCommands: number;
}

export interface EvidenceCheckInput {
	ledger: RunEvidenceLedger;
	assistantText: string;
	submitInput?: { verified?: boolean; summary?: string };
	isPlanOnlyMode?: boolean;
}

export type EvidenceCheckResult =
	| { ok: true }
	| { ok: false; reason: string; notice: string; nudge: string };

const EDIT_TOOLS = new Set(["editor", "apply_patch", "write_file", "edit_file"]);
const COMMAND_TOOLS = new Set(["run_commands", "bash"]);
const READ_TOOLS = new Set(["read_files", "read_file"]);

const COMMAND_CLAIM_RE = /\b(?:ran|executed)\b/i;

export function createRunEvidenceLedger(): RunEvidenceLedger {
	return {
		editedFiles: new Set<string>(),
		verifiedAfterLastEdit: true,
		successfulEdits: 0,
		successfulCommands: 0,
	};
}

export function isToolOutputFailure(output: unknown): boolean {
	if (!output || typeof output !== "object") return false;
	if (Array.isArray(output)) {
		return output.length > 0 && output.some((item) => isToolOutputFailure(item));
	}
	const rec = output as Record<string, unknown>;
	return rec.success === false || rec.isError === true;
}

function normalizePathTail(filePath: string): string {
	return filePath.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
}

function extractEditedPaths(toolName: string, input: unknown): string[] {
	if (!input || typeof input !== "object") return [];
	const rec = input as Record<string, unknown>;
	if (typeof rec.path === "string" && rec.path.trim()) {
		return [rec.path.trim()];
	}
	if (toolName === "apply_patch") {
		const patchText =
			typeof rec.input === "string"
				? rec.input
				: typeof rec.patch === "string"
					? rec.patch
					: "";
		const paths: string[] = [];
		for (const match of patchText.matchAll(
			/^\*\*\*\s+(?:Update|Add|Delete)\s+File:\s+(.+)$/gm,
		)) {
			const p = match[1]?.trim();
			if (p) paths.push(p);
		}
		return paths;
	}
	return [];
}

export function extractReadPaths(input: unknown): string[] {
	if (typeof input === "string") return [input];
	if (Array.isArray(input)) {
		return input.flatMap((item) => extractReadPaths(item));
	}
	if (!input || typeof input !== "object") return [];
	const rec = input as Record<string, unknown>;
	if (typeof rec.path === "string") return [rec.path];
	if (Array.isArray(rec.files)) return extractReadPaths(rec.files);
	if (Array.isArray(rec.file_paths)) return extractReadPaths(rec.file_paths);
	if (Array.isArray(rec.paths)) return extractReadPaths(rec.paths);
	return [];
}

export function recordToolEvidence(
	ledger: RunEvidenceLedger,
	params: {
		toolName: string;
		input: unknown;
		output: unknown;
		isError: boolean;
	},
): void {
	const failed = params.isError || isToolOutputFailure(params.output);
	if (failed) return;

	if (EDIT_TOOLS.has(params.toolName)) {
		const paths = extractEditedPaths(params.toolName, params.input);
		for (const p of paths) ledger.editedFiles.add(p);
		if (paths.length === 0) ledger.editedFiles.add("(edited file)");
		ledger.successfulEdits += 1;
		ledger.verifiedAfterLastEdit = false;
		return;
	}

	if (COMMAND_TOOLS.has(params.toolName)) {
		ledger.successfulCommands += 1;
		if (ledger.editedFiles.size > 0) {
			ledger.verifiedAfterLastEdit = true;
		}
		return;
	}

	if (READ_TOOLS.has(params.toolName) && ledger.editedFiles.size > 0) {
		const readTargets = extractReadPaths(params.input).map(normalizePathTail);
		if (readTargets.length === 0) return;
		for (const edited of ledger.editedFiles) {
			const normEdited = normalizePathTail(edited);
			if (
				readTargets.some(
					(r) => r === normEdited || r.endsWith(`/${normEdited}`) || normEdited.endsWith(`/${r}`),
				)
			) {
				ledger.verifiedAfterLastEdit = true;
				break;
			}
		}
	}
}

export function evaluateCompletionEvidence(
	params: EvidenceCheckInput,
): EvidenceCheckResult {
	const { ledger, assistantText, submitInput, isPlanOnlyMode } = params;

	const combinedText = submitInput?.summary
		? `${assistantText}\n${submitInput.summary}`
		: assistantText;
	const claim = findUnbackedActionClaim(combinedText);
	if (claim) {
		const isCommandClaim = COMMAND_CLAIM_RE.test(claim);
		if (isCommandClaim && ledger.successfulCommands === 0) {
			return {
				ok: false,
				reason: "unbacked_command_claim",
				notice:
					"The model said it ran a command, but no command succeeded in this task. Asking it to run it or say so.",
				nudge:
					"You wrote that you ran a command or test, but no command succeeded in this task. Run it now, or say plainly that it has not been run.",
			};
		}
		if (!isCommandClaim && ledger.successfulEdits === 0) {
			return {
				ok: false,
				reason: "unbacked_edit_claim",
				notice:
					"The model said it made an edit, but no file edit succeeded in this task. Asking it to make the change or say so.",
				nudge:
					"You wrote that you edited or created a file, but no file edit succeeded in this task. Make the change now with a tool, or say plainly that it has not been done.",
			};
		}
	}

	if (
		!isPlanOnlyMode &&
		ledger.editedFiles.size > 0 &&
		(!ledger.verifiedAfterLastEdit || submitInput?.verified === false)
	) {
		const fileList = [...ledger.editedFiles].slice(0, 4).join(", ");
		return {
			ok: false,
			reason: "unverified_edits",
			notice:
				"Edits were made without a check or read-back afterwards. Asking for a quick verification before finishing.",
			nudge:
				`You edited ${fileList} without verifying the result after your last edit. Run the relevant check or read back the change before finishing, or say plainly why you could not verify.`,
		};
	}

	return { ok: true };
}
