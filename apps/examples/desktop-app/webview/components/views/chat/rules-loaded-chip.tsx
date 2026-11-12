"use client";

import { FileText } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@/components/ui/popover";
import { desktopClient } from "@/lib/desktop-client";
import {
	describeLoadedRules,
	type LoadedRuleFile,
	rulesChipLabel,
	rulesWarnings,
} from "@/lib/rules-loaded";

type InstructionLists = {
	workspaceRoot?: string;
	rules?: { name: string; path: string; instructions: string }[];
};

/** Names the instruction files the agent reads in this workspace. */
export function RulesLoadedChip({ workspaceRoot = "" }: { workspaceRoot?: string }) {
	const [files, setFiles] = useState<LoadedRuleFile[] | null>(null);
	const [failed, setFailed] = useState(false);
	const [open, setOpen] = useState(false);
	// Answers for an earlier workspace are ignored.
	const requestId = useRef(0);

	// A list belongs to one workspace. Forget it when the chat's project changes.
	useEffect(() => {
		requestId.current += 1;
		setFiles(null);
		setFailed(false);
	}, [workspaceRoot]);

	const load = useCallback(async () => {
		const id = ++requestId.current;
		try {
			const response = await desktopClient.invoke<InstructionLists>(
				"list_user_instruction_configs",
				workspaceRoot ? { workspacePath: workspaceRoot } : undefined,
			);
			if (id !== requestId.current) return;
			setFiles(
				describeLoadedRules(response?.rules ?? [], response?.workspaceRoot ?? ""),
			);
			setFailed(false);
		} catch {
			if (id !== requestId.current) return;
			// Keep the last good list. "Could not read" is not "none found".
			setFailed(true);
		}
	}, [workspaceRoot]);

	// If the popover is open when the workspace changes, read the new project.
	useEffect(() => {
		if (open) void load();
	}, [open, load]);

	const label = files ? rulesChipLabel(files) : "Rules";
	const warnings = files ? rulesWarnings(files) : [];
	return (
		<Popover onOpenChange={setOpen} open={open}>
			<PopoverTrigger asChild>
				<Button
					aria-label="Rule files the agent reads"
					className="h-7 shrink-0 gap-1.5 px-1.5 text-xs text-muted-foreground opacity-65 hover:opacity-100 data-[state=open]:bg-surface-hover"
					data-testid="rules-loaded-chip"
					size="xs"
					type="button"
					variant="text"
				>
					<FileText className="size-3.5" />
					<span>{label}</span>
				</Button>
			</PopoverTrigger>
			<PopoverContent align="end" className="w-80 p-3 text-sm" side="top">
				<p className="mb-2 font-medium">Rule files for this chat's project</p>
				{failed ? (
					<div className="mb-2 flex items-center justify-between gap-2 text-amber-500">
						<span role="status">Could not read the rule files.</span>
						<Button onClick={() => void load()} size="xs" type="button" variant="outline">
							Retry
						</Button>
					</div>
				) : null}
				{files === null ? (
					failed ? null : <p className="text-muted-foreground">Checking...</p>
				) : files.length === 0 ? (
					<p className="text-muted-foreground">
						No AGENTS.md or rule files found for this project.
					</p>
				) : (
					<ul className="flex flex-col gap-1">
						{files.map((file) => (
							<li className="flex justify-between gap-2" key={file.path}>
								<span className="truncate" title={file.path}>
									{file.name}
								</span>
								<span className="shrink-0 text-muted-foreground">
									{file.scope === "project" ? "project" : "global"}
								</span>
							</li>
						))}
					</ul>
				)}
				{warnings.map((warning) => (
					<p className="mt-2 text-amber-500" key={warning}>
						{warning}
					</p>
				))}
			</PopoverContent>
		</Popover>
	);
}
