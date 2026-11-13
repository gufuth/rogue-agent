/**
 * Runs a chat rename and tells the person when it fails, then passes the
 * failure on. The title editor in the header keeps itself open (with what
 * was typed and an inline note) only when the rename rejects, so swallowing
 * the error after the toast made a failed rename look finished.
 */
export async function runTitleRename(
	rename: () => Promise<void>,
	onFailure: (error: unknown) => void,
): Promise<void> {
	try {
		await rename();
	} catch (error) {
		onFailure(error);
		throw error;
	}
}
