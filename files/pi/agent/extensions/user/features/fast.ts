import { type AssistantMessage, calculateCost } from "@earendil-works/pi-ai";
import type {
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { type RecordLike, isRecord } from "../lib/record";

const ANTHROPIC_FAST_BETA = "fast-mode-2026-02-01";
const ANTHROPIC_FAST_MODEL_IDS = new Set([
	"claude-fable-5-2",
	"claude-opus-5-5",
	"claude-opus-5",
]);

const OPENAI_CODEX_FAST_MODEL_IDS = new Set([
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
]);
// GPT-5.5 and GPT-5.4 still support API Fast after retiring from ChatGPT sign-in.
const OPENAI_FAST_MODEL_IDS = new Set([
	...OPENAI_CODEX_FAST_MODEL_IDS,
	"gpt-5.5",
	"gpt-5.4",
]);
// https://learn.chatgpt.com/api/docs/guides/ultrafast-mode
// https://learn.chatgpt.com/codex/agent-configuration/speed#ultrafast-mode
const OPENAI_ULTRAFAST_MODEL_IDS = new Set([
	"gpt-6.2-astra",
	"gpt-6.2-sol",
	"gpt-6.1-sol",
	"gpt-6-astra",
]);

// Checked additional OpenRouter models against /endpoints on 2026-12-12.
// https://openrouter.ai/docs/guides/features/service-tiers
// Keep only models with explicit /fast, /priority, or /ultrafast endpoints.
export const OPENROUTER_FAST_MODEL_IDS = new Set([
	"anthropic/claude-fable-5.2",
	"anthropic/claude-opus-5.5",
	"anthropic/claude-opus-5",
	"deepseek/deepseek-v4.1-flash-1017",
	"deepseek/deepseek-v4.1-flash",
	"deepseek/deepseek-v4-pro-0813",
	"deepseek/deepseek-v4-pro",
	"deepseek/deepseek-v4-flash-vision-exp",
	"deepseek/deepseek-v4-flash-0731",
	"deepseek/deepseek-v4-flash",
	"google/gemini-4-neon",
	"google/gemini-4-argon",
	"google/gemini-4-carbon",
	"google/gemini-4-hydrogen",
	"google/gemini-3.8-flash",
	"google/gemini-3.7-flash",
	"google/gemini-3.6-flash",
	"google/gemini-3.5-flash",
	"google/gemini-3.5-flash-lite",
	"google/gemini-3.1-pro-preview",
	"google/gemini-3.1-flash-lite",
	"google/gemini-3-flash-preview",
	"google/gemini-2.5-flash-lite",
	"google/gemma-4-31b-it",
	"google/gemma-3-27b-it",
	"google/gemma-3-12b-it",
	"google/gemma-3-4b-it",
	"meta-llama/llama-guard-4-12b",
	"meta-llama/llama-4-scout",
	"minimax/minimax-m3",
	"mistralai/mistral-small-3.2-24b-instruct",
	"moonshotai/kimi-k3.1-pro",
	"moonshotai/kimi-k3",
	"moonshotai/kimi-k2.6",
	"nvidia/nemotron-3-ultra-550b-a55b",
	"nvidia/nemotron-3-super-120b-a12b",
	"openai/gpt-6.3-astra",
	"openai/gpt-6.2-astra-pro",
	"openai/gpt-6.2-astra",
	"openai/gpt-6.2-sol-pro",
	"openai/gpt-6.2-sol",
	"openai/gpt-6.1-terra-pro",
	"openai/gpt-6.1-terra",
	"openai/gpt-6.1-sol-pro",
	"openai/gpt-6.1-sol",
	"openai/gpt-6-astra-pro",
	"openai/gpt-6-astra",
	"openai/gpt-6-sol-pro",
	"openai/gpt-6-sol",
	"openai/gpt-6-luna-pro",
	"openai/gpt-6-luna",
	"openai/gpt-5.6-terra-pro",
	"openai/gpt-5.6-terra",
	"openai/gpt-5.6-sol-pro",
	"openai/gpt-5.6-sol",
	"openai/gpt-5.6-luna-pro",
	"openai/gpt-5.6-luna",
	"openai/gpt-5.5",
	"openai/gpt-5.4",
	"openai/gpt-5.4-mini",
	"openai/gpt-5.3-codex",
	"openai/gpt-5.2",
	"openai/gpt-5.1",
	"openai/gpt-oss-120b",
	"qwen/qwen4-35b-a3b",
	"qwen/qwen3.8-27b",
	"qwen/qwen3.6-35b-a3b",
	"qwen/qwen3.6-27b",
	"qwen/qwen3.5-397b-a17b",
	"qwen/qwen3.5-27b",
	"qwen/qwen3.5-9b",
	"qwen/qwen3-next-80b-a3b-instruct",
	"qwen/qwen3-235b-a22b-2507",
	"qwen/qwen3-32b",
	"qwen/qwen3-30b-a3b",
	"qwen/qwen3-14b",
	"thinkingmachines/inkling-2-small",
	"thinkingmachines/inkling-2-mini",
	"x-ai/grok-4.7",
	"x-ai/grok-4.6",
	"x-ai/grok-4.5",
	"x-ai/grok-4.3",
	"x-ai/grok-4.20-multi-agent",
	"x-ai/grok-4.20",
	"x-ai/grok-build-0.1",
	"z-ai/glm-5.3",
	"z-ai/glm-5.3-flash",
	"z-ai/glm-5.2",
]);
export const OPENROUTER_ULTRAFAST_MODEL_IDS = new Set([
	"openai/gpt-6.2-astra-pro",
	"openai/gpt-6.2-astra",
	"openai/gpt-6.2-sol-pro",
	"openai/gpt-6.2-sol",
	"openai/gpt-6.1-sol-pro",
	"openai/gpt-6.1-sol",
	"openai/gpt-6-astra-pro",
	"openai/gpt-6-astra",
]);

type FastModel = NonNullable<ExtensionContext["model"]>;
export type ModelIdentity = Pick<FastModel, "provider" | "id">;
export type SpeedMode = "fast" | "ultrafast";

interface SpeedProfile {
	fastModels: ReadonlySet<string>;
	ultrafastModels: ReadonlySet<string>;
	fastMultiplier: (id: string) => number | undefined;
	ultrafastMultiplier: ((id: string) => number) | undefined;
	fastPayload: RecordLike;
}

const OPENAI_SPEED_PROFILE: SpeedProfile = {
	fastModels: OPENAI_FAST_MODEL_IDS,
	ultrafastModels: OPENAI_ULTRAFAST_MODEL_IDS,
	fastMultiplier: (id) => (id === "gpt-5.5" ? 2.5 : 2),
	// GPT-6.2 Ultrafast is 3x until March 1, 2027 (midnight Pacific), then 6x.
	// https://learn.chatgpt.com/codex/pricing#speed-multipliers
	ultrafastMultiplier: (id) =>
		id.startsWith("gpt-6.2-") &&
		Date.now() < Date.parse("2027-03-01T00:00:00-08:00")
			? 3
			: 6,
	fastPayload: { service_tier: "priority" },
};

const SPEED_PROFILES: Readonly<Partial<Record<string, SpeedProfile>>> = {
	openai: OPENAI_SPEED_PROFILE,
	"openai-codex": {
		...OPENAI_SPEED_PROFILE,
		fastModels: OPENAI_CODEX_FAST_MODEL_IDS,
	},
	openrouter: {
		fastModels: OPENROUTER_FAST_MODEL_IDS,
		ultrafastModels: OPENROUTER_ULTRAFAST_MODEL_IDS,
		// Routing can fall back off-tier; rates depend on the serving endpoint.
		fastMultiplier: () => undefined,
		ultrafastMultiplier: undefined,
		fastPayload: { service_tier: "priority" },
	},
	"opencode-go": {
		// Go forwards Responses request fields unchanged; upstream tier execution
		// is not guaranteed. Do not assume OpenAI's rates for Go subscription usage.
		// https://opencode.ai/docs/go/
		fastModels: new Set(["gpt-6-luna", "gpt-5.6-luna", "grok-4.7"]),
		ultrafastModels: new Set(),
		fastMultiplier: () => undefined,
		ultrafastMultiplier: undefined,
		fastPayload: { service_tier: "priority" },
	},
	anthropic: {
		fastModels: ANTHROPIC_FAST_MODEL_IDS,
		ultrafastModels: new Set(),
		fastMultiplier: () => 2,
		ultrafastMultiplier: undefined,
		fastPayload: { speed: "fast" },
	},
};

function getSpeedProfile(
	model: ModelIdentity | undefined,
	mode: SpeedMode = "fast",
): SpeedProfile | undefined {
	const profile = model && SPEED_PROFILES[model.provider];
	return model &&
		profile?.[mode === "fast" ? "fastModels" : "ultrafastModels"].has(model.id)
		? profile
		: undefined;
}

export function supportsFast(model: ModelIdentity | undefined): boolean {
	return getSpeedProfile(model) !== undefined;
}

export function supportsUltrafast(model: ModelIdentity | undefined): boolean {
	return getSpeedProfile(model, "ultrafast") !== undefined;
}

export function enableFastPayload(
	payload: unknown,
	model: ModelIdentity | undefined,
	mode: SpeedMode = "fast",
): unknown {
	if (!isRecord(payload) || payload.model !== model?.id) return undefined;
	const profile = getSpeedProfile(model, mode);
	return profile
		? {
				...payload,
				...(mode === "ultrafast"
					? { service_tier: "ultrafast" }
					: profile.fastPayload),
			}
		: undefined;
}

export function adjustFastCost(
	message: AssistantMessage,
	model: FastModel | undefined,
	mode: SpeedMode = "fast",
): AssistantMessage {
	// Purchased-credit rates; included subscription usage has a separate multiplier.
	const profile = getSpeedProfile(model, mode);
	const multiplier =
		model &&
		(mode === "ultrafast"
			? profile?.ultrafastMultiplier?.(model.id)
			: profile?.fastMultiplier(model.id));
	if (
		multiplier === undefined ||
		message.provider !== model?.provider ||
		message.model !== model.id
	) {
		return message;
	}

	const usage = {
		...message.usage,
		cost: { ...message.usage.cost },
	};
	const cost = calculateCost(model, usage);
	usage.cost = {
		input: cost.input * multiplier,
		output: cost.output * multiplier,
		cacheRead: cost.cacheRead * multiplier,
		cacheWrite: cost.cacheWrite * multiplier,
		total: cost.total * multiplier,
	};
	return { ...message, usage };
}

export function addAnthropicFastBeta(
	headers: Record<string, string | null>,
): void {
	const headerName =
		Object.keys(headers).find(
			(name) => name.toLowerCase() === "anthropic-beta",
		) ?? "anthropic-beta";
	const features = (headers[headerName] ?? "")
		.split(",")
		.map((feature) => feature.trim())
		.filter(Boolean);

	if (!features.includes(ANTHROPIC_FAST_BETA)) {
		features.push(ANTHROPIC_FAST_BETA);
	}
	headers[headerName] = features.join(",");
}

export interface FastController {
	onChange?: () => void;
	getMode: (model: ModelIdentity | undefined) => SpeedMode | undefined;
	setMode: (
		mode: SpeedMode | undefined,
		model: ModelIdentity | undefined,
	) => void;
	isEnabled: (model: ModelIdentity | undefined) => boolean;
	setEnabled: (enabled: boolean, model: ModelIdentity | undefined) => void;
}

export function registerFastFeature(pi: ExtensionAPI): FastController {
	let mode: SpeedMode | undefined;
	let awaitingTurnRequest = false;
	let activeRequest:
		| { model: FastModel; mode: SpeedMode | undefined }
		| undefined;
	const controller: FastController = {
		getMode: (model) => {
			if (mode === "ultrafast")
				return supportsUltrafast(model) ? mode : undefined;
			return mode === "fast" && supportsFast(model) ? mode : undefined;
		},
		setMode: (value, model) => {
			mode =
				value === "ultrafast"
					? supportsUltrafast(model)
						? value
						: undefined
					: value === "fast" && supportsFast(model)
						? value
						: undefined;
			controller.onChange?.();
		},
		isEnabled: (model) => controller.getMode(model) === "fast",
		setEnabled: (value, model) =>
			controller.setMode(value ? "fast" : undefined, model),
	};

	for (const speed of ["fast", "ultrafast"] as const) {
		const label = speed === "fast" ? "Fast" : "Ultrafast";
		pi.registerCommand(speed, {
			description: `Toggle ${label} mode for supported models`,
			handler: async (args, ctx) => {
				if (args.trim()) {
					ctx.ui.notify(`Usage: /${speed}`, "warning");
					return;
				}
				if (
					!(speed === "fast"
						? supportsFast(ctx.model)
						: supportsUltrafast(ctx.model))
				) {
					ctx.ui.notify(
						`${label} mode is not available for this model`,
						"warning",
					);
					return;
				}

				controller.setMode(mode === speed ? undefined : speed, ctx.model);
				ctx.ui.notify(
					`${label} mode ${mode === speed ? "enabled" : "disabled"}`,
					"info",
				);
			},
		});
	}

	pi.on("model_select", (event, ctx) => {
		if (!mode || controller.getMode(event.model)) return;

		const label = mode === "fast" ? "Fast" : "Ultrafast";
		controller.setMode(undefined, event.model);
		ctx.ui.notify(`${label} mode disabled for the selected model`, "info");
	});

	function clearRequest(): void {
		awaitingTurnRequest = false;
		activeRequest = undefined;
	}
	function captureTurnRequest(model: FastModel | undefined): void {
		if (!awaitingTurnRequest || !model) return;
		activeRequest = { model, mode: controller.getMode(model) };
		awaitingTurnRequest = false;
	}
	pi.on("turn_start", () => {
		clearRequest();
		awaitingTurnRequest = true;
	});
	pi.on("agent_end", clearRequest);
	pi.on("session_start", clearRequest);
	pi.on("session_shutdown", clearRequest);
	pi.on("cache_warming_decision", (_event, ctx) => {
		// Pi does not identify warming calls in its payload/header hooks, and
		// warming has no message_end for tier cost correction. Stop it while a
		// speed tier is selected or still serving an in-flight foreground request.
		if (activeRequest?.mode || controller.getMode(ctx.model))
			return { action: "stop" };
	});

	pi.on("before_provider_request", (event, ctx) => {
		if (!isRecord(event.payload) || event.payload.model !== ctx.model?.id)
			return;
		// Cache warming reuses onPayload but has no assistant message_end. Only
		// the first foreground hook after turn_start owns the response's rate.
		// Keep that speed for retries even when the UI mode changes in flight.
		captureTurnRequest(ctx.model);
		const requestMode = activeRequest?.mode;
		if (!requestMode) return;
		const payload = enableFastPayload(event.payload, ctx.model, requestMode);
		return payload;
	});

	pi.on("before_provider_headers", (event, ctx) => {
		// Pi assembles authentication headers before building the payload on
		// Anthropic; other providers may invoke these hooks in the reverse order.
		captureTurnRequest(ctx.model);
		const requestMode = activeRequest?.mode;
		if (
			requestMode === "fast" &&
			ctx.model?.provider === "anthropic" &&
			ctx.model.id === "claude-opus-5"
		)
			addAnthropicFastBeta(event.headers);
	});

	pi.on("message_end", (event) => {
		if (event.message.role !== "assistant") return;
		const request = activeRequest;
		clearRequest();
		if (!request?.mode) return;

		const message = adjustFastCost(event.message, request.model, request.mode);
		return { message };
	});

	return controller;
}
