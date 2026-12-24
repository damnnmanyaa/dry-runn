import { describe, expect, it } from "vitest";
import type { Job } from "../../src/jobs/types.js";
import {
	AccessControl,
	accessPolicyFromEnv,
	DEFAULT_ACCESS_POLICY,
} from "../../src/security/access-control.js";
import {
	AccessConfigError,
	adminBearerAuthorized,
	authConfigFromEnv,
	authenticateBearer,
	extractBearerToken,
	parseAdminToken,
	parseApiKeys,
} from "../../src/security/auth.js";

const KEY_A = "alice-secret-key-123";
const KEY_B = "bob-secret-key-456";
const ADMIN = "operator-admin-token";

function activeJob(
	id: string,
	lifecycle: Job["lifecycle"] = "RUNNING",
	previewExpiresAt: string | null = null,
): Job {
	const now = "2026-12-03T00:00:00.000Z";
	return {
		id,
		repoUrl: "https://github.com/owner/repo",
		lifecycle,
		outcome: null,
		createdAt: now,
		updatedAt: now,
		expiresAt: null,
		report:
			lifecycle === "DONE" && previewExpiresAt !== undefined
				? {
						repository: {
							url: "https://github.com/owner/repo",
							defaultBranch: "main",
							commitSha: "abc",
							projectType: "node",
						},
						description: null,
						detectedCommands: [],
						executedCommands: [],
						setupRam: null,
						runtime: null,
						runtimeRam: null,
						preview:
							previewExpiresAt === null
								? null
								: {
										url: "http://127.0.0.1:3000",
										expiresAt: previewExpiresAt,
									},
						summary: "",
						logs: [],
						errors: [],
					}
				: null,
	};
}

function makeControl(options: {
	jobs?: () => Job[];
	clock?: () => number;
	policy?: typeof DEFAULT_ACCESS_POLICY;
	adminToken?: string | null;
}) {
	const control = new AccessControl({
		auth: authConfigFromEnv({
			DRY_RUNN_API_KEYS: JSON.stringify({ alice: KEY_A, bob: KEY_B }),
		}),
		adminTokenHash: parseAdminToken(
			options.adminToken === undefined
				? ADMIN
				: (options.adminToken ?? undefined),
		),
		policy: options.policy ?? DEFAULT_ACCESS_POLICY,
		clock: options.clock ?? (() => 1_000_000),
		getJobs: options.jobs ?? (() => []),
	});
	return control;
}

const bearer = (token: string) => `Bearer ${token}`;

