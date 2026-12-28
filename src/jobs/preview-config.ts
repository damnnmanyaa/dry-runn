import { PREVIEW_LIFETIME_MINUTES, PREVIEW_PORTS } from "./preview.js";

export const HOSTED_PREVIEW_ENV = "DRY_RUNN_HOSTED_PREVIEW";
export const PREVIEW_LIFETIME_ENV = "DRY_RUNN_PREVIEW_LIFETIME_MINUTES";
export const MIN_PREVIEW_LIFETIME_MINUTES = 25;
export const MAX_PREVIEW_LIFETIME_MINUTES = 30;

export class PreviewConfigError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "PreviewConfigError";
	}
}

export function hostedPreviewEnabledFromEnv(
	env: NodeJS.ProcessEnv = process.env,
): boolean {
	const raw = env[HOSTED_PREVIEW_ENV]?.trim().toLowerCase();
	if (raw === undefined || raw === "" || raw === "0" || raw === "false") {
		return false;
	}
	if (raw === "1" || raw === "true") return true;
	throw new PreviewConfigError(
		`${HOSTED_PREVIEW_ENV} must be 1/true or 0/false; hosted previews are disabled by default`,
	);
}

export function previewLifetimeMinutesFromEnv(
	env: NodeJS.ProcessEnv = process.env,
): number {
	const raw = env[PREVIEW_LIFETIME_ENV];
	if (raw === undefined || raw.trim() === "") {
		return PREVIEW_LIFETIME_MINUTES;
	}
	const trimmed = raw.trim();
	if (!/^\d+$/.test(trimmed)) {
		throw new PreviewConfigError(
			`${PREVIEW_LIFETIME_ENV} must be an integer between ${MIN_PREVIEW_LIFETIME_MINUTES} and ${MAX_PREVIEW_LIFETIME_MINUTES} minutes`,
		);
	}
	const value = Number(trimmed);
	if (
		!Number.isSafeInteger(value) ||
		value < MIN_PREVIEW_LIFETIME_MINUTES ||
		value > MAX_PREVIEW_LIFETIME_MINUTES
	) {
		throw new PreviewConfigError(
			`${PREVIEW_LIFETIME_ENV} must be an integer between ${MIN_PREVIEW_LIFETIME_MINUTES} and ${MAX_PREVIEW_LIFETIME_MINUTES} minutes`,
		);
	}
	return value;
}

export function previewPublishedPorts(
	providerKind: "docker" | "modal",
	hostedPreviewEnabled: boolean,
): number[] {
	if (providerKind === "modal" && !hostedPreviewEnabled) return [];
	return [...PREVIEW_PORTS];
}
