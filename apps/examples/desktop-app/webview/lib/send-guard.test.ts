// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetGuardedStorageMemoryForTests } from "./guarded-storage";
import { PENDING_SUBMISSION_LIMIT, savePendingSubmission } from "./pending-submission";
import { beginSend } from "./send-guard";

const ok = { refused: false };
beforeEach(() => {
	window.localStorage?.clear?.();
	resetGuardedStorageMemoryForTests();
});

const base = () => ({
	trimmed: "hello",
	attachmentCount: 0,
	cloudMissingRepo: false,
	spendBlocked: () => false,
	clearPromptForSend: vi.fn(() => ok),
});

describe("wave 20: beginSend", () => {
	it("refuses without touching the box, and says why", () => {
		const a = base();
		expect(beginSend({ ...a, trimmed: "" }).refused).toBe("empty");
		expect(beginSend({ ...a, cloudMissingRepo: true }).refused).toBe("cloud-repo");
		expect(beginSend({ ...a, spendBlocked: () => true }).refused).toBe("spend");
		expect(a.clearPromptForSend).not.toHaveBeenCalled();
	});

	it("refuses when 20 sends are waiting, before clearing", () => {
		for (let i = 0; i < PENDING_SUBMISSION_LIMIT; i++) {
			savePendingSubmission({ threadId: "t", text: `w${i}` });
		}
		const a = base();
		expect(beginSend(a).refused).toBe("queue-full");
		expect(a.clearPromptForSend).not.toHaveBeenCalled();
	});

	it("an attachment-only send is not 'empty' and is not stopped by a full list", () => {
		for (let i = 0; i < PENDING_SUBMISSION_LIMIT; i++) {
			savePendingSubmission({ threadId: "t", text: `w${i}` });
		}
		const a = base();
		const r = beginSend({ ...a, trimmed: "", attachmentCount: 2 });
		expect(r.refused).toBeNull();
		expect(a.clearPromptForSend).toHaveBeenCalledOnce();
	});

	it("reports a refused safety copy as copy-refused", () => {
		const a = { ...base(), clearPromptForSend: vi.fn(() => ({ refused: true })) };
		expect(beginSend(a).refused).toBe("copy-refused");
	});
});
