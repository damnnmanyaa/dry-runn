# DRY-RUNN
## Product Requirements & Technical Specification

**Document Version:** 1.0  
**Project Name:** Dry-runn  
**Project Type:** Repository Intelligence & Sandbox Execution Platform  
**Specification Status:** Initial Product Specification  
**Development Status:** Prototype (v0) exists; product expansion planned

> **Product direction:** Dry-runn is built as a core analysis engine first.  
> The web app and the MCP server are both thin layers over that engine and  
> must share one report schema. MCP exposure is Epic 8, but nothing may be  
> built that blocks it.

---

# 1. PROJECT OVERVIEW

## 1.1 What is Dry-runn?

Dry-runn is a GitHub repository intelligence and sandbox-based execution platform.

It allows developers to submit a public GitHub repository URL and understand the repository without having to clone, install, configure or execute it on their own machines.

Dry-runn processes the repository inside a disposable sandbox environment, inspects its source code and configuration, attempts installation and build operations, and can start the application to validate its runtime behaviour.

After analysis, it generates a structured repository intelligence report.

The report explains:

- What the project does.
- Which technologies it uses.
- How its architecture is organized.
- What is required to run it locally.
- Which commands are needed to install and execute it.
- How much RAM and other resources it may require.
- What happened during sandbox execution.
- Which environment variables and external services are needed.
- Whether open-source contribution guidelines exist.
- Whether the application successfully starts in the sandbox.

The user can use this information to decide whether they want to set up the repository locally.

## 1.2 Core Problem

Developers frequently discover interesting repositories on GitHub but cannot immediately determine whether those repositories are suitable for their machines, projects or contribution interests.

Understanding an unfamiliar repository usually requires:

1. Reading its README.
2. Exploring its directory structure.
3. Identifying its technology stack.
4. Understanding its dependencies.
5. Installing dependencies.
6. Configuring environment variables.
7. Setting up databases or external services.
8. Attempting to build and run the application.
9. Troubleshooting errors.

This process takes time and can require considerable system resources.

Dry-runn aims to perform this preliminary investigation remotely.

## 1.3 Core Product Promise

**Understand any repository before you install it, run it or contribute to it.**

## 1.4 Primary Users

- Developers exploring unfamiliar repositories.
- Open-source contributors evaluating projects.
- Students learning from existing codebases.
- Developers evaluating dependencies and frameworks.
- AI-assisted developers investigating repositories.
- Anyone wanting to understand the requirements of a GitHub project before setting it up.

---

# 2. PRODUCT VISION

Dry-runn should become a developer tool where repository inspection, setup verification and resource estimation happen in one place.

A user should be able to paste a GitHub URL, let Dry-runn investigate the repository, and receive enough information to understand the project and decide what to do next.

The product should not simply display terminal logs.

It should transform repository information and actual execution observations into a useful, organized technical report.

## 2.1 Product Principles

1. **Understand before installing:** Users should receive useful information without installing the repository locally.
2. **Evidence over assumptions:** Repository information should come from actual files, configuration or execution results.
3. **Execution over speculation:** When possible, verify setup and runtime behaviour inside the sandbox.
4. **Clear reporting:** Present detailed information in a concise and structured format.
5. **Resource transparency:** Clearly distinguish measured RAM from estimated local requirements.
6. **Developer-first experience:** The interface should feel like a professional terminal-based developer environment.
7. **Security first:** All externally submitted repositories must be treated as untrusted code.
8. **No fabricated information:** Missing or unverifiable information must be identified explicitly.

---

# 3. CURRENT PROJECT STATE (PROTOTYPE v0)

"Prototype v0" is the existing code. Roadmap phases below are Epics 1–8 and none of them are considered started.

The following functionality is described in the existing project README.

It represents the starting implementation, not a claim that all production requirements are complete.

## 3.1 Existing Technology and Architecture

