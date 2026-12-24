import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { SqliteJobStore } from "../../src/jobs/sqlite-store.js";
import {
	InMemoryJobStore,
	REPORT_RETENTION_DAYS,
} from "../../src/jobs/store.js";
import {
	createJobStoreFromEnv,
	StoreConfigError,
	storeConfigFromEnv,
} from "../../src/jobs/store-factory.js";

describe("persistent store configuration", () => {
	it("defaults to SQLite under .dry-runn with 3-day retention", () => {
		expect(storeConfigFromEnv({})).toEqual({
			kind: "sqlite",
			path: resolve(process.cwd(), ".dry-runn", "jobs.sqlite"),
			retentionMs: 3 * 24 * 60 * 60 * 1000,
		});
		expect(REPORT_RETENTION_DAYS).toBe(3);
	});

	it("supports memory fallback, custom DB path and retention env", () => {
		expect(
			storeConfigFromEnv({
				DRY_RUNN_STORE: "MEMORY",
				DRY_RUNN_REPORT_RETENTION_DAYS: "5",
			}),
		).toEqual({
			kind: "memory",
			path: null,
			retentionMs: 5 * 24 * 60 * 60 * 1000,
		});
		expect(
			storeConfigFromEnv({
				DRY_RUNN_STORE: "sqlite",
				DRY_RUNN_DB_PATH: "/tmp/custom.sqlite",
				DRY_RUNN_REPORT_RETENTION_DAYS: "1",
			}),
		).toEqual({
			kind: "sqlite",
			path: "/tmp/custom.sqlite",
			retentionMs: 86_400_000,
		});
		expect(
			storeConfigFromEnv({
				DRY_RUNN_DB_PATH: "relative.sqlite",
				DRY_RUNN_REPORT_RETENTION_DAYS: "1",
			}).path,
		).toBe(resolve("relative.sqlite"));
	});

	it("rejects invalid store or retention config without leaking values", () => {
		expect(() => storeConfigFromEnv({ DRY_RUNN_STORE: "mysql" })).toThrow(
			StoreConfigError,
		);
		for (const days of ["0", "-1", "abc", "1.5"]) {
			expect(() =>
				storeConfigFromEnv({ DRY_RUNN_REPORT_RETENTION_DAYS: days }),
			).toThrow(/positive integer/);
		}
	});

	it("creates memory or SQLite stores from env", () => {
		const memory = createJobStoreFromEnv({
			DRY_RUNN_STORE: "memory",
			DRY_RUNN_REPORT_RETENTION_DAYS: "1",
		});
		expect(memory).toBeInstanceOf(InMemoryJobStore);
		memory.close();

		const dir = mkdtempSync(join(tmpdir(), "dry-runn-factory-"));
		const path = join(dir, "nested", "jobs.sqlite");
		try {
			const sqlite = createJobStoreFromEnv({
				DRY_RUNN_STORE: "sqlite",
				DRY_RUNN_DB_PATH: path,
				DRY_RUNN_REPORT_RETENTION_DAYS: "1",
			});
			expect(sqlite).toBeInstanceOf(SqliteJobStore);
			sqlite.close();
			expect(existsSync(path)).toBe(true);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
