import type { InMemoryJobStore } from "../jobs/store.js";
import type { CommandStep, Job, JobId, JobReport } from "../jobs/types.js";
import type { SandboxHandle, SandboxProvider } from "../sandbox/provider.js";

export interface JobServices {
	store: InMemoryJobStore;
	provider: SandboxProvider;
}

export interface StartJobInput {
	repoUrl: string;
}

export function parseGitHubRepoUrl(repoUrl: string): {
	owner: string;
	repo: string;
} {
	const url = new URL(repoUrl);
	if (url.protocol !== "https:" || url.hostname !== "github.com") {
		throw new Error("repoUrl must be an https://github.com URL");
	}
	const [owner, repo, ...rest] = url.pathname.split("/").filter(Boolean);
	if (!owner || !repo || rest.length > 0) {
		throw new Error("repoUrl must look like https://github.com/OWNER/REPO");
	}
	return { owner, repo: repo.replace(/\.git$/, "") };
}

const STUB_STEPS: { phase: CommandStep["phase"]; command: string }[] = [
	{ phase: "CLONING", command: "git clone --depth 1 <repo>" },
	{ phase: "DETECTING", command: "inspect repository files" },
	{ phase: "INSTALLING", command: "npm install" },
	{ phase: "BUILDING", command: "npm run build" },
	{ phase: "RUNNING", command: "npm start" },
];

export function startJob(services: JobServices, input: StartJobInput): Job {
	const { owner, repo } = parseGitHubRepoUrl(input.repoUrl);
	const job = services.store.create({ repoUrl: input.repoUrl });
	void runStubJob(services, job.id, owner, repo);
	return job;
}

async function runStubJob(
	services: JobServices,
	id: JobId,
	owner: string,
	repo: string,
): Promise<void> {
	const { store, provider } = services;
	const repoUrl = store.get(id).repoUrl;
	store.update(id, { lifecycle: "CLONING", report: emptyReport(repoUrl) });

	const steps: CommandStep[] = [];
	let sandbox: SandboxHandle | undefined;
	try {
		sandbox = await provider.create({ repoUrl });
		for (const step of STUB_STEPS) {
			store.update(id, { lifecycle: step.phase });
			const result = await provider.exec(sandbox, step.command);
			steps.push({ ...step, status: "succeeded", exitCode: result.exitCode });
			store.appendLog(id, result.stdout.trimEnd());
		}
		store.update(id, {
			lifecycle: "DONE",
			outcome: "SUCCESS",
			report: {
				repository: { ...stubRepository(repoUrl), projectType: "stub" },
				description: {
					text: `Stub description for ${owner}/${repo}.`,
					sourceBasis: "metadata",
				},
				detectedCommands: STUB_STEPS.map((step) => step.command),
				executedCommands: steps,
				setupRam: {
					value: 0,
					unit: "bytes",
					method: "stub",
					caveat: "stub: not measured",
				},
				runtimeRam: null,
				summary: `Stub result: no sandbox was run for ${owner}/${repo}.`,
				logs: store.get(id).report?.logs ?? [],
				errors: [],
			},
		});
	} catch (error) {
		const errors = [error instanceof Error ? error.message : String(error)];
		store.update(id, {
			lifecycle: "DONE",
			outcome: "FAILED",
			report: { ...emptyReport(repoUrl), executedCommands: steps, errors },
		});
	} finally {
		if (sandbox) {
			await provider.destroy(sandbox).catch(() => undefined);
		}
	}
}

function stubRepository(url: string): JobReport["repository"] {
	return {
		url,
		defaultBranch: "unknown (stub)",
		commitSha: "unknown (stub)",
		projectType: null,
	};
}

function emptyReport(repoUrl: string): JobReport {
	return {
		repository: stubRepository(repoUrl),
		description: null,
		detectedCommands: [],
		executedCommands: [],
		setupRam: null,
		runtimeRam: null,
		summary: "Stub result: the job has not finished.",
		logs: [],
		errors: [],
	};
}
