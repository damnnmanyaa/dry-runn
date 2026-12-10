import { describe, expect, it } from "vitest";
import {
	demuxDockerStream,
	encodeDockerStreamFrame,
} from "../../src/sandbox/docker-stream.js";

describe("demuxDockerStream", () => {
	it("splits multiplexed stdout and stderr frames", () => {
		const buffer = Buffer.concat([
			encodeDockerStreamFrame(1, "hello\n"),
			encodeDockerStreamFrame(2, "oops\n"),
			encodeDockerStreamFrame(1, "done\n"),
		]);
		expect(demuxDockerStream(buffer)).toEqual({
			stdout: "hello\ndone\n",
			stderr: "oops\n",
		});
	});

	it("treats an unframed stream as stdout", () => {
		expect(demuxDockerStream(Buffer.from("plain output\n"))).toEqual({
			stdout: "plain output\n",
			stderr: "",
		});
	});

	it("returns empty strings for an empty stream", () => {
		expect(demuxDockerStream(Buffer.alloc(0))).toEqual({
			stdout: "",
			stderr: "",
		});
	});

	it("keeps the payload of a truncated trailing frame", () => {
		const frame = encodeDockerStreamFrame(1, "partial");
		const truncated = frame.subarray(0, frame.length - 2);
		expect(demuxDockerStream(truncated).stdout).toBe("parti");
	});
});
