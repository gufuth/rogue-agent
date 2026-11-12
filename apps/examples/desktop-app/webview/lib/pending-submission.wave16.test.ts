// @vitest-environment jsdom
//
// Wave 16, B1: the saved copy of an unaccepted send is never thrown away to
// make room. When too many sends are waiting, the next one is refused before
// the composer is cleared. Red first.
import { beforeEach, describe, expect, it } from "vitest";
import { resetGuardedStorageMemoryForTests } from "./guarded-storage";
import {
	PENDING_SUBMISSION_LIMIT,
	pendingSubmissionsFull,
	readPendingSubmissions,
	savePendingSubmission,
} from "./pending-submission";

beforeEach(() => {
	if (typeof window.localStorage.clear !== "function") {
		Object.defineProperty(window, "localStorage", {
			configurable: true,
			value: window.sessionStorage,
		});
	}
	window.localStorage.clear();
	resetGuardedStorageMemoryForTests();
});

describe("wave 16, B1: pending sends are never evicted", () => {
	it("keeps every unaccepted send and refuses the one past the limit", () => {
		for (let i = 0; i < PENDING_SUBMISSION_LIMIT; i++) {
			expect(pendingSubmissionsFull()).toBe(false);
			expect(savePendingSubmission({ threadId: "t", text: `message ${i}` })).not.toBeNull();
		}
		expect(pendingSubmissionsFull()).toBe(true);
		expect(savePendingSubmission({ threadId: "t", text: "one too many" })).toBeNull();
		const kept = readPendingSubmissions();
		expect(kept).toHaveLength(PENDING_SUBMISSION_LIMIT);
		expect(kept[0]?.text).toBe("message 0");
		expect(kept.some((r) => r.text === "one too many")).toBe(false);
	});
});
