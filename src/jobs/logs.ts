import { redactText } from "../security/redaction.js";

export const LOG_TAIL_LINES = 40;
export const MAX_LOG_LINE_CHARS = 500;

export function boundedLogTail(output: string): string[] {
	const lines = output.split("\n").map((line) => line.trimEnd());
	while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
	return lines.slice(-LOG_TAIL_LINES).map((line) => {
		const safe = redactText(line);
		return safe.length > MAX_LOG_LINE_CHARS
			? `${safe.slice(0, MAX_LOG_LINE_CHARS)}… [truncated]`
			: safe;
	});
}
