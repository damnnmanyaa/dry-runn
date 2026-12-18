const form = document.querySelector("#repo-form");
const input = document.querySelector("#repo-url");
const formError = document.querySelector("#form-error");
const executionSection = document.querySelector("#execution");
const resultSection = document.querySelector("#report");
const previewSection = document.querySelector("#preview");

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
		const report = done.report ?? (await fetchResult(job.id));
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
			headers: { "content-type": "application/json" },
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
	return new Promise((resolve, reject) => {
		if (typeof EventSource === "undefined") {
			fallbackPoll(id).then(resolve, reject);
			return;
		}
		let settled = false;
		const source = new EventSource(`/jobs/${encodeURIComponent(id)}/events`);
		source.addEventListener("status", (event) => {
			const job = JSON.parse(event.data);
			setStatus(job);
			if (isTerminal(job.lifecycle)) {
				settled = true;
				source.close();
				resolve(job);
			}
		});
		source.addEventListener("log", (event) => {
			const entry = JSON.parse(event.data);
			appendLiveLog(entry.line);
		});
		source.onerror = () => {
			if (settled) return;
			source.close();
			fallbackPoll(id).then(resolve, reject);
		};
	});
}

async function fallbackPoll(id) {
	for (;;) {
		let res;
		try {
			res = await fetch(`/jobs/${encodeURIComponent(id)}`);
		} catch {
			throw new Error("Lost connection to the server while waiting.");
		}
		let job;
		try {
			job = await res.json();
		} catch {
			throw new Error("The server returned an unexpected response.");
		}
		if (!res.ok)
			throw new Error(job.error ?? `The server returned ${res.status}.`);
		setStatus(job);
		if (isTerminal(job.lifecycle)) return job;
		await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
	}
}

async function fetchResult(id) {
	const res = await fetch(`/jobs/${encodeURIComponent(id)}/result`);
	if (!res.ok) return null;
	return res.json();
}

function resetExecution() {
	document.querySelector("#live-logs").textContent = "";
	document.querySelector("#exec-commands tbody").replaceChildren();
	document.querySelector("#exec-errors").replaceChildren();
	document.querySelector("#exec-ram").textContent = "(not measured yet)";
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
		tbody.append(row(step.phase, step.command, step.status, step.exitCode));
	}
	fillList("#exec-errors", report?.errors ?? []);
	document.querySelector("#exec-ram").textContent = report?.setupRam
		? formatRam(report.setupRam)
		: "(not measured yet)";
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
	const ramText = (ram, reason) =>
		ram
			? `${ram.value} ${ram.unit} — ${ram.method}. ${ram.caveat}`
			: `${UNAVAILABLE}: ${reason}`;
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
							"Setup RAM",
							ramText(report.setupRam, "no setup run was measured"),
						],
						[
							"Runtime RAM",
							ramText(
								report.runtimeRam,
								"runtime is not measured yet (planned for Epic 5)",
							),
						],
						["Disk and CPU", `${UNAVAILABLE}: not measured.`],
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
						{ type: "list", items: report.detectedCommands },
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
				{
					type: "table",
					columns: ["Phase", "Command", "Status", "Exit code"],
					rows: report.executedCommands.map((step) => [
						step.phase,
						step.command,
						step.status,
						String(step.exitCode ?? "—"),
					]),
				},
				{ type: "text", text: "Logs" },
				{ type: "pre", text: report.logs.join("\n") },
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

function reportedText(field, fallback = UNAVAILABLE) {
	if (!field || field.status === "unavailable" || field.value === null)
		return fallback;
	if (Array.isArray(field.value))
		return field.value.length ? field.value.join(", ") : fallback;
	if (typeof field.value === "object") return JSON.stringify(field.value);
	return String(field.value);
}

