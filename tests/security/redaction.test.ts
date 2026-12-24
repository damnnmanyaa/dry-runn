import { describe, expect, it } from "vitest";
import {
	REDACTED,
	redactText,
	redactValue,
} from "../../src/security/redaction.js";

describe("central secret redaction", () => {
	it("redacts common credential forms from text", () => {
		const cases: { input: string; secret: string }[] = [
			{
				input: "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.signature",
				secret: "eyJhbGciOiJIUzI1NiJ9.payload.signature",
			},
			{
				input: "Authorization: Basic dXNlcjpwYXNzd29yZA==",
				secret: "dXNlcjpwYXNzd29yZA==",
			},
			{
				input: "x-api-key: super-secret-key-123",
				secret: "super-secret-key-123",
			},
			{
				input: "https://deploy:s3cr3t@git.example.com/owner/repo.git",
				secret: "s3cr3t",
			},
			{
				input: "postgres://admin:dbpass@db.internal/app",
				secret: "dbpass",
			},
			{
				input: "npm ERR! token=abc123secret",
				secret: "abc123secret",
			},
			{
				input: "OPENAI_API_KEY=sk-live-value-1234567890",
				secret: "sk-live-value-1234567890",
			},
			{
				input: '{"api_key":"json-secret","name":"demo"}',
				secret: "json-secret",
			},
			{
				input: 'password: "hunter two"',
				secret: "hunter two",
			},
			{
				input: "https://example.com/cb?access_token=query-secret&state=ok",
				secret: "query-secret",
			},
			{
				input: "Cookie: theme=dark; session=session-secret; lang=en",
				secret: "session-secret",
			},
			{
				input: "GITHUB_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz1234567890",
				secret: "ghp_abcdefghijklmnopqrstuvwxyz1234567890",
			},
			{
				input: "aws key AKIAIOSFODNN7EXAMPLE leaked",
				secret: "AKIAIOSFODNN7EXAMPLE",
			},
			{
				input:
					"jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signaturevalue",
				secret:
					"eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signaturevalue",
			},
			{
				input: "AWS_SECRET_ACCESS_KEY=aws-secret-value",
				secret: "aws-secret-value",
			},
			{
				input: "DB_PASSWORD_HASH=password-hash-value",
				secret: "password-hash-value",
			},
			{
				input: "url https://example.com/path?api_key=query-key-2",
				secret: "query-key-2",
			},
			{
				input: "--api-key=cli-secret-value",
				secret: "cli-secret-value",
			},
			{
				input:
					"-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----",
				secret: "MIIEowIBAAKCAQEA",
			},
		];
		for (const { input, secret } of cases) {
			const output = redactText(input);
			expect(output, input).not.toContain(secret);
			expect(output, input).toContain(REDACTED);
		}
	});

	it("preserves normal logs and non-secret values", () => {
		const normal = [
			"git clone --depth 1 https://github.com/owner/repo .",
			"npm ci completed in 120ms",
			"GET /api/v1/items 200 12ms",
			"NODE_ENV=production PORT=3000",
			".env.example lists API_KEY without a value",
			"api version: 2",
			"tokenizer: loaded model",
			"password reset requested for user",
			"secret garden opened",
			"notoken=plain mytoken=plain token_count=42",
			"ssh://git@github.com/owner/repo.git",
			"Basic authentication is enabled",
			"Authorization header missing",
		];
		for (const line of normal) {
			expect(redactText(line), line).toBe(line);
		}
	});

	it("redacts .env-style example assignments while preserving the filename", () => {
		const output = redactText(".env.example: API_KEY=your-api-key-here");
		expect(output).toContain(".env.example");
		expect(output).not.toContain("your-api-key-here");
		expect(output).toContain("API_KEY=[redacted]");
	});

	it("is idempotent", () => {
		const input =
			"Authorization: Bearer abc123; password=secret123; https://u:p@host/x";
		const once = redactText(input);
		expect(redactText(once)).toBe(once);
	});

	it("deep-redacts report-shaped data without changing structure", () => {
		const value = {
			status: "verified",
			count: 3,
			flag: false,
			items: [
				{ text: "token=secret123", evidence: [{ detail: "x-api-key: k-123" }] },
			],
		};
		const redacted = redactValue(value);
		expect(redacted.status).toBe("verified");
		expect(redacted.count).toBe(3);
		expect(redacted.flag).toBe(false);
		expect(JSON.stringify(redacted)).not.toContain("secret123");
		expect(JSON.stringify(redacted)).not.toContain("k-123");
		expect(redacted.items[0]?.evidence[0]?.detail).toContain(REDACTED);
	});

	it("fails safe on unexpected input, cycles and excessive depth", () => {
		expect(redactText(null as unknown as string)).toBe(REDACTED);
		const circular: Record<string, unknown> = {};
		circular.self = circular;
		circular.secret = "token=cycle-secret";
		const redacted = redactValue(circular);
		expect(JSON.stringify(redacted)).not.toContain("cycle-secret");
		let nested: Record<string, unknown> = { value: "token=deep-secret" };
		for (let i = 0; i < 40; i += 1) nested = { inner: nested };
		expect(JSON.stringify(redactValue(nested))).not.toContain("deep-secret");
	});
});