describe("auth config and bearer parsing", () => {
	it("parses env API keys into hashed identities and authenticates Bearer tokens", () => {
		const keys = parseApiKeys(JSON.stringify({ alice: KEY_A, bob: KEY_B }));
		expect(keys.map((key) => key.id)).toEqual(["alice", "bob"]);
		expect(JSON.stringify(keys)).not.toContain(KEY_A);
		const auth = { keys };
		expect(authenticateBearer(auth, bearer(KEY_A))?.id).toBe("alice");
		expect(authenticateBearer(auth, `bearer ${KEY_B}`)?.id).toBe("bob");
		expect(authenticateBearer(auth, bearer("wrong"))).toBeNull();
		expect(authenticateBearer(auth, `Basic ${KEY_A}`)).toBeNull();
		expect(authenticateBearer(auth, undefined)).toBeNull();
		expect(authenticateBearer(auth, `Bearer ${KEY_A} extra`)).toBeNull();
		expect(authenticateBearer({ keys: [] }, bearer(KEY_A))).toBeNull();
		expect(extractBearerToken(`  bearer ${KEY_A}  `)).toBe(KEY_A);
	});

	it("rejects invalid key config without leaking key values", () => {
		expect(parseApiKeys(undefined)).toEqual([]);
		expect(parseApiKeys("  ")).toEqual([]);
		const bad = [
			"not json",
			"[]",
			JSON.stringify({ alice: "" }),
			JSON.stringify({ " ": KEY_A }),
			JSON.stringify({ alice: `has space ${KEY_A}` }),
			JSON.stringify({ alice: KEY_A, bob: KEY_A }),
		];
		for (const raw of bad) {
			let error: unknown;
			try {
				parseApiKeys(raw);
			} catch (caught) {
				error = caught;
			}
			expect(error).toBeInstanceOf(AccessConfigError);
			expect(String(error)).not.toContain(KEY_A);
		}
	});

	it("validates and verifies the separate admin token", () => {
		expect(parseAdminToken(undefined)).toBeNull();
		expect(adminBearerAuthorized(null, bearer(ADMIN))).toBe(false);
		const adminHash = parseAdminToken(ADMIN);
		expect(adminBearerAuthorized(adminHash, bearer(ADMIN))).toBe(true);
		expect(adminBearerAuthorized(adminHash, bearer(KEY_A))).toBe(false);
		expect(adminBearerAuthorized(adminHash, undefined)).toBe(false);
		expect(() => parseAdminToken("has space")).toThrow(AccessConfigError);
		expect(
			() =>
				new AccessControl({
					auth: authConfigFromEnv({
						DRY_RUNN_API_KEYS: JSON.stringify({ alice: KEY_A }),
					}),
					adminTokenHash: parseAdminToken(KEY_A),
					getJobs: () => [],
				}),
		).toThrow(/must differ/);
	});

	it("parses quota policy defaults and env overrides", () => {
		expect(accessPolicyFromEnv({})).toEqual(DEFAULT_ACCESS_POLICY);
		expect(
			accessPolicyFromEnv({
				DRY_RUNN_RATE_LIMIT_REQUESTS_PER_MINUTE: "30",
				DRY_RUNN_RATE_LIMIT_WINDOW_SECONDS: "10",
				DRY_RUNN_QUOTA_JOBS_PER_HOUR: "5",
				DRY_RUNN_JOB_QUOTA_WINDOW_SECONDS: "120",
				DRY_RUNN_QUOTA_CONCURRENT_JOBS_PER_KEY: "1",
				DRY_RUNN_CONCURRENT_JOBS_GLOBAL: "3",
			}),
		).toEqual({
			requestsPerWindow: 30,
			requestWindowMs: 10_000,
			jobsPerWindow: 5,
			jobWindowMs: 120_000,
			concurrentJobsPerClient: 1,
			globalConcurrentJobs: 3,
		});
		expect(() =>
			accessPolicyFromEnv({ DRY_RUNN_QUOTA_JOBS_PER_HOUR: "0" }),
		).toThrow(AccessConfigError);
		expect(() =>
			accessPolicyFromEnv({ DRY_RUNN_CONCURRENT_JOBS_GLOBAL: "abc" }),
		).toThrow(AccessConfigError);
	});
});

