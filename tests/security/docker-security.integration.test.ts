import { describe, expect, it } from "vitest";
import { DockerSandboxProvider } from "../../src/sandbox/docker.js";

const enabled = process.env.DOCKER_INTEGRATION === "1";

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe.skipIf(!enabled)(
	"Docker local security boundary (development-only)",
	() => {
		it("keeps host secrets/mounts out, isolates jobs and previews, and cleans up", async () => {
			const sentinel = "boundary-host-secret-do-not-leak-5f3a9c";
			process.env.TEST_BOUNDARY_HOST_SECRET = sentinel;
			const provider = new DockerSandboxProvider({ publishedPorts: [3000] });
			const a = await provider.create({
				repoUrl: "https://github.com/owner/repo",
			});
			let b: Awaited<ReturnType<DockerSandboxProvider["create"]>> | undefined;
			try {
				b = await provider.create({
					repoUrl: "https://github.com/owner/repo",
				});

				const envA = await provider.exec(a, "env");
				expect(envA.exitCode).toBe(0);
				expect(envA.stdout).not.toContain(sentinel);
				expect(envA.stdout).not.toContain("DOCKER_HOST");
				expect(envA.stdout).not.toContain("DRY_RUNN_LLM_API_KEY");
				expect(envA.stdout).not.toContain("MODAL_TOKEN_SECRET");

				const mounts = await provider.exec(a, "cat /proc/mounts");
				expect(mounts.exitCode).toBe(0);
				expect(mounts.stdout).not.toContain("docker.sock");
				expect(mounts.stdout).not.toContain("/Users/");
				expect(mounts.stdout).not.toContain("/private/");
				const hostPaths = await provider.exec(
					a,
					"test ! -e /var/run/docker.sock && test ! -e /host && test ! -e /Users",
				);
				expect(hostPaths.exitCode).toBe(0);

				const wrote = await provider.exec(
					a,
					"echo job-a-only > /workspace/boundary-marker",
				);
				expect(wrote.exitCode).toBe(0);
				const crossJobRead = await provider.exec(
					b,
					"test ! -e /workspace/boundary-marker",
				);
				expect(crossJobRead.exitCode).toBe(0);

				await provider.exec(
					a,
					`nohup node -e ${JSON.stringify("require('http').createServer((q, s) => s.end('job-a-preview')).listen(3000)")} >/tmp/boundary-a.log 2>&1 &`,
				);
				let previewUrl = "";
				for (let attempt = 0; attempt < 30; attempt += 1) {
					try {
						previewUrl = (await provider.exposePort(a, 3000)).url;
						const response = await fetch(previewUrl, {
							signal: AbortSignal.timeout(1_000),
						});
						if ((await response.text()) === "job-a-preview") break;
					} catch {
						await delay(100);
					}
				}
				expect(previewUrl).not.toBe("");
				const hostPreview = await fetch(previewUrl);
				expect(await hostPreview.text()).toBe("job-a-preview");

				// From job B, 127.0.0.1 is B's own loopback; A's published listener is not reachable.
				const hostPort = new URL(previewUrl).port;
				const crossPreview = await provider.exec(
					b,
					`node -e ${JSON.stringify(
						`fetch('http://127.0.0.1:${hostPort}', { signal: AbortSignal.timeout(1000) }).then(() => process.exit(0), () => process.exit(42))`,
					)}`,
					{ timeoutMs: 5_000 },
				);
				expect(crossPreview.exitCode).toBe(42);
			} finally {
				await provider.destroy(a);
				if (b) await provider.destroy(b);
				delete process.env.TEST_BOUNDARY_HOST_SECRET;
			}
			expect(await provider.destroyAll()).toBe(0);
		}, 60_000);

		it("cleans up after a failing command and leaves no containers", async () => {
			const provider = new DockerSandboxProvider();
			const sandbox = await provider.create({
				repoUrl: "https://github.com/owner/repo",
			});
			try {
				const failed = await provider.exec(
					sandbox,
					"sh -lc 'echo boundary-failure >&2; exit 9'",
				);
				expect(failed.exitCode).toBe(9);
				expect(failed.stderr).toContain("boundary-failure");
			} finally {
				await provider.destroy(sandbox);
			}
			expect(await provider.destroyAll()).toBe(0);
		}, 60_000);
	},
);
