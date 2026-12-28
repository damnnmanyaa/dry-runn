import { readFile } from "node:fs/promises";
import {
	createServer,
	type IncomingMessage,
	type Server,
	type ServerResponse,
} from "node:http";
import { type AnalysisEngine, parseGitHubRepoUrl } from "../engine/engine.js";
import { JobNotFoundError } from "../jobs/store.js";
import type { Job, JobReport } from "../jobs/types.js";
import type { RepositoryReportV1 } from "../report/schema.js";
import type { AccessControl } from "../security/access-control.js";
import { redactText, redactValue } from "../security/redaction.js";

export interface AppDependencies {
	engine: AnalysisEngine;
	accessControl: AccessControl;
}

const STATIC_FILES: Record<string, { path: string; type: string }> = {
	"/": { path: "index.html", type: "text/html; charset=utf-8" },
	"/tokens.css": { path: "tokens.css", type: "text/css; charset=utf-8" },
	"/style.css": { path: "style.css", type: "text/css; charset=utf-8" },
	"/app.js": { path: "app.js", type: "text/javascript; charset=utf-8" },
};
const WEB_DIR = new URL("../../web/", import.meta.url);

export function createApp(deps: AppDependencies): Server {
	const { engine, accessControl } = deps;
	return createServer(async (req, res) => {
		const url = new URL(req.url ?? "/", "http://localhost");
		const segments = url.pathname.split("/").filter(Boolean);
		try {
			if (req.method === "GET" && url.pathname in STATIC_FILES) {
				const file = STATIC_FILES[url.pathname];
				if (!file) return send(res, 404, { error: "not found" });
				const body = await readFile(new URL(file.path, WEB_DIR));
				res.writeHead(200, { "content-type": file.type });
				return res.end(body);
			}
			if (req.method === "GET" && url.pathname === "/health") {
				return send(res, 200, { status: "ok" });
			}
			if (req.method === "GET" && url.pathname === "/status") {
				return send(res, 200, await engine.getStatus());
			}
			if (url.pathname === "/admin/kill-switch") {
				if (!accessControl.isAdminAuthorized(req.headers.authorization)) {
					return send(
						res,
						401,
						{ error: "missing or invalid admin token" },
						{ "WWW-Authenticate": "Bearer" },
					);
				}
				if (req.method === "GET") {
					return send(res, 200, {
						active: accessControl.isKillSwitchActive(),
					});
				}
				if (req.method === "POST") {
					const body = await readJson(req);
					if (typeof body.active !== "boolean") {
						return send(res, 400, { error: "active must be a boolean" });
					}
					return send(res, 200, {
						active: accessControl.setKillSwitch(body.active),
					});
				}
				return send(res, 404, { error: "not found" });
			}
			const isJobsRoute =
				url.pathname === "/jobs" || url.pathname.startsWith("/jobs/");
			if (!isJobsRoute) return send(res, 404, { error: "not found" });

			const auth = accessControl.authenticate(req.headers.authorization);
			if (!auth.ok) {
				return send(
					res,
					401,
					{ error: auth.error },
					{
						"WWW-Authenticate": "Bearer",
					},
				);
			}
			const rate = accessControl.consumeRequest(auth.clientId);
			if (!rate.ok) {
				return send(
					res,
					rate.status,
					{ error: rate.error },
					rate.retryAfterSeconds !== undefined
						? { "Retry-After": String(rate.retryAfterSeconds) }
						: {},
				);
			}
			const clientId = auth.clientId;

			if (req.method === "POST" && url.pathname === "/jobs") {
				if (accessControl.isKillSwitchActive()) {
					return send(res, 503, { error: "kill switch active" });
				}
				const body = await readJson(req);
				const repoUrl = body.repoUrl;
				if (typeof repoUrl !== "string" || repoUrl.length === 0) {
					return send(res, 400, {
						error: "repoUrl must be a non-empty string",
					});
				}
				try {
					parseGitHubRepoUrl(repoUrl);
				} catch (error) {
					return send(res, 400, { error: message(error) });
				}
				const reservation = accessControl.beginJob(clientId);
				if (!reservation.ok) {
					return send(
						res,
						reservation.status,
						{ error: reservation.error },
						reservation.retryAfterSeconds !== undefined
							? { "Retry-After": String(reservation.retryAfterSeconds) }
							: {},
					);
				}
				try {
					const job = engine.startJob(repoUrl, { owner: clientId });
					reservation.commit(job.id);
					return send(res, 202, job);
				} catch (error) {
					reservation.rollback();
					return send(res, 400, { error: message(error) });
				}
			}

			const ownedJob = (id: string): Job => {
				const job = engine.getJob(id);
				if (!accessControl.ownsJob(clientId, id)) {
					throw new JobNotFoundError(id);
				}
				return job;
			};

			if (
				req.method === "GET" &&
				segments.length === 2 &&
				segments[0] === "jobs"
			) {
				const job = ownedJob(segments[1] ?? "");
				const access = engine.getPreviewAccess(job.id);
				const redacted = applyPreviewAccessToJob(redactValue(job), access);
				return sendPrepared(res, 200, redacted);
			}
			if (
				req.method === "DELETE" &&
				segments.length === 2 &&
				segments[0] === "jobs"
			) {
				const id = segments[1] ?? "";
				const job = ownedJob(id);
				const livePreview =
					job.lifecycle === "DONE" && Boolean(job.report?.preview);
				if (
					job.lifecycle !== "EXPIRED" &&
					(job.lifecycle !== "DONE" || livePreview)
				) {
					return send(res, 409, {
						error: livePreview
							? "job has an active preview; wait for expiry before deleting"
							: "job is still active; only finished jobs can be deleted",
					});
				}
				if (!engine.deleteJob(id)) throw new JobNotFoundError(id);
				res.writeHead(204);
				res.end();
				return;
			}
			if (
				req.method === "GET" &&
				segments.length === 3 &&
				segments[0] === "jobs" &&
				segments[2] === "events"
			) {
				const id = segments[1] ?? "";
				ownedJob(id);
				streamJobEvents(engine, id, res);
				return;
			}
			if (
				req.method === "GET" &&
				segments.length === 3 &&
				segments[0] === "jobs" &&
				segments[2] === "result"
			) {
				const id = segments[1] ?? "";
				const job = ownedJob(id);
				if (job.lifecycle !== "DONE" || !job.report) {
					return send(res, 404, { error: "result not ready" });
				}
				const access = engine.getPreviewAccess(id);
				const redacted = applyPreviewAccessToLegacyReport(
					redactValue(job.report),
					access,
				);
				return sendPrepared(res, 200, redacted);
			}
			if (
				req.method === "GET" &&
				segments.length === 3 &&
				segments[0] === "jobs" &&
				segments[2] === "report"
			) {
				const id = segments[1] ?? "";
				const job = ownedJob(id);
				const report = engine.getReport(id);
				if (
					(job.lifecycle !== "DONE" && job.lifecycle !== "EXPIRED") ||
					!report
				) {
					return send(res, 404, { error: "report not ready" });
				}
				const access = engine.getPreviewAccess(id);
				const redacted = applyPreviewAccessToV1Report(
					redactValue(report),
					access,
				);
				return sendPrepared(res, 200, redacted);
			}
			if (
				req.method === "GET" &&
				segments.length === 3 &&
				segments[0] === "jobs" &&
				segments[2] === "preview-access"
			) {
				const id = segments[1] ?? "";
				ownedJob(id);
				const access = engine.getPreviewAccess(id);
				if (!access) {
					return send(res, 404, { error: "preview access not available" });
				}
				return sendPrepared(
					res,
					200,
					{ url: access.url, expiresAt: access.expiresAt },
					{ "cache-control": "no-store" },
				);
			}
			return send(res, 404, { error: "not found" });
		} catch (error) {
			if (error instanceof JobNotFoundError)
				return send(res, 404, { error: "job not found" });
			return send(res, 500, { error: message(error) });
		}
	});
}

