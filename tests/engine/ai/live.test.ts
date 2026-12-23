import { describe, expect, it } from "vitest";
import { createDefaultLlmClient } from "../../../src/engine/ai/client.js";

const live =
	process.env.LLM_LIVE_TEST === "1" &&
	Boolean(process.env.DRY_RUNN_LLM_API_KEY);

describe.skipIf(!live)("live OpenAI-compatible provider", () => {
	it("returns strict JSON for a bounded overview explanation", async () => {
		const client = createDefaultLlmClient();
		if (!client) throw new Error("live test requires DRY_RUNN_LLM_API_KEY");
		const content = await client.complete({
			target: "overview",
			system:
				'Return strict JSON only: {"text": string, "evidence": [{"kind": string, "path": string|null, "detail": string|null}]}. Do not invent anything.',
			user: [
				"<<<UNTRUSTED_REPOSITORY_DATA>>>",
				JSON.stringify({
					target: "overview",
					commands: [],
					environmentVariables: [],
					findings: {
						purpose: { status: "verified", value: "A small demo repository." },
					},
					evidenceCandidates: [
						{ kind: "documentation", path: "README.md", detail: null },
					],
				}),
				"<<<END_UNTRUSTED_REPOSITORY_DATA>>>",
			].join("\n"),
			timeoutMs: 20_000,
			maxOutputTokens: 300,
		});
		const parsed = JSON.parse(content) as {
			text?: unknown;
			evidence?: unknown[];
		};
		expect(typeof parsed.text).toBe("string");
		expect(Array.isArray(parsed.evidence)).toBe(true);
	});
});
