import {
	type Evidence,
	evidence,
	type Reported,
	unavailable,
	verified,
} from "../../report/schema.js";
import { detectEntryPointsAndRoutes } from "./entrypoints.js";
import { detectEnvironmentVariables } from "./environment.js";
import { detectTechnologyStack } from "./stack.js";
import { analyzeRepositoryStructure } from "./structure.js";

export interface ArchitectureInput {
	paths: string[];
	files?: Record<string, string>;
}

export type ArchitectureArea =
	| "frontend"
	| "backend"
	| "api_communication"
	| "database"
	| "authentication"
	| "external_services"
	| "background_processing"
	| "execution_flow";

export interface ArchitectureStatement {
	area: ArchitectureArea;
	claim: string;
	status: "verified" | "inferred";
	evidence: Evidence[];
}

export interface ArchitectureAreaReport {
	status: "supported" | "unavailable";
	statements: ArchitectureStatement[];
	reason: string | null;
}

export interface ArchitectureAnalysis {
	areas: Record<ArchitectureArea, ArchitectureAreaReport>;
	components: Reported<string[]>;
	notes: string[];
}

const AUTH_LIBRARIES: Record<string, string> = {
	passport: "Passport authentication middleware",
	"passport-jwt": "Passport JWT strategy",
	"passport-local": "Passport local strategy",
	jsonwebtoken: "JWT signing and verification",
	"express-session": "server-side sessions",
	"cookie-session": "cookie-based sessions",
	"next-auth": "NextAuth authentication",
	"@auth/core": "Auth.js authentication",
	"@clerk/nextjs": "Clerk authentication",
	"express-oauth2-jwt-bearer": "OAuth2 JWT bearer validation",
	bcrypt: "password hashing",
	bcryptjs: "password hashing",
	argon2: "password hashing",
	"oidc-provider": "OpenID Connect provider",
};

const EXTERNAL_LIBRARIES: Record<string, string> = {
	stripe: "Stripe payments",
	"@stripe/stripe-js": "Stripe payments (client)",
	twilio: "Twilio messaging",
	"@sendgrid/mail": "SendGrid email",
	nodemailer: "email delivery",
	firebase: "Firebase",
	"firebase-admin": "Firebase admin",
	"@aws-sdk/client-s3": "AWS S3 storage",
	"aws-sdk": "AWS SDK",
	openai: "OpenAI API",
	"@anthropic-ai/sdk": "Anthropic API",
	"@supabase/supabase-js": "Supabase",
	"@slack/web-api": "Slack API",
	"discord.js": "Discord API",
};

const BACKGROUND_LIBRARIES: Record<string, string> = {
	bull: "Bull job queue",
	bullmq: "BullMQ job queue",
	agenda: "Agenda job scheduler",
	"bee-queue": "Bee-Queue job queue",
	"node-cron": "cron scheduling",
	cron: "cron scheduling",
	"@nestjs/schedule": "NestJS scheduled tasks",
};

const FRONTEND_DIRECTORIES = ["components", "pages", "public", "assets"];
const BACKEND_DIRECTORIES = [
	"routes",
	"controllers",
	"services",
	"models",
	"database",
	"db",
	"api",
	"middleware",
];
const DATABASE_DIRECTORIES = ["models", "database", "db"];
const AUTH_ENV =
	/(?:^|_)(AUTH|JWT|SESSION|OAUTH|TOKEN|API_KEY|ACCESS_KEY|SECRET)(?:_|$)/i;
const MIGRATION_SCRIPT =
	/^(?:db:)?migrate|migrate$|prisma:migrate|db:push|prisma:db:push/i;
const BACKGROUND_SCRIPT = /worker|queue|cron|scheduler/i;

