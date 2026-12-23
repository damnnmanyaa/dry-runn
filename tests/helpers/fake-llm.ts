import type {
	AiTarget,
	LlmClient,
	LlmRequest,
} from "../../src/engine/ai/client.js";

export class FakeLlmClient implements LlmClient {
	readonly requests: LlmRequest[] = [];

	constructor(
		private readonly handler: (
			request: LlmRequest,
			index: number,
		) => string | Promise<string>,
	) {}

	async complete(request: LlmRequest): Promise<string> {
		const index = this.requests.length;
		this.requests.push(request);
		return this.handler(request, index);
	}
}

export function groundedResponse(
	request: LlmRequest,
	texts: Partial<Record<AiTarget, string>> = {},
): string {
	const raw = request.user
		.split("\n")
		.find((line) => line.startsWith("{"))
		?.trim();
	const payload = JSON.parse(raw ?? "{}") as {
		evidenceCandidates?: unknown[];
	};
	const fallback: Record<AiTarget, string> = {
		overview:
			"The repository is described by the recorded documentation evidence.",
		architecture:
			"The repository structure follows the recorded important files and modules.",
		failure:
			"The run is partial because the recorded execution step did not succeed.",
		notes:
			"The repository is described by the recorded documentation evidence.",
	};
	return JSON.stringify({
		text: texts[request.target] ?? fallback[request.target],
		evidence: (payload.evidenceCandidates ?? []).slice(0, 1),
	});
}
