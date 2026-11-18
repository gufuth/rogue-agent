/**
 * Starter tasks for a blank chat: three or four plain examples a newcomer can
 * tap to fill the message box (never to send it). Folder names come from the
 * folders the owner already works in; nothing else is read or stored.
 */
export type StarterTask = { label: string; text: string };

function folderName(path: string): string {
	const parts = path.replace(/[\\/]+$/, "").split(/[\\/]/);
	return parts[parts.length - 1] ?? "";
}

export function buildStarterTasks(
	workspaceRoot: string,
	workspaces: readonly string[],
	max = 4,
): StarterTask[] {
	const names: string[] = [];
	for (const p of [workspaceRoot, ...workspaces]) {
		const n = folderName(p.trim());
		if (n && !names.includes(n)) names.push(n);
		if (names.length === 2) break;
	}
	const tasks: StarterTask[] = [];
	if (names[0]) {
		tasks.push({
			label: `Explain what is in ${names[0]}`,
			text: `Look through the "${names[0]}" folder and explain in plain words what it is and what it does. Do not change anything.`,
		});
		tasks.push({
			label: `Check ${names[0]} for problems`,
			text: `Check the "${names[0]}" folder for anything broken or unfinished. List what you find and ask me before you fix anything.`,
		});
	}
	if (names[1]) {
		tasks.push({
			label: `Tidy up ${names[1]}`,
			text: `Look at the "${names[1]}" folder and suggest a cleaner way to organize it. Do not move or delete anything until I say so.`,
		});
	}
	tasks.push({
		label: "Make a simple web page",
		text: "Make a simple one-page website in a new folder, open it for me, and tell me where it is.",
	});
	return tasks.slice(0, max);
}
