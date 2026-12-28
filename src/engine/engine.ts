import { detectSetup } from "../detect/detect.js";
import type { DetectionInput, SetupPlan } from "../detect/types.js";
import type { CommandOutcome, JobOutcome } from "../jobs/lifecycle.js";
import {
	DEFAULT_RESOURCE_LIMITS,
	type ResourceLimits,
} from "../jobs/limits.js";
import { boundedLogTail } from "../jobs/logs.js";
import {
	cleanupLogLine,
	PREVIEW_LIFETIME_MINUTES,
	type PreviewAccess,
	type PreviewOptions,
	schedulePreviewExpiry,
	shutdownRuntimeApplication,
	startRuntimeApplication,
} from "../jobs/preview.js";
import {
	analyzeSetupRam,
	type PhaseMemoryReading,
	peakFrom,
	SETUP_RAM,
} from "../jobs/ram.js";
import {
	sampleRuntimeMetrics,
	unavailableRuntimeMetric,
} from "../jobs/runtime-metrics.js";
import type { JobStore } from "../jobs/store.js";
import type {
	CommandStep,
	Job,
	JobId,
	JobReport,
	RamValue,
	RuntimeCleanup,
	RuntimeReport,
} from "../jobs/types.js";
import type { RepositoryReportV1 } from "../report/schema.js";
import type {
	ExecResult,
	MemoryMeasurementMethod,
	SandboxHandle,
	SandboxProvider,
} from "../sandbox/provider.js";
import { APP_VERSION } from "../version.js";
import type { LlmClient } from "./ai/client.js";
import { generateAiExplanations } from "./ai/explanations.js";
import { generateAiDeveloperSuggestions } from "./ai/suggestions.js";
import { buildDeterministicReport } from "./report/deterministic.js";
import { mergeRepositoryReportV1 } from "./report/merge.js";

export interface EngineDependencies {
	store: JobStore;
	provider: SandboxProvider;
	memoryLimitBytes?: number;
	limits?: ResourceLimits;
	preview?: PreviewOptions;
	previewMode?: "local_only" | "hosted";
	llm?: LlmClient | null;
}

export const STEP_TIMEOUT_MS = {
	CLONING: DEFAULT_RESOURCE_LIMITS.cloneTimeoutMs,
	INSTALLING: DEFAULT_RESOURCE_LIMITS.installTimeoutMs,
	BUILDING: DEFAULT_RESOURCE_LIMITS.buildTimeoutMs,
} as const;

const OWNER_REPO = /^[A-Za-z0-9_.-]+$/;
const TIMEOUT_EXIT_CODE = 124;
const OOM_EXIT_CODE = 137;

const LIST_FILES =
	"find . -type f -not -path './.git/*' -not -path './node_modules/*' | sed 's|^\\./||' | head -n 2000";

export function parseGitHubRepoUrl(repoUrl: string): {
	owner: string;
	repo: string;
} {
	const url = new URL(repoUrl);
	if (url.protocol !== "https:" || url.hostname !== "github.com") {
		throw new Error("repoUrl must be an https://github.com URL");
	}
	if (url.username || url.password) {
		throw new Error("repoUrl must not include credentials");
	}
	const [owner, repo, ...rest] = url.pathname.split("/").filter(Boolean);
	const name = repo?.replace(/\.git$/, "");
	if (!owner || !name || rest.length > 0) {
		throw new Error("repoUrl must look like https://github.com/OWNER/REPO");
	}
	if (!OWNER_REPO.test(owner) || !OWNER_REPO.test(name)) {
		throw new Error(
			"repoUrl contains characters that are not allowed in a GitHub owner or repository name",
		);
	}
	return { owner, repo: name };
}

export interface ServiceStatus {
	service: "ok";
	sandbox: "available" | "unavailable";
	preview: "local_only" | "hosted";
	version: string;
}

export interface AnalysisEngine {
	startJob(repoUrl: string, options?: { owner?: string }): Job;
	getJob(id: JobId): Job;
	listJobs(): Job[];
	deleteJob(id: JobId): boolean;
	getReport(id: JobId): RepositoryReportV1 | null;
	getPreviewAccess(id: JobId): PreviewAccess | null;
	getStatus(): Promise<ServiceStatus>;
}

