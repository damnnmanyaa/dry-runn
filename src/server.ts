import { createApp } from "./api/app.js";
import { createDefaultLlmClient } from "./engine/ai/client.js";
import { createAnalysisEngine } from "./engine/engine.js";
import { resourceLimitsFromEnv, resourceLimitsSummary } from "./jobs/limits.js";
import {
	hostedPreviewEnabledFromEnv,
	previewLifetimeMinutesFromEnv,
	previewPublishedPorts,
} from "./jobs/preview-config.js";
import { reconcilePersistedJobs } from "./jobs/recovery.js";
import { createJobStoreFromEnv } from "./jobs/store-factory.js";
import {
	createSandboxProviderFromEnv,
	sandboxProviderKindFromEnv,
} from "./sandbox/select.js";
import { createAccessControlFromEnv } from "./security/access-control.js";
import { redactText } from "./security/redaction.js";

const port = Number(process.env.PORT ?? 3000);
const limits = resourceLimitsFromEnv(process.env);
const providerKind = sandboxProviderKindFromEnv(process.env);
const hostedPreviewEnabled = hostedPreviewEnabledFromEnv(process.env);
const previewLifetimeMinutes = previewLifetimeMinutesFromEnv(process.env);
const previewPorts = previewPublishedPorts(providerKind, hostedPreviewEnabled);
const { provider, kind: sandboxProviderKind } =
	await createSandboxProviderFromEnv(process.env, previewPorts, limits);
const previewMode =
	sandboxProviderKind === "modal" && hostedPreviewEnabled
		? "hosted"
		: "local_only";
console.log(`resource limits: ${resourceLimitsSummary(limits)}`);
console.log(
	`preview mode: ${previewMode}; lifetime ${previewLifetimeMinutes} minutes`,
);
if (sandboxProviderKind === "modal" && !hostedPreviewEnabled) {
	console.log(
		"hosted previews disabled: set DRY_RUNN_HOSTED_PREVIEW=1 to opt in (F7.8 Modal live validation is still required before any production preview claim)",
	);
}
console.log(
	sandboxProviderKind === "modal"
		? "sandbox provider: modal (VM runtime; isolation still requires F7.8 validation before production use)"
		: "sandbox provider: docker (local development only; not a production isolation boundary)",
);
let swept = 0;
try {
	swept = (await provider.destroyAll?.()) ?? 0;
} catch (error) {
	console.error(
		`leftover sandbox sweep failed: ${redactText(error instanceof Error ? error.message : String(error))}`,
	);
}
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
	memoryLimitBytes: limits.memoryMiB * 1024 * 1024,
	limits,
	preview: {
		publishedPorts: previewPorts,
		lifetimeMs: previewLifetimeMinutes * 60_000,
	},
	previewMode,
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