const EVENT_POLL_MS = 100;

function streamJobEvents(
	engine: AnalysisEngine,
	id: string,
	res: ServerResponse,
): void {
	res.writeHead(200, {
		"content-type": "text/event-stream; charset=utf-8",
		"cache-control": "no-cache, no-transform",
		connection: "keep-alive",
	});

	let closed = false;
	let sentLogs: string[] = [];
	let lastStatusKey = "";
	let timer: ReturnType<typeof setInterval> | undefined;

	const send = (event: string, data: unknown): void => {
		if (closed) return;
		res.write(
			`event: ${event}\ndata: ${JSON.stringify(redactValue(data))}\n\n`,
		);
	};

	const emitStatus = (job: Job): void => {
		const key = `${job.lifecycle}|${job.outcome ?? ""}|${job.updatedAt}|${job.report?.executedCommands.length ?? 0}`;
		if (key === lastStatusKey) return;
		lastStatusKey = key;
		const access = engine.getPreviewAccess(id);
		const redacted = applyPreviewAccessToJob(redactValue(job), access);
		res.write(`event: status\ndata: ${JSON.stringify(redacted)}\n\n`);
	};

	const emitLogs = (logs: string[]): void => {
		const grew = logs.length >= sentLogs.length;
		const samePrefix =
			grew && sentLogs.every((line, index) => logs[index] === line);
		const fresh = samePrefix ? logs.slice(sentLogs.length) : logs;
		for (const line of fresh) send("log", { line });
		sentLogs = logs;
	};

	const finish = (): void => {
		if (closed) return;
		closed = true;
		if (timer) clearInterval(timer);
		res.end();
	};

	const tick = (): void => {
		try {
			const job = engine.getJob(id);
			emitStatus(job);
			emitLogs(job.report?.logs ?? []);
			if (job.lifecycle === "DONE" || job.lifecycle === "EXPIRED") finish();
		} catch {
			finish();
		}
	};

	res.on("close", () => {
		closed = true;
		if (timer) clearInterval(timer);
	});

	tick();
	if (!closed) timer = setInterval(tick, EVENT_POLL_MS);
}

