import { createApp } from "./api/app.js";
import { createDefaultLlmClient } from "./engine/ai/client.js";
import { createAnalysisEngine } from "./engine/engine.js";
import { PREVIEW_PORTS } from "./jobs/preview.js";
import { InMemoryJobStore } from "./jobs/store.js";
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

const engine = createAnalysisEngine({
	store: new InMemoryJobStore(),
	provider,
	memoryLimitBytes: DEVELOPMENT_SANDBOX.memoryBytes,
	preview: { publishedPorts: PREVIEW_PORTS },
	llm: createDefaultLlmClient(),
});

const accessControl = createAccessControlFromEnv(process.env, () =>
	engine.listJobs(),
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
