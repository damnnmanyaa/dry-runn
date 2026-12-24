const form = document.querySelector("#repo-form");
const input = document.querySelector("#repo-url");
const formError = document.querySelector("#form-error");
const executionSection = document.querySelector("#execution");
const resultSection = document.querySelector("#report");
const previewSection = document.querySelector("#preview");
const authForm = document.querySelector("#api-key-form");
const authInput = document.querySelector("#api-key");
const authStatus = document.querySelector("#api-key-status");
const forgetAuthButton = document.querySelector("#forget-api-key");

const API_KEY_STORAGE = "dry-runn-api-key";
const POLL_INTERVAL_MS = 500;
const STATUS_REFRESH_MS = 15_000;

setStatusIcons("checking");
void loadSystemStatus();
setInterval(() => {
	void loadSystemStatus();
}, STATUS_REFRESH_MS).unref?.();

async function loadSystemStatus() {
	try {
		const res = await fetch("/status");
		if (!res.ok) throw new Error(`status ${res.status}`);
		const status = await res.json();
		setStatusIcon(
			"status-service",
			status.service === "ok" ? "ok" : "warn",
			status.service === "ok" ? "ok" : "degraded",
		);
		setStatusIcon(
			"status-sandbox",
			status.sandbox === "available" ? "ok" : "warn",
			status.sandbox === "available" ? "available" : "unavailable",
		);
		setStatusIcon(
			"status-preview",
			status.preview === "local_only" ? "ok" : "warn",
			String(status.preview).replace("_", " "),
		);
	} catch {
		setStatusIcon("status-service", "warn", "unknown");
		setStatusIcon("status-sandbox", "warn", "unknown");
		setStatusIcon("status-preview", "warn", "unknown");
	}
}

function setStatusIcons(state) {
	for (const id of ["status-service", "status-sandbox", "status-preview"]) {
		setStatusIcon(id, state, "checking…");
	}
}

function setStatusIcon(id, state, label) {
	const element = document.querySelector(`#${id}`);
	if (!element) return;
	element.dataset.state = state;
	element.textContent = label;
}

let apiKey = readStoredApiKey();

function readStoredApiKey() {
	try {
		return sessionStorage.getItem(API_KEY_STORAGE) ?? "";
	} catch {
		return "";
	}
}

function updateAuthStatus(message) {
	if (!authStatus || !authInput) return;
	authStatus.textContent =
		message ??
		(apiKey
			? "API key saved for this tab."
			: "No API key set — job actions are disabled until a key is saved.");
	authInput.placeholder = apiKey
		? "Key is set — paste a new key to replace"
		: "Paste API key";
}

function storeApiKey(value) {
	apiKey = value;
	try {
		if (value) sessionStorage.setItem(API_KEY_STORAGE, value);
		else sessionStorage.removeItem(API_KEY_STORAGE);
	} catch {
		// In-memory key still works when storage is blocked.
	}
	updateAuthStatus();
}

function authHeaders(extra = {}) {
	return apiKey
		? { ...extra, authorization: `Bearer ${apiKey}` }
		: { ...extra };
}

updateAuthStatus();
authForm?.addEventListener("submit", (event) => {
	event.preventDefault();
	const value = authInput.value.trim();
	if (!value) {
		updateAuthStatus("Enter an API key first.");
		authInput.focus();
		return;
	}
	storeApiKey(value);
	authInput.value = "";
	updateAuthStatus("API key saved for this tab.");
	if (!formError.hidden) clearFormError();
});
forgetAuthButton?.addEventListener("click", () => {
	storeApiKey("");
	updateAuthStatus(
		"API key forgotten. Job actions are disabled until a key is saved.",
	);
	authInput.focus();
});

const OWNER_REPO = /^[A-Za-z0-9_.-]+$/;
let submitting = false;

input.addEventListener("input", () => {
	if (!formError.hidden) clearFormError();
});

form.addEventListener("submit", async (event) => {
	event.preventDefault();
	if (submitting) return;

	const value = input.value.trim();
	const problem = validateRepoUrl(value);
	if (problem) {
		showFormError(problem);
		input.focus();
		return;
	}
	if (!apiKey) {
		showFormError("Enter an API key in API access before starting a job.");
		authInput.focus();
		return;
	}

	clearFormError();
	hide(executionSection);
	hide(resultSection);
	hide(previewSection);

	const button = form.querySelector("button");
	submitting = true;
	button.disabled = true;
	button.textContent = "Starting…";
	form.setAttribute("aria-busy", "true");

	let job;
	try {
		job = await startJob(value);
	} catch (error) {
		showFormError(`${message(error)} Try again.`);
		return;
	} finally {
		submitting = false;
		button.disabled = false;
		button.textContent = "Preview repo";
		form.removeAttribute("aria-busy");
	}

	resetExecution();
	show(executionSection);
	setStatus(job);
	executionSection.scrollIntoView({ block: "start" });

	try {
		const done = await watchJob(job.id);
		setStatus(done);
		const report =
			(await fetchReport(job.id)) ?? done.report ?? (await fetchResult(job.id));
		if (report) renderReport(report, done);
	} catch (error) {
		showFormError(`${message(error)} Try again.`);
	}
});

function validateRepoUrl(value) {
	if (value === "") return "Enter a public GitHub repository URL.";
	let url;
	try {
		url = new URL(value);
	} catch {
		return "That is not a valid URL. Use https://github.com/OWNER/REPO.";
	}
	if (url.protocol !== "https:" || url.hostname !== "github.com") {
		return "repoUrl must be an https://github.com URL";
	}
	const parts = url.pathname.split("/").filter(Boolean);
	const repo = parts[1] ?? "";
	const name = repo.replace(/\.git$/, "");
	if (parts.length !== 2 || !parts[0] || !name) {
		return "repoUrl must look like https://github.com/OWNER/REPO";
	}
	if (!OWNER_REPO.test(parts[0]) || !OWNER_REPO.test(name)) {
		return "repoUrl contains characters that are not allowed in a GitHub owner or repository name";
	}
	return null;
}