- TypeScript project.
- HTTP API.
- Job lifecycle and result model.
- In-memory job storage.
- Sandbox provider interface.
- Docker sandbox implementation.
- Repository detection for npm, Yarn, pnpm and static sites.
- Setup RAM estimation using measured container peak memory.
- MCP server over stdio.
- Web application.
- Local application preview functionality.
- Unit tests, linting, typechecking and build scripts.

## 3.2 Existing Limitations

- Jobs are lost after server restarts.
- Sandbox execution currently uses local Docker.
- Current Docker implementation is not a production-grade isolation boundary.
- Runtime RAM measurement is not implemented.
- RAM estimation margin is not calibrated against local machines.
- Authentication is not implemented.
- Quotas and rate limiting are not implemented.
- Benchmark and success-rate reporting are not implemented.
- Existing preview functionality is local-only.
- There is no public preview domain or production online sandbox service yet.

## 3.3 Preservation Requirements

Before making modifications:

- Inspect the existing project.
- Understand the current architecture.
- Identify working features.
- Preserve existing API contracts where possible.
- Preserve working job lifecycle behaviour.
- Preserve existing tests.
- Avoid unnecessary rewrites.
- Do not replace working implementations with mock implementations.

Existing functionality should be extended rather than discarded.

---

# 4. PRIMARY USER WORKFLOW

## 4.1 Repository Submission

The user opens Dry-runn and sees the terminal-inspired landing page.

The user submits a public GitHub repository URL.

Dry-runn should:

- Validate the URL.
- Identify repository owner and name.
- Identify the default branch.
- Handle invalid URLs.
- Handle unavailable repositories.
- Create a repository analysis job.

## 4.2 Repository Inspection

The analysis engine should inspect:

- Repository documentation.
- README files.
- Directory structure.
- Package manifests.
- Dependency files.
- Configuration files.
- Build scripts.
- Environment example files.
- Contribution documentation.
- Important source files.

## 4.3 Sandbox Processing

The sandbox engine should:

1. Clone the repository.
2. Detect its technology stack.
3. Determine supported setup commands.
4. Install dependencies.
5. Attempt the build process.
6. Capture installation and build results.
7. Measure resource consumption.
8. Attempt runtime startup when supported.
9. Validate application accessibility.
10. Capture runtime logs and resource metrics when available.
11. Stop and destroy the sandbox according to its lifecycle policy.

## 4.4 Report Generation

After analysis, Dry-runn combines:

- Repository inspection results.
- Deterministic analysis.
- Sandbox execution observations.
- Resource measurements.
- AI-generated explanations.

These results are presented in one structured report.

## 4.5 User Decision

The user can inspect the report and decide whether to:

- Clone and set up the repository locally.
- Explore the repository further.
- Use the repository as a learning resource.
- Consider contributing to it.
- Discard the repository without installing anything locally.

---

# 5. REPOSITORY INTELLIGENCE ENGINE

The repository intelligence engine is one of the most important components of Dry-runn.

Its responsibility is to understand the repository and produce structured, evidence-backed information.

## 5.1 Repository Overview Analysis

The engine should identify:

- Project purpose.
- Main functionality.
- Intended use cases.
- Programming languages.
- Frameworks.
- Major technologies.
- Repository documentation.
- Important project metadata.

The explanation should be understandable to a developer unfamiliar with the repository.

It should not simply reproduce the README.

It should combine documentation with relevant source-code evidence.

## 5.2 Technology Stack Detection

Detect technologies such as:

- Programming languages.
- Frontend frameworks.
- Backend frameworks.
- Package managers.
- Build systems.
- Databases.
- Testing frameworks.
- Container technologies.
- Infrastructure tools.

Where possible, provide:

- Technology name.
- Detected version.
- Evidence file.
- Purpose within the project.

Do not infer technologies solely from directory names when stronger evidence is available.

## 5.3 Repository Structure Analysis

Generate a readable directory tree.

Identify and explain important files and directories.

Examples:

- `src/`
- `app/`
- `components/`
- `pages/`
- `routes/`
- `controllers/`
- `services/`
- `models/`
- `database/`
- `tests/`
- `config/`
- `public/`

