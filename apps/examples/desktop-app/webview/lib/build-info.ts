/**
 * Build identifier shown in About. The package version (0.0.48) is inherited
 * from the upstream project and does not change between Rogue Agent builds,
 * so it says nothing about which installer is running. The build number is
 * bumped by hand for each installer; the commit is baked in at build time by
 * next.config.mjs (empty when git is unavailable).
 */
export const ROGUE_BUILD_NUMBER = 12;

export function formatBuildLabel(
	build: number = ROGUE_BUILD_NUMBER,
	commit: string | undefined = process.env.NEXT_PUBLIC_ROGUE_COMMIT,
): string {
	const short = (commit ?? "").trim().slice(0, 9);
	const valid = /^[0-9a-f]{7,9}$/i.test(short);
	return valid ? `Build ${build} (${short})` : `Build ${build}`;
}
