import { stripVTControlCharacters } from "node:util";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import {
	AssistantMessageComponent,
	ToolExecutionComponent,
	UserMessageComponent,
	initTheme,
} from "@earendil-works/pi-coding-agent";
import {
	Container,
	type TUI,
	Text,
	type TuiMouseEvent,
	resetCapabilitiesCache,
	setCapabilities,
	visibleWidth,
} from "@earendil-works/pi-tui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installToolSummary } from "#pi-user/lib/tool-summary";

const nativeRender = Container.prototype.render;
const theme = { fg: (_color: string, text: string): string => text };
let uninstall: () => void;
let nextId = 0;

beforeEach(() => {
	vi.useFakeTimers();
	initTheme("dark");
	setCapabilities({ images: null, trueColor: false, hyperlinks: false });
	uninstall = installToolSummary(() => theme);
});
afterEach(() => {
	uninstall();
	vi.restoreAllMocks();
	vi.useRealTimers();
	resetCapabilitiesCache();
});

function tool(
	name: string,
	complete = true,
	command = "printf 'running'",
): ToolExecutionComponent {
	const component = new ToolExecutionComponent(
		name,
		`call-${nextId++}`,
		{
			path: "example.ts",
			command,
			pattern: "example",
			oldText: "before",
			newText: "after",
			content: "const example = 1;",
		},
		{},
		undefined,
		{ requestRender: vi.fn() } as unknown as TUI,
		process.cwd(),
	);
	if (complete) {
		finish(component);
		vi.advanceTimersByTime(3000);
	}
	return component;
}

function finish(component: ToolExecutionComponent, isError = false): void {
	component.updateResult({
		content: [{ type: "text", text: isError ? "Command failed" : "result" }],
		details: { diff: "-1 before\n+1 after", firstChangedLine: 1 },
		isError,
	});
}

function container(...children: Container[]): Container {
	const chat = new Container();
	for (const child of children) chat.addChild(child);
	return chat;
}

function assistant(
	text?: string,
	thinking?: string,
): AssistantMessageComponent {
	const message = {
		role: "assistant",
		content: [
			...(text ? [{ type: "text", text }] : []),
			...(thinking ? [{ type: "thinking", thinking }] : []),
			{ type: "toolCall", id: "call", name: "read", arguments: {} },
		],
		stopReason: "toolUse",
	} as AssistantMessage;
	return new AssistantMessageComponent(message);
}

function plainLines(chat: Container, width = 100): string[] {
	return chat
		.render(width)
		.map((line) => stripVTControlCharacters(line).trimEnd());
}

function summaries(chat: Container): string[] {
	return plainLines(chat).filter((line) => /^ [✓✗]/u.test(line));
}

function codemode(
	calls: Array<{ name: string; args: string; status: string }>,
	isError = false,
	wait = true,
): ToolExecutionComponent {
	const component = tool("codemode", false);
	component.updateResult({
		content: [{ type: "text", text: "Script output" }],
		details: { calls },
		isError,
	});
	if (wait) vi.advanceTimersByTime(3000);
	return component;
}