Explain the purpose of important modules without attempting to describe every line of code.

The analysis should identify:

- Application entry points.
- Major modules.
- Important functions and classes.
- API routes.
- Database models.
- Frontend and backend boundaries.
- Configuration locations.
- Testing locations.

## 5.4 Architecture Understanding

Explain the overall architecture.

Where evidence permits, identify:

- Frontend components.
- Backend services.
- API communication.
- Database interactions.
- Authentication.
- External service integrations.
- Background processing.
- Major application execution flows.

Architecture explanations must be grounded in actual repository evidence.

## 5.5 Documentation Analysis

Inspect available documentation, including:

- README.md.
- Additional README files.
- Installation guides.
- Development documentation.
- API documentation.
- Architecture documentation.
- Deployment documentation.
- Troubleshooting guides.

Summarize the most relevant information.

---

# 6. SANDBOX EXECUTION ENGINE

The sandbox execution engine is responsible for testing the repository without requiring local installation by the user.

## 6.1 Execution Model

The intended product uses a remote, disposable sandbox environment.

The existing local Docker provider is a development implementation.

The production sandbox infrastructure must be designed and validated separately.

## 6.2 Phase A: Setup and Build Inspection

This is the baseline execution capability.

The system must:

1. Clone the selected repository.
2. Detect the package manager and technology stack.
3. Identify installation commands.
4. Install dependencies.
5. Attempt the build process.
6. Record command execution.
7. Capture logs.
8. Capture errors and warnings.
9. Measure setup resource consumption.
10. Generate an execution summary.

Each attempted command must have a recorded outcome.

Possible outcomes include:

- SUCCESS
- FAILED
- SKIPPED
- TIMED_OUT
- NOT_SUPPORTED

## 6.3 Phase B: Runtime Application Inspection

This is also part of the intended product.

After successful setup and build operations, Dry-runn should attempt to start the application when the repository and available infrastructure support it.

Requirements:

- Detect application startup commands.
- Start the application in the sandbox.
- Detect listening ports.
- Validate local application accessibility.
- Capture startup logs.
- Detect startup failures.
- Measure runtime memory consumption.
- Measure CPU usage when available.
- Record runtime duration.
- Stop the application safely.
- Destroy the sandbox after the job expires.

## 6.4 Runtime Validation

A successful build must not automatically be classified as a successful runtime.

The system should separately report:

- Dependency installation result.
- Build result.
- Application startup result.
- Application accessibility result.
- Runtime stability observations.

Where runtime testing is unsupported or unsuccessful, explain why.

## 6.5 Supported Repository Types

The existing implementation detects:

- npm.
- Yarn.
- pnpm.
- Static sites.

The architecture should allow additional ecosystems to be supported incrementally.

Potential future support includes:

- Python.
- Java.
- Go.
- Rust.
- PHP.
- Ruby.
- .NET.
- Multi-service repositories.

Do not claim support for an ecosystem until its detection and execution workflow has been implemented and tested.

## 6.6 Sandbox Lifecycle

The sandbox must have a controlled lifecycle.

Requirements:

- Job creation.
- Repository checkout.
- Setup execution.
- Build execution.
- Runtime execution when supported.
- Result collection.
- Sandbox shutdown.
- Resource cleanup.
- Expiration handling.

The existing local preview expiry policy should not be assumed to be the final production policy.

---

# 7. REPOSITORY INTELLIGENCE REPORT

The final report is the primary deliverable of Dry-runn.

It must be comprehensive in coverage but concise in presentation.

It should avoid unnecessarily long AI-generated paragraphs.

Use structured information, technical metadata, short explanations, expandable sections and copyable commands.

## 7.1 Report Header

Display:

- Repository name.
- Repository owner.
- GitHub repository link.
- Default branch.
- Analysis timestamp.
- Overall analysis status.
- Installation status.
- Build status.
- Runtime status, if tested.

## 7.2 Section 1: Project Overview

Explain:

- What the project does.
- Its main purpose.
- Its primary functionality.
- Its intended users.
- Its major components.

