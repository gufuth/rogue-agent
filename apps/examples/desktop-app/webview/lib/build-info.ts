/**
 * Build identifier shown in About. The product version (1.0.0 and up) changes
 * only for a release, so it does not say which installer is running. The build number is
 * bumped by hand for each installer; the commit is baked in at build time by
 * next.config.mjs (empty when git is unavailable).
 */
export const ROGUE_BUILD_NUMBER = 66;

export function formatBuildLabel(
	build: number = ROGUE_BUILD_NUMBER,
	commit: string | undefined = process.env.NEXT_PUBLIC_ROGUE_COMMIT,
): string {
	const short = (commit ?? "").trim().slice(0, 9);
	const valid = /^[0-9a-f]{7,9}$/i.test(short);
	return valid ? `Build ${build} (${short})` : `Build ${build}`;
}