function showFormError(text) {
	formError.textContent = text;
	show(formError);
	input.setAttribute("aria-invalid", "true");
}

function clearFormError() {
	formError.textContent = "";
	hide(formError);
	input.removeAttribute("aria-invalid");
}

function message(error) {
	return error instanceof Error && error.message
		? error.message
		: "Something went wrong.";
}

async function startJob(repoUrl) {
	let res;
	try {
		res = await fetch("/jobs", {
			method: "POST",
			headers: authHeaders({ "content-type": "application/json" }),
			body: JSON.stringify({ repoUrl }),
		});
	} catch {
		throw new Error("Cannot reach the server.");
	}
	let body = {};
	try {
		body = await res.json();
	} catch {
		body = {};
	}
	if (!res.ok) {
		if (res.status === 401) {
			throw new Error(
				"The API key is missing or invalid. Save a valid key in API access.",
			);
		}
		throw new Error(
			typeof body.error === "string"
				? body.error
				: `The server returned ${res.status}.`,
		);
	}
	if (!body || typeof body.id !== "string") {
		throw new Error("The server returned an unexpected response.");
	}
	return body;
}

const STAGES = ["CLONING", "DETECTING", "INSTALLING", "BUILDING", "RUNNING"];
const MAX_LIVE_LOG_LINES = 200;

function isTerminal(lifecycle) {
	return lifecycle === "DONE" || lifecycle === "EXPIRED";
}

function watchJob(id) {
	const controller = new AbortController();
	let lastJob = null;
	return new Promise((resolve, reject) => {
		let settled = false;
		const fallback = () => {
			if (settled) return;
			fallbackPoll(id).then(
				(job) => {
					if (settled) return;
					settled = true;
					resolve(job);
				},
				(error) => {
					if (settled) return;
					settled = true;
					reject(error);
				},
			);
		};
		const handleFrame = (frame) => {
			let eventName = "";
			const dataLines = [];
			for (const line of frame.split("\n")) {
				if (line.startsWith("event:")) {
					eventName = line.slice("event:".length).trim();
				} else if (line.startsWith("data:")) {
					dataLines.push(line.slice("data:".length).trimStart());
				}
			}
			if (dataLines.length === 0) return;
			let data;
			try {
				data = JSON.parse(dataLines.join("\n"));
			} catch {
				return;
			}
			if (eventName === "status") {
				lastJob = data;
				setStatus(data);
				if (isTerminal(data.lifecycle)) {
					settled = true;
					controller.abort();
					resolve(data);
				}
			} else if (eventName === "log" && data.line !== undefined) {
				appendLiveLog(data.line);
			}
		};
		fetch(`/jobs/${encodeURIComponent(id)}/events`, {
			headers: authHeaders(),
			signal: controller.signal,
		})
			.then(async (res) => {
				if (settled) return;
				if (res.status === 401) {
					settled = true;
					reject(
						new Error(
							"The API key is missing or invalid. Save a valid key in API access.",
						),
					);
					return;
				}
				if (!res.ok || !res.body) {
					fallback();
					return;
				}
				const reader = res.body.getReader();
				const decoder = new TextDecoder();
				let buffer = "";
				while (!settled) {
					const { done, value } = await reader.read();
					if (done) break;
					buffer += decoder.decode(value, { stream: true });
					let boundary = buffer.indexOf("\n\n");
					while (boundary >= 0 && !settled) {
						const frame = buffer.slice(0, boundary);
						buffer = buffer.slice(boundary + 2);
						handleFrame(frame);
						boundary = buffer.indexOf("\n\n");
					}
				}
				if (!settled) {
					if (lastJob && isTerminal(lastJob.lifecycle)) {
						settled = true;
						resolve(lastJob);
					} else {
						fallback();
					}
				}
			})
			.catch((error) => {
				if (settled) return;
				if (error?.name === "AbortError") return;
				fallback();
			});
	});
}

async function fallbackPoll(id) {
	for (;;) {
		let res;
		try {
			res = await fetch(`/jobs/${encodeURIComponent(id)}`, {
				headers: authHeaders(),
			});
		} catch {
			throw new Error("Lost connection to the server while waiting.");
		}
		let job;
		try {
			job = await res.json();
		} catch {
			throw new Error("The server returned an unexpected response.");
		}
		if (res.status === 401) {
			throw new Error(
				"The API key is missing or invalid. Save a valid key in API access.",
			);
		}
		if (!res.ok)
			throw new Error(job.error ?? `The server returned ${res.status}.`);
		setStatus(job);
		if (isTerminal(job.lifecycle)) return job;
		await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
	}
}

async function fetchReport(id) {
	const res = await fetch(`/jobs/${encodeURIComponent(id)}/report`, {
		headers: authHeaders(),
	});
	if (!res.ok) return null;
	return res.json();
}

async function fetchResult(id) {
	const res = await fetch(`/jobs/${encodeURIComponent(id)}/result`, {
		headers: authHeaders(),
	});
	if (!res.ok) return null;
	return res.json();
}

let lastAnnouncement = "";
function announce(message) {
	if (!message || message === lastAnnouncement) return;
	lastAnnouncement = message;
	const region = document.querySelector("#sr-status");
	if (region) region.textContent = message;
}

function resetExecution() {
	lastAnnouncement = "";
	document.querySelector("#live-logs").textContent = "";
	document.querySelector("#exec-commands tbody").replaceChildren();
	document.querySelector("#exec-errors").replaceChildren();
	document.querySelector("#exec-ram").textContent = "(not measured yet)";
	document.querySelector("#exec-runtime").textContent = "(not attempted yet)";
	document.querySelector("#exec-accessibility").textContent =
		"(not attempted yet)";
	document.querySelector("#exec-runtime-logs").textContent = "";
}

function appendLiveLog(line) {
	const logs = document.querySelector("#live-logs");
	const lines = (logs.textContent ? logs.textContent.split("\n") : []).concat(
		String(line),
	);
	logs.textContent = lines.slice(-MAX_LIVE_LOG_LINES).join("\n");
	logs.scrollTop = logs.scrollHeight;
}