The summary should be concise but informative.

## 7.3 Section 2: Technology Stack

Show detected:

- Languages.
- Frameworks.
- Libraries.
- Package managers.
- Databases.
- Build tools.
- Infrastructure technologies.

Show versions and supporting evidence when available.

## 7.4 Section 3: Architecture and Structure

Display:

- Directory tree.
- Important files.
- Module descriptions.
- Application entry points.
- Frontend/backend organization.
- Database structure.
- Major component interactions.

Provide an architecture diagram when enough evidence is available.

## 7.5 Section 4: System Requirements

Display:

- Setup RAM estimate.
- Measured sandbox setup peak RAM.
- Runtime RAM, when measured.
- Estimated disk requirements, when measurable.
- CPU observations, when available.
- Required runtimes.
- Required external services.
- Operating system or platform constraints.

Clearly distinguish measured values from estimated values.

## 7.6 Section 5: Local Setup Instructions

Provide copyable commands.

Include:

1. Clone repository.
2. Install runtimes.
3. Install dependencies.
4. Configure environment variables.
5. Configure database.
6. Run migrations.
7. Build application.
8. Start development server.
9. Run tests.

Only include relevant steps supported by repository evidence.

Explain what each command does.

If multiple applications or services exist, provide separate instructions for each.

## 7.7 Section 6: Environment and Configuration

Identify:

- Environment example files.
- Required variable names.
- Optional variable names.
- Database configuration.
- External API dependencies.
- Configuration files.
- Missing setup requirements.

Never expose actual secrets or credential values.

Distinguish documented variables from variables verified as required by execution.

## 7.8 Section 7: Open-Source Contribution Information

Inspect:

- CONTRIBUTING.md.
- CODE_OF_CONDUCT.md.
- LICENSE.
- Issue templates.
- Pull request templates.
- GitHub Actions workflows.
- Testing instructions.
- Development setup instructions.

Explain how a developer can prepare the repository for contribution.

If a file is missing, explicitly report that it was not found.

Do not assume that missing guidelines mean contributions are prohibited.

## 7.9 Section 8: Sandbox Execution Results

Display:

- Repository clone result.
- Dependency installation result.
- Build result.
- Runtime startup result.
- Application accessibility result.
- Commands attempted.
- Execution duration.
- Resource consumption.
- Important logs.
- Errors and warnings.

Logs should be expandable and searchable where practical.

## 7.10 Section 9: Issues and Warnings

Identify:

- Installation failures.
- Build failures.
- Runtime failures.
- Missing configuration.
- Missing environment variables.
- Unsupported dependencies.
- External service requirements.
- Manual setup requirements.
- Incomplete validation.

Distinguish between confirmed failures and untested conditions.

## 7.11 Section 10: Developer Notes

Provide concise, useful information such as:

- Important files to inspect first.
- Useful development commands.
- Additional setup considerations.
- Relevant contributor documentation.
- Unverified assumptions.
- Repository-specific suggestions.

AI-generated suggestions must be clearly identified as suggestions.

---

# 8. RESOURCE ESTIMATION

Resource estimation is a central feature of Dry-runn.

The system must avoid confusing sandbox measurements with local machine requirements.

## 8.1 Setup RAM

Measure the peak RAM consumed during:

- Dependency installation.
- Build operations.
- Other setup operations.

Report the measured sandbox peak.

## 8.2 Estimated Local Setup RAM

Estimate the RAM required by a developer's local machine.

The estimation method must account for:

- Sandbox resource measurements.
- Differences between the sandbox and local environment.
- Concurrent processes.
- Safety margins.
- Measurement limitations.

The methodology must be documented.

Do not claim an exact local RAM requirement based solely on a container measurement.

## 8.3 Runtime RAM

Measure memory consumed after the application starts, where runtime testing is supported.

Report separately from setup RAM.

## 8.4 Additional Metrics

Where infrastructure supports reliable measurement, collect:

- CPU usage.
- Disk usage.
- Execution duration.
- Peak memory.
- Runtime memory.