export function analyzeArchitecture(
	input: ArchitectureInput,
): ArchitectureAnalysis {
	const files = input.files ?? {};
	const paths = normalizePaths(input.paths);
	const stack = detectTechnologyStack({ paths, files });
	const structure = analyzeRepositoryStructure(paths);
	const entry = detectEntryPointsAndRoutes({ paths, files });
	const environment = detectEnvironmentVariables({ paths, files });
	const manifest = readManifest(files["package.json"]);

	const statements: ArchitectureStatement[] = [];
	const add = (
		area: ArchitectureArea,
		claim: string,
		status: "verified" | "inferred",
		evidenceList: Evidence[],
	): void => {
		const unique = dedupeEvidence(evidenceList);
		if (unique.length === 0) return;
		statements.push({ area, claim, status, evidence: unique });
	};
	const byArea = (area: ArchitectureArea): ArchitectureStatement[] =>
		statements.filter((item) => item.area === area);

	const entryPoints = entry.entryPoints.value ?? [];
	const routes = entry.routes.value ?? [];
	const entryEvidence = entry.entryPoints.evidence;
	const routeEvidence: Evidence[] = routes.map((route) =>
		evidence(
			"file",
			route.file,
			`${route.framework}: ${route.method ? `${route.method} ` : ""}${route.route}${route.line ? ` (line ${route.line})` : ""}`,
		),
	);
	const modulePaths = new Set(
		structure.importantFiles.map((file) => file.path),
	);

	for (const technology of stack.stack.categories.frontend) {
		add(
			"frontend",
			`${technology.name} is used in the frontend: ${technology.purpose.value ?? "frontend technology"}.`,
			"inferred",
			technology.evidence,
		);
	}
	for (const directory of FRONTEND_DIRECTORIES) {
		if (!modulePaths.has(directory)) continue;
		add(
			"frontend",
			`Frontend files are organised under \`${directory}\`.`,
			"inferred",
			[evidence("file", directory, "conventional directory name")],
		);
	}

	for (const technology of stack.stack.categories.backend) {
		add(
			"backend",
			`${technology.name} provides the backend: ${technology.purpose.value ?? "backend technology"}.`,
			"inferred",
			technology.evidence,
		);
	}
	for (const path of entryPoints) {
		add(
			"backend",
			`Application entry point: \`${path}\`.`,
			"verified",
			evidenceForEntry(path, entryEvidence),
		);
	}
	const apiRouteFrameworks = [
		...new Set(
			routes
				.filter((route) => /api/i.test(route.framework))
				.map((route) => route.framework),
		),
	];
	for (const framework of apiRouteFrameworks) {
		const matching = routes.filter((route) => route.framework === framework);
		add(
			"backend",
			`Server API routes are defined by ${framework} (${matching.length} route${matching.length === 1 ? "" : "s"}).`,
			"verified",
			matching.map((route) =>
				evidence("file", route.file, `${route.framework}: ${route.route}`),
			),
		);
	}
	for (const directory of BACKEND_DIRECTORIES) {
		if (!modulePaths.has(directory)) continue;
		add("backend", `Backend modules live under \`${directory}\`.`, "inferred", [
			evidence("file", directory, "conventional directory name"),
		]);
	}

	const frameworkCounts = new Map<string, number>();
	for (const route of routes)
		frameworkCounts.set(
			route.framework,
			(frameworkCounts.get(route.framework) ?? 0) + 1,
		);
	for (const [framework, count] of [...frameworkCounts.entries()].sort((a, b) =>
		a[0].localeCompare(b[0], "en"),
	)) {
		add(
			"api_communication",
			`${count} route${count === 1 ? "" : "s"} defined via ${framework}.`,
			"verified",
			routeEvidence.filter((item) => item.detail?.startsWith(`${framework}:`)),
		);
	}

	for (const technology of stack.stack.categories.database) {
		add(
			"database",
			`${technology.name} provides persistence: ${technology.purpose.value ?? "database"}.`,
			"inferred",
			technology.evidence,
		);
	}
	if (manifest) {
		for (const name of Object.keys(manifest.scripts).sort()) {
			if (!MIGRATION_SCRIPT.test(name)) continue;
			add(
				"database",
				`Database migrations run via the \`${name}\` script.`,
				"verified",
				[evidence("manifest", "package.json", `scripts.${name}`)],
			);
		}
	}
	for (const directory of DATABASE_DIRECTORIES) {
		if (!modulePaths.has(directory)) continue;
		add("database", `Data models live under \`${directory}\`.`, "inferred", [
			evidence("file", directory, "conventional directory name"),
		]);
	}

	if (manifest) {
		for (const dep of [...manifest.dependencies.keys()].sort()) {
			const description = AUTH_LIBRARIES[dep];
			if (!description) continue;
			add(
				"authentication",
				`${description} via dependency \`${dep}\`.`,
				"inferred",
				[
					evidence(
						"manifest",
						"package.json",
						`${manifest.dependencies.get(dep)?.field ?? "dependencies"}.${dep}`,
					),
				],
			);
		}
	}
	const authVariables = environment.variables
		.filter((variable) => AUTH_ENV.test(variable.name))
		.slice(0, 5);
	for (const variable of authVariables) {
		add(
			"authentication",
			`Environment variable \`${variable.name}\` suggests authentication or credential configuration.`,
			"inferred",
			variable.evidence.slice(0, 3),
		);
	}

	if (manifest) {
		for (const dep of [...manifest.dependencies.keys()].sort()) {
			const description = EXTERNAL_LIBRARIES[dep];
			if (!description) continue;
			add(
				"external_services",
				`${description} via dependency \`${dep}\`.`,
				"inferred",
				[
					evidence(
						"manifest",
						"package.json",
						`${manifest.dependencies.get(dep)?.field ?? "dependencies"}.${dep}`,
					),
				],
			);
		}
		for (const dep of [...manifest.dependencies.keys()].sort()) {
			const description = BACKGROUND_LIBRARIES[dep];
			if (!description) continue;
			add(
				"background_processing",
				`${description} via dependency \`${dep}\`.`,
				"inferred",
				[
					evidence(
						"manifest",
						"package.json",
						`${manifest.dependencies.get(dep)?.field ?? "dependencies"}.${dep}`,
					),
				],
			);
		}
		for (const name of Object.keys(manifest.scripts).sort()) {
			if (!BACKGROUND_SCRIPT.test(name)) continue;
			add(
				"background_processing",
				`Background script \`${name}\`: \`${manifest.scripts[name] ?? ""}\`.`,
				"verified",
				[evidence("manifest", "package.json", `scripts.${name}`)],
			);
		}
	}

	if (entryPoints.length > 0) {
		add(
			"execution_flow",
			`Startup begins at ${entryPoints.map((path) => `\`${path}\``).join(", ")}.`,
			"verified",
			entryEvidence,
		);
	}
	if (manifest) {
		for (const name of ["dev", "start"]) {
			const script = manifest.scripts[name];
			if (script === undefined) continue;
			add(
				"execution_flow",
				`Start script \`${name}\`: \`${script}\`.`,
				"verified",
				[evidence("manifest", "package.json", `scripts.${name}`)],
			);
		}
	}
	if (entryPoints.length > 0 && routes.length > 0) {
		const frameworks = [...frameworkCounts.keys()].sort().join(", ");
		add(
			"execution_flow",
			`Requests reach ${routes.length} route${routes.length === 1 ? "" : "s"} served via ${frameworks}.`,
			"verified",
			[...entryEvidence, ...routeEvidence],
		);
	}

	const reasons: Record<ArchitectureArea, string> = {
		frontend: "no frontend framework or UI directory was detected",
		backend:
			"no backend framework, server entry point or API routes were detected",
		api_communication: "no route definitions were detected",
		database:
			"no database dependency, migration script or data directory was detected",
		authentication:
			"no authentication library or auth-related environment variable was detected",
		external_services: "no external service integration library was detected",
		background_processing:
			"no background processing library or worker script was detected",
		execution_flow: "insufficient evidence to describe an execution flow",
	};
	const areas = {} as Record<ArchitectureArea, ArchitectureAreaReport>;
	for (const area of Object.keys(reasons) as ArchitectureArea[]) {
		const areaStatements = byArea(area);
		areas[area] =
			areaStatements.length > 0
				? { status: "supported", statements: areaStatements, reason: null }
				: { status: "unavailable", statements: [], reason: reasons[area] };
	}

	const componentNames = new Set<string>();
	const componentEvidence: Evidence[] = [];
	for (const category of Object.values(stack.stack.categories)) {
		for (const technology of category) {
			componentNames.add(technology.name);
			componentEvidence.push(...technology.evidence);
		}
	}
	for (const path of entryPoints) {
		componentNames.add(path);
		componentEvidence.push(...evidenceForEntry(path, entryEvidence));
	}
	const components: Reported<string[]> = componentNames.size
		? verified([...componentNames].sort(), dedupeEvidence(componentEvidence))
		: unavailable("no components were identified");

	return {
		areas,
		components,
		notes: [
			"architecture is derived from static repository evidence; no code was executed and no AI explanation was used",
		],
	};
}

