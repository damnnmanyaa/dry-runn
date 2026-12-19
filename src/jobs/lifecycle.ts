export const JOB_LIFECYCLES = [
	"QUEUED",
	"CLONING",
	"DETECTING",
	"INSTALLING",
	"BUILDING",
	"RUNNING",
	"DONE",
	"EXPIRED",
] as const;
export type JobLifecycle = (typeof JOB_LIFECYCLES)[number];

export const COMMAND_OUTCOMES = [
	"SUCCESS",
	"FAILED",
	"SKIPPED",
	"TIMED_OUT",
	"NOT_SUPPORTED",
] as const;
export type CommandOutcome = (typeof COMMAND_OUTCOMES)[number];

export const JOB_OUTCOMES = [
	"SUCCESS",
	"PARTIAL",
	"FAILED",
	"TIMED_OUT",
	"LIMIT_REACHED",
] as const;
export type JobOutcome = (typeof JOB_OUTCOMES)[number];

export function isJobLifecycle(value: unknown): value is JobLifecycle {
	return (
		typeof value === "string" &&
		(JOB_LIFECYCLES as readonly string[]).includes(value)
	);
}

export function isJobOutcome(value: unknown): value is JobOutcome {
	return (
		typeof value === "string" &&
		(JOB_OUTCOMES as readonly string[]).includes(value)
	);
}