export function createAnalysisEngine(deps: EngineDependencies): AnalysisEngine {
	const previewAccess = new Map<JobId, PreviewAccess>();
	return {
		startJob(repoUrl: string, options?: { owner?: string }): Job {
			parseGitHubRepoUrl(repoUrl);
			const job = deps.store.create({ repoUrl, owner: options?.owner });
			void runJob(deps, job.id, previewAccess);
			return job;
		},
		getJob(id: JobId): Job {
			return deps.store.get(id);
		},
		listJobs(): Job[] {
			return deps.store.list();
		},
		deleteJob(id: JobId): boolean {
			return deps.store.deleteJob(id);
		},
		getReport(id: JobId): RepositoryReportV1 | null {
			const job = deps.store.get(id);
			return mergeRepositoryReportV1(
				deps.store.getReportV1(id),
				job,
				deps.store.getAiResult(id),
			);
		},
		getPreviewAccess(id: JobId): PreviewAccess | null {
			const entry = previewAccess.get(id);
			if (!entry) return null;
			if (entry.expiresAt && Date.parse(entry.expiresAt) <= Date.now()) {
				previewAccess.delete(id);
				return null;
			}
			try {
				const job = deps.store.get(id);
				if (job.lifecycle !== "DONE" || !job.report?.preview) {
					previewAccess.delete(id);
					return null;
				}
			} catch {
				previewAccess.delete(id);
				return null;
			}
			return { ...entry };
		},
		async getStatus(): Promise<ServiceStatus> {
			let sandbox: ServiceStatus["sandbox"] = "unavailable";
			try {
				sandbox = (await deps.provider.health()) ? "available" : "unavailable";
			} catch {
				sandbox = "unavailable";
			}
			return {
				service: "ok",
				sandbox,
				preview: deps.previewMode ?? "local_only",
				version: APP_VERSION,
			};
		},
	};
}