Unavailable metrics should be marked unavailable rather than fabricated.

---

# 9. TERMINAL-INSPIRED FRONTEND

## 9.1 Design Direction

The entire Dry-runn application should have a terminal-inspired developer-tool aesthetic.

This should not be a conventional dashboard with a terminal widget inserted into it.

The terminal visual identity should be consistent throughout the product.

The current UI title "Any Repo Preview" must be renamed to "Dry-runn".  
Rename it everywhere (UI, README, package metadata, MCP server name).

## 9.2 Visual Design

Preferred characteristics:

- Near-black and charcoal backgrounds.
- Monospace typography.
- Green primary terminal accents.
- Restrained amber warnings.
- Red error indicators.
- Subtle borders.
- Clear technical hierarchy.
- Minimal animations.
- Terminal-inspired panels.
- Consistent spacing.

Avoid:

- Excessive gradients.
- Bright decorative backgrounds.
- Unnecessary glassmorphism.
- Overly rounded generic dashboard cards.
- Fake terminal commands that do not represent real operations.
- Excessive animations that interfere with readability.

## 9.3 Landing Page

The landing page should contain:

- Dry-runn branding.
- Product description.
- GitHub repository input.
- Analyze repository action.
- System status.
- Sandbox availability status.

The primary action should be immediately obvious.

## 9.4 Execution Screen

Show:

- Repository being analyzed.
- Current job status.
- Execution stage.
- Commands being attempted.
- Live logs.
- Progress indicators.
- Errors and warnings.
- Resource observations where available.

The interface should distinguish between actual progress and indeterminate operations.

## 9.5 Report Screen

The report should remain terminal-inspired.

Use:

- Section navigation.
- Clearly separated report sections.
- Expandable technical details.
- Syntax-highlighted commands where appropriate.
- Copyable setup instructions.
- Expandable execution logs.
- Resource metric displays.
- Clear success, warning and failure indicators.

The report must be readable and navigable even when it contains substantial technical information.

## 9.6 Responsive Design

The application should work on:

- Desktop.
- Laptop.
- Tablet.
- Mobile.

The desktop experience is the primary design target, but mobile users should still be able to inspect reports and copy commands.

## 9.7 Accessibility

Ensure:

- Readable contrast.
- Keyboard navigation.
- Visible focus states.
- Accessible labels.
- Clear status indicators that do not rely on colour alone.

---

# 10. HYBRID ANALYSIS AND AI INTEGRATION

Dry-runn should combine deterministic analysis with AI-generated explanations.

## 10.1 Deterministic Analysis

Use actual repository files, manifests and configuration to identify:

- Technologies.
- Dependency versions.
- Commands.
- Environment variable declarations.
- Directory structure.
- Documentation files.
- Contribution guidelines.
- Configuration.
- Execution results.

## 10.2 Sandbox Observations

Use actual execution results for:

- Installation status.
- Build status.
- Runtime status.
- Application accessibility.
- Logs.
- Resource measurements.
- Execution duration.

## 10.3 AI-Generated Explanations

AI may be used to:

- Explain what the repository does.
- Summarize major modules.
- Explain application architecture.
- Interpret relevant source files.
- Explain configuration requirements.
- Summarize contributing instructions.
- Explain execution failures.
- Generate concise developer notes.

## 10.4 AI Reliability Requirements

- Ground explanations in repository evidence.
- Never invent commands.
- Never invent environment variables.
- Never fabricate successful execution.
- Clearly distinguish inference from verified facts.
- Identify insufficient evidence.
- Avoid excessively verbose output.
- Keep explanations useful and technically understandable.

## 10.5 Structured Output

The analysis engine should produce structured report data rather than relying on one large generated text response.

The report model should allow:

- Individual sections.
- Status indicators.
- Evidence references.
- Commands.
- Measurements.
- Logs.
- Warnings.
- AI explanations.

The exact schema should be finalized after inspecting the existing job and report models.

---

# 11. TECHNICAL ARCHITECTURE

## 11.1 Architecture Principles

