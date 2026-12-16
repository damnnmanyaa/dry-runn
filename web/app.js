const form = document.querySelector("#repo-form");
const input = document.querySelector("#repo-url");
const formError = document.querySelector("#form-error");
const statusSection = document.querySelector("#status");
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
	hide(statusSection);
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

	show(statusSection);
	setStatus(job);
	statusSection.scrollIntoView({ block: "start" });

	try {
		const done = await pollUntilDone(job.id);
		setStatus(done);
		if (done.report) renderReport(done.report);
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

async function pollUntilDone(id) {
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
		if (job.lifecycle === "DONE" || job.lifecycle === "EXPIRED") return job;
		await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
	}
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
	document.querySelector("#lifecycle").textContent = job.lifecycle;
	document.querySelector("#outcome").textContent = job.outcome ?? "(pending)";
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
