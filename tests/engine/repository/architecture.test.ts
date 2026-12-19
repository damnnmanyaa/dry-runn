import { describe, expect, it } from "vitest";
import {
	type ArchitectureAnalysis,
	analyzeArchitecture,
} from "../../../src/engine/repository/architecture.js";

function fullStackInput() {
	return {
		paths: [
			"package.json",
			"src/server.ts",
			"src/routes/users.ts",
			"src/models/user.ts",
			"components/Button.tsx",
			".env.example",
		],
		files: {
			"package.json": JSON.stringify({
				scripts: {
					dev: "tsx src/server.ts",
					start: "node dist/server.js",
					test: "vitest",
					"db:migrate": "prisma migrate dev",
					worker: "node src/worker.js",
				},
				dependencies: {
					react: "^18.2.0",
					express: "^4.19.0",
					prisma: "^5.0.0",
					pg: "^8.0.0",
					passport: "^0.7.0",
					jsonwebtoken: "^9.0.0",
					stripe: "^16.0.0",
					bullmq: "^5.0.0",
				},
				devDependencies: { typescript: "^5.6.0", vitest: "^1.0.0" },
			}),
			"src/server.ts":
				'const app = express();\napp.get("/health", health);\napp.get("/api/users", listUsers);\n',
			".env.example":
				"JWT_SECRET=change-me\nSTRIPE_KEY=change-me\nDATABASE_URL=postgres://localhost/db\n",
		},
	};
}

function claims(
	analysis: ArchitectureAnalysis,
	area: keyof ArchitectureAnalysis["areas"],
): string[] {
	return analysis.areas[area].statements.map((statement) => statement.claim);
}

describe("analyzeArchitecture", () => {
	it("explains a full-stack repository from evidence", () => {
		const analysis = analyzeArchitecture(fullStackInput());

		expect(analysis.areas.frontend.status).toBe("supported");
		expect(
			claims(analysis, "frontend").some((claim) =>
				claim.startsWith("React is used in the frontend"),
			),
		).toBe(true);
		expect(claims(analysis, "frontend")).toContain(
			"Frontend files are organised under `components`.",
		);

		expect(analysis.areas.backend.status).toBe("supported");
		expect(
			claims(analysis, "backend").some((claim) =>
				claim.startsWith("Express provides the backend"),
			),
		).toBe(true);
		expect(claims(analysis, "backend")).toContain(
			"Application entry point: `src/server.ts`.",
		);

		expect(analysis.areas.api_communication.status).toBe("supported");
		expect(claims(analysis, "api_communication")).toContain(
			"2 routes defined via route registration (express/fastify/koa style).",
		);

		expect(analysis.areas.database.status).toBe("supported");
		const databaseClaims = claims(analysis, "database");
		expect(
			databaseClaims.some((claim) =>
				claim.startsWith("PostgreSQL provides persistence"),
			),
		).toBe(true);
		expect(
			databaseClaims.some((claim) =>
				claim.startsWith("Prisma provides persistence"),
			),
		).toBe(true);
		expect(
			databaseClaims.some((claim) => claim.includes("`db:migrate` script")),
		).toBe(true);

		expect(analysis.areas.authentication.status).toBe("supported");
		const authClaims = claims(analysis, "authentication");
		expect(
			authClaims.some((claim) =>
				claim.includes("Passport authentication middleware"),
			),
		).toBe(true);
		expect(
			authClaims.some((claim) =>
				claim.includes("JWT signing and verification"),
			),
		).toBe(true);
		expect(authClaims.some((claim) => claim.includes("JWT_SECRET"))).toBe(true);

		expect(analysis.areas.external_services.status).toBe("supported");
		expect(
			claims(analysis, "external_services").some((claim) =>
				claim.includes("Stripe payments"),
			),
		).toBe(true);

		expect(analysis.areas.background_processing.status).toBe("supported");
		const backgroundClaims = claims(analysis, "background_processing");
		expect(
			backgroundClaims.some((claim) => claim.includes("BullMQ job queue")),
		).toBe(true);
		expect(
			backgroundClaims.some((claim) =>
				claim.startsWith("Background script `worker`"),
			),
		).toBe(true);

		expect(analysis.areas.execution_flow.status).toBe("supported");
		const flowClaims = claims(analysis, "execution_flow");
		expect(flowClaims).toContain("Startup begins at `src/server.ts`.");
		expect(flowClaims).toContain("Start script `dev`: `tsx src/server.ts`.");
		expect(flowClaims).toContain(
			"Start script `start`: `node dist/server.js`.",
		);
		expect(
			flowClaims.some((claim) =>
				claim.startsWith("Requests reach 2 routes served via"),
			),
		).toBe(true);

		expect(analysis.components.status).toBe("verified");
		expect(analysis.components.value).toContain("React");
		expect(analysis.components.value).toContain("src/server.ts");
		expect(analysis.notes[0]).toMatch(/no code was executed/);

		for (const area of Object.values(analysis.areas)) {
			for (const statement of area.statements) {
				expect(statement.evidence.length).toBeGreaterThan(0);
				expect(["verified", "inferred"]).toContain(statement.status);
			}
		}

		const serialized = JSON.stringify(analysis);
		expect(serialized).not.toContain("change-me");
	});

	it("marks areas unavailable when there is no evidence", () => {
		const analysis = analyzeArchitecture({
			paths: ["package.json"],
			files: { "package.json": JSON.stringify({ name: "bare-library" }) },
		});
		for (const area of Object.values(analysis.areas)) {
			expect(area.status).toBe("unavailable");
			expect(area.statements).toEqual([]);
			expect(area.reason).toMatch(/\w/);
		}
		expect(analysis.components.status).toBe("verified");
		expect(analysis.components.value).toEqual(["Node.js"]);
	});

	it("does not guess architecture from unsupported layouts", () => {
		const analysis = analyzeArchitecture({
			paths: ["routes/users.ts", "server.js"],
			files: { "routes/users.ts": "const users = [];\n" },
		});
		expect(analysis.areas.api_communication.status).toBe("unavailable");
		expect(analysis.areas.api_communication.reason).toMatch(
			/no route definitions/,
		);
		expect(analysis.areas.authentication.status).toBe("unavailable");
		expect(analysis.areas.external_services.status).toBe("unavailable");
		expect(analysis.areas.background_processing.status).toBe("unavailable");
		expect(analysis.areas.database.status).toBe("unavailable");
	});

	it("supports auth from environment variable names alone", () => {
		const analysis = analyzeArchitecture({
			paths: ["src/index.ts", ".env.example"],
			files: {
				".env.example": "API_TOKEN=example-value\n",
				"src/index.ts": "const token = process.env.API_TOKEN;\n",
			},
		});
		expect(analysis.areas.authentication.status).toBe("supported");
		const [statement] = analysis.areas.authentication.statements;
		expect(statement?.claim).toContain("API_TOKEN");
		expect(statement?.status).toBe("inferred");
		expect(JSON.stringify(analysis)).not.toContain("example-value");
	});

	it("is deterministic", () => {
		const input = fullStackInput();
		expect(analyzeArchitecture(input)).toEqual(analyzeArchitecture(input));
	});
});
