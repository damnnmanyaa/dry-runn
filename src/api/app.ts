import { readFile } from "node:fs/promises";
import {
	createServer,
	type IncomingMessage,
	type Server,
	type ServerResponse,
} from "node:http";
import type { AnalysisEngine } from "../engine/engine.js";
import { JobNotFoundError } from "../jobs/store.js";
import type { Job } from "../jobs/types.js";
import { redactText, redactValue } from "../security/redaction.js";

export interface AppDependencies {
	engine: AnalysisEngine;
}

const STATIC_FILES: Record<string, { path: string; type: string }> = {
	"/": { path: "index.html", type: "text/html; charset=utf-8" },
	"/tokens.css": { path: "tokens.css", type: "text/css; charset=utf-8" },
	"/style.css": { path: "style.css", type: "text/css; charset=utf-8" },
	"/app.js": { path: "app.js", type: "text/javascript; charset=utf-8" },
};
const WEB_DIR = new URL("../../web/", import.meta.url);

export function createApp(deps: AppDependencies): Server {
	const { engine } = deps;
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
			if (req.method === "POST" && url.pathname === "/jobs") {
				const body = await readJson(req);
				const repoUrl = body.repoUrl;
				if (typeof repoUrl !== "string" || repoUrl.length === 0) {
					return send(res, 400, {
						error: "repoUrl must be a non-empty string",
					});
				}
				try {
					return send(res, 202, engine.startJob(repoUrl));
				} catch (error) {
					return send(res, 400, { error: message(error) });
				}
			}
			if (
				req.method === "GET" &&
				segments.length === 2 &&
				segments[0] === "jobs"
			) {
				return send(res, 200, engine.getJob(segments[1] ?? ""));
			}
			if (
				req.method === "GET" &&
				segments.length === 3 &&
				segments[0] === "jobs" &&
				segments[2] === "events"
			) {
				const id = segments[1] ?? "";
				engine.getJob(id);
				streamJobEvents(engine, id, res);
				return;
			}
			if (
				req.method === "GET" &&
				segments.length === 3 &&
				segments[0] === "jobs" &&
				segments[2] === "result"
			) {
				const job = engine.getJob(segments[1] ?? "");
				if (job.lifecycle !== "DONE" || !job.report) {
					return send(res, 404, { error: "result not ready" });
				}
				return send(res, 200, job.report);
			}
			if (
				req.method === "GET" &&
				segments.length === 3 &&
				segments[0] === "jobs" &&
				segments[2] === "report"
			) {
				const id = segments[1] ?? "";
				const job = engine.getJob(id);
				const report = engine.getReport(id);
				if (
					(job.lifecycle !== "DONE" && job.lifecycle !== "EXPIRED") ||
					!report
				) {
					return send(res, 404, { error: "report not ready" });
				}
				return send(res, 200, report);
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
		send("status", job);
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

function send(res: ServerResponse, status: number, body: unknown): void {
	res.writeHead(status, { "content-type": "application/json" });
	res.end(JSON.stringify(redactValue(body)));
}
