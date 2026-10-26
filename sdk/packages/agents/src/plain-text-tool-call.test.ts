import { describe, expect, it } from "vitest";
import {
	detectPlainTextToolCall,
	findPlainTextToolCallInParts,
	normalizePlainTextToolName,
} from "./plain-text-tool-call";

const TOOLS = [
	"read_files",
	"run_commands",
	"editor",
	"apply_patch",
	"search_codebase",
	"ask_question",
];

const FENCE = "```";

describe("detectPlainTextToolCall: true positives", () => {
	const cases: Array<[string, string, string, string]> = [
		[
			"Qwen/Hermes <tool_call> JSON",
			'I will read it.\n<tool_call>\n{"name": "read_files", "arguments": {"paths": ["a.ts"]}}\n</tool_call>',
			"read_files",
			"tool_call_tag",
		],
		[
			"<tool_call> left open at the end",
			'<tool_call>{"name":"run_commands","arguments":{"commands":["ls"]}}',
			"run_commands",
			"tool_call_tag",
		],
		[
			"<function_call> JSON",
			'<function_call>{"name": "editor", "arguments": {"path": "a"}}</function_call>',
			"editor",
			"function_call_tag",
		],
		[
			"Anthropic-style function_calls / invoke",
			'<function_calls>\n<invoke name="search_codebase">\n<parameter name="query">foo</parameter>\n</invoke>\n</function_calls>',
			"search_codebase",
			"invoke_tag",
		],
		[
			"DeepSeek V4 DSML block",
			'<｜DSML｜function_calls>\n<｜DSML｜invoke name="read_files">\n<｜DSML｜parameter name="paths" string="false">["x.ts"]</｜DSML｜parameter>\n</｜DSML｜invoke>\n</｜DSML｜function_calls>',
			"read_files",
			"invoke_tag",
		],
		[
			"DeepSeek V3 tool tokens",
			'<｜tool▁calls▁begin｜><｜tool▁call▁begin｜>function<｜tool▁sep｜>run_commands\n```json\n{"commands":["ls"]}\n```<｜tool▁call▁end｜><｜tool▁calls▁end｜>',
			"run_commands",
			"deepseek_tokens",
		],
		[
			"DeepSeek V3.1 tool tokens",
			'<｜tool▁calls▁begin｜><｜tool▁call▁begin｜>editor<｜tool▁sep｜>{"path":"a"}<｜tool▁call▁end｜><｜tool▁calls▁end｜>',
			"editor",
			"deepseek_tokens",
		],
		[
			"Kimi K2 section tokens",
			'<|tool_calls_section_begin|> <|tool_call_begin|> functions.read_files:0 <|tool_call_argument_begin|> {"paths": ["a"]} <|tool_call_end|> <|tool_calls_section_end|>',
			"read_files",
			"kimi_tokens",
		],
		[
			"Qwen3-Coder function= XML",
			"<function=apply_patch>\n<parameter=input>\n*** Begin Patch\n</parameter>\n</function>",
			"apply_patch",
			"function_equals_tag",
		],
		[
			"Cline legacy XML",
			"Let me look.\n<read_files>\n<paths>a.ts</paths>\n</read_files>",
			"read_files",
			"cline_xml",
		],
		[
			"bare trailing JSON call",
			'Reading the config now.\n{"name": "read_files", "arguments": {"paths": ["config.json"]}}',
			"read_files",
			"json_object",
		],
		[
			"OpenAI-shaped JSON with function wrapper",
			'{"type": "function", "function": {"name": "run_commands", "arguments": "{\\"commands\\":[\\"ls\\"]}"}}',
			"run_commands",
			"json_object",
		],
		[
			"fenced JSON call, short intro",
			`Running it.\n${FENCE}json\n{"tool": "run_commands", "input": {"commands": ["npm test"]}}\n${FENCE}`,
			"run_commands",
			"json_object",
		],
		[
			"fence named after a known tool",
			`${FENCE}editor\npath: src/a.ts\ncommand: view\n${FENCE}`,
			"editor",
			"named_fence",
		],
		[
			"JSON array of calls",
			'[{"name": "read_files", "arguments": {"paths": ["a"]}}, {"name": "editor", "arguments": {"path": "b"}}]',
			"read_files",
			"json_object",
		],
	];
	it.each(cases)("%s", (_label, text, toolName, format) => {
		expect(detectPlainTextToolCall(text, TOOLS)).toEqual({ toolName, format });
	});
});

