const form = document.querySelector("#repo-form");
const input = document.querySelector("#repo-url");
const formError = document.querySelector("#form-error");
const executionSection = document.querySelector("#execution");
const resultSection = document.querySelector("#result");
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
		if (report) renderReport(report);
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

function renderReport(report) {
	document.querySelector("#summary").textContent = report.summary;
	fillDefinitionList("#repository", [
		["URL", report.repository.url],
		["Default branch", report.repository.defaultBranch],
		["Commit SHA", report.repository.commitSha],
		["Project type", report.repository.projectType],
	]);
	document.querySelector("#description").textContent = report.description
		? `${report.description.text} (source: ${report.description.sourceBasis})`
		: "(none)";
	fillList("#detected", report.detectedCommands);

	const tbody = document.querySelector("#executed tbody");
	tbody.replaceChildren();
	for (const step of report.executedCommands) {
		tbody.append(row(step.phase, step.command, step.status, step.exitCode));
	}

	fillDefinitionList("#ram", [
		["Setup RAM", formatRam(report.setupRam)],
		["Runtime RAM", formatRam(report.runtimeRam)],
	]);
	document.querySelector("#logs").textContent = report.logs.join("\n");
	fillList("#errors", report.errors);
	renderPreview(report.preview);
	show(resultSection);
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

function fillDefinitionList(selector, entries) {
	const list = document.querySelector(selector);
	list.replaceChildren();
	for (const [term, value] of entries) {
		const dt = document.createElement("dt");
		const dd = document.createElement("dd");
		dt.textContent = term;
		dd.textContent = value ?? "(none)";
		list.append(dt, dd);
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
