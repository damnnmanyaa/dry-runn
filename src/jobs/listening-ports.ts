import type { SandboxHandle, SandboxProvider } from "../sandbox/provider.js";

export const TCP_PROC_PATH = "/proc/net/tcp";
export const TCP6_PROC_PATH = "/proc/net/tcp6";
const PROC_HEADER =
	/^\s*sl\s+local_address\s+(?:rem_address|remote_address)\s+st\s/m;

export interface PortDetection {
	ports: number[] | null;
	reason: string | null;
}

export function hasProcTcpHeader(text: string): boolean {
	return PROC_HEADER.test(text);
}

export function parseListeningPorts(tcpText: string, tcp6Text = ""): number[] {
	const ports = new Set<number>();
	for (const text of [tcpText, tcp6Text]) {
		for (const line of text.split("\n")) {
			const fields = line.trim().split(/\s+/);
			if (fields.length < 4) continue;
			if ((fields[3] ?? "").toUpperCase() !== "0A") continue;
			const local = fields[1] ?? "";
			const separator = local.lastIndexOf(":");
			if (separator < 0) continue;
			const hex = local.slice(separator + 1);
			if (!/^[0-9A-Fa-f]{1,4}$/.test(hex)) continue;
			const port = Number.parseInt(hex, 16);
			if (port >= 1 && port <= 65_535) ports.add(port);
		}
	}
	return [...ports].sort((a, b) => a - b);
}

export async function detectListeningPorts(
	provider: SandboxProvider,
	sandbox: SandboxHandle,
): Promise<PortDetection> {
	const read = async (path: string) => {
		try {
			return await provider.exec(sandbox, `cat ${path}`);
		} catch {
			return null;
		}
	};
	const [tcp, tcp6] = await Promise.all([
		read(TCP_PROC_PATH),
		read(TCP6_PROC_PATH),
	]);
	const tcpText =
		tcp && tcp.exitCode === 0 && hasProcTcpHeader(tcp.stdout) ? tcp.stdout : "";
	const tcp6Text =
		tcp6 && tcp6.exitCode === 0 && hasProcTcpHeader(tcp6.stdout)
			? tcp6.stdout
			: "";
	if (!tcpText && !tcp6Text) {
		return {
			ports: null,
			reason:
				"listening port detection unavailable: /proc/net/tcp could not be read",
		};
	}
	return { ports: parseListeningPorts(tcpText, tcp6Text), reason: null };
}
