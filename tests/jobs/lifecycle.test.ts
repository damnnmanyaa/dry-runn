import { describe, expect, it } from "vitest";
import {
	isJobLifecycle,
	isJobOutcome,
	JOB_LIFECYCLES,
	JOB_OUTCOMES,
} from "../../src/jobs/lifecycle.js";

describe("job lifecycle", () => {
	it("lists the lifecycle values in order", () => {
		expect(JOB_LIFECYCLES).toEqual([
			"QUEUED",
			"CLONING",
			"DETECTING",
			"INSTALLING",
			"BUILDING",
			"RUNNING",
			"DONE",
			"EXPIRED",
		]);
	});

	it("lists the outcome values", () => {
		expect(JOB_OUTCOMES).toEqual([
			"SUCCESS",
			"PARTIAL",
			"FAILED",
			"TIMED_OUT",
			"LIMIT_REACHED",
		]);
	});

	it("guards lifecycle and outcome values", () => {
		expect(isJobLifecycle("CLONING")).toBe(true);
		expect(isJobLifecycle("cloning")).toBe(false);
		expect(isJobOutcome("TIMED_OUT")).toBe(true);
		expect(isJobOutcome("DONE")).toBe(false);
	});
});