function renderStages(lifecycle) {
	const list = document.querySelector("#stages");
	list.replaceChildren();
	const terminal = isTerminal(lifecycle);
	const current = STAGES.indexOf(lifecycle);
	for (const [index, stage] of STAGES.entries()) {
		const state =
			terminal || (current >= 0 && index < current)
				? "done"
				: index === current
					? "active"
					: "pending";
		const li = document.createElement("li");
		li.dataset.state = state;
		const symbol = state === "done" ? "✓" : state === "active" ? "›" : "·";
		const label = state === "active" ? "in progress" : state;
		li.textContent = `${symbol} ${stage.toLowerCase()} — ${label}`;
		if (state === "active") li.setAttribute("aria-current", "step");
		list.append(li);
	}
}

function renderExecution(report) {
	const tbody = document.querySelector("#exec-commands tbody");
	tbody.replaceChildren();
	for (const step of report?.executedCommands ?? []) {
		const tr = document.createElement("tr");
		for (const value of [step.phase, step.command]) {
			const td = document.createElement("td");
			td.textContent = value ?? "—";
			tr.append(td);
		}
		const outcome = document.createElement("td");
		outcome.append(outcomeBadge(step));
		const exit = document.createElement("td");
		exit.textContent =
			step.exitCode === null || step.exitCode === undefined
				? "—"
				: String(step.exitCode);
		tr.append(outcome, exit);
		tbody.append(tr);
	}
	fillList("#exec-errors", report?.errors ?? []);
	document.querySelector("#exec-ram").textContent = report?.setupRam
		? formatMeasuredPeak(report.setupRam)
		: "(not measured yet)";
	document.querySelector("#exec-runtime").textContent = formatRuntimeStartup(
		report?.runtime,
	);
	document.querySelector("#exec-accessibility").textContent =
		formatAccessibility(report?.runtime);
	document.querySelector("#exec-runtime-logs").textContent =
		report?.runtime?.logs?.join("\n") ?? "";
}

const UNAVAILABLE = "Unavailable";

function repoDisplayName(url) {
	try {
		const parts = new URL(url).pathname.split("/").filter(Boolean);
		return parts.length >= 2
			? `${parts[0]}/${parts[1].replace(/\.git$/, "")}`
			: url;
	} catch {
		return url;
	}
}

function buildReportView(report, job) {
	if (report && typeof report.schemaVersion === "string") {
		return viewFromV1(report, job);
	}
	return viewFromJobReport(report, job);
}

function viewFromJobReport(report, job) {
	const hasCommands = report.detectedCommands.length > 0;
	const sections = [
		{
			id: "overview",
			title: "Project overview",
			available: true,
			blocks: [
				{ type: "text", text: report.summary },
				{
					type: "definitionList",
					items: [
						[
							"Description",
							report.description
								? `${report.description.text} (source: ${report.description.sourceBasis})`
								: `${UNAVAILABLE}: repository documentation is not analysed yet (planned for Epic 3).`,
						],
						["Intended users", `${UNAVAILABLE}: not analysed yet.`],
					],
				},
			],
		},
		{
			id: "stack",
			title: "Technology stack",
			available: false,
			reason:
				"Not analysed yet. Technology detection with evidence files is planned for Epic 3.",
		},
		{
			id: "architecture",
			title: "Architecture and structure",
			available: false,
			reason:
				"Not analysed yet. Directory, entry-point and module analysis is planned for Epic 3.",
		},
		{
			id: "requirements",
			title: "System requirements",
			available: true,
			blocks: [
				{
					type: "definitionList",
					items: [
						[
							"Measured sandbox setup peak",
							formatMeasuredPeak(report.setupRam),
						],
						["Estimated local setup RAM", formatLocalEstimate(report.setupRam)],
						["Per-phase sandbox peaks", formatPhasePeaks(report.setupRam)],
						[
							"Runtime RAM",
							formatRuntimeResource(
								report.runtime?.ram,
								"runtime was not measured",
							),
						],
						[
							"Runtime CPU",
							formatRuntimeResource(
								report.runtime?.cpu,
								"runtime was not measured",
							),
						],
						["Disk", `${UNAVAILABLE}: not measured.`],
					],
				},
			],
		},
		{
			id: "setup",
			title: "Local setup",
			available: hasCommands,
			reason: "No setup commands were detected for this repository.",
			blocks: hasCommands
				? [
						{ type: "text", text: "Commands detected from repository files:" },
						{ type: "commandList", commands: report.detectedCommands },
					]
				: [],
		},
		{
			id: "environment",
			title: "Environment and configuration",
			available: false,
			reason:
				"Not analysed yet. Environment files and variable names (never values) are planned for Epic 3.",
		},
		{
			id: "contribution",
			title: "Contribution information",
			available: false,
			reason:
				"Not analysed yet. CONTRIBUTING, LICENSE, templates and workflows are planned for Epic 3.",
		},
		{
			id: "execution",
			title: "Execution results",
			available: true,
			blocks: [
				{ type: "stepsTable", steps: report.executedCommands },
				{
					type: "definitionList",
					items: [
						["Runtime startup", formatRuntimeStartup(report.runtime)],
						["Accessibility", formatAccessibility(report.runtime)],
						["Runtime command", report.runtime?.command ?? "—"],
					],
				},
				{ type: "logs", lines: report.logs },
				...(report.runtime
					? [
							{
								type: "logs",
								lines: report.runtime.logs ?? [],
								label: "runtime logs",
							},
						]
					: [
							{ type: "text", text: "Runtime was not attempted for this run." },
						]),
				{
					type: "text",
					text: report.preview
						? `Local preview: ${report.preview.url} (expires ${report.preview.expiresAt ?? "unknown"})`
						: "No preview started for this run.",
				},
			],
		},
		{
			id: "issues",
			title: "Issues and warnings",
			available: true,
			blocks: report.errors.length
				? [{ type: "list", items: report.errors }]
				: [
						{
							type: "text",
							text: "No errors reported. Unconfirmed warnings are not generated yet (planned for Epic 6).",
						},
					],
		},
		{
			id: "notes",
			title: "Developer notes",
			available: false,
			reason:
				"Not generated yet. Evidence-backed notes and AI explanations are planned for Epic 6.",
		},
	];
	return {
		header: {
			title: repoDisplayName(report.repository.url),
			repoUrl: report.repository.url,
			branch: report.repository.defaultBranch,
			commit: report.repository.commitSha,
			projectType: report.repository.projectType,
			outcome: job?.outcome ?? null,
		},
		sections,
	};
}