async function readJson(
	req: IncomingMessage,
): Promise<Record<string, unknown>> {
	const chunks: Buffer[] = [];
	for await (const chunk of req) chunks.push(Buffer.from(chunk));
	const raw = Buffer.concat(chunks).toString("utf8");
	if (raw.length === 0) return {};
	const parsed: unknown = JSON.parse(raw);
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw new Error("request body must be a JSON object");
	}
	return parsed as Record<string, unknown>;
}

function message(error: unknown): string {
	const text = error instanceof Error ? error.message : String(error);
	return redactText(text);
}

function send(
	res: ServerResponse,
	status: number,
	body: unknown,
	headers: Record<string, string> = {},
): void {
	sendPrepared(res, status, redactValue(body), headers);
}

function sendPrepared(
	res: ServerResponse,
	status: number,
	body: unknown,
	headers: Record<string, string> = {},
): void {
	res.writeHead(status, { "content-type": "application/json", ...headers });
	res.end(JSON.stringify(body));
}

interface PreviewAccessTarget {
	url: string;
	expiresAt: string | null;
}

function applyPreviewAccessToJob(
	job: Job,
	access: PreviewAccessTarget | null,
): Job {
	if (access && job.report?.preview) {
		job.report.preview.url = access.url;
	}
	return job;
}

function applyPreviewAccessToLegacyReport(
	report: JobReport,
	access: PreviewAccessTarget | null,
): JobReport {
	if (access && report.preview) report.preview.url = access.url;
	return report;
}

function applyPreviewAccessToV1Report(
	report: RepositoryReportV1,
	access: PreviewAccessTarget | null,
): RepositoryReportV1 {
	if (access && report.preview?.value) report.preview.value.url = access.url;
	return report;
}
