# Dry-runn

Dry-runn helps you understand a public GitHub repository before you spend time setting it up locally. You give it a repository URL. The intended service clones the default branch into a hosted, disposable sandbox, detects and tries the setup commands, and returns a report: what the repository is, what was attempted, and an estimate of the RAM a local setup needs.

The main product will be an MCP server that an agent can call from your existing tool. The website is a thin client of the same API and result model.

Interactive preview of web apps is planned as a second phase, after the report and the RAM estimate work reliably.

## Status

This project is in its first phase. It runs the selected repository in a local Docker container, installs and builds it, and returns the result with an estimate of the RAM a local setup needs. Runtime RAM, the MCP server and interactive preview are not built yet.

| Area | State |
| --- | --- |
| TypeScript project, lint, typecheck, tests, build | Working |
| Job model: lifecycle, outcome and report types | Defined |
| In-memory job store | Working; jobs are lost when the process restarts |
| Sandbox provider interface | Defined and implemented for Docker |
| Sandbox execution | Development only: one Docker container per job on the local machine; not a production isolation boundary |
| HTTP API | Working against the Docker sandbox |
| Website | Working against the API |
| Repository detection | Working for npm, Yarn, pnpm and static sites |
| Setup RAM estimate | Working from the measured container peak; the margin is not calibrated against local machines yet |
| Runtime RAM | Not built |
| MCP server | Not built |
| Live preview | Not built |
| Sign-in, quotas and rate limits | Not built |
| Benchmark and success-rate reporting | Not built |

No success rate is claimed: only a few repositories have been run while building the setup path.

## Run it locally

Requires Node 24 or newer and Docker Desktop running.

```sh
npm install
npm run sandbox:image
npm run dev
```

`npm run sandbox:image` builds the `node:24-slim` image with git that each job runs in. Rebuild it when the Dockerfile changes.

Open http://localhost:3000, enter a public GitHub repository URL and press **Preview repo**. The page starts a job, shows its progress and then shows a result marked as a stub.

| Script | What it does |
| --- | --- |
| `npm run dev` | Starts the server with reload on change |
| `npm run build` | Compiles TypeScript to `dist/` |
| `npm run start` | Runs the compiled server |
| `npm run typecheck` | Type-checks without emitting |
| `npm run test` | Runs the unit tests |
| `npm run lint` | Lints and checks formatting |

## Layout

```text
src/
├── api/       HTTP routes and the job runner
├── jobs/      lifecycle, result types and the in-memory job store
├── sandbox/   the sandbox provider interface and a stub implementation
└── server.ts  entry point
web/           the one-page website
tests/         unit tests
```

## Security note

The service is designed to run code from repositories you have not chosen to install, so that code must be treated as untrusted. Nothing from a repository runs today. Before any real repository code is executed, it needs an isolated sandbox with time and resource limits, restricted network access and no access to user credentials.
