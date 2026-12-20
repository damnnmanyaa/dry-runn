export const LOG_TAIL_LINES = 40;
export const MAX_LOG_LINE_CHARS = 500;

export function boundedLogTail(output: string): string[] {
	const lines = output.split("\n").map((line) => line.trimEnd());
	while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
	return lines
		.slice(-LOG_TAIL_LINES)
		.map((line) =>
			line.length > MAX_LOG_LINE_CHARS
				? `${line.slice(0, MAX_LOG_LINE_CHARS)}… [truncated]`
				: line,
		);
}
