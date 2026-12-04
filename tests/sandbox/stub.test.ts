import { describe, expect, it } from "vitest";
import { StubSandboxProvider } from "../../src/sandbox/stub.js";

describe("StubSandboxProvider", () => {
	it("tracks created sandboxes until they are destroyed", async () => {
		const provider = new StubSandboxProvider();
		const sandbox = await provider.create({
			repoUrl: "https://github.com/o/r",
		});
		expect(provider.liveCount()).toBe(1);
		await provider.destroy(sandbox);
		expect(provider.liveCount()).toBe(0);
	});

	it("executes nothing and says so", async () => {
		const provider = new StubSandboxProvider();
		const sandbox = await provider.create({
			repoUrl: "https://github.com/o/r",
		});
		const result = await provider.exec(sandbox);
		expect(result.exitCode).toBe(0);
		expect(result.stdout).toContain("stub");
		expect((await provider.stats(sandbox)).peakMemoryBytes).toBeNull();
	});

	it("refuses exposePort because preview is not built", async () => {
		const provider = new StubSandboxProvider();
		const sandbox = await provider.create({
			repoUrl: "https://github.com/o/r",
		});
		await expect(provider.exposePort(sandbox)).rejects.toThrow(/not available/);
	});

	it("rejects unknown sandboxes", async () => {
		const provider = new StubSandboxProvider();
		await expect(provider.stats({ id: "nope" })).rejects.toThrow(
			/unknown sandbox/,
		);
	});
});