describe("detectPlainTextToolCall: true negatives", () => {
	const cases: Array<[string, string]> = [
		["plain prose", "I updated the README and the tests pass."],
		[
			"tool name mentioned in prose",
			"I used read_files to check the config, then run_commands to run the tests. Everything passed.",
		],
		[
			"tool name in inline code",
			"The `read_files` tool takes a `paths` array; `<read_files><paths>a</paths></read_files>` was the old format.",
		],
		[
			"user asked for a JSON example of a call",
			`Here is an example of what a read_files call looks like:\n${FENCE}json\n{"name": "read_files", "arguments": {"paths": ["a.ts"]}}\n${FENCE}`,
		],
		[
			"code sample with explanation after",
			`${FENCE}json\n{"name": "read_files", "arguments": {"paths": ["a.ts"]}}\n${FENCE}\nThe arguments object holds the paths.`,
		],
		[
			"<tool_call> inside a fenced code sample",
			`Qwen formats calls like this:\n${FENCE}xml\n<tool_call>\n{"name": "read_files", "arguments": {}}\n</tool_call>\n${FENCE}\nThat is the Hermes format.`,
		],
		[
			"unknown tool name in tool_call markup",
			'<tool_call>{"name": "get_weather", "arguments": {"city": "Austin"}}</tool_call>',
		],
		[
			"unknown tool in invoke",
			'<invoke name="delete_everything"><parameter name="x">1</parameter></invoke>',
		],
		[
			"JSON that is data, not a call",
			'The package.json now reads:\n{"name": "editor", "version": "1.0.0"}',
		],
		[
			"ordinary TypeScript fence",
			`Fixed:\n${FENCE}ts\nconst editor = createEditor({ name: "editor" });\n${FENCE}`,
		],
		[
			"HTML in prose that is not a known tool",
			"Wrap it in <section><p>hi</p></section> and you are done.",
		],
		[
			"long explanation before a trailing JSON object",
			`${"This is a long walkthrough of the change, covering every step we took and why. ".repeat(4)}\n{"name": "read_files", "arguments": {"paths": ["a"]}}`,
		],
		[
			"several fences, last one JSON",
			`${FENCE}ts\nconst a = 1;\n${FENCE}\nand\n${FENCE}json\n{"name": "read_files", "arguments": {}}\n${FENCE}`,
		],
		["empty", "   "],
		["JSON name match but no arguments", '{"name": "read_files"}'],
	];
	it.each(cases)("%s", (_label, text) => {
		expect(detectPlainTextToolCall(text, TOOLS)).toBeUndefined();
	});

	it("needs registered tools", () => {
		expect(
			detectPlainTextToolCall(
				'<tool_call>{"name": "read_files", "arguments": {}}</tool_call>',
				[],
			),
		).toBeUndefined();
	});
});

describe("detectPlainTextToolCall: the person asked for a call sample", () => {
	const bareFence = `${FENCE}json\n{"name": "read_files", "arguments": {"paths": ["a.ts"]}}\n${FENCE}`;
	const bareJson = '{"name": "read_files", "arguments": {"paths": ["a.ts"]}}';
	const strong =
		'<tool_call>{"name": "read_files", "arguments": {"paths": ["a"]}}</tool_call>';

	it.each([
		["show me a read_files call as JSON", bareFence],
		["Show me what a tool call looks like", bareFence],
		["what does the read_files input look like?", bareJson],
		["give me the json for that", `Sure, here you go:\n${bareFence}`],
		["write the call for read_files", bareJson],
	])("prompt %j: no match for a JSON/fence answer", (userPrompt, text) => {
		expect(
			detectPlainTextToolCall(text, TOOLS, { userPrompt }),
		).toBeUndefined();
	});

	it("still matches a JSON answer to an ordinary task prompt", () => {
		expect(
			detectPlainTextToolCall(bareFence, TOOLS, { userPrompt: "read a.ts" }),
		).toEqual({ toolName: "read_files", format: "json_object" });
	});

	it("keeps the strong tier regardless of the prompt", () => {
		expect(
			detectPlainTextToolCall(strong, TOOLS, {
				userPrompt: "show me a read_files call as JSON",
			}),
		).toEqual({ toolName: "read_files", format: "tool_call_tag" });
	});

	it("does not match a 'like this' intro", () => {
		expect(
			detectPlainTextToolCall(`Like this:\n${bareFence}`, TOOLS),
		).toBeUndefined();
	});
});

describe("findPlainTextToolCallInParts", () => {
	const leaked =
		'<tool_call>{"name": "read_files", "arguments": {"paths": ["a"]}}</tool_call>';

	it("finds a leaked call in text parts", () => {
		expect(
			findPlainTextToolCallInParts([{ type: "text", text: leaked }], TOOLS),
		).toEqual({ toolName: "read_files", format: "tool_call_tag" });
	});

	it("ignores the turn when a real tool call is present", () => {
		expect(
			findPlainTextToolCallInParts(
				[{ type: "text", text: leaked }, { type: "tool-call" }],
				TOOLS,
			),
		).toBeUndefined();
	});

	it("ignores reasoning", () => {
		expect(
			findPlainTextToolCallInParts(
				[
					{ type: "reasoning", text: leaked },
					{ type: "text", text: "Done." },
				],
				TOOLS,
			),
		).toBeUndefined();
	});
});

describe("normalizePlainTextToolName", () => {
	it.each([
		["functions.read_files:0", "read_files"],
		["default_api.editor", "editor"],
		['"run_commands"', "run_commands"],
		["editor", "editor"],
	])("%s -> %s", (raw, expected) => {
		expect(normalizePlainTextToolName(raw)).toBe(expected);
	});
});
