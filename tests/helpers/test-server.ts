import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { createApp } from "../../src/api/app.js";
import { createAnalysisEngine } from "../../src/engine/engine.js";
import { InMemoryJobStore } from "../../src/jobs/store.js";
import {
	AccessControl,
	DEFAULT_ACCESS_POLICY,
} from "../../src/security/access-control.js";
import { authConfigFromEnv, parseAdminToken } from "../../src/security/auth.js";
import { type FakeRepoOptions, FakeSandboxProvider } from "./fake-provider.js";

export const TEST_API_KEY = "test-api-key";
export const TEST_ADMIN_TOKEN = "test-admin-token";

export interface TestServer {
	base: string;
	provider: FakeSandboxProvider;
	apiKey: string;
	close(): Promise<void>;
}

export async function startTestServer(
	options: FakeRepoOptions = {},
): Promise<TestServer> {
	const provider = new FakeSandboxProvider(options);
	const store = new InMemoryJobStore();
	const engine = createAnalysisEngine({
		store,
		provider,
	});
	const accessControl = new AccessControl({
		auth: authConfigFromEnv({
			DRY_RUNN_API_KEYS: JSON.stringify({ test: TEST_API_KEY }),
		}),
		adminTokenHash: parseAdminToken(TEST_ADMIN_TOKEN),
		policy: {
			...DEFAULT_ACCESS_POLICY,
			requestsPerWindow: 100_000,
			jobsPerWindow: 100_000,
			concurrentJobsPerClient: 100,
			globalConcurrentJobs: 100,
		},
		getJobs: () => engine.listJobs(),
		state: store,
	});
	const server = createApp({ engine, accessControl });
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const { port } = server.address() as AddressInfo;
	return {
		base: `http://127.0.0.1:${port}`,
		provider,
		apiKey: TEST_API_KEY,
		close: () => new Promise<void>((done) => server.close(() => done())),
	};
}