- Keep analysis logic independent of the frontend.
- Keep sandbox execution independent of report presentation.
- Use a central job lifecycle.
- Use structured report data.
- Avoid duplicating business logic.
- Preserve existing API contracts where practical.
- Allow future MCP integration.
- Keep the core analysis engine independent of its delivery interfaces.
- Ensure the web application and MCP server consume the same core capabilities and report schema.
- Do not place repository analysis logic exclusively inside the web application or MCP server.

## 11.2 Core Components

### Core Analysis Engine

The core analysis engine owns the actual repository intelligence workflow.

It is responsible for coordinating:

- Repository inspection.
- Technology detection.
- Documentation analysis.
- Configuration inspection.
- Sandbox execution.
- Resource observations.
- AI-assisted explanations.
- Structured report generation.

It must expose reusable operations that can be called by different interfaces.

It must not depend on the web frontend or MCP transport layer.

### Web Application

Responsible for:

- Repository submission.
- Job monitoring.
- Log visualization.
- Report presentation.
- User interactions.

The web application must call the core engine through the appropriate backend/API boundary.

It must not implement a separate repository analysis workflow.

### HTTP API

Responsible for:

- Job creation.
- Job status.
- Result retrieval.
- Analysis orchestration.
- Communication between the frontend and backend.

The API should expose core engine functionality without duplicating its business logic.

### MCP Server

Responsible for exposing core analysis capabilities to AI agents through MCP tools.

The MCP server is a separate interface layer, not a separate analysis engine.

It must reuse the same core operations, job lifecycle and structured report model as the web application.

MCP productization is scheduled for Epic 8.

### Repository Analysis Engine

Responsible for:

- Repository inspection.
- Documentation analysis.
- Technology detection.
- Source-code analysis.
- Configuration inspection.
- Report enrichment.

### Sandbox Provider

Responsible for:

- Sandbox creation.
- Repository checkout.
- Command execution.
- Resource monitoring.
- Runtime startup.
- Cleanup.

### Job Management

Responsible for:

- Job lifecycle.
- Job status.
- Execution outcomes.
- Result persistence.
- Expiration.
- Error handling.

### Report Generator

Responsible for combining:

- Deterministic findings.
- Sandbox observations.
- Resource measurements.
- AI-generated explanations.

## 11.3 Shared Report Schema

The report schema is a core product contract.

It must be independent of the web application and MCP transport implementation.

Both interfaces must use the same structured report model.

Requirements:

- Define report sections and their data types centrally.
- Represent evidence, status, measurements, commands, logs, warnings and explanations in structured fields.
- Distinguish verified facts, estimates, inferences and unavailable information.
- Support partial reports when some analysis stages fail or are unsupported.
- Keep the schema versionable for future changes.
- Avoid creating separate report formats for the web app and MCP server.

The exact schema should be finalized after inspecting the existing job and report models.

## 11.4 Persistence

The current in-memory job store is a known limitation.

A persistent storage solution should be evaluated for future hosted deployments.

Persistence must not be introduced through an unnecessary rewrite.

## 11.5 Remote Sandbox Infrastructure

The long-term hosted product requires a remote sandbox architecture.

The implementation must support isolated execution, controlled resource allocation, job cleanup and restricted networking.

The specific hosting provider and infrastructure architecture remain to be decided.

---

# 12. SECURITY REQUIREMENTS

Repositories submitted by users must be treated as untrusted.

## 12.1 Sandbox Isolation

- Run repository code in an isolated environment.
- Do not expose host credentials.
- Do not mount sensitive host directories.
- Apply CPU and memory limits.
- Apply execution time limits.
- Restrict network access.
- Prevent unauthorized access between jobs.
- Destroy execution environments after completion or expiration.

## 12.2 Secrets and Environment Variables

- Never expose secrets in reports.
- Never expose credential values in logs.
- Do not automatically supply user credentials to repository code.
- Redact sensitive information from captured output.

## 12.3 Network Security

The hosted sandbox must have an explicit network policy.

Dependency installation may require controlled network access, but arbitrary outbound connections should not be allowed by default.