function developerNoteBlocks(notes) {
	const blocks = [];
	const facts = notes.filter((note) => note.kind === "fact");
	const suggestions = notes.filter((note) => note.kind === "suggestion");
	if (facts.length > 0) {
		blocks.push({
			type: "headedList",
			heading: "Facts",
			items: facts.map((note) => note.text),
		});
	}
	if (suggestions.length > 0) {
		blocks.push({
			type: "headedList",
			heading: "Suggestions (never executed)",
			items: suggestions.map((note) => note.text),
		});
	}
	return blocks;
}

function aiExplanationHeading(section) {
	switch (section) {
		case "overview":
			return "Project overview";
		case "architecture":
			return "Architecture";
		case "execution":
			return "Execution results";
		default:
			return section;
	}
}

function reportedText(field, fallback = UNAVAILABLE) {
	if (!field || field.status === "unavailable" || field.value === null)
		return fallback;
	if (Array.isArray(field.value))
		return field.value.length ? field.value.join(", ") : fallback;
	if (typeof field.value === "object") return JSON.stringify(field.value);
	return String(field.value);
}

const EVIDENCE_KINDS = new Set([
	"file",
	"manifest",
	"command",
	"observation",
	"documentation",
	"metadata",
]);

function collectEvidence(node, out = [], seen = new Set()) {
	if (!node || typeof node !== "object") return out;
	if (Array.isArray(node)) {
		for (const item of node) collectEvidence(item, out, seen);
		return out;
	}
	if (
		typeof node.kind === "string" &&
		EVIDENCE_KINDS.has(node.kind) &&
		"path" in node &&
		"detail" in node
	) {
		const key = `${node.kind}|${node.path ?? ""}|${node.detail ?? ""}`;
		if (!seen.has(key)) {
			seen.add(key);
			out.push(node);
		}
		return out;
	}
	for (const value of Object.values(node)) {
		collectEvidence(value, out, seen);
	}
	return out;
}

function buildEvidenceDisclosure(evidence) {
	const details = document.createElement("details");
	details.className = "evidence";
	const summary = document.createElement("summary");
	summary.textContent = `Evidence (${evidence.length})`;
	const list = document.createElement("ul");
	list.className = "evidence-list";
	for (const item of evidence) {
		const li = document.createElement("li");
		const parts = [item.kind];
		if (item.path) parts.push(item.path);
		if (item.detail) parts.push(item.detail);
		li.textContent = parts.join(" · ");
		list.append(li);
	}
	details.append(summary, list);
	return details;
}

function formatTreeLines(entry, depth = 0, lines = []) {
	const indent = "  ".repeat(depth);
	lines.push(`${indent}${entry.name}${entry.type === "directory" ? "/" : ""}`);
	for (const child of entry.children ?? []) {
		formatTreeLines(child, depth + 1, lines);
	}
	return lines;
}

function reportedWithNote(field, fallback = UNAVAILABLE) {
	const text = reportedText(field, fallback);
	return field?.note ? `${text} — ${field.note}` : text;
}

