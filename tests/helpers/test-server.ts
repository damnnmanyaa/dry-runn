import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { createApp } from "../../src/api/app.js";
import { createAnalysisEngine } from "../../src/engine/engine.js";
import { InMemoryJobStore } from "../../src/jobs/store.js";
import { type FakeRepoOptions, FakeSandboxProvider } from "./fake-provider.js";

export interface TestServer {
	base: string;
	provider: FakeSandboxProvider;
	close(): Promise<void>;
}

export async function startTestServer(
	options: FakeRepoOptions = {},
): Promise<TestServer> {
	const provider = new FakeSandboxProvider(options);
	const engine = createAnalysisEngine({
		store: new InMemoryJobStore(),
		provider,
	});
	const server = createApp({ engine });
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const { port } = server.address() as AddressInfo;
	return {
		base: `http://127.0.0.1:${port}`,
		provider,
		close: () => new Promise<void>((done) => server.close(() => done())),
	};
}
