import { createApp } from "./api/app.js";
import { InMemoryJobStore } from "./jobs/store.js";
import {
	DEVELOPMENT_SANDBOX,
	DockerSandboxProvider,
} from "./sandbox/docker.js";

const port = Number(process.env.PORT ?? 3000);

createApp({
	store: new InMemoryJobStore(),
	provider: new DockerSandboxProvider(),
	memoryLimitBytes: DEVELOPMENT_SANDBOX.memoryBytes,
}).listen(port, () => {
	console.log(`any-repo-preview listening on http://localhost:${port}`);
});