function viewFromV1(report, job) {
	const repo = report.header.repository;
	const resource = (value) => {
		if (!value || value.kind === "unavailable" || value.value === null)
			return `${UNAVAILABLE}: ${value?.caveat || "not measured"}`;
		const warning =
			value.limitHit || value.reliable === false
				? ", not reliable — memory limit hit"
				: "";
		return `${value.value} ${value.unit} (${value.kind}${warning}) — ${value.method}. ${value.caveat}`;
	};
	const phaseResource = (value) => {
		const warning =
			value.limitHit || value.reliable === false
				? " — limit reached, not reliable"
				: "";
		return `${value.value} ${value.unit} (${value.kind})${warning}`;
	};
	const stackItems = Object.entries(report.stack.categories).flatMap(
		([category, technologies]) =>
			technologies.map((tech) => {
				const version = reportedText(tech.version, "");
				return `${category}: ${tech.name}${version ? ` ${version}` : ""}`;
			}),
	);
	const treeLines = report.architecture.tree.value
		? formatTreeLines(report.architecture.tree.value)
		: [];
	const architectureAvailable =
		report.architecture.tree.status !== "unavailable" ||
		report.architecture.entryPoints.status !== "unavailable" ||
		report.architecture.importantFiles.length > 0 ||
		report.architecture.modules.length > 0 ||
		report.architecture.boundaries.status !== "unavailable" ||
		report.architecture.executionFlow.status !== "unavailable";
	const overviewAvailable = [
		report.overview.purpose,
		report.overview.primaryFunctionality,
		report.overview.audience,
		report.overview.components,
	].some((field) => field && field.status !== "unavailable");
	const environmentAvailable =
		report.environment.files.status !== "unavailable" ||
		report.environment.variables.length > 0 ||
		report.environment.missingRequirements.status !== "unavailable";
	const contributionAvailable =
		report.contribution.files.length > 0 ||
		report.contribution.guidance.status !== "unavailable";
	const rawSections = [
		{
			id: "overview",
			title: "Project overview",
			available: overviewAvailable,
			reason: report.overview.purpose.note ?? "Not analysed yet.",
			blocks: [
				{
					type: "definitionList",
					items: [
						[
							"Purpose",
							reportedText(
								report.overview.purpose,
								`${UNAVAILABLE}: not analysed yet.`,
							),
						],
						[
							"Primary functionality",
							reportedText(report.overview.primaryFunctionality),
						],
						["Audience", reportedText(report.overview.audience)],
						["Components", reportedText(report.overview.components)],
					],
				},
			],
		},
		{
			id: "stack",
			title: "Technology stack",
			available: stackItems.length > 0,
			reason: "No technologies detected.",
			blocks: stackItems.length ? [{ type: "list", items: stackItems }] : [],
		},
		{
			id: "architecture",
			title: "Architecture and structure",
			available: architectureAvailable,
			reason: report.architecture.tree.note ?? "Not analysed yet.",
			blocks: [
				...(treeLines.length
					? [{ type: "pre", text: treeLines.join("\n") }]
					: []),
				{
					type: "definitionList",
					items: [
						["Entry points", reportedText(report.architecture.entryPoints)],
						[
							"Important files",
							report.architecture.importantFiles
								.map((file) => file.path)
								.join(", ") || UNAVAILABLE,
						],
						[
							"Modules",
							report.architecture.modules
								.map((module) => module.path)
								.join(", ") || UNAVAILABLE,
						],
						["Boundaries", reportedText(report.architecture.boundaries)],
						["Execution flow", reportedText(report.architecture.executionFlow)],
						["Diagram", reportedText(report.architecture.diagram)],
					],
				},
			],
		},
		{
			id: "requirements",
			title: "System requirements",
			available: true,
			blocks: [
				{
					type: "definitionList",
					items: [
						[
							"Measured sandbox setup peak (measured)",
							resource(report.requirements.setupRam.measuredPeak),
						],
						[
							"Estimated local setup RAM (estimate)",
							resource(report.requirements.setupRam.localEstimate),
						],
						[
							"Per-phase sandbox peaks",
							report.requirements.setupRam.phases?.length
								? report.requirements.setupRam.phases
										.map(
											(phase) =>
												`${phase.phase.toUpperCase()}: ${phaseResource(phase)}`,
										)
										.join("; ")
								: `${UNAVAILABLE}: no install or build phase was measured`,
						],
						["Runtime RAM", resource(report.requirements.runtimeRam)],
						["Runtime CPU", resource(report.requirements.runtimeCpu)],
						["Disk", resource(report.requirements.disk)],
						["Runtimes", reportedText(report.requirements.runtimes)],
						[
							"External services",
							reportedText(report.requirements.externalServices),
						],
						[
							"Platform constraints",
							reportedText(report.requirements.platformConstraints),
						],
					],
				},
			],
		},
		{
			id: "setup",
			title: "Local setup",
			available: report.setup.steps.length > 0,
			reason: report.setup.notes.note ?? "No setup steps detected.",
			blocks: report.setup.steps.length
				? [
						{
							type: "list",
							items: report.setup.steps.map(
								(step) =>
									`${step.order}. ${step.title}: ${reportedText(step.command, "(no command)")}${step.explanation.value ? ` — ${step.explanation.value}` : ""}`,
							),
						},
						{
							type: "text",
							text: `Notes: ${reportedText(report.setup.notes)}`,
						},
					]
				: [],
		},
		{
			id: "environment",
			title: "Environment and configuration",
			available: environmentAvailable,
			reason: report.environment.files.note ?? "Not analysed yet.",
			blocks:
				report.environment.variables.length > 0
					? [
							{
								type: "definitionList",
								items: [
									["Environment files", reportedText(report.environment.files)],
									[
										"Missing requirements",
										reportedText(report.environment.missingRequirements),
									],
								],
							},
							{
								type: "list",
								items: report.environment.variables.map(
									(variable) =>
										`${variable.name}${variable.required.value === true ? " (required)" : ""} — ${reportedText(variable.purpose, "purpose not documented")}`,
								),
							},
						]
					: [
							{
								type: "definitionList",
								items: [
									["Environment files", reportedText(report.environment.files)],
									["Variables", UNAVAILABLE],
									[
										"Missing requirements",
										reportedText(report.environment.missingRequirements),
									],
								],
							},
						],
		},
		{
			id: "contribution",
			title: "Contribution information",
			available: contributionAvailable,
			reason: report.contribution.files.note ?? "Not analysed yet.",
			blocks: [
				...(report.contribution.files.length
					? [
							{
								type: "list",
								items: report.contribution.files.map(
									(file) =>
										`${file.path}: ${file.present.value ? "present" : "missing"} — ${reportedText(file.purpose, "purpose not documented")}`,
								),
							},
						]
					: []),
				...(report.contribution.guidance.status !== "unavailable"
					? [
							{
								type: "definitionList",
								items: [
									["Guidance", reportedText(report.contribution.guidance)],
								],
							},
						]
					: []),
			],
		},
		{
			id: "execution",
			title: "Execution results",
			available: true,
			blocks: [
				{ type: "stepsTable", steps: report.execution.steps },
				{
					type: "definitionList",
					items: [
						[
							"Runtime startup",
							reportedWithNote(report.execution.startup, "not attempted"),
						],
						[
							"Accessibility",
							reportedWithNote(report.execution.accessibility, "not attempted"),
						],
						[
							"Runtime duration",
							reportedWithNote(report.execution.durationMs, "not measured"),
						],
					],
				},
				{
					type: "logs",
					lines: report.execution.logs.lines,
					omitted: report.execution.logs.omittedLineCount,
				},
			],
		},
		{
			id: "issues",
			title: "Issues and warnings",
			available: true,
			blocks: report.issues.length
				? [
						{
							type: "list",
							items: report.issues.map(
								(issue) =>
									`[${issue.severity.toUpperCase()} · ${issue.confirmed ? "confirmed" : "unconfirmed"}] ${issue.message} (${issue.code})`,
							),
						},
					]
				: [{ type: "text", text: "No issues reported." }],
		},
		{
			id: "ai",
			title: "AI explanations",
			available: report.aiExplanations.length > 0,
			reason:
				report.aiStatus?.note ??
				report.aiStatus?.caveat ??
				"AI explanations are unavailable.",
			blocks: report.aiExplanations.length
				? report.aiExplanations.map((item) => ({
						type: "headedText",
						heading: aiExplanationHeading(item.section),
						text: item.text,
					}))
				: [],
		},
		{
			id: "notes",
			title: "Developer notes",
			available: report.developerNotes.length > 0,
			reason: "No developer notes generated yet.",
			blocks: developerNoteBlocks(report.developerNotes),
		},
	];
	const evidenceSources = {
		overview: collectEvidence(report.overview),
		stack: collectEvidence(report.stack),
		architecture: collectEvidence(report.architecture),
		requirements: collectEvidence(report.requirements),
		setup: collectEvidence(report.setup),
		environment: collectEvidence(report.environment),
		contribution: collectEvidence(report.contribution),
		execution: collectEvidence(report.execution),
		issues: collectEvidence(report.issues),
		ai: collectEvidence([report.aiStatus, report.aiExplanations]),
		notes: collectEvidence(report.developerNotes),
	};
	const sections = rawSections.map((section) => ({
		...section,
		evidence: evidenceSources[section.id] ?? [],
	}));
	return {
		header: {
			title: `${repo.owner}/${repo.name}`,
			repoUrl: repo.url,
			branch: repo.defaultBranch,
			commit: repo.commitSha,
			projectType: null,
			outcome: job?.outcome ?? reportedText(report.header.overall, "(pending)"),
		},
		sections,
	};
}