async function runJob(
	services: EngineDependencies,
	id: JobId,
	previewAccess?: Map<JobId, PreviewAccess>,
): Promise<void> {
	const { store, provider } = services;
	const limits = services.limits ?? DEFAULT_RESOURCE_LIMITS;
	const repoUrl = store.get(id).repoUrl;
	const steps: CommandStep[] = [];
	let sandbox: SandboxHandle | undefined;
	let peakMemoryBytes: number | null = null;
	let peakMethod: MemoryMeasurementMethod | null = null;
	let memoryLimitBytes: number | null = services.memoryLimitBytes ?? null;
	let oomHit = false;
	let currentPhase: "INSTALLING" | "BUILDING" | null = null;
	const phasePeaks = new Map<
		"INSTALLING" | "BUILDING",
		{ peakBytes: number; method: MemoryMeasurementMethod }
	>();
	let setupSnapshot: {
		peakBytes: number | null;
		method: MemoryMeasurementMethod | null;
		memoryLimitBytes: number | null;
		phases: PhaseMemoryReading[];
		oomHit: boolean;
	} | null = null;
	let currentRuntime: RuntimeReport | null = null;
	let sampler: ReturnType<typeof setInterval> | undefined;

	const currentPhases = (): PhaseMemoryReading[] =>
		[...phasePeaks.entries()].map(([phase, reading]) => ({
			phase,
			...reading,
		}));

	const freezeSetup = (): void => {
		if (setupSnapshot) return;
		setupSnapshot = {
			peakBytes: peakMemoryBytes,
			method: peakMethod,
			memoryLimitBytes,
			phases: currentPhases(),
			oomHit,
		};
		if (sampler) {
			clearInterval(sampler);
			sampler = undefined;
		}
	};

	const samplePeak = async (): Promise<void> => {
		if (!sandbox) return;
		try {
			const stats = await provider.stats(sandbox);
			if (
				stats.memoryLimitBytes !== undefined &&
				stats.memoryLimitBytes !== null
			) {
				memoryLimitBytes = stats.memoryLimitBytes;
			}
			const observed = stats.peakMemoryBytes;
			if (observed === null) return;
			if (peakMemoryBytes === null || observed > peakMemoryBytes) {
				peakMemoryBytes = observed;
				peakMethod = stats.method ?? null;
			} else if (peakMemoryBytes === observed && peakMethod === null) {
				peakMethod = stats.method ?? null;
			}
			if (currentPhase) {
				const phaseObserved = stats.currentMemoryBytes ?? observed;
				const phaseMethod: MemoryMeasurementMethod =
					stats.currentMemoryBytes !== null &&
					stats.currentMemoryBytes !== undefined
						? "sampling_1s"
						: (stats.method ?? "sampling_1s");
				const existing = phasePeaks.get(currentPhase);
				if (!existing || phaseObserved > existing.peakBytes) {
					phasePeaks.set(currentPhase, {
						peakBytes: phaseObserved,
						method: phaseMethod,
					});
				}
			}
		} catch {
			return;
		}
	};

	store.update(id, { lifecycle: "CLONING", report: emptyReport(repoUrl) });

	const currentReport = (): JobReport =>
		store.get(id).report ?? emptyReport(repoUrl);
	const finish = async (
		outcome: JobOutcome,
		patch: Partial<JobReport> & { summary: string },
	): Promise<void> => {
		if (sampler) {
			clearInterval(sampler);
			sampler = undefined;
		}
		if (!setupSnapshot) await samplePeak();
		const measurement = setupSnapshot ?? {
			peakBytes: peakFrom(peakMemoryBytes, null),
			method: peakMethod,
			memoryLimitBytes,
			phases: currentPhases(),
			oomHit,
		};
		const runtime = patch.runtime ?? currentRuntime;
		let cleanup: RuntimeCleanup | null = null;
		let directCleanupFailure: string | null = null;
		if (sandbox) {
			const handle = sandbox;
			sandbox = undefined;
			if (runtime && runtime.startup !== "NOT_SUPPORTED") {
				cleanup = await shutdownRuntimeApplication(provider, handle, {
					graceMs: services.preview?.shutdownGraceMs,
				});
			} else {
				try {
					await provider.destroy(handle);
				} catch (error) {
					directCleanupFailure =
						error instanceof Error ? error.message : String(error);
				}
			}
		}
		const reportPatch: Partial<JobReport> & { summary: string } = { ...patch };
		if (directCleanupFailure) {
			store.appendLog(
				id,
				`sandbox cleanup: sandbox not destroyed (${directCleanupFailure})`,
			);
			reportPatch.errors = [
				...(reportPatch.errors ?? currentReport().errors),
				`sandbox cleanup failed: ${directCleanupFailure}`,
			];
		}
		if (runtime) {
			const finalCleanup = runtime.cleanup ?? cleanup;
			reportPatch.runtime = finalCleanup
				? { ...runtime, cleanup: finalCleanup }
				: runtime;
			if (cleanup && runtime.startup !== "NOT_SUPPORTED") {
				store.appendLog(id, cleanupLogLine("runtime cleanup", cleanup));
			}
		}
		const setupRam = patch.setupRam ?? analyzeSetupRam(measurement);
		const provisionalJob: Job = {
			...store.get(id),
			lifecycle: "DONE",
			outcome,
			report: {
				...currentReport(),
				executedCommands: steps,
				setupRam,
				...reportPatch,
			},
		};
		const preliminary = mergeRepositoryReportV1(
			store.getReportV1(id),
			provisionalJob,
		);
		if (preliminary) {
			const generated = await generateAiExplanations({
				report: preliminary,
				llm: services.llm ?? null,
			});
			const transportFailed = generated.notes.some((note) =>
				note.includes("LLM request failed"),
			);
			const suggestionResult = transportFailed
				? { suggestions: [], notes: [] }
				: await generateAiDeveloperSuggestions({
						report: preliminary,
						llm: services.llm ?? null,
					});
			store.setAiResult(id, {
				status: generated.status,
				explanations: generated.explanations,
				suggestions: suggestionResult.suggestions,
			});
			for (const note of [...generated.notes, ...suggestionResult.notes]) {
				store.appendLog(id, note);
			}
		}
		store.update(id, {
			lifecycle: "DONE",
			outcome,
			report: {
				...currentReport(),
				executedCommands: steps,
				setupRam,
				...reportPatch,
			},
		});
	};

	try {
		sandbox = await provider.create({ repoUrl });
		sampler = setInterval(() => {
			void samplePeak();
		}, SETUP_RAM.sampleIntervalMs);
		sampler.unref?.();

		store.update(id, { lifecycle: "CLONING" });
		if (provider.networkPolicy) {
			store.appendLog(
				id,
				`network policy: ${provider.networkPolicy.description}`,
			);
		}
		const clone = await execStep(
			provider,
			sandbox,
			"CLONING",
			"git clone --depth 1 <repo>",
			`git clone --depth 1 ${repoUrl} .`,
			steps,
			store,
			id,
			limits.cloneTimeoutMs,
		);
		if (clone.exitCode === OOM_EXIT_CODE) oomHit = true;
		if (clone.exitCode !== 0) {
			await finish(outcomeFor(clone.exitCode), {
				summary: failureSummary(
					"CLONING",
					"",
					clone.exitCode,
					limits.cloneTimeoutMs,
				),
			});
			return;
		}
		const checkout = await checkRepositorySize(
			provider,
			sandbox,
			limits.maxRepoCheckoutMiB,
		);
		if (checkout.unavailable) {
			store.appendLog(
				id,
				`repository size check unavailable: ${checkout.unavailable}`,
			);
		}
		if (checkout.exceeded) {
			const reason = `Repository checkout exceeded the ${limits.maxRepoCheckoutMiB} MiB limit (${checkout.sizeMiB} MiB measured).`;
			store.appendLog(id, `repository size: ${reason}`);
			await finish("LIMIT_REACHED", {
				summary: reason,
				errors: [reason],
			});
			return;
		}

		const revision = await provider.exec(
			sandbox,
			"git rev-parse HEAD && git rev-parse --abbrev-ref HEAD",
		);
		const [commitSha = "unknown", branch = "unknown"] = revision.stdout
			.trim()
			.split("\n")
			.map((line) => line.trim());
		logTail(store, id, revision.stdout);

		store.update(id, { lifecycle: "DETECTING" });
		const inspection = await inspectRepository(provider, sandbox);
		const plan = detectSetup(inspection);
		if (plan.reason) store.appendLog(id, `detection: ${plan.reason}`);
		for (const note of plan.notes) store.appendLog(id, `detection: ${note}`);

		const repository = {
			url: repoUrl,
			defaultBranch: branch,
			commitSha,
			projectType: plan.kind === "unsupported" ? null : plan.kind,
		};

		try {
			const { owner, repo: repoName } = parseGitHubRepoUrl(repoUrl);
			const built = await buildDeterministicReport({
				provider,
				sandbox,
				paths: inspection.paths,
				owner,
				repoName,
				repoUrl,
				defaultBranch: branch,
				commitSha,
				analyzedAt: new Date().toISOString(),
			});
			store.setReportV1(id, built.report);
			store.appendLog(
				id,
				`report: deterministic v1 report built (${built.stats.read} files read${built.stats.truncated ? ", truncated" : ""})`,
			);
		} catch (error) {
			const detail = error instanceof Error ? error.message : String(error);
			store.appendLog(id, `report: deterministic report failed: ${detail}`);
		}

		const runStep = async (
			handle: SandboxHandle,
			phase: "INSTALLING" | "BUILDING",
			command: string,
		): Promise<ExecResult> => {
			currentPhase = phase;
			try {
				const timeoutMs =
					phase === "INSTALLING"
						? limits.installTimeoutMs
						: limits.buildTimeoutMs;
				const [result] = await Promise.all([
					execStep(
						provider,
						handle,
						phase,
						command,
						command,
						steps,
						store,
						id,
						timeoutMs,
					),
					samplePeak(),
				]);
				await samplePeak();
				if (result.exitCode === OOM_EXIT_CODE) oomHit = true;
				return result;
			} finally {
				currentPhase = null;
			}
		};

		if (plan.kind === "unsupported") {
			for (const phase of ["INSTALLING", "BUILDING", "RUNNING"] as const) {
				recordNonExecuted(
					steps,
					store,
					id,
					phase,
					"(not supported for this project)",
					"NOT_SUPPORTED",
				);
			}
			await finish("PARTIAL", {
				summary: `Setup was not attempted: ${plan.reason}.`,
				repository,
				detectedCommands: [],
			});
			return;
		}

		store.update(id, { lifecycle: "INSTALLING" });
		if (plan.commands.install) {
			const result = await runStep(
				sandbox,
				"INSTALLING",
				plan.commands.install,
			);
			if (result.exitCode !== 0) {
				await finish(outcomeFor(result.exitCode), {
					summary: failureSummary(
						"INSTALLING",
						plan.commands.install,
						result.exitCode,
						limits.installTimeoutMs,
					),
					repository,
					detectedCommands: detectedCommands(plan),
				});
				return;
			}
		} else {
			recordNonExecuted(
				steps,
				store,
				id,
				"INSTALLING",
				plan.kind === "static"
					? "(static site: no install step)"
					: plan.kind === "python"
						? "(no Python install step detected)"
						: "(no install step detected)",
				"SKIPPED",
			);
		}

		store.update(id, { lifecycle: "BUILDING" });
		if (plan.commands.build) {
			const result = await runStep(sandbox, "BUILDING", plan.commands.build);
			if (result.exitCode !== 0) {
				await finish(outcomeFor(result.exitCode), {
					summary: failureSummary(
						"BUILDING",
						plan.commands.build,
						result.exitCode,
						limits.buildTimeoutMs,
					),
					repository,
					detectedCommands: detectedCommands(plan),
				});
				return;
			}
		} else {
			recordNonExecuted(
				steps,
				store,
				id,
				"BUILDING",
				plan.kind === "static"
					? "(static site: no build step)"
					: plan.kind === "python"
						? "(no Python build step detected)"
						: "(no build script detected)",
				"SKIPPED",
			);
		}

		freezeSetup();
		store.update(id, { lifecycle: "RUNNING" });
		const previewCommand = plan.runtime.command;
		if (!previewCommand) {
			recordNonExecuted(
				steps,
				store,
				id,
				"RUNNING",
				plan.kind === "python"
					? "(no Python start command detected)"
					: "(no start or dev script detected)",
				"NOT_SUPPORTED",
			);
			const runtime: RuntimeReport = {
				command: null,
				startup: "NOT_SUPPORTED",
				reason:
					plan.runtime.reason ??
					(plan.kind === "python"
						? "Python start commands are not detected yet"
						: "no start or dev script in package.json"),
				durationMs: null,
				logs: [],
				accessibility: {
					port: null,
					status: "not_attempted",
					reason: "no runtime was started",
					url: null,
				},
				ram: unavailableRuntimeMetric("no runtime was started"),
				cpu: unavailableRuntimeMetric("no runtime was started"),
			};
			await finish("SUCCESS", {
				summary: `${successSummary(plan)} ${
					plan.kind === "python"
						? "No Python start command was detected; runtime startup is not supported yet."
						: "No start or dev script was detected; no runtime step was attempted."
				}`,
				repository,
				detectedCommands: detectedCommands(plan),
				runtime,
			});
			return;
		}

		const result = await startRuntimeApplication(
			provider,
			sandbox,
			previewCommand,
			services.preview,
		);
		let ram: RamValue;
		let cpu: RamValue;
		if (result.startup === "SUCCESS") {
			const metrics = await sampleRuntimeMetrics(provider, sandbox);
			ram = metrics.ram;
			cpu = metrics.cpu;
		} else {
			const caveat =
				result.startup === "FAILED"
					? "runtime process exited before becoming ready"
					: "runtime did not become ready";
			ram = unavailableRuntimeMetric(caveat);
			cpu = unavailableRuntimeMetric(caveat);
		}
		const runtime: RuntimeReport = {
			command: previewCommand,
			startup: result.startup,
			reason: result.reason,
			durationMs: result.durationMs,
			logs: result.logs,
			accessibility: result.accessibility,
			ram,
			cpu,
		};
		currentRuntime = runtime;
		steps.push({
			phase: "RUNNING",
			command: previewCommand,
			outcome: result.startup,
			exitCode: result.exitCode,
		});
		if (result.preview) {
			if (result.previewAccess) {
				previewAccess?.set(id, result.previewAccess);
			}
			const handle = sandbox;
			sandbox = undefined;
			await finish("SUCCESS", {
				summary: `${successSummary(plan)} Preview available at ${result.preview.url}.`,
				repository,
				detectedCommands: detectedCommands(plan),
				preview: result.preview,
				runtime,
			});
			schedulePreviewExpiry(
				store,
				provider,
				id,
				handle,
				services.preview?.lifetimeMs ?? PREVIEW_LIFETIME_MINUTES * 60_000,
				{ graceMs: services.preview?.shutdownGraceMs },
			);
		} else {
			const reason =
				result.reason ??
				result.accessibility.reason ??
				"runtime startup failed";
			store.appendLog(id, `runtime startup ${result.startup}: ${reason}`);
			await finish("PARTIAL", {
				summary: `${successSummary(plan)} The preview did not start: ${reason}.`,
				repository,
				detectedCommands: detectedCommands(plan),
				runtime,
			});
		}
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		await finish("FAILED", {
			summary: `Setup failed: ${message}.`,
			errors: [message],
		});
	} finally {
		if (sampler) clearInterval(sampler);
		if (sandbox) {
			await samplePeak();
			const handle = sandbox;
			sandbox = undefined;
			if (currentRuntime && currentRuntime.startup !== "NOT_SUPPORTED") {
				await shutdownRuntimeApplication(provider, handle, {
					graceMs: services.preview?.shutdownGraceMs,
				}).catch(() => undefined);
			} else {
				await provider.destroy(handle).catch(() => undefined);
			}
		}
	}
}

