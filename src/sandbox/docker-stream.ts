const HEADER_SIZE = 8;
const STDOUT_STREAM = 1;
const STDERR_STREAM = 2;

export interface DemuxedOutput {
	stdout: string;
	stderr: string;
}

export function demuxDockerStream(chunks: Buffer): DemuxedOutput {
	const stdout: Buffer[] = [];
	const stderr: Buffer[] = [];
	let offset = 0;
	while (offset + HEADER_SIZE <= chunks.length) {
		const streamType = chunks[offset];
		if (streamType !== STDOUT_STREAM && streamType !== STDERR_STREAM) break;
		const size = chunks.readUInt32BE(offset + 4);
		const start = offset + HEADER_SIZE;
		const end = start + size;
		const payload = chunks.subarray(start, Math.min(end, chunks.length));
		if (streamType === STDOUT_STREAM) {
			stdout.push(payload);
		} else {
			stderr.push(payload);
		}
		if (end > chunks.length) {
			offset = chunks.length;
			break;
		}
		offset = end;
	}
	if (stdout.length === 0 && stderr.length === 0 && chunks.length > 0) {
		return { stdout: chunks.toString("utf8"), stderr: "" };
	}
	if (offset < chunks.length) {
		stdout.push(chunks.subarray(offset));
	}
	return {
		stdout: Buffer.concat(stdout).toString("utf8"),
		stderr: Buffer.concat(stderr).toString("utf8"),
	};
}

export function encodeDockerStreamFrame(
	streamType: 1 | 2,
	payload: string,
): Buffer {
	const body = Buffer.from(payload, "utf8");
	const header = Buffer.alloc(HEADER_SIZE);
	header[0] = streamType;
	header.writeUInt32BE(body.length, 4);
	return Buffer.concat([header, body]);
}