function renderReport(report, job) {
	const view = buildReportView(report, job);
	renderReportHeader(view.header);
	renderReportNav(view.sections);
	renderReportSections(view.sections);
	const preview =
		report && typeof report.schemaVersion === "string"
			? report.preview?.status === "unavailable" || !report.preview?.value
				? null
				: report.preview.value
			: report.preview;
	renderPreview(preview);
	show(resultSection);
}

function renderReportHeader(header) {
	const element = document.querySelector("#report-header");
	element.replaceChildren();
	const title = document.createElement("h3");
	title.textContent = header.title;
	element.append(title);
	element.append(
		buildDefinitionList([
			["Repository", header.repoUrl],
			["Default branch", header.branch || "unknown"],
			["Commit SHA", header.commit || "unknown"],
			["Project type", header.projectType ?? UNAVAILABLE],
			["Outcome", header.outcome ?? "(pending)"],
		]),
	);
}

function renderReportNav(sections) {
	const nav = document.querySelector("#report-nav");
	nav.replaceChildren();
	const list = document.createElement("ol");
	for (const section of sections) {
		const li = document.createElement("li");
		const link = document.createElement("a");
		link.href = `#report-${section.id}`;
		link.textContent = section.available
			? section.title
			: `${section.title} · ${UNAVAILABLE.toLowerCase()}`;
		if (!section.available) link.className = "nav-unavailable";
		link.addEventListener("click", () => {
			for (const other of nav.querySelectorAll("a"))
				other.removeAttribute("aria-current");
			link.setAttribute("aria-current", "true");
		});
		li.append(link);
		list.append(li);
	}
	nav.append(list);
}

function renderReportSections(sections) {
	const container = document.querySelector("#report-sections");
	container.replaceChildren();
	for (const section of sections) {
		const element = document.createElement("section");
		element.id = `report-${section.id}`;
		element.className = "report-section";
		const heading = document.createElement("h3");
		heading.textContent = section.title;
		if (!section.available) {
			const badge = document.createElement("span");
			badge.className = "badge";
			badge.dataset.state = "warn";
			badge.textContent = UNAVAILABLE.toLowerCase();
			heading.append(" ", badge);
		}
		element.append(heading);
		if (!section.available) {
			const reason = document.createElement("p");
			reason.className = "report-reason";
			reason.textContent = section.reason ?? "Not available yet.";
			element.append(reason);
		}
		for (const block of section.blocks ?? []) {
			element.append(renderBlock(block));
		}
		if (section.evidence?.length) {
			element.append(buildEvidenceDisclosure(section.evidence));
		}
		container.append(element);
	}
}

function renderBlock(block) {
	switch (block.type) {
		case "text": {
			const p = document.createElement("p");
			p.textContent = block.text;
			return p;
		}
		case "headedText": {
			const wrapper = document.createElement("div");
			wrapper.className = "report-subsection";
			const heading = document.createElement("h4");
			heading.textContent = block.heading;
			const text = document.createElement("p");
			text.textContent = block.text;
			wrapper.append(heading, text);
			return wrapper;
		}
		case "headedList": {
			const wrapper = document.createElement("div");
			wrapper.className = "report-subsection";
			const heading = document.createElement("h4");
			heading.textContent = block.heading;
			const list = document.createElement("ul");
			for (const item of block.items ?? []) {
				const li = document.createElement("li");
				li.textContent = item;
				list.append(li);
			}
			wrapper.append(heading, list);
			return wrapper;
		}
		case "list": {
			const list = document.createElement("ul");
			for (const item of block.items ?? []) {
				const li = document.createElement("li");
				li.textContent = item;
				list.append(li);
			}
			return list;
		}
		case "definitionList":
			return buildDefinitionList(block.items ?? []);
		case "pre": {
			const pre = document.createElement("pre");
			pre.textContent = block.text;
			return pre;
		}
		case "commandList":
			return buildCommandList(block.commands ?? []);
		case "stepsTable":
			return buildStepsTable(block.steps ?? []);
		case "logs":
			return buildLogViewer(block.lines ?? [], block.omitted ?? 0, block.label);
		case "table": {
			const table = document.createElement("table");
			const head = document.createElement("thead");
			head.append(rowFromCells("th", block.columns ?? []));
			const body = document.createElement("tbody");
			for (const line of block.rows ?? [])
				body.append(rowFromCells("td", line));
			table.append(head, body);
			return scrollWrap(table);
		}
		default: {
			const p = document.createElement("p");
			p.textContent = "";
			return p;
		}
	}
}

function rowFromCells(tag, cells) {
	const tr = document.createElement("tr");
	for (const cell of cells) {
		const element = document.createElement(tag);
		element.textContent = cell ?? "—";
		tr.append(element);
	}
	return tr;
}

