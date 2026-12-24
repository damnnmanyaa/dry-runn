import type { Job } from "../jobs/types.js";
import {
	AccessConfigError,
	type AuthConfig,
	adminBearerAuthorized,
	adminTokenFromEnv,
	authConfigFromEnv,
	authenticateBearer,
} from "./auth.js";

export interface AccessPolicy {
	requestsPerWindow: number;
	requestWindowMs: number;
	jobsPerWindow: number;
	jobWindowMs: number;
	concurrentJobsPerClient: number;
	globalConcurrentJobs: number;
}

export const DEFAULT_ACCESS_POLICY: AccessPolicy = {
	requestsPerWindow: 60,
	requestWindowMs: 60_000,
	jobsPerWindow: 20,
	jobWindowMs: 3_600_000,
	concurrentJobsPerClient: 2,
	globalConcurrentJobs: 5,
};

export interface AccessStateStore {
	getJobOwner(jobId: string): string | null;
	setJobOwner(jobId: string, clientId: string): void;
	getKillSwitch(): boolean;
	setKillSwitch(active: boolean): boolean;
}

export interface AccessControlOptions {
	auth: AuthConfig;
	adminTokenHash?: Buffer | null;
	policy?: AccessPolicy;
	clock?: () => number;
	getJobs: () => Job[];
	state?: AccessStateStore;
}

export interface AuthSuccess {
	ok: true;
	clientId: string;
}

export interface AuthFailure {
	ok: false;
	status: 401;
	error: string;
}

export type AuthResult = AuthSuccess | AuthFailure;

export interface LimitSuccess {
	ok: true;
}

export interface LimitFailure {
	ok: false;
	status: 429 | 503;
	error: string;
	retryAfterSeconds?: number;
}

export type LimitResult = LimitSuccess | LimitFailure;

export type JobReservationResult =
	| {
			ok: true;
			commit(jobId: string): void;
			rollback(): void;
	  }
	| LimitFailure;

function positiveIntegerEnv(
	env: NodeJS.ProcessEnv,
	name: string,
	fallback: number,
): number {
	const raw = env[name];
	if (raw === undefined || raw.trim() === "") return fallback;
	if (!/^\d+$/.test(raw.trim())) {
		throw new AccessConfigError(`${name} must be a positive integer`);
	}
	const value = Number(raw);
	if (!Number.isSafeInteger(value) || value <= 0) {
		throw new AccessConfigError(`${name} must be a positive integer`);
	}
	return value;
}

export function accessPolicyFromEnv(
	env: NodeJS.ProcessEnv = process.env,
): AccessPolicy {
	const requestWindowSeconds = positiveIntegerEnv(
		env,
		"DRY_RUNN_RATE_LIMIT_WINDOW_SECONDS",
		DEFAULT_ACCESS_POLICY.requestWindowMs / 1000,
	);
	const jobWindowSeconds = positiveIntegerEnv(
		env,
		"DRY_RUNN_JOB_QUOTA_WINDOW_SECONDS",
		DEFAULT_ACCESS_POLICY.jobWindowMs / 1000,
	);
	return {
		requestsPerWindow: positiveIntegerEnv(
			env,
			"DRY_RUNN_RATE_LIMIT_REQUESTS_PER_MINUTE",
			DEFAULT_ACCESS_POLICY.requestsPerWindow,
		),
		requestWindowMs: requestWindowSeconds * 1000,
		jobsPerWindow: positiveIntegerEnv(
			env,
			"DRY_RUNN_QUOTA_JOBS_PER_HOUR",
			DEFAULT_ACCESS_POLICY.jobsPerWindow,
		),
		jobWindowMs: jobWindowSeconds * 1000,
		concurrentJobsPerClient: positiveIntegerEnv(
			env,
			"DRY_RUNN_QUOTA_CONCURRENT_JOBS_PER_KEY",
			DEFAULT_ACCESS_POLICY.concurrentJobsPerClient,
		),
		globalConcurrentJobs: positiveIntegerEnv(
			env,
			"DRY_RUNN_CONCURRENT_JOBS_GLOBAL",
			DEFAULT_ACCESS_POLICY.globalConcurrentJobs,
		),
	};
}

export function createAccessControlFromEnv(
	env: NodeJS.ProcessEnv,
	getJobs: () => Job[],
	state?: AccessStateStore,
): AccessControl {
	return new AccessControl({
		auth: authConfigFromEnv(env),
		adminTokenHash: adminTokenFromEnv(env),
		policy: accessPolicyFromEnv(env),
		getJobs,
		state,
	});
}

export class AccessControl {
	private readonly auth: AuthConfig;
	private readonly adminTokenHash: Buffer | null;
	private readonly policy: AccessPolicy;
	private readonly clock: () => number;
	private readonly getJobs: () => Job[];
	private readonly state?: AccessStateStore;
	private readonly requestTimes = new Map<string, number[]>();
	private readonly jobStartTimes = new Map<string, number[]>();
	private readonly fallbackOwners = new Map<string, string>();
	private fallbackKillSwitch = false;

