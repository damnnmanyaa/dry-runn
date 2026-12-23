export type AiTarget = "overview" | "architecture" | "failure" | "notes";

export interface LlmRequest {
	target: AiTarget;
	system: string;
	user: string;
	timeoutMs: number;
	maxOutputTokens: number;
}

export interface LlmClient {
	complete(request: LlmRequest): Promise<string>;
}

export interface LlmConfig {
	baseUrl: string;
	model: string;
	apiKey: string;
	timeoutMs: number;
}

export const LLM_LIMITS = {
	timeoutMs: 20_000,
	maxOutputTokens: 800,
	maxPromptChars: 20_000,
} as const;

export const DEFAULT_LLM_BASE_URL = "https://api.openai.com/v1";
export const DEFAULT_LLM_MODEL = "gpt-4o-mini";

export function llmConfigFromEnv(
	env: NodeJS.ProcessEnv = process.env,
): LlmConfig | null {
	const apiKey = env.DRY_RUNN_LLM_API_KEY?.trim();
	if (!apiKey) return null;
	return {
		baseUrl: (
			env.DRY_RUNN_LLM_BASE_URL?.trim() || DEFAULT_LLM_BASE_URL
		).replace(/\/+$/, ""),
		model: env.DRY_RUNN_LLM_MODEL?.trim() || DEFAULT_LLM_MODEL,
		apiKey,
		timeoutMs: LLM_LIMITS.timeoutMs,
	};
}

export function createOpenAiCompatibleClient(
	config: LlmConfig,
	fetchImpl: typeof fetch = fetch,
): LlmClient {
	return {
		async complete(request: LlmRequest): Promise<string> {
			if (
				request.system.length + request.user.length >
				LLM_LIMITS.maxPromptChars
			) {
				throw new Error(
					`LLM prompt exceeded ${LLM_LIMITS.maxPromptChars} characters`,
				);
			}
			const response = await fetchImpl(`${config.baseUrl}/chat/completions`, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					authorization: `Bearer ${config.apiKey}`,
				},
				body: JSON.stringify({
					model: config.model,
					temperature: 0,
					max_tokens: Math.min(
						request.maxOutputTokens,
						LLM_LIMITS.maxOutputTokens,
					),
					response_format: { type: "json_object" },
					messages: [
						{ role: "system", content: request.system },
						{ role: "user", content: request.user },
					],
				}),
				signal: AbortSignal.timeout(
					Math.min(request.timeoutMs, config.timeoutMs),
				),
			});
			if (!response.ok) {
				throw new Error(`LLM provider returned HTTP ${response.status}`);
			}
			const payload = (await response.json().catch(() => null)) as {
				choices?: { message?: { content?: unknown } }[];
			} | null;
			const content = payload?.choices?.[0]?.message?.content;
			if (typeof content !== "string" || content.trim() === "") {
				throw new Error("LLM provider returned no content");
			}
			return content;
		},
	};
}

export function createDefaultLlmClient(
	env: NodeJS.ProcessEnv = process.env,
	fetchImpl: typeof fetch = fetch,
): LlmClient | null {
	const config = llmConfigFromEnv(env);
	return config ? createOpenAiCompatibleClient(config, fetchImpl) : null;
}