async function checkRepositorySize(
	provider: SandboxProvider,
	sandbox: SandboxHandle,
	limitMiB: number,
): Promise<{
	exceeded: boolean;
	sizeMiB: number | null;
	unavailable: string | null;
}> {
	try {
		const result = await provider.exec(sandbox, "du -sk .", {
			timeoutMs: 30_000,
		});
		if (result.exitCode !== 0) {
			return {
				exceeded: false,
				sizeMiB: null,
				unavailable: `du exited ${result.exitCode}`,
			};
		}
		const raw = result.stdout.trim().split(/\s+/)[0];
		if (!raw || !/^\d+$/.test(raw)) {
			return {
				exceeded: false,
				sizeMiB: null,
				unavailable: "du output was not a size in KiB",
			};
		}
		const sizeKiB = Number(raw);
		if (!Number.isSafeInteger(sizeKiB)) {
			return {
				exceeded: false,
				sizeMiB: null,
				unavailable: "du size was out of range",
			};
		}
		const sizeMiB = Math.ceil(sizeKiB / 1024);
		return {
			exceeded: sizeKiB > limitMiB * 1024,
			sizeMiB,
			unavailable: null,
		};
	} catch (error) {
		return {
			exceeded: false,
			sizeMiB: null,
			unavailable: error instanceof Error ? error.message : String(error),
		};
	}
}

