import { describe, expect, it } from "vitest";
import {
	type DetectedEnvironmentVariable,
	detectEnvironmentVariables,
} from "../../../src/engine/repository/environment.js";

function byName(
	variables: DetectedEnvironmentVariable[],
): Map<string, DetectedEnvironmentVariable> {
	return new Map(variables.map((variable) => [variable.name, variable]));
}

describe("detectEnvironmentVariables", () => {
	it("merges documented variables and code references", () => {
		const result = detectEnvironmentVariables({
			paths: [".env.example", "src/config.ts", "README.md"],
			files: {
				".env.example": [
					"# Port for the HTTP server",
					"PORT=3000",
					"# Database connection string (required)",
					"DATABASE_URL=postgres://localhost/db",
					"EXTRA_FLAG=true",
				].join("\n"),
				"src/config.ts": [
					"const port = process.env.PORT;",
					"const db = process.env.DATABASE_URL;",
					"const key = process.env.API_KEY;",
					"const url = import.meta.env.VITE_API_URL;",
					'const bracket = process.env["BRACKET_VAR"];',
					"const notEnv = myprocess.env.NOPE;",
				].join("\n"),
			},
		});

		expect(result.exampleFiles.status).toBe("verified");
		expect(result.exampleFiles.value).toEqual([".env.example"]);
		expect(result.variables.map((variable) => variable.name)).toEqual([
			"API_KEY",
			"BRACKET_VAR",
			"DATABASE_URL",
			"EXTRA_FLAG",
			"PORT",
			"VITE_API_URL",
		]);

		const variables = byName(result.variables);
		const port = variables.get("PORT");
		expect(port).toMatchObject({ documented: true, referencedInCode: true });
		expect(port?.purpose).toMatchObject({
			value: "Port for the HTTP server",
			status: "inferred",
		});
		expect(port?.required.status).toBe("unavailable");
		expect(port?.evidence[0]).toMatchObject({
			kind: "file",
			path: ".env.example",
		});
		expect(port?.evidence[1]).toMatchObject({
			kind: "file",
			path: "src/config.ts",
			detail: "line 1: process.env.PORT",
		});

		const database = variables.get("DATABASE_URL");
		expect(database?.required).toMatchObject({
			value: true,
			status: "inferred",
		});
		expect(database?.purpose.value).toMatch(/Database connection string/);

		const extra = variables.get("EXTRA_FLAG");
		expect(extra).toMatchObject({ documented: true, referencedInCode: false });
		expect(extra?.purpose.status).toBe("unavailable");

		const apiKey = variables.get("API_KEY");
		expect(apiKey).toMatchObject({ documented: false, referencedInCode: true });
		expect(apiKey?.purpose.status).toBe("unavailable");
		expect(apiKey?.evidence[0]).toMatchObject({
			path: "src/config.ts",
			detail: "line 3: process.env.API_KEY",
		});

		expect(variables.get("BRACKET_VAR")?.evidence[0]?.detail).toBe(
			'line 5: process.env["BRACKET_VAR"]',
		);
		expect(variables.get("VITE_API_URL")?.evidence[0]?.detail).toBe(
			"line 4: import.meta.env.VITE_API_URL",
		);
		expect(variables.has("NOPE")).toBe(false);

		const missing = result.missingRequirements.value ?? [];
		expect(missing.some((item) => item.includes("API_KEY"))).toBe(true);
		expect(missing.some((item) => item.includes("VITE_API_URL"))).toBe(true);

		const serialized = JSON.stringify(result);
		expect(serialized).not.toContain("3000");
		expect(serialized).not.toContain("localhost/db");
	});

	it("ignores secret-like env files and never leaks their values", () => {
		const result = detectEnvironmentVariables({
			paths: [
				".env",
				".env.local",
				".env.production",
				".env.example",
				"src/app.js",
			],
			files: {
				".env": "SENTINEL_SECRET=DO_NOT_LEAK_ABC123",
				".env.local": "TOKEN=LEAK_ME_XYZ",
				".env.production": "PROD_KEY=PROD_LEAK_987",
				".env.example": "PUBLIC_FLAG=placeholder-not-real",
				"src/app.js":
					"const a = process.env.PUBLIC_FLAG;\nconst b = process.env.SENTINEL_SECRET;",
			},
		});

		expect(result.ignoredSecretFiles).toEqual([
			".env",
			".env.local",
			".env.production",
		]);
		expect(result.notes.join(" ")).toMatch(/ignored 3 secret-like env file/);

		const serialized = JSON.stringify(result);
		expect(serialized).not.toContain("DO_NOT_LEAK_ABC123");
		expect(serialized).not.toContain("LEAK_ME_XYZ");
		expect(serialized).not.toContain("PROD_LEAK_987");
		expect(serialized).not.toContain("placeholder-not-real");

		const variables = byName(result.variables);
		expect(variables.get("PUBLIC_FLAG")).toMatchObject({
			documented: true,
			referencedInCode: true,
		});
		expect(variables.get("SENTINEL_SECRET")).toMatchObject({
			documented: false,
			referencedInCode: true,
		});
	});

	it("reports a missing example file when code references variables", () => {
		const result = detectEnvironmentVariables({
			paths: ["src/app.js"],
			files: { "src/app.js": "process.env.FOO; process.env.BAR;" },
		});
		expect(result.exampleFiles.status).toBe("unavailable");
		expect(result.missingExampleFile).toBe(true);
		const missing = result.missingRequirements.value ?? [];
		expect(missing[0]).toMatch(/no example environment file/);
		expect(missing.some((item) => item.startsWith("FOO "))).toBe(true);
		expect(missing.some((item) => item.startsWith("BAR "))).toBe(true);
	});

	it("reports nothing when there are no environment hints", () => {
		const result = detectEnvironmentVariables({
			paths: ["README.md"],
			files: {},
		});
		expect(result.variables).toEqual([]);
		expect(result.missingExampleFile).toBe(false);
		expect(result.missingRequirements.status).toBe("verified");
		expect(result.missingRequirements.value).toEqual([]);
		expect(result.notes.join(" ")).toMatch(/no environment variables detected/);
	});

	it("accepts template files and inline comments", () => {
		const result = detectEnvironmentVariables({
			paths: [".env.template"],
			files: { ".env.template": "export A=1 # required for startup\nB=\n" },
		});
		const variables = byName(result.variables);
		expect(variables.get("A")).toMatchObject({
			documented: true,
			referencedInCode: false,
		});
		expect(variables.get("A")?.required).toMatchObject({
			value: true,
			status: "inferred",
		});
		expect(variables.get("A")?.purpose.value).toBe("required for startup");
		expect(variables.get("B")?.required.status).toBe("unavailable");
		expect(result.exampleFiles.value).toEqual([".env.template"]);
	});

	it("caps scanned files and evidence per variable", () => {
		const result = detectEnvironmentVariables(
			{
				paths: ["a.js", "b.js"],
				files: {
					"a.js": "process.env.ONLY_A;",
					"b.js": "process.env.ONLY_B;",
					"c.js": "process.env.ONLY_A;",
				},
			},
			{ maxFiles: 2, maxEvidencePerVariable: 1 },
		);
		const names = result.variables.map((variable) => variable.name);
		expect(names).toEqual(["ONLY_A", "ONLY_B"]);
		const a = byName(result.variables).get("ONLY_A");
		expect(a?.evidence).toHaveLength(1);
		expect(a?.evidence[0]?.path).toBe("a.js");
	});

	it("does not treat nested example files as root examples", () => {
		const result = detectEnvironmentVariables({
			paths: ["sub/.env.example"],
			files: { "sub/.env.example": "NESTED=1\n" },
		});
		expect(result.exampleFiles.status).toBe("unavailable");
		expect(result.variables).toEqual([]);
		expect(result.ignoredSecretFiles).toEqual([]);
	});

	it("is deterministic", () => {
		const input = {
			paths: [".env.example", "src/index.ts"],
			files: {
				".env.example": "# token\nAPI_TOKEN=\n",
				"src/index.ts": "process.env.API_TOKEN;\n",
			},
		};
		expect(detectEnvironmentVariables(input)).toEqual(
			detectEnvironmentVariables(input),
		);
	});
});
