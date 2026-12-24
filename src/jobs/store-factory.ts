import { resolve } from "node:path";
import { SqliteJobStore } from "./sqlite-store.js";
import {
	DEFAULT_REPORT_RETENTION_MS,
	InMemoryJobStore,
	type JobStore,
	REPORT_RETENTION_DAYS,
} from "./store.js";

export class StoreConfigError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "StoreConfigError";
	}
}

export interface StoreConfig {
	kind: "sqlite" | "memory";
	path: string | null;
	retentionMs: number;
}

export function storeConfigFromEnv(
	env: NodeJS.ProcessEnv = process.env,
): StoreConfig {
	const kind = (env.DRY_RUNN_STORE?.trim().toLowerCase() || "sqlite") as string;
	if (kind !== "sqlite" && kind !== "memory") {
		throw new StoreConfigError(
			"DRY_RUNN_STORE must be either sqlite or memory",
		);
	}
	const rawDays = env.DRY_RUNN_REPORT_RETENTION_DAYS?.trim();
	let retentionMs = DEFAULT_REPORT_RETENTION_MS;
	if (rawDays !== undefined && rawDays !== "") {
		if (!/^\d+$/.test(rawDays)) {
			throw new StoreConfigError(
				"DRY_RUNN_REPORT_RETENTION_DAYS must be a positive integer",
			);
		}
		const days = Number(rawDays);
		if (!Number.isSafeInteger(days) || days <= 0) {
			throw new StoreConfigError(
				"DRY_RUNN_REPORT_RETENTION_DAYS must be a positive integer",
			);
		}
		retentionMs = days * 24 * 60 * 60 * 1000;
	}
	if (kind === "memory") {
		return { kind, path: null, retentionMs };
	}
	const rawPath = env.DRY_RUNN_DB_PATH?.trim();
	const path =
		rawPath && rawPath !== ""
			? rawPath === ":memory:"
				? rawPath
				: resolve(rawPath)
			: resolve(process.cwd(), ".dry-runn", "jobs.sqlite");
	return { kind, path, retentionMs };
}

export function createJobStoreFromEnv(
	env: NodeJS.ProcessEnv = process.env,
): JobStore {
	const config = storeConfigFromEnv(env);
	if (config.kind === "memory") {
		return new InMemoryJobStore({ retentionMs: config.retentionMs });
	}
	return new SqliteJobStore({
		path: config.path ?? resolve(process.cwd(), ".dry-runn", "jobs.sqlite"),
		retentionMs: config.retentionMs,
	});
}

export { REPORT_RETENTION_DAYS };
