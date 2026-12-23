import { describe, expect, it, vi } from "vitest";
import {
	createDefaultLlmClient,
	createOpenAiCompatibleClient,
	LLM_LIMITS,
	type LlmConfig,
	llmConfigFromEnv,
} from "../../../src/engine/ai/client.js";

const config: LlmConfig = {
	baseUrl: "https://llm.example.test/v1",
	model: "small-model",
	apiKey: "secret-test-key",
	timeoutMs: 5_000,
};

describe("LLM configuration", () => {
	it("is disabled when the API key is missing", () => {
		expect(llmConfigFromEnv({})).toBeNull();
		expect(createDefaultLlmClient({})).toBeNull();
		expect(llmConfigFromEnv({ DRY_RUNN_LLM_API_KEY: "  " })).toBeNull();
	});

	it("reads base URL, model and key from server environment", () => {
		expect(
			llmConfigFromEnv({
				DRY_RUNN_LLM_API_KEY: "key",
				DRY_RUNN_LLM_MODEL: "fast",
				DRY_RUNN_LLM_BASE_URL: "http://localhost:8080/v1/",
			}),
		).toEqual({
			apiKey: "key",
			model: "fast",
			baseUrl: "http://localhost:8080/v1",
			timeoutMs: LLM_LIMITS.timeoutMs,
		});
	});

	it("uses an OpenAI-compatible default endpoint and small-model default", () => {
		expect(llmConfigFromEnv({ DRY_RUNN_LLM_API_KEY: "key" })).toMatchObject({
			baseUrl: "https://api.openai.com/v1",
			model: "gpt-4o-mini",
		});
	});
});

describe("OpenAI-compatible client", () => {
	it("sends a bounded JSON request and returns content", async () => {
		const fetchImpl = vi.fn(async () => {
			return new Response(
				JSON.stringify({
					choices: [{ message: { content: '{"text":"ok","evidence":[]}' } }],
				}),
				{ status: 200 },
			);
		}) as unknown as typeof fetch;
		const client = createOpenAiCompatibleClient(config, fetchImpl);
		const content = await client.complete({
			target: "overview",
			system: "system",
			user: "user",
			timeoutMs: 1000,
			maxOutputTokens: 9999,
		});
		expect(content).toBe('{"text":"ok","evidence":[]}');
		const [url, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock
			.calls[0] as [string, RequestInit];
		expect(url).toBe("https://llm.example.test/v1/chat/completions");
		expect(init.method).toBe("POST");
		expect((init.headers as Record<string, string>).authorization).toBe(
			"Bearer secret-test-key",
		);
		const body = JSON.parse(String(init.body)) as {
			model: string;
			max_tokens: number;
			response_format: { type: string };
			messages: { role: string; content: string }[];
		};
		expect(body.model).toBe("small-model");
		expect(body.max_tokens).toBe(LLM_LIMITS.maxOutputTokens);
		expect(body.response_format).toEqual({ type: "json_object" });
		expect(body.messages.map((message) => message.role)).toEqual([
			"system",
			"user",
		]);
	});

	it("rejects non-success responses without leaking the API key", async () => {
		const fetchImpl = vi.fn(
			async () => new Response("upstream error", { status: 500 }),
		) as unknown as typeof fetch;
		const client = createOpenAiCompatibleClient(config, fetchImpl);
		await expect(
			client.complete({
				target: "overview",
				system: "system",
				user: "user",
				timeoutMs: 1000,
				maxOutputTokens: 100,
			}),
		).rejects.toThrow("LLM provider returned HTTP 500");
	});

	it("rejects empty content and oversized prompts", async () => {
		const fetchImpl = vi.fn(
			async () =>
				new Response(
					JSON.stringify({ choices: [{ message: { content: "" } }] }),
					{
						status: 200,
					},
				),
		) as unknown as typeof fetch;
		const client = createOpenAiCompatibleClient(config, fetchImpl);
		await expect(
			client.complete({
				target: "overview",
				system: "system",
				user: "user",
				timeoutMs: 1000,
				maxOutputTokens: 100,
			}),
		).rejects.toThrow("LLM provider returned no content");
		await expect(
			client.complete({
				target: "overview",
				system: "system",
				user: "x".repeat(LLM_LIMITS.maxPromptChars + 1),
				timeoutMs: 1000,
				maxOutputTokens: 100,
			}),
		).rejects.toThrow("LLM prompt exceeded");
	});
});