## 12.4 Preview Security

If application previews are enabled:

- Treat preview applications as untrusted.
- Do not expose sandbox credentials.
- Isolate preview access.
- Apply expiration policies.
- Avoid exposing internal infrastructure.
- Ensure one job cannot access another job's preview.

Security requirements must be validated before public untrusted-code execution is enabled.

---

# 13. MCP INTEGRATION — FUTURE ROADMAP

MCP is a future integration milestone, not the immediate development priority.

The standalone application must be developed first.

The existing MCP prototype should be preserved where practical.

When the product matures, MCP should expose the same underlying repository analysis functionality to AI agents.

Potential future tools:

- Start repository analysis.
- Retrieve job status.
- Retrieve repository intelligence report.
- Retrieve execution results.

The MCP server must reuse the core analysis engine and structured report model.

It must not implement a separate repository analysis system.

The core engine and report schema must remain MCP-compatible throughout development. No earlier Epic should introduce an architectural dependency that prevents MCP from reusing the same capabilities.

---

# 14. IMPLEMENTATION ROADMAP (EPICS)

Each phase below is a GitHub Epic. Each bullet is a Feature issue.  
Work is tracked in docs/BACKLOG.md and executed by the rules in AGENTS.md.  
Only one Epic is active at a time.

## Epic 1 — Product Foundation

- Inspect existing codebase.
- Finalize report schema.
- Identify existing functionality.
- Define new API requirements.
- Preserve working functionality.
- Establish frontend design system.

## Epic 2 — Terminal Frontend

- Redesign landing page.
- Implement repository submission interface.
- Redesign execution screen.
- Improve live log presentation.
- Build structured report interface.
- Add responsive behaviour.

## Epic 3 — Repository Intelligence

- Improve README analysis.
- Detect technology stack.
- Analyze directory structure.
- Identify entry points and important modules.
- Detect environment configuration.
- Extract local setup commands.
- Detect contributing guidelines.
- Generate architecture explanations.

## Epic 4 — Setup and Build Execution

- Improve repository detection.
- Expand supported ecosystems.
- Improve dependency installation.
- Improve build validation.
- Capture structured execution results.
- Improve resource measurements.

## Epic 5 — Runtime Inspection

- Detect startup commands.
- Start supported applications.
- Detect listening ports.
- Validate application accessibility.
- Capture runtime logs.
- Measure runtime RAM.
- Implement controlled previews.

## Epic 6 — Intelligence Report

- Integrate deterministic analysis.
- Integrate sandbox observations.
- Integrate AI explanations.
- Generate structured reports.
- Add evidence references.
- Add expandable details.
- Add copyable commands.

## Epic 7 — Hosted Sandbox Preparation

- Evaluate remote execution infrastructure.
- Implement production-grade isolation.
- Introduce resource and time limits.
- Evaluate persistent job storage.
- Introduce quotas and rate limits.
- Validate security boundaries.

## Epic 8 — Future MCP Productization

- Review existing MCP prototype.
- Expose stable analysis operations.
- Reuse the report schema.
- Validate MCP tool behaviour.

Epics may be reorganized based on technical dependencies, but existing functionality must remain protected.

Only one Epic may be active at a time. Work on a later Epic must not be started simply because an individual feature appears convenient. Any cross-Epic dependency must be documented and handled without treating the later Epic as active.

---

# 15. TESTING REQUIREMENTS

Test the application against different repository types.

Include:

- Simple npm projects.
- Yarn projects.
- pnpm projects.
- Static websites.
- Frontend applications.
- Backend applications.
- Full-stack applications.
- Projects requiring environment variables.
- Projects requiring databases.
- Projects with failed builds.
- Projects with unsupported setup procedures.
- Projects with contributing documentation.
- Projects without contributing documentation.
- Projects with multiple services.

Test:

- URL validation.
- Repository cloning.
- Technology detection.
- Command selection.
- Installation.
- Build.
- Runtime startup.
- Port detection.
- Resource measurement.
- Report generation.
- Error handling.
- Sandbox cleanup.
- Security boundaries.