async function execStep(
	provider: SandboxProvider,
	sandbox: SandboxHandle,
	phase: "CLONING" | "INSTALLING" | "BUILDING",
	label: string,
	command: string,
	steps: CommandStep[],
	store: JobStore,
	id: JobId,
	timeoutMs: number,
): Promise<ExecResult> {
	const result = await provider.exec(sandbox, command, {
		timeoutMs,
	});
	steps.push({
		phase,
		command: label,
		outcome: commandOutcome(result.exitCode),
		exitCode: result.exitCode,
	});
	logTail(store, id, `${result.stdout}${result.stderr}`);
	return result;
}

async function inspectRepository(
	provider: SandboxProvider,
	sandbox: SandboxHandle,
): Promise<DetectionInput> {
	const listing = await provider.exec(sandbox, LIST_FILES);
	const paths = listing.stdout
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean);
	let packageJson: string | null = null;
	if (paths.includes("package.json")) {
		const file = await provider.exec(sandbox, "cat package.json");
		if (file.exitCode === 0) packageJson = file.stdout;
	}
	const requirements = await readRootFile(
		provider,
		sandbox,
		paths,
		"requirements.txt",
	);
	const pyproject = await readRootFile(
		provider,
		sandbox,
		paths,
		"pyproject.toml",
	);
	return {
		paths,
		packageJson,
		requirementsTxt: requirements,
		pyprojectToml: pyproject,
	};
}