	constructor(options: AccessControlOptions) {
		this.auth = options.auth;
		this.adminTokenHash = options.adminTokenHash ?? null;
		this.policy = options.policy ?? DEFAULT_ACCESS_POLICY;
		this.clock = options.clock ?? Date.now;
		this.getJobs = options.getJobs;
		this.state = options.state;
		const adminHash = this.adminTokenHash;
		if (
			adminHash &&
			this.auth.keys.some((key) => key.digest.equals(adminHash))
		) {
			throw new AccessConfigError(
				"DRY_RUNN_ADMIN_TOKEN must differ from every DRY_RUNN_API_KEYS key",
			);
		}
	}

	hasApiKeys(): boolean {
		return this.auth.keys.length > 0;
	}

	hasAdminToken(): boolean {
		return this.adminTokenHash !== null;
	}

	authenticate(header: string | string[] | undefined): AuthResult {
		const record = authenticateBearer(this.auth, header);
		if (!record) {
			return { ok: false, status: 401, error: "missing or invalid API key" };
		}
		return { ok: true, clientId: record.id };
	}

	isAdminAuthorized(header: string | string[] | undefined): boolean {
		return adminBearerAuthorized(this.adminTokenHash, header);
	}

	isKillSwitchActive(): boolean {
		return this.state ? this.state.getKillSwitch() : this.fallbackKillSwitch;
	}

	setKillSwitch(active: boolean): boolean {
		if (this.state) return this.state.setKillSwitch(active);
		this.fallbackKillSwitch = active;
		return this.fallbackKillSwitch;
	}

	consumeRequest(clientId: string): LimitResult {
		const now = this.clock();
		const times = this.prune(
			this.requestTimes,
			clientId,
			this.policy.requestWindowMs,
			now,
		);
		if (times.length >= this.policy.requestsPerWindow) {
			const oldest = times[0] ?? now;
			return {
				ok: false,
				status: 429,
				error: "request rate limit exceeded",
				retryAfterSeconds: this.retryAfter(
					oldest,
					this.policy.requestWindowMs,
					now,
				),
			};
		}
		times.push(now);
		return { ok: true };
	}

	beginJob(clientId: string): JobReservationResult {
		if (this.isKillSwitchActive()) {
			return { ok: false, status: 503, error: "kill switch active" };
		}
		const active = this.activeJobs();
		if (active.length >= this.policy.globalConcurrentJobs) {
			return {
				ok: false,
				status: 503,
				error: "global concurrent job limit reached",
			};
		}
		const ownedActive = active.filter(
			(job) => this.getOwner(job.id) === clientId,
		);
		if (ownedActive.length >= this.policy.concurrentJobsPerClient) {
			return {
				ok: false,
				status: 429,
				error: "concurrent job limit reached",
				retryAfterSeconds: 1,
			};
		}
		const now = this.clock();
		const starts = this.prune(
			this.jobStartTimes,
			clientId,
			this.policy.jobWindowMs,
			now,
		);
		if (starts.length >= this.policy.jobsPerWindow) {
			const oldest = starts[0] ?? now;
			return {
				ok: false,
				status: 429,
				error: "job quota exceeded",
				retryAfterSeconds: this.retryAfter(
					oldest,
					this.policy.jobWindowMs,
					now,
				),
			};
		}
		starts.push(now);
		let settled = false;
		return {
			ok: true,
			commit: (jobId: string) => {
				if (settled) return;
				settled = true;
				this.setOwner(jobId, clientId);
			},
			rollback: () => {
				if (settled) return;
				settled = true;
				const current = this.jobStartTimes.get(clientId) ?? [];
				const index = current.lastIndexOf(now);
				if (index >= 0) current.splice(index, 1);
				if (current.length > 0) this.jobStartTimes.set(clientId, current);
				else this.jobStartTimes.delete(clientId);
			},
		};
	}

	ownsJob(clientId: string, jobId: string): boolean {
		return this.getOwner(jobId) === clientId;
	}

	private getOwner(jobId: string): string | null {
		return this.state
			? this.state.getJobOwner(jobId)
			: (this.fallbackOwners.get(jobId) ?? null);
	}

	private setOwner(jobId: string, clientId: string): void {
		if (this.state) this.state.setJobOwner(jobId, clientId);
		else this.fallbackOwners.set(jobId, clientId);
	}

	private activeJobs(): Job[] {
		const jobs = this.getJobs();
		if (!this.state) {
			const known = new Set(jobs.map((job) => job.id));
			for (const jobId of this.fallbackOwners.keys()) {
				if (!known.has(jobId)) this.fallbackOwners.delete(jobId);
			}
		}
		const now = this.clock();
		return jobs.filter((job) => this.isActiveJob(job, now));
	}

	private isActiveJob(job: Job, now: number): boolean {
		if (job.lifecycle === "EXPIRED") return false;
		if (job.lifecycle !== "DONE") return true;
		const preview = job.report?.preview;
		if (!preview) return false;
		if (!preview.expiresAt) return true;
		return Date.parse(preview.expiresAt) > now;
	}

	private prune(
		store: Map<string, number[]>,
		clientId: string,
		windowMs: number,
		now: number,
	): number[] {
		const existing = store.get(clientId) ?? [];
		const cutoff = now - windowMs;
		const kept = existing.filter((timestamp) => timestamp > cutoff);
		store.set(clientId, kept);
		return kept;
	}

	private retryAfter(oldest: number, windowMs: number, now: number): number {
		return Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
	}
}
