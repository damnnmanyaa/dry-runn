import { createHash, timingSafeEqual } from "node:crypto";

export class AccessConfigError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "AccessConfigError";
	}
}

export interface ApiKeyRecord {
	id: string;
	digest: Buffer;
}

export interface AuthConfig {
	keys: ApiKeyRecord[];
}

export function hashSecret(value: string): Buffer {
	return createHash("sha256").update(value, "utf8").digest();
}

export function parseApiKeys(raw: string | undefined): ApiKeyRecord[] {
	if (raw === undefined || raw.trim() === "") return [];
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		throw new AccessConfigError(
			"DRY_RUNN_API_KEYS must be a JSON object mapping client labels to API keys",
		);
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw new AccessConfigError(
			"DRY_RUNN_API_KEYS must be a JSON object mapping client labels to API keys",
		);
	}
	const records: ApiKeyRecord[] = [];
	const seenDigests = new Set<string>();
	for (const [label, value] of Object.entries(parsed)) {
		if (typeof value !== "string" || value.trim() === "" || /\s/.test(value)) {
			throw new AccessConfigError(
				"DRY_RUNN_API_KEYS entries must have non-empty labels and whitespace-free API keys",
			);
		}
		if (label.trim() === "") {
			throw new AccessConfigError(
				"DRY_RUNN_API_KEYS entries must have non-empty labels and whitespace-free API keys",
			);
		}
		const digest = hashSecret(value);
		const digestKey = digest.toString("hex");
		if (seenDigests.has(digestKey)) {
			throw new AccessConfigError(
				"DRY_RUNN_API_KEYS keys must be unique per client",
			);
		}
		seenDigests.add(digestKey);
		records.push({ id: label.trim(), digest });
	}
	return records;
}

export function parseAdminToken(raw: string | undefined): Buffer | null {
	const value = raw?.trim() ?? "";
	if (value === "") return null;
	if (/\s/.test(value)) {
		throw new AccessConfigError(
			"DRY_RUNN_ADMIN_TOKEN must be a non-empty whitespace-free token",
		);
	}
	return hashSecret(value);
}

export function authConfigFromEnv(
	env: NodeJS.ProcessEnv = process.env,
): AuthConfig {
	return { keys: parseApiKeys(env.DRY_RUNN_API_KEYS) };
}

export function adminTokenFromEnv(
	env: NodeJS.ProcessEnv = process.env,
): Buffer | null {
	return parseAdminToken(env.DRY_RUNN_ADMIN_TOKEN);
}

export function extractBearerToken(
	header: string | string[] | undefined,
): string | null {
	if (typeof header !== "string") return null;
	const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
	return match?.[1] ?? null;
}

export function authenticateBearer(
	auth: AuthConfig,
	header: string | string[] | undefined,
): ApiKeyRecord | null {
	const token = extractBearerToken(header);
	if (token === null || auth.keys.length === 0) return null;
	const candidate = hashSecret(token);
	let matched: ApiKeyRecord | null = null;
	for (const record of auth.keys) {
		if (
			record.digest.length === candidate.length &&
			timingSafeEqual(record.digest, candidate)
		) {
			matched = record;
		}
	}
	return matched;
}

export function adminBearerAuthorized(
	adminDigest: Buffer | null,
	header: string | string[] | undefined,
): boolean {
	if (adminDigest === null) return false;
	const token = extractBearerToken(header);
	if (token === null) return false;
	const candidate = hashSecret(token);
	return (
		adminDigest.length === candidate.length &&
		timingSafeEqual(adminDigest, candidate)
	);
}