function evidenceForEntry(path: string, entryEvidence: Evidence[]): Evidence[] {
	const direct = entryEvidence.filter((item) => item.path === path);
	if (direct.length > 0) return direct;
	const manifestEvidence = entryEvidence.filter(
		(item) => item.kind === "manifest",
	);
	return manifestEvidence.length > 0 ? manifestEvidence : entryEvidence;
}

interface ScriptManifest {
	dependencies: Map<string, { field: string }>;
	scripts: Record<string, string>;
}

function readManifest(raw: string | undefined): ScriptManifest | null {
	if (raw === undefined) return null;
	try {
		const parsed: unknown = JSON.parse(raw);
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
			return null;
		const record = parsed as Record<string, unknown>;
		const dependencies = new Map<string, { field: string }>();
		for (const field of ["dependencies", "devDependencies"]) {
			const group = record[field];
			if (typeof group !== "object" || group === null || Array.isArray(group))
				continue;
			for (const name of Object.keys(group)) dependencies.set(name, { field });
		}
		const scriptsRaw = record.scripts;
		const scripts: Record<string, string> = {};
		if (
			typeof scriptsRaw === "object" &&
			scriptsRaw !== null &&
			!Array.isArray(scriptsRaw)
		) {
			for (const [name, value] of Object.entries(scriptsRaw)) {
				if (typeof value === "string") scripts[name] = value;
			}
		}
		return { dependencies, scripts };
	} catch {
		return null;
	}
}

function dedupeEvidence(items: Evidence[]): Evidence[] {
	const seen = new Set<string>();
	const result: Evidence[] = [];
	for (const item of items) {
		const key = `${item.kind}|${item.path ?? ""}|${item.detail ?? ""}`;
		if (seen.has(key)) continue;
		seen.add(key);
		result.push(item);
	}
	return result;
}

function normalizePaths(paths: string[]): string[] {
	const result = new Set<string>();
	for (const raw of paths) {
		const path = raw
			.trim()
			.replace(/^\.\//, "")
			.replace(/^\/+/, "")
			.replace(/\/+/g, "/");
		if (path !== "") result.add(path);
	}
	return [...result];
}