function viewFromV1(report, job) {
	const repo = report.header.repository;
	const resource = (value) =>
		value && value.kind !== "unavailable" && value.value !== null
			? `${value.value} ${value.unit} (${value.kind}) — ${value.method}. ${value.caveat}`
			: `${UNAVAILABLE}: ${value?.caveat || "not measured"}`;
	const stackNames = Object.values(report.stack.categories)
		.flat()
		.map((tech) => tech.name);
	const sections = [
		{
			id: "overview",
			title: "Project overview",
			available: report.overview.purpose.status !== "unavailable",
			reason: report.overview.purpose.note ?? "Not analysed yet.",
			blocks: [
				{
					type: "text",
					text: reportedText(
						report.overview.purpose,
						`${UNAVAILABLE}: not analysed yet.`,
					),
				},
				{
					type: "list",
					items: report.overview.primaryFunctionality.value ?? [],
				},
			],
		},
		{
			id: "stack",
			title: "Technology stack",
			available: stackNames.length > 0,
			reason: "No technologies detected.",
			blocks: stackNames.length ? [{ type: "list", items: stackNames }] : [],
		},
		{
			id: "architecture",
			title: "Architecture and structure",
			available: report.architecture.entryPoints.status !== "unavailable",
			reason: "Not analysed yet.",
			blocks: [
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
							"Setup RAM (measured peak)",
							resource(report.requirements.setupRam.measuredPeak),
						],
						[
							"Setup RAM (local estimate)",
							resource(report.requirements.setupRam.localEstimate),
						],
						["Runtime RAM", resource(report.requirements.runtimeRam)],
					],
				},
			],
		},
		{
			id: "setup",
			title: "Local setup",
			available: report.setup.steps.length > 0,
			reason: "No setup steps detected.",
			blocks: report.setup.steps.length
				? [
						{
							type: "list",
							items: report.setup.steps.map(
								(step) =>
									`${step.order}. ${step.title}: ${reportedText(step.command, "(no command)")}`,
							),
						},
					]
				: [],
		},
		{
			id: "environment",
			title: "Environment and configuration",
			available:
				report.environment.files.status !== "unavailable" ||
				report.environment.variables.length > 0,
			reason: "Not analysed yet.",
			blocks: [
				{
					type: "definitionList",
					items: [
						["Environment files", reportedText(report.environment.files)],
						[
							"Variables",
							report.environment.variables
								.map((variable) => variable.name)
								.join(", ") || UNAVAILABLE,
						],
					],
				},
			],
		},
		{
			id: "contribution",
			title: "Contribution information",
			available: report.contribution.files.length > 0,
			reason: "Not analysed yet.",
			blocks: report.contribution.files.length
				? [
						{
							type: "list",
							items: report.contribution.files.map(
								(file) =>
									`${file.path}: ${file.present.value ? "present" : "missing"}`,
							),
						},
					]
				: [],
		},
		{
			id: "execution",
			title: "Execution results",
			available: true,
			blocks: [
				{
					type: "table",
					columns: ["Phase", "Command", "Status", "Exit code"],
					rows: report.execution.steps.map((step) => [
						step.phase,
						step.command,
						step.status,
						String(step.exitCode ?? "—"),
					]),
				},
				{ type: "pre", text: report.execution.logs.lines.join("\n") },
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
								(issue) => `[${issue.severity}] ${issue.message}`,
							),
						},
					]
				: [{ type: "text", text: "No issues reported." }],
		},
		{
			id: "notes",
			title: "Developer notes",
			available:
				report.developerNotes.length > 0 || report.aiExplanations.length > 0,
			reason: "No notes generated.",
			blocks: [
				{
					type: "list",
					items: report.developerNotes.map(
						(note) =>
							`${note.kind === "suggestion" ? "Suggestion" : "Fact"}: ${note.text}`,
					),
				},
				{
					type: "list",
					items: report.aiExplanations.map(
						(item) => `AI explanation (${item.section}): ${item.text}`,
					),
				},
			],
		},
	];
	return {
		header: {
			title: `${repo.owner}/${repo.name}`,
			repoUrl: repo.url,
			branch: repo.defaultBranch,
			commit: repo.commitSha,
			projectType:
				reportedText(report.overview.purpose) === UNAVAILABLE ? null : null,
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
	renderPreview(report.preview);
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
		case "table": {
			const table = document.createElement("table");
			const head = document.createElement("thead");
			head.append(rowFromCells("th", block.columns ?? []));
			const body = document.createElement("tbody");
			for (const line of block.rows ?? [])
				body.append(rowFromCells("td", line));
			table.append(head, body);
			return table;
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

function renderPreview(preview) {
	if (!preview) {
		hide(previewSection);
		return;
	}
	const link = document.querySelector("#preview-link");
	link.href = preview.url;
	link.textContent = preview.url;
	document.querySelector("#preview-expiry").textContent =
		preview.expiresAt ?? "(not set)";
	show(previewSection);
}

function formatRam(ram) {
	if (!ram) return "(not available)";
	return `${ram.value} ${ram.unit} · method: ${ram.method} · caveat: ${ram.caveat}`;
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
		job.outcome === "SUCCESS" ? "ok" : job.outcome ? "warn" : "checking";
	renderStages(job.lifecycle);
	renderExecution(job.report);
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

function row(...cells) {
	const tr = document.createElement("tr");
	for (const cell of cells) {
		const td = document.createElement("td");
		td.textContent = cell ?? "(none)";
		tr.append(td);
	}
	return tr;
}

function show(element) {
	element.hidden = false;
}

function hide(element) {
	element.hidden = true;
}