async function readRootFile(
	provider: SandboxProvider,
	sandbox: SandboxHandle,
	paths: string[],
	name: string,
): Promise<string | null> {
	const path = paths.find(
		(candidate) => !candidate.includes("/") && candidate.toLowerCase() === name,
	);
	if (!path) return null;
	const file = await provider.exec(sandbox, `cat ${path}`);
	return file.exitCode === 0 ? file.stdout : null;
}

type PlannedStep = { phase: "INSTALLING" | "BUILDING"; command: string };

function commandSteps(plan: SetupPlan): PlannedStep[] {
	const steps: PlannedStep[] = [];
	if (plan.commands.install)
		steps.push({ phase: "INSTALLING", command: plan.commands.install });
	if (plan.commands.build)
		steps.push({ phase: "BUILDING", command: plan.commands.build });
	return steps;
}

function detectedCommands(plan: SetupPlan): string[] {
	return [plan.commands.install, plan.commands.build, plan.commands.run].filter(
		(command): command is string => command !== null,
	);
}

function successSummary(plan: SetupPlan): string {
	if (plan.kind === "static") {
		return "Static site detected; there was nothing to install or build.";
	}
	if (plan.kind === "python") {
		return plan.commands.install
			? "Python setup completed: dependencies were installed and no build step was detected."
			: "Python project detected; no install or build step was detected.";
	}
	const ran = commandSteps(plan).map((step) => step.command);
	return `Setup completed: ${ran.join(", ")}.`;
}