describe("tool summaries (real Pi components)", () => {
	it.each(["read", "codemode"])(
		"keeps successful %s images visible after the grace period",
		(name) => {
			const row = tool(name, false);
			row.updateResult({
				isError: false,
				content: [
					{
						type: "image",
						mimeType: "image/png",
						data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/dN8AAAAASUVORK5CYII=",
					},
				],
				details: { calls: [{ name: "read", args: "{}", status: "ok" }] },
			});
			vi.advanceTimersByTime(3000);
			const chat = container(tool("read"), row, tool("grep"));
			const rendered = chat.render(100);
			expect(rendered.join("\n")).toContain(row.render(100).join("\n"));
			expect(plainLines(chat).join("\n")).toContain("[Image:");
			expect(summaries(chat)).toEqual([" ✓ read", " ✓ search"]);
		},
	);
	it("summarizes executed codemode calls with the existing command labels", () => {
		const chat = container(
			tool("read"),
			codemode([
				{ name: "read", args: '{"path":"a"}', status: "ok" },
				{ name: "read", args: '{"path":"b"}', status: "ok" },
				{ name: "grep", args: "{}", status: "ok" },
				{
					name: "bash",
					args: JSON.stringify({ command: "rg foo .; pnpm test; git status" }),
					status: "ok",
				},
				{ name: "edit", args: "{}", status: "ok" },
				{ name: "write", args: "{}", status: "ok" },
			]),
		);
		expect(summaries(chat)).toEqual([
			" ✓ read ×3, search ×2, run (pnpm test), git-read op, edit, write",
		]);
	});

	it.each(["error", "cancelled", "running"])(
		"keeps codemode rows with %s nested calls visible",
		(status) => {
			const row = codemode([{ name: "read", args: "{}", status }]);
			expect(container(row).render(100)).toEqual(row.render(100));
		},
	);

	it("keeps failed scripts and missing call metadata visible", () => {
		for (const row of [codemode([], true), codemode([]), tool("codemode")]) {
			expect(container(row).render(100)).toEqual(row.render(100));
		}
	});

	it("shows codemode output for exactly three seconds after completion", () => {
		const row = codemode(
			[{ name: "bash", args: '{"command":"pnpm test"}', status: "ok" }],
			false,
			false,
		);
		const chat = container(row);
		expect(chat.render(100)).toEqual(row.render(100));
		vi.advanceTimersByTime(2999);
		expect(chat.render(100)).toEqual(row.render(100));
		vi.advanceTimersByTime(1);
		expect(summaries(chat)).toEqual([" ✓ run (pnpm test)"]);
	});

	it("keeps pending codemode visible and starts the timer only on completion", () => {
		const row = tool("codemode", false);
		const chat = container(row);
		row.updateResult(
			{ content: [{ type: "text", text: "Working" }], isError: false },
			true,
		);
		vi.advanceTimersByTime(5000);
		expect(chat.render(100)).toEqual(row.render(100));
		row.updateResult({
			content: [{ type: "text", text: "Done" }],
			details: { calls: [{ name: "read", args: "{}", status: "ok" }] },
			isError: false,
		});
		expect(chat.render(100)).toEqual(row.render(100));
		vi.advanceTimersByTime(3000);
		expect(summaries(chat)).toEqual([" ✓ read"]);
	});

	it("collapses truncated bash arguments instead of leaving codemode visible", () => {
		const chat = container(
			codemode([
				{ name: "bash", args: '{"command":"pnpm test…', status: "ok" },
			]),
		);
		expect(summaries(chat)).toEqual([" ✓ run (bash)"]);
	});

	it("preserves expanded codemode output", () => {
		const row = codemode([{ name: "read", args: "{}", status: "ok" }]);
		row.setExpanded(true);
		expect(container(row).render(100)).toEqual(row.render(100));
	});
	it("summarizes sed reads, redirected writes, and in-place edits", () => {
		const chat = container(
			tool(
				"bash",
				true,
				"sed -n '1p' a; sed 's/a/b/' a > b; sed -i 's/a/b/' c",
			),
		);
		expect(summaries(chat)).toEqual([" ✓ read, write, edit"]);
	});
	it("keeps reads in the summary when another command uses brace-expanded paths", () => {
		const chat = container(
			tool("bash", true, "cat a; cat b; cat c; rg pattern src/{a,b}.css"),
		);
		expect(summaries(chat)).toEqual([" ✓ read ×3, search"]);
	});
	it("combines search tools and bash searches into one count", () => {
		const chat = container(
			tool("grep"),
			tool("find"),
			tool("bash", true, "rg pattern .; grep pattern file; find . -type f"),
		);
		expect(summaries(chat)).toEqual([" ✓ search ×5"]);
	});

	it("keeps non-search find operations in run details", () => {
		const chat = container(tool("find"), tool("bash", true, "find . -delete"));
		expect(summaries(chat)).toEqual([" ✓ search, run (find)"]);
	});

	it("omits the run count and single counts but preserves repeated operation counts", () => {
		const chat = container(tool("bash", true, "nix run; git add a; git add b"));
		expect(summaries(chat)).toEqual([" ✓ run (nix run, git add ×2)"]);
	});

	it("counts git read operations together and writes by subcommand across bash calls", () => {
		const chat = container(
			tool("bash", true, "git status; git diff; git log"),
			tool("bash", true, "git show; git remote -v; git add a; git add b"),
		);
		expect(summaries(chat)).toEqual([" ✓ git-read op ×5, run (git add ×2)"]);
		chat.addChild(assistant("Next group"));
		chat.addChild(tool("bash", true, "ls x; ls y"));
		expect(summaries(chat)[1]).toBe(" ✓ run (ls ×2)");
	});

	it("shows the three most recent operation categories with their total counts", () => {
		const chat = container(
			tool("bash", true, "ls a; cat b; pwd; git status; ls c"),
		);
		expect(summaries(chat)).toEqual([" ✓ run (pwd, ls ×2), read, git-read op"]);
	});

	it("keeps the run label without a run count across mixed bash calls", () => {
		const chat = container(
			tool("read"),
			tool("bash", true, "cat a; pnpm run build; gh pr list"),
			tool("bash", true, "pnpm run build; rg foo a; unknown action"),
		);
		expect(summaries(chat)).toEqual([
			" ✓ read ×2, run (gh pr list, pnpm run build ×2, unknown), search",
		]);
	});

	it("summarizes loop bodies and omits noisy operations", () => {
		const chat = container(
			tool(
				"bash",
				true,
				'for f in *.ts; do echo "$f"; cat "$f" | sort | uniq; pnpm test "$f"; done',
			),
		);
		expect(summaries(chat)).toEqual([" ✓ read, run (pnpm test)"]);
	});

	it("does not display script bodies or unsupported arguments in run details", () => {
		const chat = container(
			tool("bash", true, "python3 - <<PY\nprint('private body')\nPY"),
			tool("bash", true, 'pnpm run build "$(cat private-file)"'),
		);
		expect(summaries(chat)).toEqual([" ✓ run (python, pnpm run build)"]);
	});

	it("combines all completed tool kinds without changing the component tree", () => {
		const tools = [
			tool("read"),
			tool("read"),
			tool("ls"),
			tool("find"),
			tool("grep"),
			tool("bash"),
			tool("edit"),
			tool("write"),
			tool("powershell"),
			tool("custom"),
		];
		const chat = container(...tools);
		expect(plainLines(chat, 160)).toEqual([
			"",
			" ✓ read ×2, ls, search ×2, edit, write, powershell, custom",
		]);
		expect(chat.children).toEqual(tools);
		expect(chat.children[0]).toBe(tools[0]);
	});

	it("keeps bash visible until three seconds after completion", () => {
		vi.useFakeTimers();
		const bash = tool("bash", false);
		const chat = container(tool("read"), bash, tool("grep"));
		expect(chat.render(100)).toEqual([
			"",
			" ✓ read, search",
			...bash.render(100),
		]);
		expect(plainLines(chat).join("\n")).toContain("printf 'running'");

		bash.markExecutionStarted();
		bash.updateResult(
			{
				content: [{ type: "text", text: "streaming output" }],
				isError: false,
			},
			true,
		);
		expect(chat.render(100)).toEqual([
			"",
			" ✓ read, search",
			...bash.render(100),
		]);
		expect(plainLines(chat).join("\n")).toContain("streaming output");

		finish(bash);
		vi.advanceTimersByTime(2999);
		expect(plainLines(chat).join("\n")).toContain("printf 'running'");
		vi.advanceTimersByTime(1);
		expect(plainLines(chat)).toEqual(["", " ✓ read, search"]);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("requests a redraw when the bash grace period expires and cancels on uninstall", () => {
		const bash = tool("bash", false);
		const ui = (
			bash as unknown as { ui: { requestRender: ReturnType<typeof vi.fn> } }
		).ui;
		finish(bash);
		ui.requestRender.mockClear();
		vi.advanceTimersByTime(2999);
		expect(ui.requestRender).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(ui.requestRender).toHaveBeenCalledOnce();
		finish(tool("bash", false));
		uninstall();
		expect(vi.getTimerCount()).toBe(0);
	});

	it.each(["read", "custom"])("hides pending %s unless expanded", (name) => {
		const row = tool(name, false);
		const chat = container(row);
		expect(chat.render(100)).toEqual([]);
		row.setExpanded(true);
		expect(chat.render(100)).toEqual(nativeRender.call(chat, 100));
	});

	it.each(["edit", "write"])(
		"shows pending %s and summarizes immediately on completion",
		(name) => {
			const row = tool(name, false);
			const chat = container(tool("read"), row, tool("grep"));
			expect(chat.render(100)).toEqual([
				"",
				" ✓ read, search",
				...row.render(100),
			]);
			finish(row);
			expect(plainLines(chat)).toEqual(["", ` ✓ read, ${name}, search`]);
			expect(vi.getTimerCount()).toBe(0);
			row.setExpanded(true);
			expect(chat.render(100).join("\n")).toContain(row.render(100).join("\n"));
		},
	);

	it("places thinking before summaries and bash previews after them through the grace period", () => {
		const bash = tool("bash", false);
		const thinking = assistant(undefined, "Considering options");
		const chat = container(tool("read"), bash, thinking, tool("grep"));
		const expected = (): string[] => [
			...thinking.render(100),
			"",
			" ✓ read, search",
			...bash.render(100),
		];
		expect(chat.render(100)).toEqual(expected());
		finish(bash);
		expect(chat.render(100)).toEqual(expected());
		vi.advanceTimersByTime(3000);
		expect(chat.render(100)).toEqual([
			...thinking.render(100),
			"",
			" ✓ read, search",
		]);
	});

	it("folds hidden thinking across tools and restores every block when shown", () => {
		const first = assistant(undefined, "First thought");
		const second = assistant(undefined, "Second thought");
		const third = assistant(undefined, "After text");
		for (const row of [first, second, third]) row.setHideThinkingBlock(true);
		const chat = container(
			first,
			tool("read"),
			second,
			tool("grep"),
			assistant("Next"),
			third,
		);
		expect(
			plainLines(chat).filter((line) => line.includes("Thinking...")),
		).toHaveLength(2);
		for (const row of [first, second, third]) row.setHideThinkingBlock(false);
		const output = plainLines(chat).join("\n");
		expect(output).toContain("First thought");
		expect(output).toContain("Second thought");
		expect(output).toContain("After text");
		second.setHideThinkingBlock(true);
		first.setHideThinkingBlock(true);
		expect(
			plainLines(chat).filter((line) => line.includes("Thinking...")),
		).toHaveLength(1);
	});

	it("preserves stop errors on otherwise hidden thinking-only messages", () => {
		const first = assistant(undefined, "First thought");
		const failed = new AssistantMessageComponent(
			{
				role: "assistant",
				content: [{ type: "thinking", thinking: "Incomplete" }],
				stopReason: "length",
			} as AssistantMessage,
			true,
		);
		first.setHideThinkingBlock(true);
		const chat = container(first, tool("read"), failed);
		expect(plainLines(chat).join("\n")).toContain(
			"Response was truncated before completion.",
		);
	});

	it("folds parallel calls as each finishes, not before", () => {
		const read = tool("read", false);
		const grep = tool("grep", false);
		const chat = container(read, grep);
		expect(chat.render(100)).toEqual([]);
		finish(grep);
		expect(chat.render(100)).toEqual(["", " ✓ search"]);
		finish(read);
		expect(plainLines(chat)).toEqual(["", " ✓ read, search"]);
	});

	it.each(["bash", "read", "custom"])(
		"keeps failed %s visible between thinking while summarizing only successes",
		(name) => {
			const failed = tool(name, false);
			finish(failed, true);
			const before = assistant(undefined, "Before failure");
			const after = assistant(undefined, "After failure");
			const chat = container(tool("read"), before, failed, after, tool("grep"));
			const expected = (): string[] => [
				...before.render(100),
				...failed.render(100),
				...after.render(100),
				"",
				" ✓ read, search",
			];
			expect(chat.render(100)).toEqual(expected());
			vi.advanceTimersByTime(5000);
			expect(chat.render(100)).toEqual(expected());
			expect(plainLines(chat).join("\n")).toContain("Command failed");
			expect(container(failed).render(100)).toEqual(failed.render(100));
			failed.setExpanded(true);
			expect(container(failed).render(100)).toEqual(failed.render(100));
		},
	);

	it("ignores tool-only assistant rows but splits at assistant and user messages", () => {
		const chat = container(
			tool("read"),
			assistant(),
			tool("grep"),
			assistant("I will check the next file."),
			tool("read"),
			new UserMessageComponent("Check another directory."),
			tool("ls"),
		);
		expect(summaries(chat)).toEqual([" ✓ read, search", " ✓ read", " ✓ ls"]);
		const output = plainLines(chat).join("\n");
		expect(output).toContain("I will check the next file.");
		expect(output).toContain("Check another directory.");
	});

	it("aggregates across thinking but not other visible transcript entries", () => {
		const thinking = assistant(undefined, "Considering options");
		const chat = container(tool("read"), thinking, tool("grep"));
		expect(chat.render(100)).toEqual([
			...thinking.render(100),
			"",
			" ✓ read, search",
		]);
		chat.addChild(new Text("Notice", 0, 0));
		chat.addChild(tool("ls"));
		expect(summaries(chat)).toEqual([" ✓ read, search", " ✓ ls"]);
	});

	it("separates groups when an assistant has both thinking and text", () => {
		const chat = container(
			tool("read"),
			assistant("Checking more", "Considering options"),
			tool("grep"),
		);
		expect(summaries(chat)).toEqual([" ✓ read", " ✓ search"]);
		expect(plainLines(chat).join("\n")).toContain("Checking more");
	});

	it.each([undefined, "Considering options"])(
		"re-evaluates boundaries when a streaming assistant acquires text (thinking: %s)",
		(thinking) => {
			const message = assistant(undefined, thinking);
			const chat = container(tool("read"), message, tool("grep"));
			expect(summaries(chat)).toEqual([" ✓ read, search"]);
			message.updateContent(
				{
					role: "assistant",
					content: [{ type: "text", text: "Checking more" }],
				} as AssistantMessage,
				true,
			);
			expect(summaries(chat)).toEqual([" ✓ read", " ✓ search"]);
		},
	);

	it("uses the exact original rendering when expanded, including diffs and repeated toggles", () => {
		const tools = [
			"read",
			"bash",
			"edit",
			"write",
			"grep",
			"find",
			"ls",
			"custom",
		].map((name) => tool(name));
		const chat = container(assistant("Checking files"), ...tools);
		const compact = chat.render(120);
		for (let iteration = 0; iteration < 3; iteration++) {
			for (const row of tools) row.setExpanded(true);
			for (const width of [40, 120]) {
				expect(chat.render(width)).toEqual(nativeRender.call(chat, width));
			}
			expect(summaries(chat)).toEqual([]);
			for (const row of tools) row.setExpanded(false);
			expect(chat.render(120)).toEqual(compact);
		}
	});

	it("preserves inline images before and after expansion", () => {
		setCapabilities({ images: "iterm2", trueColor: false, hyperlinks: false });
		const read = tool("read", false);
		read.updateResult({
			content: [
				{
					type: "image",
					mimeType: "image/png",
					data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN2kAAAAASUVORK5CYII=",
				},
			],
			isError: false,
		});
		const chat = container(read);
		expect(chat.render(80)).toEqual(nativeRender.call(chat, 80));
		expect(chat.render(80).join("\n")).toContain("\x1b]1337;File=");
		read.setExpanded(true);
		expect(chat.render(80)).toEqual(nativeRender.call(chat, 80));
		expect(chat.render(80).join("\n")).toContain("\x1b]1337;File=");
	});

	it("derives groups from the current tree after resume, clearing and reconstruction", () => {
		const chat = container(tool("read"), tool("read"));
		expect(summaries(chat)).toEqual([" ✓ read ×2"]);
		chat.clear();
		chat.addChild(tool("bash"));
		expect(summaries(chat)).toEqual([]);
		const resumed = container(tool("grep"), assistant(), tool("find"));
		expect(summaries(resumed)).toEqual([" ✓ search ×2"]);
		expect(summaries(chat)).toEqual([]);
	});

	it("leaves the original display visible if Pi's private field contract changes", () => {
		const read = tool("read");
		Object.assign(read, { isPartial: undefined });
		const chat = container(read);
		expect(chat.render(80)).toEqual(nativeRender.call(chat, 80));
		expect(summaries(chat)).toEqual([]);
	});

	it("keeps Pi mouse hit regions aligned with compact output", () => {
		const bash = tool("bash", false);
		const chat = container(tool("read"), bash, tool("grep"));
		const handleMouse = vi.spyOn(bash, "handleMouse");
		const output = chat.render(80);
		const mouseEvent = (y: number): TuiMouseEvent => ({
			type: "press",
			button: "left",
			x: 0,
			y,
			screenX: 0,
			screenY: y,
			width: 80,
			height: output.length,
			shift: false,
			alt: false,
			ctrl: false,
		});
		expect(output).toHaveLength(2 + bash.render(80).length);
		chat.handleMouse(mouseEvent(0));
		expect(handleMouse).not.toHaveBeenCalled();
		chat.handleMouse(mouseEvent(2));
		expect(handleMouse).toHaveBeenCalledWith(
			expect.objectContaining({ y: 0, height: bash.render(80).length }),
		);
	});

	it("does not alter unrelated containers", () => {
		const panel = new Container();
		panel.addChild(new Text("Ordinary text", 1, 1));
		expect(panel.render(80)).toEqual(nativeRender.call(panel, 80));
	});

	it.each([1, 2, 10, 30, 120])(
		"keeps the summary within %i terminal columns",
		(width) => {
			const chat = container(tool("read"), tool("bash"), tool("日本語"));
			const lines = chat.render(width);
			expect(lines).toHaveLength(2);
			for (const line of lines)
				expect(visibleWidth(line)).toBeLessThanOrEqual(width);
		},
	);

	it("reads the current theme on every render", () => {
		uninstall();
		const first = { fg: vi.fn(theme.fg) };
		const second = { fg: vi.fn(theme.fg) };
		let current = first;
		uninstall = installToolSummary(() => current);
		const read = tool("read");
		const chat = container(read);
		chat.render(80);
		expect(first.fg).toHaveBeenCalledWith("success", " ✓ read");
		current = second;
		chat.render(80);
		expect(second.fg).toHaveBeenCalledWith("success", " ✓ read");
		finish(read, true);
		second.fg.mockClear();
		expect(chat.render(80)).toEqual(read.render(80));
		expect(second.fg).not.toHaveBeenCalled();
	});

	it("restores the original renderer on uninstall", () => {
		const chat = container(tool("read"), tool("bash"));
		uninstall();
		expect(Container.prototype.render).toBe(nativeRender);
		expect(chat.render(80)).toEqual(nativeRender.call(chat, 80));
		uninstall();
		expect(Container.prototype.render).toBe(nativeRender);
	});

	it("does not clobber a later extension wrapper and disables its own rendering", () => {
		const ours = Container.prototype.render;
		function later(this: Container, width: number): readonly string[] {
			return ours.call(this, width);
		}
		Container.prototype.render = later;
		try {
			uninstall();
			expect(Container.prototype.render).toBe(later);
			const chat = container(tool("read"));
			expect(chat.render(80)).toEqual(nativeRender.call(chat, 80));
		} finally {
			Container.prototype.render = nativeRender;
		}
	});
});
