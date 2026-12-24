import { createApp } from "./api/app.js";
import { createDefaultLlmClient } from "./engine/ai/client.js";
import { createAnalysisEngine } from "./engine/engine.js";
import { PREVIEW_PORTS } from "./jobs/preview.js";
import { reconcilePersistedJobs } from "./jobs/recovery.js";
import { createJobStoreFromEnv } from "./jobs/store-factory.js";
import {
	DEVELOPMENT_SANDBOX,
	DockerSandboxProvider,
} from "./sandbox/docker.js";
import { createAccessControlFromEnv } from "./security/access-control.js";

const port = Number(process.env.PORT ?? 3000);
const provider = new DockerSandboxProvider({ publishedPorts: PREVIEW_PORTS });
const swept = await provider.destroyAll().catch(() => 0);
if (swept > 0)
	console.log(
		`removed ${swept} leftover sandbox container(s) from an earlier run`,
	);

const store = createJobStoreFromEnv(process.env);
const recovery = reconcilePersistedJobs(store);
if (
	recovery.interrupted > 0 ||
	recovery.expiredPreviews > 0 ||
	recovery.purged > 0
) {
	console.log(
		`store recovery: ${recovery.interrupted} interrupted job(s) marked failed, ${recovery.expiredPreviews} preview(s) expired, ${recovery.purged} job(s) purged by retention`,
	);
}

const engine = createAnalysisEngine({
	store,
	provider,
	memoryLimitBytes: DEVELOPMENT_SANDBOX.memoryBytes,
	preview: { publishedPorts: PREVIEW_PORTS },
	llm: createDefaultLlmClient(),
});
const purgeTimer = setInterval(() => {
	const purged = store.purgeExpired();
	if (purged > 0)
		console.log(`store retention: purged ${purged} expired job(s)`);
}, 60_000);
purgeTimer.unref?.();

const accessControl = createAccessControlFromEnv(
	process.env,
	() => engine.listJobs(),
	store,
);
if (!accessControl.hasApiKeys()) {
	console.warn(
		"warning: DRY_RUNN_API_KEYS is not configured; /jobs routes will reject requests",
	);
}
if (!accessControl.hasAdminToken()) {
	console.warn(
		"warning: DRY_RUNN_ADMIN_TOKEN is not configured; kill switch endpoint is locked",
	);
}

createApp({ engine, accessControl }).listen(port, () => {
	console.log(`dry-runn listening on http://localhost:${port}`);
});
