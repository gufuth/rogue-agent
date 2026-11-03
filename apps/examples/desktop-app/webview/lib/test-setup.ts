import { beforeEach } from "vitest";
import { resetCopyMatrixForTests } from "./copy-matrix";

// The copy matrix remembers which wording it used last, so every test starts
// from a clean count and sees the canonical wording first.
beforeEach(() => {
	resetCopyMatrixForTests();
});
