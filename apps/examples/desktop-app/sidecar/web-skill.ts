import { resolveBundledPluginRoot } from "./media-tools";

/**
 * Built-in web skill (Agent Plugin `rogue-web`): userscripts, MV3 extensions
 * and site analysis. It ships read-only with the app, like rogue-media and
 * rogue-habits, so fresh installs, existing installs and updates all get the
 * current copy and nothing in the user's own skill folders is ever written.
 */
export const WEB_PLUGIN_NAME = "rogue-web";
export const WEB_SKILL_NAME = "userscripts-extensions";
export const WEB_SKILL_ID = `${WEB_PLUGIN_NAME}:${WEB_SKILL_NAME}`;

/**
 * The skills tool lists skill names only, never their descriptions, so the
 * model would not know when to reach for this one. One line in the rules
 * tells it. Local sessions only, because only they load the plugin.
 * It names the bare skill, not the plugin id: a user's own copy in
 * ~/.cline/skills/userscripts-extensions ($CLINE_DIR/skills when set; also
 * <workspace>/.cline/skills and ~/.agents/skills) has id = bare name and wins
 * on exact match; without one the lookup falls back to rogue-web:<name>.
 */
export const WEB_SKILL_POINTER = `# Web scripting & site X-ray skills
- Userscripts, bookmarklets, Chrome/Edge extensions: call \`skills\` with "${WEB_SKILL_NAME}".
- Site X-ray / under-the-hood API & DOM breakdown: call \`skills\` with "website-xray" if listed, else "${WEB_SKILL_NAME}".
- Always use \`skills\` to load or inspect a skill instead of searching folders.`;

export function resolveBundledWebPluginRoot(
	options: { execPath?: string; cwd?: string } = {},
): string | undefined {
	return resolveBundledPluginRoot(WEB_PLUGIN_NAME, options);
}

/** Same rule as the other bundled plugins: local sessions only. */
export function webAgentPluginPaths(
	isRemote: boolean,
	pluginRoot = resolveBundledWebPluginRoot(),
): string[] {
	if (isRemote || !pluginRoot) return [];
	return [pluginRoot];
}

/** Adds the pointer line before any session rules when the skill is loaded. */
export function withWebSkillPointer(
	inlineRules: string | undefined,
	isRemote: boolean,
	pluginRoot = resolveBundledWebPluginRoot(),
): string | undefined {
	if (webAgentPluginPaths(isRemote, pluginRoot).length === 0) return inlineRules;
	return inlineRules ? `${WEB_SKILL_POINTER}\n\n${inlineRules}` : WEB_SKILL_POINTER;
}
