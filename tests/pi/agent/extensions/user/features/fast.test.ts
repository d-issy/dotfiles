import assert from "node:assert/strict";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type {
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";
import {
	OPENROUTER_FAST_MODEL_IDS,
	OPENROUTER_ULTRAFAST_MODEL_IDS,
	addAnthropicFastBeta,
	adjustFastCost,
	enableFastPayload,
	registerFastFeature,
	supportsFast,
	supportsUltrafast,
} from "#pi-user/features/fast";

function fastModel(
	provider: string,
	id: string,
): NonNullable<ExtensionContext["model"]> {
	return {
		provider,
		id,
		cost: {
			input: 10_000,
			output: 100_000,
			cacheRead: 10_000,
			cacheWrite: 25_000,
		},
	} as unknown as NonNullable<ExtensionContext["model"]>;
}

function assistant(provider: string, model: string): AssistantMessage {
	return {
		role: "assistant",
		content: [],
		api:
			provider === "anthropic"
				? "anthropic-messages"
				: "openai-codex-responses",
		provider,
		model,
		usage: {
			input: 100,
			output: 20,
			cacheRead: 50,
			cacheWrite: 10,
			totalTokens: 180,
			cost: {
				input: 1,
				output: 2,
				cacheRead: 0.5,
				cacheWrite: 0.25,
				total: 3.75,
			},
		},
		stopReason: "stop",
		timestamp: 0,
	};
}

describe("gateway speed modes", () => {
	it.each([...OPENROUTER_FAST_MODEL_IDS])(
		"requests OpenRouter Priority for %s",
		(id) => {
			const model = fastModel("openrouter", id);
			assert.equal(supportsFast(model), true);
			assert.deepEqual(
				enableFastPayload(
					{ model: id, provider: { order: ["openai"] } },
					model,
				),
				{
					model: id,
					provider: { order: ["openai"] },
					service_tier: "priority",
				},
			);
			const message = assistant("openrouter", id);
			assert.equal(adjustFastCost(message, model), message);
		},
	);

	it.each([...OPENROUTER_ULTRAFAST_MODEL_IDS])(
		"requests OpenRouter Ultrafast for %s",
		(id) => {
			const model = fastModel("openrouter", id);
			assert.equal(supportsUltrafast(model), true);
			assert.deepEqual(enableFastPayload({ model: id }, model, "ultrafast"), {
				model: id,
				service_tier: "ultrafast",
			});
			const message = assistant("openrouter", id);
			assert.equal(adjustFastCost(message, model, "ultrafast"), message);
		},
	);

	it.each(["gpt-6-luna", "gpt-5.6-luna", "grok-4.7"])(
		"forwards Priority for OpenCode Go %s",
		(id) => {
			const model = fastModel("opencode-go", id);
			assert.equal(supportsFast(model), true);
			assert.deepEqual(enableFastPayload({ model: id }, model), {
				model: id,
				service_tier: "priority",
			});
			assert.equal(supportsUltrafast(model), false);
			const message = assistant("opencode-go", id);
			assert.equal(adjustFastCost(message, model), message);
		},
	);

	it("covers all audited gateway families without enabling unknown models or batch variants", () => {
		assert.equal(OPENROUTER_FAST_MODEL_IDS.size, 88);
		for (const id of [
			"openai/gpt-6.3-astra",
			"google/gemini-4-neon",
			"openai/gpt-6.2-astra",
			"openai/gpt-6.2-astra-pro",
			"openai/gpt-6.2-sol",
			"openai/gpt-6.2-sol-pro",
			"openai/gpt-6.1-terra",
			"openai/gpt-6.1-terra-pro",
			"openai/gpt-6.1-sol-pro",
			"anthropic/claude-fable-5.2",
			"anthropic/claude-opus-5.5",
			"google/gemini-4-argon",
			"google/gemini-4-carbon",
			"google/gemini-4-hydrogen",
			"google/gemini-3.8-flash",
			"google/gemini-2.5-flash-lite",
			"x-ai/grok-4.7",
			"x-ai/grok-4.6",
			"deepseek/deepseek-v4.1-flash-1017",
			"deepseek/deepseek-v4.1-flash",
			"z-ai/glm-5.3",
			"moonshotai/kimi-k3.1-pro",
			"moonshotai/kimi-k3",
		])
			assert.equal(supportsFast({ provider: "openrouter", id }), true);
		for (const id of [
			"openai/unknown",
			"openai/gpt-6-luna:batch",
			"anthropic/claude-opus-4.7",
		])
			assert.equal(supportsFast({ provider: "openrouter", id }), false);
		for (const id of [
			"openai/gpt-6.2-astra",
			"openai/gpt-6.2-astra-pro",
			"openai/gpt-6.2-sol",
			"openai/gpt-6.2-sol-pro",
			"openai/gpt-6.1-sol",
		])
			assert.equal(supportsUltrafast({ provider: "openrouter", id }), true);
		assert.equal(
			supportsFast({ provider: "opencode-go", id: "gpt-6-astra" }),
			false,
		);
	});

	it("keeps gateway Fast and Ultrafast active through controller events", () => {
		for (const [provider, id, mode] of [
			["openrouter", "anthropic/claude-opus-5.5", "fast"],
			["openrouter", "openai/gpt-6-astra", "ultrafast"],
			["openrouter", "openai/gpt-6.1-sol", "ultrafast"],
			["openrouter", "google/gemini-4-argon", "fast"],
			["opencode-go", "gpt-6-luna", "fast"],
		] as const) {
			type EventHandler = (
				event: Record<string, unknown>,
				ctx: ExtensionContext,
			) => unknown;
			const handlers = new Map<string, EventHandler>();
			const pi = {
				registerCommand: vi.fn(),
				on: (name: string, handler: EventHandler) =>
					handlers.set(name, handler),
			} as unknown as ExtensionAPI;
			const model = fastModel(provider, id);
			const controller = registerFastFeature(pi);
			controller.setMode(mode, model);
			assert.equal(controller.getMode(model), mode);
			handlers.get("turn_start")!({}, { model } as ExtensionContext);
			assert.deepEqual(
				handlers.get("before_provider_request")!({ payload: { model: id } }, {
					model,
				} as ExtensionContext),
				{ model: id, service_tier: mode === "fast" ? "priority" : "ultrafast" },
			);
		}
	});
});

describe("OpenAI provider migration", () => {
	it.each([
		"gpt-6.3-astra",
		"gpt-6.2-astra",
		"gpt-6.2-sol",
		"gpt-6.1-terra",
		"gpt-6.1-sol",
		"gpt-6-astra",
		"gpt-6-sol",
		"gpt-6-luna",
		"gpt-5.6-terra",
		"gpt-5.6-sol",
		"gpt-5.6-luna",
		"gpt-5.5",
		"gpt-5.4",
	])("supports Fast for %s on OpenAI", (id) => {
		const model = fastModel("openai", id);
		assert.equal(supportsFast(model), true);
		assert.deepEqual(enableFastPayload({ model: id }, model), {
			model: id,
			service_tier: "priority",
		});
		const message = assistant("openai", id);
		const adjusted = adjustFastCost(message, model);
		assert.equal(adjusted.usage.cost.input, id === "gpt-5.5" ? 2.5 : 2);
	});

	it.each(["gpt-6-astra", "gpt-6.1-sol"])(
		"supports %s Ultrafast on OpenAI",
		(id) => {
			const model = fastModel("openai", id);
			assert.equal(supportsUltrafast(model), true);
			assert.deepEqual(
				enableFastPayload({ model: model.id }, model, "ultrafast"),
				{ model: model.id, service_tier: "ultrafast" },
			);
			assert.equal(
				adjustFastCost(assistant("openai", model.id), model, "ultrafast").usage
					.cost.input,
				6,
			);
			assert.equal(
				supportsUltrafast({ provider: "openai", id: "gpt-6-sol" }),
				false,
			);
			assert.equal(
				supportsFast({ provider: "openai", id: "gpt-5.4-mini" }),
				false,
			);
		},
	);
});

describe("supportsFast", () => {
	it.each([
		"gpt-6.3-astra",
		"gpt-6.2-astra",
		"gpt-6.2-sol",
		"gpt-6.1-terra",
		"gpt-6.1-sol",
		"gpt-6-astra",
		"gpt-6-sol",
		"gpt-6-luna",
		"gpt-5.6-terra",
		"gpt-5.6-sol",
		"gpt-5.6-luna",
	])("supports %s through ChatGPT", (id) => {
		assert.equal(supportsFast({ provider: "openai-codex", id }), true);
	});

	it.each(["claude-fable-5-2", "claude-opus-5-5", "claude-opus-5"])(
		"supports %s through Anthropic",
		(id) => {
			assert.equal(supportsFast({ provider: "anthropic", id }), true);
		},
	);

	it.each([
		["openai-codex", "gpt-5.5"],
		["openai-codex", "gpt-5.4"],
		["opencode-go", "grok-4.6"],
		["anthropic", "claude-opus-4-8"],
		["openrouter", "anthropic/claude-opus-4.8"],
		["openrouter", "google/gemini-3.1-flash-lite-preview"],
		["openrouter", "google/gemini-2.5-pro"],
		["openrouter", "google/gemini-2.5-pro-preview"],
		["openrouter", "google/gemini-2.5-flash"],
		["openrouter", "google/gemini-2.5-flash-image"],
	])("does not enable Fast for retired support in %s/%s", (provider, id) => {
		const model = { provider, id };
		expect(supportsFast(model)).toBe(false);
		expect(enableFastPayload({ model: id }, model)).toBeUndefined();
	});

	it("rejects unsupported models and providers", () => {
		assert.equal(
			supportsFast({ provider: "openai-codex", id: "gpt-5.4-mini" }),
			false,
		);
		assert.equal(
			supportsFast({ provider: "openrouter", id: "gpt-5.5" }),
			false,
		);
		assert.equal(
			supportsFast({ provider: "anthropic", id: "claude-opus-4-7" }),
			false,
		);
		assert.equal(
			supportsFast({ provider: "anthropic", id: "claude-sonnet-5-5" }),
			false,
		);
	});
});

describe("Ultrafast", () => {
	it.each(["gpt-6.2-astra", "gpt-6.2-sol", "gpt-6-astra", "gpt-6.1-sol"])(
		"supports %s through ChatGPT and sends the Ultrafast tier",
		(id) => {
			const model = { provider: "openai-codex", id };
			assert.equal(supportsUltrafast(model), true);
			const payload = { model: model.id, stream: true };
			assert.deepEqual(enableFastPayload(payload, model, "ultrafast"), {
				...payload,
				service_tier: "ultrafast",
			});
			assert.equal("service_tier" in payload, false);
			for (const unsupported of [
				undefined,
				{ ...model, id: "gpt-6.1-terra" },
				{ ...model, id: "gpt-6-sol" },
				{ ...model, id: "gpt-6-luna" },
				{ ...model, provider: "openrouter" },
				{ provider: "anthropic", id: "claude-opus-5-5" },
			]) {
				assert.equal(supportsUltrafast(unsupported), false);
				assert.equal(
					enableFastPayload(payload, unsupported, "ultrafast"),
					undefined,
				);
			}
			assert.equal(
				enableFastPayload({ model: "gpt-6-sol" }, model, "ultrafast"),
				undefined,
			);
		},
	);

	it.each(["gpt-6-astra", "gpt-6.1-sol"])(
		"applies the sixfold purchased-credit rate for %s without mutating usage",
		(id) => {
			const message = assistant("openai-codex", id);
			const adjusted = adjustFastCost(
				message,
				fastModel("openai-codex", id),
				"ultrafast",
			);
			assert.deepEqual(adjusted.usage.cost, {
				input: 6,
				output: 12,
				cacheRead: 3,
				cacheWrite: 1.5,
				total: 22.5,
			});
			assert.equal(message.usage.cost.total, 3.75);
			assert.equal(
				adjustFastCost(
					message,
					fastModel("openai-codex", "gpt-6-sol"),
					"ultrafast",
				),
				message,
			);
		},
	);

	it.each([
		["openai", "gpt-6.2-astra"],
		["openai", "gpt-6.2-sol"],
		["openai-codex", "gpt-6.2-astra"],
		["openai-codex", "gpt-6.2-sol"],
	])(
		"switches %s/%s from promotional to list pricing at midnight Pacific",
		(provider, id) => {
			const model = fastModel(provider, id);
			const message = assistant(provider, id);
			const now = vi.spyOn(Date, "now");
			try {
				expect(enableFastPayload({ model: id }, model, "ultrafast")).toEqual({
					model: id,
					service_tier: "ultrafast",
				});
				now.mockReturnValue(Date.parse("2027-03-01T07:59:59Z"));
				expect(
					adjustFastCost(message, model, "ultrafast").usage.cost.total,
				).toBe(11.25);
				now.mockReturnValue(Date.parse("2027-03-01T08:00:00Z"));
				expect(
					adjustFastCost(message, model, "ultrafast").usage.cost.total,
				).toBe(22.5);
			} finally {
				now.mockRestore();
			}
		},
	);

	it("toggles modes exclusively and keeps the request's rate after a mode change", async () => {
		type Handler = (args: string, ctx: ExtensionContext) => Promise<void>;
		type EventHandler = (
			event: Record<string, unknown>,
			ctx: ExtensionContext,
		) => unknown;
		const commands = new Map<string, Handler>();
		const events = new Map<string, EventHandler>();
		const pi = {
			registerCommand: (name: string, command: { handler: Handler }) =>
				commands.set(name, command.handler),
			on: (name: string, handler: EventHandler) => events.set(name, handler),
		} as unknown as ExtensionAPI;
		const controller = registerFastFeature(pi);
		const notify = vi.fn();
		const ctx = {
			model: fastModel("openai-codex", "gpt-6-astra"),
			ui: { notify },
		} as unknown as ExtensionContext;
		await commands.get("fast")!("", ctx);
		assert.equal(controller.getMode(ctx.model), "fast");
		await commands.get("ultrafast")!("", ctx);
		assert.equal(controller.getMode(ctx.model), "ultrafast");
		assert.equal(controller.isEnabled(ctx.model), false);
		events.get("turn_start")!({}, ctx);
		assert.deepEqual(
			events.get("before_provider_request")!(
				{ payload: { model: ctx.model!.id } },
				ctx,
			),
			{ model: "gpt-6-astra", service_tier: "ultrafast" },
		);
		await commands.get("fast")!("", ctx);
		const result = events.get("message_end")!(
			{ message: assistant("openai-codex", "gpt-6-astra") },
			ctx,
		) as { message: AssistantMessage };
		assert.equal(result.message.usage.cost.total, 22.5);
		await commands.get("ultrafast")!("", ctx);
		await commands.get("ultrafast")!("", ctx);
		assert.equal(controller.getMode(ctx.model), undefined);
		await commands.get("ultrafast")!("", ctx);
		events.get("model_select")!(
			{ model: fastModel("openai-codex", "gpt-6-sol") },
			ctx,
		);
		assert.equal(controller.getMode(ctx.model), undefined);
		assert.match(notify.mock.calls.at(-1)![0], /Ultrafast mode disabled/u);
		ctx.model = fastModel("openai-codex", "gpt-6-sol");
		await commands.get("ultrafast")!("", ctx);
		assert.match(notify.mock.calls.at(-1)![0], /not available/u);
		await commands.get("ultrafast")!("on", ctx);
		assert.equal(notify.mock.calls.at(-1)![0], "Usage: /ultrafast");
	});
});

describe("enableFastPayload", () => {
	it.each([
		"gpt-6.1-terra",
		"gpt-6-astra",
		"gpt-6.1-sol",
		"gpt-6-sol",
		"gpt-6-luna",
	])("adds the priority service tier to %s payloads", (id) => {
		const payload = { model: id, stream: true };

		assert.deepEqual(
			enableFastPayload(payload, { provider: "openai-codex", id }),
			{ model: id, stream: true, service_tier: "priority" },
		);
		assert.deepEqual(payload, { model: id, stream: true });
	});

	it.each(["claude-fable-5-2", "claude-opus-5-5", "claude-opus-5"])(
		"adds fast speed to %s payloads",
		(id) => {
			assert.deepEqual(
				enableFastPayload({ model: id }, { provider: "anthropic", id }),
				{ model: id, speed: "fast" },
			);
		},
	);

	it("does not modify a request for a different model", () => {
		assert.equal(
			enableFastPayload(
				{ model: "gpt-6-luna" },
				{ provider: "openai-codex", id: "gpt-6.2-sol" },
			),
			undefined,
		);
	});
});

describe("adjustFastCost", () => {
	it.each([
		["headers-first", "claude-opus-5", true],
		["payload-first", "claude-opus-5", true],
		["headers-first", "claude-fable-5-2", false],
		["payload-first", "claude-opus-5-5", false],
	])(
		"pins Anthropic Fast across %s hooks and retries for %s",
		(order, id, requiresBeta) => {
			type Handler = (
				event: Record<string, unknown>,
				ctx: ExtensionContext,
			) => unknown;
			const handlers = new Map<string, Handler>();
			const controller = registerFastFeature({
				registerCommand: vi.fn(),
				on: (name: string, handler: Handler) => handlers.set(name, handler),
			} as unknown as ExtensionAPI);
			const model = fastModel("anthropic", id);
			const ctx = { model } as ExtensionContext;
			const headers: Record<string, string | null> = {};
			const runHeaders = (): unknown =>
				handlers.get("before_provider_headers")!({ headers }, ctx);
			const runPayload = (): unknown =>
				handlers.get("before_provider_request")!(
					{ payload: { model: model.id } },
					ctx,
				);
			controller.setMode("fast", model);
			runHeaders();
			expect(headers).toEqual({}); // idle warming has no Fast headers
			handlers.get("turn_start")!({}, ctx);
			let payload: unknown;
			if (order === "headers-first") runHeaders();
			else payload = runPayload();
			controller.setMode(undefined, model);
			if (order === "headers-first") payload = runPayload();
			else runHeaders();
			expect(headers["anthropic-beta"]).toBe(
				requiresBeta ? "fast-mode-2026-02-01" : undefined,
			);
			expect(payload).toEqual({ model: model.id, speed: "fast" });
			runHeaders();
			expect(runPayload()).toEqual({ model: model.id, speed: "fast" });
			const result = handlers.get("message_end")!(
				{ message: assistant(model.provider, model.id) },
				ctx,
			) as { message: AssistantMessage };
			expect(result.message.usage.cost.total).toBe(7.5);
			handlers.get("turn_start")!({}, ctx);
			const nextHeaders = {};
			handlers.get("before_provider_headers")!({ headers: nextHeaders }, ctx);
			expect(nextHeaders).toEqual({});
			expect(runPayload()).toBeUndefined();
		},
	);

	it("isolates idle warming, preserves foreground retry speed, and clears state at turn boundaries", () => {
		type Handler = (
			event: Record<string, unknown>,
			ctx: ExtensionContext,
		) => unknown;
		const handlers = new Map<string, Handler>();
		const controller = registerFastFeature({
			registerCommand: vi.fn(),
			on: (name: string, handler: Handler) => handlers.set(name, handler),
		} as unknown as ExtensionAPI);
		const model = fastModel("openai-codex", "gpt-6-astra");
		const ctx = { model } as ExtensionContext;
		const emit = (name: string, event: Record<string, unknown> = {}): unknown =>
			handlers.get(name)!(event, ctx);
		const request = (): unknown =>
			emit("before_provider_request", { payload: { model: model.id } });
		const finish = (): { message: AssistantMessage } | undefined =>
			emit("message_end", { message: assistant(model.provider, model.id) }) as
				| { message: AssistantMessage }
				| undefined;

		expect(emit("cache_warming_decision")).toBeUndefined();
		controller.setMode("fast", model);
		expect(emit("cache_warming_decision")).toEqual({ action: "stop" });
		expect(request()).toBeUndefined(); // idle warm stays at the standard tier
		controller.setMode(undefined, model);
		emit("turn_start");
		expect(request()).toBeUndefined();
		expect(finish()).toBeUndefined();

		controller.setMode("ultrafast", model);
		expect(emit("cache_warming_decision")).toEqual({ action: "stop" });
		emit("turn_start");
		expect(request()).toEqual({ model: model.id, service_tier: "ultrafast" });
		controller.setMode(undefined, model);
		expect(emit("cache_warming_decision")).toEqual({ action: "stop" });
		// Retries retain the original tier after a UI change in flight.
		expect(request()).toEqual({ model: model.id, service_tier: "ultrafast" });
		expect(request()).toEqual({ model: model.id, service_tier: "ultrafast" });
		expect(finish()?.message.usage.cost.total).toBe(22.5);
		expect(emit("cache_warming_decision")).toBeUndefined();

		controller.setMode(undefined, model);
		emit("turn_start");
		expect(request()).toBeUndefined();
		controller.setMode("fast", model);
		expect(request()).toBeUndefined(); // retry of a standard request
		expect(finish()).toBeUndefined();
		emit("turn_start");
		expect(request()).toEqual({ model: model.id, service_tier: "priority" });
		expect(finish()?.message.usage.cost.total).toBe(7.5);

		for (const boundary of [
			"turn_start",
			"agent_end",
			"session_start",
			"session_shutdown",
		]) {
			emit("turn_start");
			request();
			emit(boundary);
			expect(finish()).toBeUndefined();
		}
	});

	it("applies the OpenAI API Fast multiplier for GPT-5.5", () => {
		const message = assistant("openai", "gpt-5.5");
		const adjusted = adjustFastCost(message, fastModel("openai", "gpt-5.5"));

		assert.deepEqual(adjusted.usage.cost, {
			input: 2.5,
			output: 5,
			cacheRead: 1.25,
			cacheWrite: 0.625,
			total: 9.375,
		});
		assert.equal(message.usage.cost.total, 3.75);
	});

	it.each(["gpt-6.1-terra", "gpt-6-astra", "gpt-6.1-sol"])(
		"applies the %s Fast multiplier",
		(id) => {
			const message = assistant("openai-codex", id);
			const adjusted = adjustFastCost(message, fastModel("openai-codex", id));

			assert.deepEqual(adjusted.usage.cost, {
				input: 2,
				output: 4,
				cacheRead: 1,
				cacheWrite: 0.5,
				total: 7.5,
			});
			assert.equal(message.usage.cost.total, 3.75);
		},
	);

	it("applies the Anthropic Fast multiplier", () => {
		const adjusted = adjustFastCost(
			assistant("anthropic", "claude-opus-5"),
			fastModel("anthropic", "claude-opus-5"),
		);

		assert.equal(adjusted.usage.cost.total, 7.5);
	});

	it("does not adjust a response from a different model", () => {
		const message = assistant("openai-codex", "gpt-6-luna");

		assert.equal(
			adjustFastCost(message, fastModel("openai-codex", "gpt-6.2-sol")),
			message,
		);
	});
});

describe("addAnthropicFastBeta", () => {
	it("preserves existing beta features and appends Fast mode once", () => {
		const headers = { "Anthropic-Beta": "oauth-2025-04-20" };

		addAnthropicFastBeta(headers);
		addAnthropicFastBeta(headers);

		assert.equal(
			headers["Anthropic-Beta"],
			"oauth-2025-04-20,fast-mode-2026-02-01",
		);
	});
});