function outcomeFor(exitCode: number): JobOutcome {
	if (exitCode === TIMEOUT_EXIT_CODE) return "TIMED_OUT";
	if (exitCode === OOM_EXIT_CODE) return "LIMIT_REACHED";
	return "FAILED";
}

function failureSummary(
	phase: "CLONING" | "INSTALLING" | "BUILDING",
	command: string,
	exitCode: number,
	timeoutMs: number,
): string {
	const subject =
		phase === "CLONING"
			? "Cloning the repository"
			: phase === "INSTALLING"
				? "Dependency installation"
				: "Build";
	const later =
		phase === "INSTALLING"
			? " Build was not attempted."
			: phase === "BUILDING"
				? " Preview startup was not attempted."
				: "";
	const commandPart = command ? `: \`${command}\`` : "";
	if (exitCode === TIMEOUT_EXIT_CODE) {
		return `${subject} timed out after ${timeoutMs} ms${commandPart}.${later}`;
	}
	if (exitCode === OOM_EXIT_CODE) {
		return `${subject} was stopped after exceeding the memory limit (exit ${OOM_EXIT_CODE})${commandPart}.${later}`;
	}
	if (command) {
		return `${subject} failed: \`${command}\` exited ${exitCode}.${later}`;
	}
	return `${subject} failed (exit ${exitCode}).${later}`;
}

function commandOutcome(exitCode: number): CommandOutcome {
	if (exitCode === 0) return "SUCCESS";
	if (exitCode === TIMEOUT_EXIT_CODE) return "TIMED_OUT";
	return "FAILED";
}

function recordNonExecuted(
	steps: CommandStep[],
	store: JobStore,
	id: JobId,
	phase: CommandStep["phase"],
	label: string,
	outcome: CommandOutcome,
): void {
	steps.push({ phase, command: label, outcome, exitCode: null });
	store.appendLog(id, `outcome: ${phase} ${outcome} — ${label}`);
}

function logTail(store: JobStore, id: JobId, output: string): void {
	for (const line of boundedLogTail(output)) store.appendLog(id, line);
}

function emptyReport(repoUrl: string): JobReport {
	return {
		repository: {
			url: repoUrl,
			defaultBranch: "unknown",
			commitSha: "unknown",
			projectType: null,
		},
		description: null,
		detectedCommands: [],
		executedCommands: [],
		setupRam: null,
		runtime: null,
		runtimeRam: null,
		preview: null,
		summary: "The job has not finished.",
		logs: [],
		errors: [],
	};
}
