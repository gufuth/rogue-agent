"use client";

import { createContext, useContext } from "react";

type WorkspaceContextValue = {
	workspaceRoot: string;
	workspaces: string[];
	listWorkspaces: () => Promise<string[]>;
	refreshWorkspaces: () => Promise<void>;
	switchWorkspace: (workspacePath: string) => Promise<boolean>;
	pickWorkspaceDirectory: (initialPath?: string) => Promise<string | null>;
	selectChat: () => Promise<boolean>;
};

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

export function WorkspaceProvider({
	children,
	value,
}: {
	children: React.ReactNode;
	value: WorkspaceContextValue;
}) {
	return (
		<WorkspaceContext.Provider value={value}>
			{children}
		</WorkspaceContext.Provider>
	);
}

export function useWorkspace(): WorkspaceContextValue {
	const ctx = useContext(WorkspaceContext);
	if (!ctx) {
		throw new Error("useWorkspace must be used within a WorkspaceProvider");
	}
	return ctx;
}

/** The open project folder, or undefined when no provider wraps the caller. */
export function useOptionalWorkspaceRoot(): string | undefined {
	return useContext(WorkspaceContext)?.workspaceRoot || undefined;
}
