import { describe, expect, it } from "vitest";
import {
	BASE_ALLOWED_HOSTS,
	buildNetworkPolicy,
	checkDestination,
	isIpLiteral,
	isReservedHostname,
	matchAllowedHost,
	modalOutboundPolicyDescriptor,
	NETWORK_POLICY_ENV,
	NetworkPolicyError,
	networkPolicyDescription,
	networkPolicyFromEnv,
	parseExtraAllowedHosts,
} from "../../src/sandbox/network-policy.js";

describe("sandbox network policy", () => {
	it("defaults to the baseline TLS/443 allowlist with default deny and no IP routes", () => {
		const policy = buildNetworkPolicy();
		expect(policy).toEqual({
			protocol: "tls",
			port: 443,
			defaultAction: "deny",
			tlsDecryption: false,
			allowedHosts: [...BASE_ALLOWED_HOSTS],
		});
		expect(modalOutboundPolicyDescriptor(policy)).toEqual({
			allowTlsDecryption: false,
			routes: [
				{ kind: "tls", domains: [...BASE_ALLOWED_HOSTS] },
				{ kind: "block" },
			],
		});
		const routes = modalOutboundPolicyDescriptor(policy).routes;
		expect(routes.some((route) => route.kind === "tls")).toBe(true);
		expect(routes.at(-1)).toEqual({ kind: "block" });
		expect(routes.some((route) => "cidrs" in route)).toBe(false);
	});

	it("parses validated extra mirror hosts from env, deduplicating and sorting", () => {
		expect(parseExtraAllowedHosts(undefined)).toEqual([]);
		expect(parseExtraAllowedHosts("   ")).toEqual([]);
		expect(parseExtraAllowedHosts(", ,")).toEqual([]);
		expect(
			parseExtraAllowedHosts(
				" Mirror.Example.COM. , *.CDN.Example.net, github.com, mirror.example.com ",
			),
		).toEqual(["*.cdn.example.net", "mirror.example.com"]);
		const policy = networkPolicyFromEnv({
			[NETWORK_POLICY_ENV]: "mirror.example.com,*.cdn.example.net",
		});
		expect(policy.allowedHosts).toEqual([
			...BASE_ALLOWED_HOSTS,
			"*.cdn.example.net",
			"mirror.example.com",
		]);
		expect(modalOutboundPolicyDescriptor(policy).routes[0]).toEqual({
			kind: "tls",
			domains: [
				...BASE_ALLOWED_HOSTS,
				"*.cdn.example.net",
				"mirror.example.com",
			],
		});
	});

	it("rejects IPs, private/reserved names, schemes, ports, paths and wildcards beyond leading *.", () => {
		const invalid = [
			"127.0.0.1",
			"10.0.0.1",
			"172.16.0.1",
			"192.168.1.1",
			"169.254.169.254",
			"::1",
			"[::1]",
			"localhost",
			"app.localhost",
			"metadata.google.internal",
			"printer.local",
			"service.internal",
			"router.home.arpa",
			"mirror",
			"*",
			"*.com",
			"sub.*.example.com",
			"https://mirror.example.com",
			"mirror.example.com/path",
			"mirror.example.com:443",
			"user@mirror.example.com",
			"example..com",
			"-bad.example.com",
			"bad-.example.com",
			"exa_mple.com",
			"2130706433",
			"0x7f000001",
		];
		for (const entry of invalid) {
			expect(
				() => parseExtraAllowedHosts(entry),
				`${entry} should be rejected`,
			).toThrow(NetworkPolicyError);
		}
		expect(() =>
			parseExtraAllowedHosts(
				Array.from({ length: 33 }, (_, i) => `m${i}.example.com`).join(","),
			),
		).toThrow(/at most 32/);
		expect(() =>
			networkPolicyFromEnv({ [NETWORK_POLICY_ENV]: "169.254.169.254" }),
		).toThrow(NetworkPolicyError);
	});

	it("matches exact and wildcard hosts without suffix tricks", () => {
		const hosts = buildNetworkPolicy([
			"mirror.example.com",
			"*.cdn.example.net",
		]).allowedHosts;
		expect(matchAllowedHost("github.com", hosts)).toBe(true);
		expect(matchAllowedHost("GITHUB.COM.", hosts)).toBe(true);
		expect(matchAllowedHost("codeload.github.com", hosts)).toBe(true);
		expect(matchAllowedHost("a.b.github.com", hosts)).toBe(true);
		expect(matchAllowedHost("mirror.example.com", hosts)).toBe(true);
		expect(matchAllowedHost("img.cdn.example.net", hosts)).toBe(true);
		expect(matchAllowedHost("a.b.cdn.example.net", hosts)).toBe(true);
		expect(matchAllowedHost("cdn.example.net", hosts)).toBe(false);
		expect(matchAllowedHost("evilgithub.com", hosts)).toBe(false);
		expect(matchAllowedHost("github.com.evil.example", hosts)).toBe(false);
		expect(matchAllowedHost("evilcdn.example.net", hosts)).toBe(false);
		expect(matchAllowedHost("raw.githubusercontent.com", hosts)).toBe(false);
		expect(matchAllowedHost("example.com", hosts)).toBe(false);
		expect(matchAllowedHost("127.0.0.1", hosts)).toBe(false);
		expect(matchAllowedHost("localhost", hosts)).toBe(false);
		expect(matchAllowedHost("", hosts)).toBe(false);
	});

	it("checks destinations for HTTPS-only port 443, no credentials, no IP literals or private names", () => {
		const policy = buildNetworkPolicy(["mirror.example.com"]);
		const allowedUrls = [
			"https://github.com/owner/repo.git",
			"https://github.com./owner/repo.git",
			"https://GITHUB.COM/owner/repo.git",
			"https://github.com:443/owner/repo",
			"https://codeload.github.com/owner/repo/tar.gz/main",
			"https://registry.npmjs.org/react",
			"https://registry.yarnpkg.com/react",
			"https://pypi.org/simple/",
			"https://files.pythonhosted.org/packages/x",
			"https://mirror.example.com/pkg.tar.gz",
		];
		for (const url of allowedUrls) {
			expect(checkDestination(url, policy), url).toEqual({
				allowed: true,
				reason: "allowed",
				host: new URL(url).hostname.toLowerCase().replace(/\.$/, ""),
			});
		}

		const blocked: [string, string][] = [
			["http://github.com/owner/repo", "protocol_not_allowed"],
			["git://github.com/owner/repo", "protocol_not_allowed"],
			["ssh://github.com/owner/repo", "protocol_not_allowed"],
			["https://github.com:8443/owner/repo", "port_not_allowed"],
			["https://user:pass@github.com/owner/repo", "credentials_not_allowed"],
			["https://github.com@evil.example/repo", "credentials_not_allowed"],
			["https://169.254.169.254/latest/meta-data/", "ip_literal"],
			["https://127.0.0.1/", "ip_literal"],
			["https://[::1]/", "ip_literal"],
			["https://[fd00::1]/", "ip_literal"],
			["https://localhost/", "reserved_host"],
			["https://metadata.google.internal/", "reserved_host"],
			[
				"https://raw.githubusercontent.com/owner/repo/main/x",
				"host_not_allowed",
			],
			["https://github.com.evil.example/", "host_not_allowed"],
			[
				"https://evil.example/redirect?to=https://github.com",
				"host_not_allowed",
			],
			["not-a-url", "invalid_url"],
		];
		for (const [url, reason] of blocked) {
			const result = checkDestination(url, policy);
			expect(result.allowed, url).toBe(false);
			expect(result.reason, url).toBe(reason);
		}
		// A redirect hop is checked against the same allowlist as the initial URL.
		expect(
			checkDestination("https://evil.example/redirected", policy).allowed,
		).toBe(false);
	});

	it("identifies reserved hostnames and IP literals and describes the enforced policy", () => {
		expect(isIpLiteral("169.254.169.254")).toBe(true);
		expect(isIpLiteral("[::1]")).toBe(true);
		expect(isIpLiteral("github.com")).toBe(false);
		expect(isReservedHostname("metadata.google.internal")).toBe(true);
		expect(isReservedHostname("service.local")).toBe(true);
		expect(isReservedHostname("github.com")).toBe(false);
		const description = networkPolicyDescription(
			buildNetworkPolicy(["mirror.example.com"]),
		);
		expect(description).toContain("default deny");
		expect(description).toContain("TLS SNI");
		expect(description).toContain("DNS filtered");
		expect(description).toContain("private/link-local/metadata");
		expect(description).toContain("IP literals blocked");
		expect(description).toContain("mirror.example.com");
	});
});
