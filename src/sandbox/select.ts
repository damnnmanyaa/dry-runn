import { redactText } from "../security/redaction.js";
import { DockerSandboxProvider } from "./docker.js";
import { createModalProviderFromEnv, ModalConfigError } from "./modal.js";
import type { SandboxProvider } from "./provider.js";

export type SandboxProviderKind = "docker" | "modal";

export class SandboxProviderConfigError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "SandboxProviderConfigError";
	}
}

export function sandboxProviderKindFromEnv(
	env: NodeJS.ProcessEnv = process.env,
): SandboxProviderKind {
	const raw = env.DRY_RUNN_SANDBOX_PROVIDER?.trim().toLowerCase() || "docker";
	if (raw === "docker" || raw === "modal") return raw;
	throw new SandboxProviderConfigError(
		"DRY_RUNN_SANDBOX_PROVIDER must be either docker or modal",
	);
}

export async function createSandboxProviderFromEnv(
	env: NodeJS.ProcessEnv = process.env,
	publishedPorts: number[] = [],
): Promise<{ provider: SandboxProvider; kind: SandboxProviderKind }> {
	const kind = sandboxProviderKindFromEnv(env);
	if (kind === "docker") {
		return {
			provider: new DockerSandboxProvider({ publishedPorts }),
			kind,
		};
	}
	try {
		const provider = await createModalProviderFromEnv(env, publishedPorts);
		return { provider, kind };
	} catch (error) {
		if (error instanceof ModalConfigError) throw error;
		const detail = redactText(
			error instanceof Error ? error.message : String(error),
		).slice(0, 240);
		throw new SandboxProviderConfigError(
			`failed to create Modal sandbox provider: ${detail}`,
		);
	}
}