function buildDefinitionList(entries) {
	const list = document.createElement("dl");
	for (const [term, value] of entries) {
		const dt = document.createElement("dt");
		const dd = document.createElement("dd");
		dt.textContent = term;
		dd.textContent = value ?? "(none)";
		list.append(dt, dd);
	}
	return list;
}

let logViewerCounter = 0;

function copyButton(text, label) {
	const button = document.createElement("button");
	button.type = "button";
	button.className = "copy-button";
	button.textContent = "Copy";
	button.setAttribute("aria-label", label);
	button.addEventListener("click", () => {
		void copyToClipboard(text, button);
	});
	return button;
}

async function copyToClipboard(text, button) {
	let ok = false;
	try {
		if (navigator.clipboard?.writeText) {
			await navigator.clipboard.writeText(text);
			ok = true;
		}
	} catch {
		ok = false;
	}
	if (!ok) ok = legacyCopy(text);
	button.textContent = ok ? "Copied ✓" : "Copy failed";
	button.dataset.state = ok ? "ok" : "error";
	setTimeout(() => {
		button.textContent = "Copy";
		delete button.dataset.state;
	}, 1600);
}

function legacyCopy(text) {
	const area = document.createElement("textarea");
	area.value = text;
	area.setAttribute("readonly", "");
	area.style.position = "fixed";
	area.style.opacity = "0";
	document.body.append(area);
	area.select();
	let ok = false;
	try {
		ok = document.execCommand("copy");
	} catch {
		ok = false;
	}
	area.remove();
	return ok;
}

function buildCommandList(commands) {
	const list = document.createElement("ul");
	list.className = "command-list";
	for (const command of commands) {
		const li = document.createElement("li");
		const code = document.createElement("code");
		code.textContent = command;
		li.append(code, " ", copyButton(command, `Copy command ${command}`));
		list.append(li);
	}
	return list;
}

function buildStepsTable(steps) {
	const table = document.createElement("table");
	const head = document.createElement("thead");
	head.append(rowFromCells("th", ["Phase", "Command", "Outcome", "Exit code"]));
	const body = document.createElement("tbody");
	for (const step of steps) {
		const tr = document.createElement("tr");
		const phase = document.createElement("td");
		phase.textContent = step.phase;
		const command = document.createElement("td");
		const code = document.createElement("code");
		code.textContent = step.command;
		command.append(
			code,
			" ",
			copyButton(step.command, `Copy command ${step.command}`),
		);
		const status = document.createElement("td");
		status.append(outcomeBadge(step));
		const exit = document.createElement("td");
		exit.textContent = step.exitCode === null ? "—" : String(step.exitCode);
		tr.append(phase, command, status, exit);
		body.append(tr);
	}
	table.append(head, body);
	return scrollWrap(table);
}

function scrollWrap(table) {
	const wrapper = document.createElement("div");
	wrapper.className = "table-scroll";
	wrapper.append(table);
	return wrapper;
}

function buildLogViewer(lines, omitted, label = "logs") {
	logViewerCounter += 1;
	const preId = `log-viewer-${logViewerCounter}`;
	const wrapper = document.createElement("div");
	wrapper.className = "log-viewer";

	const summary = `${lines.length} lines${omitted ? `, ${omitted} omitted` : ""}`;
	const toggle = document.createElement("button");
	toggle.type = "button";
	toggle.className = "log-toggle";
	toggle.setAttribute("aria-expanded", "false");
	toggle.setAttribute("aria-controls", preId);
	toggle.textContent = `Show ${label} (${summary})`;

	const controls = document.createElement("div");
	controls.className = "log-controls";
	controls.hidden = true;

	const search = document.createElement("input");
	search.type = "search";
	search.placeholder = "Search logs";
	search.setAttribute("aria-label", "Search logs");

	const onlyLabel = document.createElement("label");
	const only = document.createElement("input");
	only.type = "checkbox";
	onlyLabel.append(only, " Only matching lines");

	const count = document.createElement("span");
	count.className = "log-count";
	count.setAttribute("aria-live", "polite");
	controls.append(search, onlyLabel, count);

	const pre = document.createElement("pre");
	pre.id = preId;
	pre.hidden = true;

	const draw = () => {
		const query = search.value.trim();
		const lower = query.toLowerCase();
		pre.replaceChildren();
		let shown = 0;
		let matched = 0;
		for (const line of lines) {
			const isMatch = lower !== "" && line.toLowerCase().includes(lower);
			if (lower !== "") {
				if (isMatch) matched += 1;
				if (only.checked && !isMatch) continue;
			}
			shown += 1;
			appendHighlightedLine(pre, line, query);
		}
		if (shown === 0) {
			const empty = document.createElement("span");
			empty.className = "log-empty";
			empty.textContent = "(no matching lines)";
			pre.append(empty);
		}
		count.textContent =
			lower === ""
				? `${shown} lines shown`
				: `${matched} matching ${matched === 1 ? "line" : "lines"} of ${lines.length}${only.checked ? ` (${shown} shown)` : ""}`;
	};

	toggle.addEventListener("click", () => {
		const open = toggle.getAttribute("aria-expanded") === "true";
		toggle.setAttribute("aria-expanded", String(!open));
		controls.hidden = open;
		pre.hidden = open;
		toggle.textContent = open
			? `Show ${label} (${summary})`
			: `Hide ${label} (${summary})`;
		if (!open) draw();
	});
	search.addEventListener("input", draw);
	only.addEventListener("change", draw);

	wrapper.append(toggle, controls, pre);
	return wrapper;
}

function appendHighlightedLine(pre, line, query) {
	if (query === "") {
		pre.append(document.createTextNode(`${line}\n`));
		return;
	}
	const lowerLine = line.toLowerCase();
	const lowerQuery = query.toLowerCase();
	let index = 0;
	for (;;) {
		const found = lowerLine.indexOf(lowerQuery, index);
		if (found === -1) break;
		if (found > index)
			pre.append(document.createTextNode(line.slice(index, found)));
		const mark = document.createElement("mark");
		mark.textContent = line.slice(found, found + query.length);
		pre.append(mark);
		index = found + query.length;
	}
	if (index < line.length)
		pre.append(document.createTextNode(line.slice(index)));
	pre.append(document.createTextNode("\n"));
}

