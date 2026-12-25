import { isIP } from "node:net";

export const NETWORK_POLICY_ENV = "DRY_RUNN_NETWORK_EXTRA_HOSTS";
export const MAX_EXTRA_ALLOWED_HOSTS = 32;

export const BASE_ALLOWED_HOSTS = [
	"github.com",
	"*.github.com",
	"registry.npmjs.org",
	"registry.yarnpkg.com",
	"pypi.org",
	"files.pythonhosted.org",
] as const;

export type NetworkPolicyProtocol = "tls";
export type NetworkPolicyDefaultAction = "deny";

export interface OutboundNetworkPolicy {
	protocol: NetworkPolicyProtocol;
	port: 443;
	defaultAction: NetworkPolicyDefaultAction;
	tlsDecryption: false;
	allowedHosts: string[];
}

export type ModalOutboundRouteLike =
	| { kind: "tls"; domains: readonly string[] }
	| { kind: "block" };

export interface ModalOutboundPolicyLike {
	allowTlsDecryption: false;
	routes: ModalOutboundRouteLike[];
}

export interface DestinationCheck {
	allowed: boolean;
	reason:
		| "allowed"
		| "invalid_url"
		| "protocol_not_allowed"
		| "credentials_not_allowed"
		| "port_not_allowed"
		| "ip_literal"
		| "reserved_host"
		| "host_not_allowed";
	host: string | null;
}

export class NetworkPolicyError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "NetworkPolicyError";
	}
}

export function parseExtraAllowedHosts(raw: string | undefined): string[] {
	if (!raw || raw.trim() === "") return [];
	const entries = raw
		.split(",")
		.map((entry) => entry.trim())
		.filter((entry) => entry !== "");
	if (entries.length > MAX_EXTRA_ALLOWED_HOSTS) {
		throw new NetworkPolicyError(
			`${NETWORK_POLICY_ENV} allows at most ${MAX_EXTRA_ALLOWED_HOSTS} host entries`,
		);
	}
	const seen = new Set<string>(BASE_ALLOWED_HOSTS);
	const extra: string[] = [];
	for (const entry of entries) {
		const host = validateAllowedHostEntry(entry);
		if (seen.has(host)) continue;
		seen.add(host);
		extra.push(host);
	}
	return extra.sort();
}

export function buildNetworkPolicy(
	extraAllowedHosts: readonly string[] = [],
): OutboundNetworkPolicy {
	if (extraAllowedHosts.length > MAX_EXTRA_ALLOWED_HOSTS) {
		throw new NetworkPolicyError(
			`${NETWORK_POLICY_ENV} allows at most ${MAX_EXTRA_ALLOWED_HOSTS} host entries`,
		);
	}
	const seen = new Set<string>(BASE_ALLOWED_HOSTS);
	const allowedHosts: string[] = [...BASE_ALLOWED_HOSTS];
	for (const entry of extraAllowedHosts) {
		const host = validateAllowedHostEntry(entry);
		if (seen.has(host)) continue;
		seen.add(host);
		allowedHosts.push(host);
	}
	const baseHosts: readonly string[] = BASE_ALLOWED_HOSTS;
	allowedHosts.sort((a, b) => {
		const aBase = baseHosts.includes(a);
		const bBase = baseHosts.includes(b);
		if (aBase && bBase) return baseHosts.indexOf(a) - baseHosts.indexOf(b);
		if (aBase) return -1;
		if (bBase) return 1;
		return a.localeCompare(b);
	});
	return {
		protocol: "tls",
		port: 443,
		defaultAction: "deny",
		tlsDecryption: false,
		allowedHosts,
	};
}

export function networkPolicyFromEnv(
	env: NodeJS.ProcessEnv = process.env,
): OutboundNetworkPolicy {
	return buildNetworkPolicy(parseExtraAllowedHosts(env[NETWORK_POLICY_ENV]));
}

export function modalOutboundPolicyDescriptor(
	policy: OutboundNetworkPolicy,
): ModalOutboundPolicyLike {
	return {
		allowTlsDecryption: false,
		routes: [
			{ kind: "tls", domains: [...policy.allowedHosts] },
			{ kind: "block" },
		],
	};
}

export function networkPolicyDescription(
	policy: OutboundNetworkPolicy,
): string {
	return `outbound TLS/443 allowlist enforced (default deny; TLS SNI routes, DNS filtered, private/link-local/metadata ranges and IP literals blocked; allowed hosts: ${policy.allowedHosts.join(", ")})`;
}