describe("AccessControl enforcement", () => {
	it("authenticates clients and rejects missing/invalid credentials", () => {
		const control = makeControl({});
		expect(control.authenticate(bearer(KEY_A))).toEqual({
			ok: true,
			clientId: "alice",
		});
		expect(control.authenticate(bearer("wrong"))).toMatchObject({
			ok: false,
			status: 401,
		});
		expect(control.authenticate(undefined)).toMatchObject({
			ok: false,
			status: 401,
		});
		expect(control.isAdminAuthorized(bearer(ADMIN))).toBe(true);
		expect(control.isAdminAuthorized(bearer(KEY_A))).toBe(false);
	});

	it("enforces the default 60 requests per rolling minute per key", () => {
		let now = 0;
		const control = makeControl({ clock: () => now });
		for (let i = 0; i < 60; i += 1) {
			expect(control.consumeRequest("alice"), `request ${i}`).toEqual({
				ok: true,
			});
		}
		const limited = control.consumeRequest("alice");
		expect(limited).toEqual({
			ok: false,
			status: 429,
			error: "request rate limit exceeded",
			retryAfterSeconds: 60,
		});
		expect(control.consumeRequest("bob")).toEqual({ ok: true });
		now = 59_000;
		expect(control.consumeRequest("alice")).toMatchObject({
			ok: false,
			retryAfterSeconds: 1,
		});
		now = 60_000;
		expect(control.consumeRequest("alice")).toEqual({ ok: true });
	});

	it("enforces 20 job starts per rolling hour per key", () => {
		let now = 0;
		const control = makeControl({ clock: () => now });
		for (let i = 0; i < 20; i += 1) {
			const reservation = control.beginJob("alice");
			expect(reservation.ok, `start ${i}`).toBe(true);
			if (reservation.ok) reservation.commit(`job-${i}`);
		}
		const limited = control.beginJob("alice");
		expect(limited).toMatchObject({
			ok: false,
			status: 429,
			error: "job quota exceeded",
			retryAfterSeconds: 3600,
		});
		expect(control.beginJob("bob")).toMatchObject({ ok: true });
		now = 3_600_000;
		expect(control.beginJob("alice")).toMatchObject({ ok: true });
	});

	it("releases rolled-back job starts and per-key quotas independently", () => {
		const now = 0;
		const control = makeControl({
			clock: () => now,
			policy: {
				...DEFAULT_ACCESS_POLICY,
				jobsPerWindow: 1,
			},
		});
		const rolled = control.beginJob("alice");
		expect(rolled.ok).toBe(true);
		if (rolled.ok) rolled.rollback();
		const next = control.beginJob("alice");
		expect(next).toEqual({
			ok: true,
			commit: expect.any(Function),
			rollback: expect.any(Function),
		});
		if (next.ok) next.rollback();
		expect(control.beginJob("bob")).toMatchObject({ ok: true });
	});

	it("enforces per-key concurrent limits and global concurrent cap", () => {
		const jobs: Job[] = [];
		const control = makeControl({ jobs: () => jobs });
		const reserve = (client: string, id: string) => {
			const r = control.beginJob(client);
			expect(r.ok).toBe(true);
			if (!r.ok) throw new Error("reservation failed");
			r.commit(id);
			jobs.push(activeJob(id, "RUNNING"));
		};
		reserve("alice", "job-1");
		reserve("alice", "job-2");
		expect(control.beginJob("alice")).toMatchObject({
			ok: false,
			status: 429,
			error: "concurrent job limit reached",
			retryAfterSeconds: 1,
		});
		reserve("bob", "job-3");
		reserve("bob", "job-4");
		expect(control.beginJob("bob")).toMatchObject({
			ok: false,
			status: 429,
			error: "concurrent job limit reached",
		});
		expect(control.ownsJob("alice", "job-1")).toBe(true);
		expect(control.ownsJob("bob", "job-1")).toBe(false);
	});

	it("enforces the global cap across different keys", () => {
		const jobs: Job[] = [];
		const control = makeControl({
			jobs: () => jobs,
			policy: { ...DEFAULT_ACCESS_POLICY, concurrentJobsPerClient: 10 },
		});
		const reserve = (client: string, id: string) => {
			const r = control.beginJob(client);
			expect(r.ok).toBe(true);
			if (!r.ok) throw new Error("reservation failed");
			r.commit(id);
			jobs.push(activeJob(id, "RUNNING"));
		};
		reserve("alice", "j1");
		reserve("alice", "j2");
		reserve("alice", "j3");
		reserve("bob", "j4");
		reserve("bob", "j5");
		expect(control.beginJob("bob")).toMatchObject({
			ok: false,
			status: 503,
			error: "global concurrent job limit reached",
		});
	});

	it("counts DONE jobs with live previews as active until EXPIRED", () => {
		let now = Date.parse("2026-12-03T00:00:00.000Z");
		const jobs: Job[] = [];
		const control = makeControl({
			clock: () => now,
			jobs: () => jobs,
			policy: {
				...DEFAULT_ACCESS_POLICY,
				concurrentJobsPerClient: 1,
				globalConcurrentJobs: 1,
			},
		});
		const first = control.beginJob("alice");
		expect(first.ok).toBe(true);
		if (first.ok) first.commit("job-1");
		jobs.push(activeJob("job-1", "DONE", "2026-12-03T00:25:00.000Z"));
		expect(control.beginJob("bob")).toMatchObject({
			ok: false,
			status: 503,
		});
		now = Date.parse("2026-12-03T00:20:00.000Z");
		expect(control.beginJob("bob")).toMatchObject({ ok: false, status: 503 });
		now = Date.parse("2026-12-03T00:30:00.000Z");
		expect(control.beginJob("bob")).toMatchObject({ ok: true });
	});

	it("tracks job ownership and allows only the owning client", () => {
		const control = makeControl({});
		const r = control.beginJob("alice");
		expect(r.ok).toBe(true);
		if (r.ok) r.commit("job-1");
		expect(control.ownsJob("alice", "job-1")).toBe(true);
		expect(control.ownsJob("bob", "job-1")).toBe(false);
		expect(control.ownsJob("alice", "job-2")).toBe(false);
		// completing a job keeps ownership for later report reads
		expect(control.ownsJob("alice", "job-1")).toBe(true);
	});

	it("blocks new jobs with the kill switch while keeping existing ownership/reservations", () => {
		const control = makeControl({});
		const r = control.beginJob("alice");
		expect(r.ok).toBe(true);
		if (r.ok) r.commit("job-1");
		expect(control.isKillSwitchActive()).toBe(false);
		expect(control.setKillSwitch(true)).toBe(true);
		expect(control.beginJob("alice")).toMatchObject({
			ok: false,
			status: 503,
			error: "kill switch active",
		});
		expect(control.ownsJob("alice", "job-1")).toBe(true);
		expect(control.setKillSwitch(false)).toBe(false);
		expect(control.beginJob("alice")).toMatchObject({ ok: true });
	});
});
