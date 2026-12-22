import { describe, expect, it } from "vitest";
import {
	buildRuntimeLaunchCommand,
	shutdownRuntimeApplication,
	stopRuntimeProcess,
} from "../../src/jobs/preview.js";
import { FakeSandboxProvider } from "../helpers/fake-provider.js";

const repoUrl = "https://github.com/owner/repo";

describe("runtime shutdown helpers", () => {
	it("stops a running runtime process and destroys the sandbox", async () => {
		const provider = new FakeSandboxProvider();
		const sandbox = await provider.create({ repoUrl });
		await provider.exec(sandbox, buildRuntimeLaunchCommand("npm start"));

		expect(await stopRuntimeProcess(provider, sandbox)).toEqual({
			stopped: true,
			reason: null,
		});
		expect(
			provider.execCalls.some((call) => call.includes("kill -TERM -")),
		).toBe(true);
		expect(await shutdownRuntimeApplication(provider, sandbox)).toEqual({
			stopped: true,
			destroyed: true,
			reason: "runtime process was already stopped",
		});
	});

	it("is idempotent when the process and sandbox are already gone", async () => {
		const provider = new FakeSandboxProvider();
		const sandbox = await provider.create({ repoUrl });
		await provider.exec(sandbox, buildRuntimeLaunchCommand("npm start"));

		expect(await shutdownRuntimeApplication(provider, sandbox)).toEqual({
			stopped: true,
			destroyed: true,
			reason: null,
		});
		expect(await shutdownRuntimeApplication(provider, sandbox)).toEqual({
			stopped: true,
			destroyed: true,
			reason: "runtime process was already stopped",
		});
	});

	it("reports no runtime process when no launch was recorded", async () => {
		const provider = new FakeSandboxProvider();
		const sandbox = await provider.create({ repoUrl });

		expect(await shutdownRuntimeApplication(provider, sandbox)).toEqual({
			stopped: true,
			destroyed: true,
			reason: "no runtime process was recorded",
		});
	});

	it("records destroy failure honestly", async () => {
		const provider = new FakeSandboxProvider({ failDestroy: true });
		const sandbox = await provider.create({ repoUrl });
		await provider.exec(sandbox, buildRuntimeLaunchCommand("npm start"));

		expect(await shutdownRuntimeApplication(provider, sandbox)).toEqual({
			stopped: true,
			destroyed: false,
			reason: "destroy failed",
		});
	});
});
