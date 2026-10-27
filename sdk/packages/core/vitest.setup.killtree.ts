// Point the command runner at the locally built rogue-killtree helper, the same
// way the desktop app does for its bundled copy. Without it Windows falls back to
// taskkill, which needs 1-8 s on some machines before it ends anything (Build 25).
// Build it with: cargo build --release --offline (in tools/rogue-killtree).
import { existsSync } from "node:fs";
import { resolve } from "node:path";

if (process.platform === "win32" && !process.env.ROGUE_KILLTREE_EXE) {
	const built = resolve(
		__dirname,
		"../../../tools/rogue-killtree/target/release/rogue-killtree.exe",
	);
	if (existsSync(built)) process.env.ROGUE_KILLTREE_EXE = built;
}
