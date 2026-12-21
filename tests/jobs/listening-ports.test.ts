import { describe, expect, it } from "vitest";
import {
	detectListeningPorts,
	hasProcTcpHeader,
	parseListeningPorts,
} from "../../src/jobs/listening-ports.js";
import { FakeSandboxProvider } from "../helpers/fake-provider.js";

const HEADER =
	"  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode";
const row = (portHex: string, state = "0A", address = "00000000") =>
	`   0: ${address}:${portHex} 00000000:0000 ${state} 00000000:00000000 00:00000000 00000000 0 0 100 1 0000000000000000 100 0 0 10 0`;

describe("listening port parsing", () => {
	it("detects the proc tcp header", () => {
		expect(hasProcTcpHeader(`${HEADER}\n`)).toBe(true);
		expect(hasProcTcpHeader("done\n")).toBe(false);
	});

	it("accepts the IPv6 proc header with remote_address", () => {
		expect(
			hasProcTcpHeader(
				"  sl  local_address                         remote_address                        st tx_queue rx_queue\n",
			),
		).toBe(true);
	});

	it("parses listening IPv4 and IPv6 ports, dedupes and sorts", () => {
		const tcp = [
			HEADER,
			row("0BB8"), // 3000 LISTEN
			row("1F90"), // 8080 LISTEN
			row("0BB8"), // duplicate
			row("1388", "01"), // 5000 not LISTEN (established)
			row("0000"), // port 0 ignored
			row("0BB8", "0A", "0100007F"),
		].join("\n");
		const tcp6 = [
			"  sl  local_address                         remote_address                        st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
			row("104D", "0A", "00000000000000000000000000000000"), // 4173
		].join("\n");
		expect(parseListeningPorts(tcp, tcp6)).toEqual([3000, 4173, 8080]);
	});

	it("returns an empty list for a valid empty proc table", () => {
		expect(parseListeningPorts(`${HEADER}\n`)).toEqual([]);
	});

	it("reads listening ports from the sandbox, including IPv6-only listeners", async () => {
		const provider = new FakeSandboxProvider({
			procNetTcp: `${HEADER}\n`,
			procNetTcp6: `  sl  local_address                         remote_address                        st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n${row("0BB8", "0A", "00000000000000000000000000000000")}\n`,
		});
		const sandbox = await provider.create({
			repoUrl: "https://github.com/owner/repo",
		});
		expect(await detectListeningPorts(provider, sandbox)).toEqual({
			ports: [3000],
			reason: null,
		});
	});

	it("marks detection unavailable when /proc/net cannot be read", async () => {
		const provider = new FakeSandboxProvider();
		const sandbox = await provider.create({
			repoUrl: "https://github.com/owner/repo",
		});
		expect(await detectListeningPorts(provider, sandbox)).toEqual({
			ports: null,
			reason:
				"listening port detection unavailable: /proc/net/tcp could not be read",
		});
	});
});
