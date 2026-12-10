import { createApp } from "./api/app.js";
import { InMemoryJobStore } from "./jobs/store.js";
import { DockerSandboxProvider } from "./sandbox/docker.js";

const port = Number(process.env.PORT ?? 3000);

createApp({
	store: new InMemoryJobStore(),
	provider: new DockerSandboxProvider(),
}).listen(port, () => {
	console.log(`any-repo-preview listening on http://localhost:${port}`);
});
