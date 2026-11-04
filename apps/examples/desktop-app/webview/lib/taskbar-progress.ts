/**
 * Taskbar progress for the Windows taskbar button: a moving bar while a run is
 * going, red when it failed, nothing otherwise. Pure mapping plus one setter.
 */
export type TaskbarProgress = "indeterminate" | "error" | "none";

export function taskbarProgressFor(status: string): TaskbarProgress {
	switch (status) {
		case "starting":
		case "running":
		case "stopping":
			return "indeterminate";
		case "failed":
		case "error":
			return "error";
		default:
			return "none";
	}
}

export async function setTaskbarProgress(state: TaskbarProgress): Promise<void> {
	try {
		const { getCurrentWindow, ProgressBarStatus } = await import(
			"@tauri-apps/api/window"
		);
		const status =
			state === "indeterminate"
				? ProgressBarStatus.Indeterminate
				: state === "error"
					? ProgressBarStatus.Error
					: ProgressBarStatus.None;
		await getCurrentWindow().setProgressBar({
			status,
			// An error needs a value to show as a full red bar.
			progress: state === "error" ? 100 : undefined,
		});
	} catch {
		// Not in the desktop shell, or the platform has no taskbar progress.
	}
}
