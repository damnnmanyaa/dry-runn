import { createApp } from "./api/app.js";
import { InMemoryJobStore } from "./jobs/store.js";
import { StubSandboxProvider } from "./sandbox/stub.js";

const port = Number(process.env.PORT ?? 3000);

createApp({
	store: new InMemoryJobStore(),
	provider: new StubSandboxProvider(),
}).listen(port, () => {
	console.log(`any-repo-preview listening on http://localhost:${port}`);
});