function renderPreview(preview) {
	const container = document.querySelector("#preview-link");
	container.replaceChildren();
	if (!preview) {
		hide(previewSection);
		return;
	}
	const link = document.createElement("a");
	link.href = preview.url;
	link.target = "_blank";
	link.rel = "noopener noreferrer";
	link.textContent = preview.url;
	link.setAttribute("aria-label", `Open preview ${preview.url} in a new tab`);
	container.append(link);
	document.querySelector("#preview-expiry").textContent =
		preview.expiresAt ?? "(not set)";
	show(previewSection);
}

function formatRuntimeStartup(runtime) {
	if (!runtime) return `${UNAVAILABLE}: runtime was not attempted`;
	const duration =
		runtime.durationMs === null || runtime.durationMs === undefined
			? ""
			: ` (${runtime.durationMs} ms)`;
	const reason = runtime.reason ? ` — ${runtime.reason}` : "";
	return `${normalizeOutcome(runtime.startup)}${duration}${reason}`;
}

function formatRuntimeResource(value, fallback) {
	if (!value) return `${UNAVAILABLE}: ${fallback}`;
	if (value.kind === "unavailable" || value.value === null) {
		return `${UNAVAILABLE}: ${value.caveat || fallback}`;
	}
	const warning =
		value.limitHit || value.reliable === false
			? ", not reliable — memory limit hit"
			: "";
	return `${value.value} ${value.unit} (${value.kind}${warning}) — ${value.method}. ${value.caveat}`;
}

function formatAccessibility(runtime) {
	const accessibility = runtime?.accessibility;
	if (!accessibility) return `${UNAVAILABLE}: not attempted`;
	const status = String(accessibility.status ?? "not_attempted")
		.toUpperCase()
		.replace(/_/g, " ");
	const port =
		accessibility.port === null || accessibility.port === undefined
			? ""
			: ` (port ${accessibility.port})`;
	const reason = accessibility.reason ? ` — ${accessibility.reason}` : "";
	const url = accessibility.url ? ` · ${accessibility.url}` : "";
	return `${status}${port}${reason}${url}`;
}

function formatMeasuredPeak(ram) {
	if (!ram) return `${UNAVAILABLE}: not measured`;
	const peak = ram.measuredPeak;
	if (!peak || peak.kind === "unavailable" || peak.value === null) {
		return `${UNAVAILABLE}: ${peak?.caveat || "not measured"}`;
	}
	const warning =
		peak.limitHit || peak.reliable === false
			? " — memory limit hit, not reliable"
			: "";
	return `${peak.value} ${peak.unit} measured (${peak.method})${warning}. ${peak.caveat}`;
}

function formatLocalEstimate(ram) {
	if (!ram) return `${UNAVAILABLE}: not estimated`;
	const estimate = ram.localEstimate;
	if (!estimate || estimate.kind === "unavailable" || estimate.value === null) {
		return `${UNAVAILABLE}: ${estimate?.caveat || "not estimated"}`;
	}
	return `${estimate.value} ${estimate.unit} estimated — ${estimate.method}. ${estimate.caveat}`;
}

function formatPhasePeaks(ram) {
	const phases = ram?.phases ?? [];
	if (!phases.length) {
		return `${UNAVAILABLE}: no install or build phase was measured`;
	}
	return phases
		.map((phase) => {
			const warning =
				phase.limitHit || phase.reliable === false
					? " — limit reached, not reliable"
					: "";
			return `${phase.phase}: ${phase.value} ${phase.unit} measured (${phase.method})${warning}`;
		})
		.join("; ");
}

const OUTCOME_STATES = {
	SUCCESS: "ok",
	FAILED: "error",
	TIMED_OUT: "warn",
	SKIPPED: "neutral",
	NOT_SUPPORTED: "neutral",
};

function normalizeOutcome(value) {
	const upper = String(value ?? "").toUpperCase();
	return upper in OUTCOME_STATES ? upper : String(value ?? "—");
}

function outcomeBadge(step) {
	const badge = document.createElement("span");
	badge.className = "badge";
	const normalized = normalizeOutcome(step.outcome ?? step.status);
	badge.dataset.state = OUTCOME_STATES[normalized] ?? "neutral";
	badge.textContent = normalized;
	return badge;
}

function setStatus(job) {
	document.querySelector("#job-id").textContent = job.id;
	document.querySelector("#exec-repo").textContent = job.repoUrl;
	const lifecycle = document.querySelector("#lifecycle");
	lifecycle.textContent = job.lifecycle;
	lifecycle.dataset.state = isTerminal(job.lifecycle) ? "ok" : "checking";
	const outcome = document.querySelector("#outcome");
	outcome.textContent = job.outcome ?? "(pending)";
	outcome.dataset.state =
		job.outcome === "SUCCESS"
			? "ok"
			: job.outcome === "PARTIAL"
				? "warn"
				: job.outcome
					? "error"
					: "checking";
	renderStages(job.lifecycle);
	renderExecution(job.report);
	if (isTerminal(job.lifecycle)) {
		announce(
			`Job finished: ${job.lifecycle.toLowerCase()}${job.outcome ? `, ${job.outcome.toLowerCase()}` : ""}.`,
		);
	} else {
		announce(`Job stage: ${job.lifecycle.toLowerCase()}.`);
	}
}

function fillList(selector, items) {
	const list = document.querySelector(selector);
	list.replaceChildren();
	for (const item of items) {
		const li = document.createElement("li");
		li.textContent = item;
		list.append(li);
	}
}

function show(element) {
	element.hidden = false;
}

function hide(element) {
	element.hidden = true;
}

document.querySelector("#copy-preview").addEventListener("click", () => {
	const link = document.querySelector("#preview-link a");
	if (link?.href) {
		void copyToClipboard(link.href, document.querySelector("#copy-preview"));
	}
});
