import { describe, expect, it } from "vitest";
import {
	createModalProviderFromEnv,
	createModalSdkClient,
	MODAL_DEFAULTS,
	ModalSandboxProvider,
} from "../../src/sandbox/modal.js";

const live =
	process.env.MODAL_LIVE_TEST === "1" &&
	Boolean(process.env.MODAL_TOKEN_ID) &&
	Boolean(process.env.MODAL_TOKEN_SECRET) &&
	Boolean(process.env.DRY_RUNN_MODAL_IMAGE);

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe.skipIf(!live)(
	"Modal live security boundary (production candidate)",
	() => {
		it("keeps host credentials/mounts out, isolates jobs and previews, and cleans up", async () => {
			const sentinel = "modal-boundary-host-secret-do-not-leak-7c2e";
			process.env.TEST_BOUNDARY_HOST_SECRET = sentinel;
			const provider = await createModalProviderFromEnv(process.env, [3000]);
			expect(await provider.health()).toBe(true);
			const a = await provider.create({
				repoUrl: "https://github.com/owner/repo",
			});
			let b: Awaited<ReturnType<ModalSandboxProvider["create"]>> | undefined;
			try {
				b = await provider.create({
					repoUrl: "https://github.com/owner/repo",
				});

				const envA = await provider.exec(
					a,
					`node -e "console.log(JSON.stringify(process.env))"`,
				);
				expect(envA.exitCode).toBe(0);
				expect(envA.stdout).not.toContain(sentinel);
				for (const secret of [
					process.env.MODAL_TOKEN_SECRET,
					process.env.DRY_RUNN_API_KEY,
				]) {
					if (secret) expect(envA.stdout).not.toContain(secret);
				}

				const mounts = await provider.exec(
					a,
					"grep -E 'docker.sock|/Users/|/private/' /proc/mounts || true",
				);
				expect(mounts.stdout.trim()).toBe("");
				const hostPaths = await provider.exec(
					a,
					"test ! -e /var/run/docker.sock && test ! -e /Users && test ! -e /host",
				);
				expect(hostPaths.exitCode).toBe(0);

				const wrote = await provider.exec(
					a,
					"echo modal-job-a-only > /workspace/boundary-marker",
				);
				expect(wrote.exitCode).toBe(0);
				const crossJobRead = await provider.exec(
					b,
					"test ! -e /workspace/boundary-marker",
				);
				expect(crossJobRead.exitCode).toBe(0);

				await provider.exec(
					a,
					`nohup node -e ${JSON.stringify("require('http').createServer((q, s) => s.end('modal-job-a-preview')).listen(3000)")} >/tmp/boundary-a.log 2>&1 &`,
				);
				let previewUrl = "";
				let basePreviewUrl = "";
				for (let attempt = 0; attempt < 30; attempt += 1) {
					try {
						const exposed = await provider.exposePort(a, 3000);
						basePreviewUrl = exposed.url;
						previewUrl = exposed.accessUrl ?? exposed.url;
						const response = await fetch(previewUrl, {
							signal: AbortSignal.timeout(2_000),
						});
						if ((await response.text()) === "modal-job-a-preview") break;
					} catch {
						await delay(500);
					}
				}
				expect(previewUrl).not.toBe("");
				expect(basePreviewUrl).not.toBe("");
				const hostPreview = await fetch(previewUrl, {
					signal: AbortSignal.timeout(10_000),
				});
				expect(await hostPreview.text()).toBe("modal-job-a-preview");
				const baseWithoutToken = await fetch(basePreviewUrl, {
					signal: AbortSignal.timeout(10_000),
				});
				expect(await baseWithoutToken.text()).not.toBe("modal-job-a-preview");

				// Job B's outbound allowlist does not include the provider tunnel host, so it must not reach job A's preview.
				const crossPreview = await provider.exec(
					b,
					`node -e ${JSON.stringify(
						`fetch(${JSON.stringify(previewUrl)}, { signal: AbortSignal.timeout(10000) }).then(() => process.exit(0), () => process.exit(42))`,
					)}`,
					{ timeoutMs: 20_000 },
				);
				expect(crossPreview.exitCode).toBe(42);
			} finally {
				await provider.destroy(a);
				if (b) await provider.destroy(b);
				delete process.env.TEST_BOUNDARY_HOST_SECRET;
			}
			expect(await provider.destroyAll()).toBe(0);
		}, 300_000);

		it("enforces egress and configured CPU/memory/time limits and cleans up after failure", async () => {
			const tokenId = process.env.MODAL_TOKEN_ID ?? "";
			const tokenSecret = process.env.MODAL_TOKEN_SECRET ?? "";
			const imageRef = process.env.DRY_RUNN_MODAL_IMAGE ?? "";
			const client = await createModalSdkClient({ tokenId, tokenSecret });
			const provider = new ModalSandboxProvider({
				client,
				imageRef,
				appName:
					process.env.DRY_RUNN_MODAL_APP?.trim() || MODAL_DEFAULTS.appName,
				cpu: 1,
				memoryMiB: 512,
				timeoutMs: 300_000,
			});
			const sandbox = await provider.create({
				repoUrl: "https://github.com/owner/repo",
			});
			try {
				const allowed = await provider.exec(
					sandbox,
					"git ls-remote --heads https://github.com/octocat/Hello-World.git",
					{ timeoutMs: 60_000 },
				);
				expect(allowed.exitCode).toBe(0);
				expect(allowed.stdout).toContain("refs/heads/");

				for (const blockedUrl of [
					"https://example.com/",
					"https://169.254.169.254/latest/meta-data/",
				]) {
					const blocked = await provider.exec(
						sandbox,
						`node -e ${JSON.stringify(
							`fetch(${JSON.stringify(blockedUrl)}, { signal: AbortSignal.timeout(10000) }).then(() => process.exit(0), () => process.exit(42))`,
						)}`,
						{ timeoutMs: 20_000 },
					);
					expect(blocked.exitCode, blockedUrl).toBe(42);
				}

				const stats = await provider.stats(sandbox);
				expect(stats.memoryLimitBytes).toBe(512 * 1024 * 1024);

				const oom = await provider.exec(
					sandbox,
					`python3 -c "a=bytearray(1024*1024*1024)"`,
					{ timeoutMs: 20_000 },
				);
				expect(oom.exitCode).not.toBe(0);
				expect(oom.stderr).toMatch(/Killed|MemoryError|out of memory/i);

				const timedOut = await provider.exec(sandbox, "sleep 5", {
					timeoutMs: 200,
				});
				expect(timedOut.exitCode).toBe(124);
				expect(timedOut.stderr).toContain("timed out after 200 ms");

				const failed = await provider.exec(
					sandbox,
					"sh -lc 'echo boundary-failure >&2; exit 9'",
				);
				expect(failed.exitCode).toBe(9);
			} finally {
				await provider.destroy(sandbox);
			}
			expect(await provider.destroyAll()).toBe(0);
		}, 300_000);
	},
);
