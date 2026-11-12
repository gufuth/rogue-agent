import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const workspaceRoot = path.join(__dirname, "../../../..");

/** Short commit of the checkout being built; empty when git is unavailable. */
function readCommit() {
	try {
		return execFileSync("git", ["rev-parse", "--short=9", "HEAD"], {
			cwd: __dirname,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
			windowsHide: true,
		}).trim();
	} catch {
		return "";
	}
}

/** @type {import('next').NextConfig} */
const nextConfig = {
	output: "export",
	devIndicators: false,
	outputFileTracingRoot: workspaceRoot,
	turbopack: {
		root: workspaceRoot,
	},
	// Dev-only: Next blocks HMR/font/dev-resource requests from origins that
	// don't match the dev server's own hostname. Both loopback spellings are
	// legitimate ways to reach a local or port-forwarded dev server.
	allowedDevOrigins: ["localhost", "127.0.0.1"],
	reactStrictMode: true,
	env: {
		NEXT_PUBLIC_ROGUE_COMMIT: readCommit(),
		// The updater has no endpoints in this product: turn the check off.
		NEXT_PUBLIC_ROGUE_UPDATES_OFF: "1",
		// Read by app/api/changelog at build time; the CLI's cwd differs
		// between `next dev webview` and `next build` run inside webview/.
		CLINE_DESKTOP_CHANGELOG_PATH: path.join(__dirname, "../CHANGELOG.md"),
	},
	typescript: {
		ignoreBuildErrors: true,
	},
	images: {
		unoptimized: true,
	},
};

export default nextConfig;