Test that the web application and MCP server consume the same core engine operations and report schema when MCP integration is implemented.

Existing unit tests, linting, typechecking and build checks must continue to pass.

Do not claim a feature is complete merely because its UI has been implemented.

---

# 16. ACCEPTANCE CRITERIA

The product should satisfy the following requirements before its expanded release.

## Repository Submission

- Users can submit public GitHub repository URLs.
- Invalid URLs are handled correctly.
- Jobs can be created and monitored.

## Repository Understanding

- The report explains the project's purpose.
- Technologies are identified.
- Important files and directories are explained.
- Architecture information is evidence-backed.
- Missing information is reported honestly.

## Local Setup Guidance

- Installation commands are provided where identifiable.
- Build and development commands are provided where identifiable.
- Environment requirements are documented.
- External services are identified where possible.
- Commands are copyable.

## Resource Reporting

- Sandbox measurements are reported separately.
- Local estimates are clearly identified as estimates.
- Runtime memory is reported when measured.
- Missing metrics are not fabricated.

## Execution

- Installation and build outcomes are distinct.
- Runtime outcomes are distinct.
- Logs are available.
- Errors and warnings are understandable.
- Sandbox cleanup is performed.

## Contribution Information

- Contribution documentation is detected.
- License information is detected.
- Relevant issue and PR templates are identified.
- Missing documentation is clearly reported.

## Frontend

- The application has a consistent terminal-inspired identity.
- Submission and execution screens are usable.
- Reports are structured and navigable.
- Commands are easy to copy.
- Technical information remains readable.
- The product is branded Dry-runn consistently.

## Architecture

- Repository analysis logic resides in a reusable core engine.
- The web app does not own a separate analysis implementation.
- The MCP server can reuse the same engine.
- Both interfaces use the same structured report schema.
- No Epic introduces unnecessary coupling that blocks future MCP integration.

## Security

- Untrusted code is isolated.
- Resource limits are enforced.
- Secrets are protected.
- Preview access is controlled.

---

# 17. NON-GOALS AND CONSTRAINTS

The following are not immediate product requirements:

- Replacing GitHub.
- Automatically modifying submitted repositories.
- Automatically committing changes to user repositories.
- Automatically installing repositories on user machines.
- Providing a complete cloud development IDE.
- Guaranteeing that every repository can be executed.
- Claiming exact local resource requirements from sandbox measurements.
- Replacing human code review.
- Implementing MCP-first workflows during the current development phase.

## 17.1 Important Constraints

- Preserve the existing TypeScript foundation unless a justified change is approved.
- Preserve working functionality.
- Avoid unnecessary dependency additions.
- Avoid unnecessary architecture rewrites.
- Keep the report concise in presentation but comprehensive in coverage.
- Do not fabricate analysis results.
- Prioritize security over execution convenience.
- Keep the core analysis engine independent of its web and MCP interfaces.
- Maintain one shared report schema.
- Treat Prototype v0 as the existing implementation, not as an already completed roadmap Epic.
- Track implementation through the Epic and Feature issue structure.

---

# 18. FINAL PRODUCT DEFINITION

Dry-runn is a repository intelligence and remote sandbox execution platform.

A developer submits a public GitHub repository URL.

Dry-runn inspects the repository, understands its structure and technologies, attempts dependency installation and builds, and optionally starts the application to validate its runtime behaviour.

It measures available resource consumption and produces a structured report containing project information, architecture, local setup instructions, system requirements, configuration, open-source contribution information and actual execution results.

The developer can understand the repository, assess whether their machine can handle it, and decide whether they want to set it up locally.

The immediate product is a standalone terminal-inspired application built on a reusable core analysis engine.

The web application and MCP server are separate interface layers over that same engine and must share the same report schema.

MCP integration is Epic 8, but the architecture must remain compatible with it from the beginning.

**The guiding principle: Understand the repository. Verify what can be verified. Report everything that matters. Let the developer decide what to do next.**