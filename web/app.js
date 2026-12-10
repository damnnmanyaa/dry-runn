const form = document.querySelector("#repo-form");
const input = document.querySelector("#repo-url");
const formError = document.querySelector("#form-error");
const statusSection = document.querySelector("#status");
const resultSection = document.querySelector("#result");
const previewSection = document.querySelector("#preview");

const POLL_INTERVAL_MS = 500;

form.addEventListener("submit", async (event) => {
	event.preventDefault();
	hide(formError);
	hide(statusSection);
	hide(resultSection);
	const button = form.querySelector("button");
	button.disabled = true;
	try {
		const job = await startJob(input.value.trim());
		show(statusSection);
		setStatus(job);
		const done = await pollUntilDone(job.id);
		setStatus(done);
		if (done.report) renderReport(done.report);
	} catch (error) {
		formError.textContent = error.message;
		show(formError);
	} finally {
		button.disabled = false;
	}
});

async function startJob(repoUrl) {
	const res = await fetch("/jobs", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ repoUrl }),
	});
	const body = await res.json();
	if (!res.ok) throw new Error(body.error ?? `request failed (${res.status})`);
	return body;
}

async function pollUntilDone(id) {
	for (;;) {
		const res = await fetch(`/jobs/${encodeURIComponent(id)}`);
		const job = await res.json();
		if (!res.ok) throw new Error(job.error ?? `request failed (${res.status})`);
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
