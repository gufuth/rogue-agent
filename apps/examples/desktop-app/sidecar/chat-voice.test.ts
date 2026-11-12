import { describe, expect, it } from "vitest";
import { CHAT_VOICE_RULES, withChatVoiceRules } from "./chat-voice";

describe("wave 7, item 1: three speaking moments", () => {
	it("tells the model the cadence in plain words", () => {
		expect(CHAT_VOICE_RULES).toContain("Before your first tool call");
		expect(CHAT_VOICE_RULES).toContain("1 to 2 sentences");
		expect(CHAT_VOICE_RULES).toContain("about 5 steps");
		expect(CHAT_VOICE_RULES).toContain("Never shorten an error");
		expect(CHAT_VOICE_RULES).not.toContain("—");
	});

	it("goes first, before the other session rules", () => {
		expect(withChatVoiceRules("other rules").startsWith(CHAT_VOICE_RULES)).toBe(true);
		expect(withChatVoiceRules("other rules")).toContain("other rules");
		expect(withChatVoiceRules(undefined)).toBe(CHAT_VOICE_RULES);
	});
});
