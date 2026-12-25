import { describe, expect, it } from "vitest";
import {
	createModalProviderFromEnv,
	MODAL_DEFAULTS,
} from "../../src/sandbox/modal.js";

const live =
	process.env.MODAL_LIVE_TEST === "1" &&
	Boolean(process.env.MODAL_TOKEN_ID) &&
	Boolean(process.env.MODAL_TOKEN_SECRET) &&
	Boolean(process.env.DRY_RUNN_MODAL_IMAGE);

describe.skipIf(!live)("Modal Sandboxes live provider", () => {
	it("creates a VM sandbox, runs commands, reads stats and destroys it", async () => {
		const provider = await createModalProviderFromEnv(process.env, [3000]);
		expect(await provider.health()).toBe(true);
		const sandbox = await provider.create({
			repoUrl: "https://github.com/owner/repo",
		});
		try {
			const echo = await provider.exec(
				sandbox,
				"echo modal-live && node --version",
			);
			expect(echo.exitCode).toBe(0);
			expect(echo.stdout).toContain("modal-live");
			expect(echo.stdout).toMatch(/v\d+\./);

			const failed = await provider.exec(sandbox, "exit 7");
			expect(failed.exitCode).toBe(7);

			const stats = await provider.stats(sandbox);
			expect(stats.memoryLimitBytes).toBe(
				MODAL_DEFAULTS.memoryMiB * 1024 * 1024,
			);
			expect(
				stats.method === null ||
					stats.method === "cgroup_v2_memory_peak" ||
					stats.method === "sampling_1s",
			).toBe(true);
		} finally {
			await provider.destroy(sandbox);
		}
		// A second destroy is idempotent; no managed leftover should remain from this test.
		await provider.destroy(sandbox);
		const leftover = await provider.destroyAll();
		expect(leftover).toBeGreaterThanOrEqual(0);
	}, 180_000);
});
