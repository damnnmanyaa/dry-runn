import { describe, expect, it } from "vitest";
import { DockerSandboxProvider } from "../../src/sandbox/docker.js";

const enabled = process.env.DOCKER_INTEGRATION === "1";

describe.skipIf(!enabled)("DockerSandboxProvider against Docker", () => {
	it("runs a command in a real container and destroys it", async () => {
		const provider = new DockerSandboxProvider();
		const sandbox = await provider.create({
			repoUrl: "https://github.com/owner/repo",
		});
		try {
			const result = await provider.exec(
				sandbox,
				"node --version && echo err >&2",
			);
			expect(result.exitCode).toBe(0);
			expect(result.stdout).toMatch(/^v\d+\./);
			expect(result.stderr).toContain("err");
			const stats = await provider.stats(sandbox);
			expect(stats.peakMemoryBytes).toBeGreaterThan(0);
		} finally {
			await provider.destroy(sandbox);
		}
	}, 120_000);
});