export function normalizeHostname(host: string): string {
	return host.trim().toLowerCase().replace(/\.$/, "");
}

export function isReservedHostname(host: string): boolean {
	const normalized = normalizeHostname(host);
	if (isIP(bareIpHost(normalized)) !== 0) return true;
	return (
		normalized === "localhost" ||
		normalized.endsWith(".localhost") ||
		normalized.endsWith(".local") ||
		normalized.endsWith(".internal") ||
		normalized.endsWith(".home.arpa")
	);
}

export function isIpLiteral(host: string): boolean {
	return isIP(bareIpHost(normalizeHostname(host))) !== 0;
}

function bareIpHost(normalized: string): string {
	return normalized.startsWith("[") && normalized.endsWith("]")
		? normalized.slice(1, -1)
		: normalized;
}

export function matchAllowedHost(
	host: string,
	allowedHosts: readonly string[],
): boolean {
	const normalized = normalizeHostname(host);
	if (
		normalized === "" ||
		isIpLiteral(normalized) ||
		isReservedHostname(normalized)
	) {
		return false;
	}
	for (const entry of allowedHosts) {
		const allowed = normalizeHostname(entry);
		if (allowed.startsWith("*.")) {
			const suffix = allowed.slice(1);
			if (normalized.endsWith(suffix) && normalized.length > suffix.length) {
				return true;
			}
		} else if (normalized === allowed) {
			return true;
		}
	}
	return false;
}

export function checkDestination(
	rawUrl: string,
	policy: OutboundNetworkPolicy,
): DestinationCheck {
	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch {
		return { allowed: false, reason: "invalid_url", host: null };
	}
	const host = normalizeHostname(parsed.hostname);
	if (parsed.protocol !== "https:") {
		return { allowed: false, reason: "protocol_not_allowed", host };
	}
	if (parsed.username || parsed.password) {
		return { allowed: false, reason: "credentials_not_allowed", host };
	}
	if (parsed.port !== "") {
		return { allowed: false, reason: "port_not_allowed", host };
	}
	if (isIpLiteral(host)) {
		return { allowed: false, reason: "ip_literal", host };
	}
	if (isReservedHostname(host)) {
		return { allowed: false, reason: "reserved_host", host };
	}
	if (!matchAllowedHost(host, policy.allowedHosts)) {
		return { allowed: false, reason: "host_not_allowed", host };
	}
	return { allowed: true, reason: "allowed", host };
}

function validateAllowedHostEntry(entry: string): string {
	const raw = normalizeHostname(entry);
	if (raw === "") {
		throw new NetworkPolicyError(
			`${NETWORK_POLICY_ENV} contains an empty host entry`,
		);
	}
	if (raw.length > 253) {
		throw new NetworkPolicyError(
			`${NETWORK_POLICY_ENV} host entry is too long: ${raw.slice(0, 64)}...`,
		);
	}
	if (/[\s/\\:@?#[\]]/.test(raw)) {
		throw new NetworkPolicyError(
			`${NETWORK_POLICY_ENV} must contain bare hostnames without schemes, ports, paths, credentials or brackets: ${raw}`,
		);
	}
	if (raw.includes("*")) {
		if (!raw.startsWith("*.") || raw.indexOf("*", 1) !== -1) {
			throw new NetworkPolicyError(
				`${NETWORK_POLICY_ENV} only supports an exact host or a leading *. wildcard: ${raw}`,
			);
		}
	}
	const wildcard = raw.startsWith("*.");
	const domain = wildcard ? raw.slice(2) : raw;
	if (isIP(domain) || /^[0-9.]+$/.test(domain)) {
		throw new NetworkPolicyError(
			`${NETWORK_POLICY_ENV} must not contain IP addresses: ${raw}`,
		);
	}
	const labels = domain.split(".");
	if (labels.length < 2) {
		throw new NetworkPolicyError(
			`${NETWORK_POLICY_ENV} must contain public dotted hostnames, not ${raw}`,
		);
	}
	if (isReservedHostname(domain)) {
		throw new NetworkPolicyError(
			`${NETWORK_POLICY_ENV} must not contain reserved or private hostnames: ${raw}`,
		);
	}
	for (const label of labels) {
		if (
			label.length === 0 ||
			label.length > 63 ||
			!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)
		) {
			throw new NetworkPolicyError(
				`${NETWORK_POLICY_ENV} contains an invalid DNS label in ${raw}`,
			);
		}
	}
	return raw;
}
