import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const root = new URL("../../", import.meta.url).pathname;

async function read(relative: string): Promise<string> {
	return readFile(`${root}${relative}`, "utf8");
}

function luminance(hex: string): number {
	const value = hex.replace("#", "");
	const channels = [0, 2, 4].map((offset) => {
		const channel = Number.parseInt(value.slice(offset, offset + 2), 16) / 255;
		return channel <= 0.04045
			? channel / 12.92
			: ((channel + 0.055) / 1.055) ** 2.4;
	});
	return (
		0.2126 * (channels[0] ?? 0) +
		0.7152 * (channels[1] ?? 0) +
		0.0722 * (channels[2] ?? 0)
	);
}

function contrast(a: string, b: string): number {
	const [lighter, darker] = [luminance(a), luminance(b)].sort(
		(x, y) => y - x,
	) as [number, number];
	return (lighter + 0.05) / (darker + 0.05);
}

async function token(name: string): Promise<string> {
	const css = await read("web/tokens.css");
	const match = css.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`));
	if (!match?.[1]) throw new Error(`token --${name} not found`);
	return match[1];
}

describe("design token contrast", () => {
	const textPairs: [string, string, string][] = [
		["color-text", "color-bg", "text on background"],
		["color-text-muted", "color-bg", "muted text on background"],
		["color-text-faint", "color-surface", "faint text on surface"],
		["color-accent", "color-bg", "accent on background"],
		["color-accent-strong", "color-bg", "accent hover on background"],
		["color-accent-ink", "color-accent", "ink on accent"],
		["color-warning", "color-warning-bg", "warning on warning background"],
		["color-error", "color-error-bg", "error on error background"],
		["color-info", "color-info-bg", "info on info background"],
	];
	for (const [foreground, background, label] of textPairs) {
		it(`${label} meets 4.5:1`, async () => {
			const ratio = contrast(await token(foreground), await token(background));
			expect(ratio).toBeGreaterThanOrEqual(4.5);
		});
	}

	const uiPairs: [string, string, string][] = [
		["focus-ring-color", "color-bg", "focus ring on background"],
		["color-border-strong", "color-surface", "control border on surface"],
		["color-border-strong", "color-bg", "control border on background"],
	];
	for (const [foreground, background, label] of uiPairs) {
		it(`${label} meets 3:1`, async () => {
			const ratio = contrast(await token(foreground), await token(background));
			expect(ratio).toBeGreaterThanOrEqual(3);
		});
	}
});

describe("accessibility markup", () => {
	it("provides a skip link and a focusable main target", async () => {
		const html = await read("web/index.html");
		expect(html).toMatch(/<a class="skip-link" href="#main-content">/);
		expect(html).toMatch(/<main id="main-content" tabindex="-1">/);
	});

	it("has a single de-duplicated status live region, not live regions on whole panels", async () => {
		const html = await read("web/index.html");
		expect(html).toMatch(/id="sr-status"[^>]*role="status"/);
		const execution = html.match(/<section id="execution"[^>]*>/)?.[0] ?? "";
		expect(execution).not.toContain("aria-live");
		const system = html.match(/<section id="system-status"[^>]*>/)?.[0] ?? "";
		expect(system).not.toContain("aria-live");
		const app = await read("web/app.js");
		expect(app).toContain('document.querySelector("#sr-status")');
		expect(app).toContain("lastAnnouncement");
	});

	it("has no empty anchor elements and generates the preview link with safe attributes", async () => {
		const html = await read("web/index.html");
		expect(html).not.toMatch(/<a\b[^>]*>\s*<\/a>/i);
		expect(html).toMatch(/<span id="preview-link"><\/span>/);
		const app = await read("web/app.js");
		expect(app).toContain('document.createElement("a")');
		expect(app).toContain('link.rel = "noopener noreferrer"');
		expect(app).toContain("in a new tab");
	});

	it("labels the live log block through a semantic section", async () => {
		const html = await read("web/index.html");
		expect(html).toMatch(
			/<section aria-labelledby="live-logs-title"><pre id="live-logs"><\/pre><\/section>/,
		);
	});

	it("labels the runtime log block through a semantic section", async () => {
		const html = await read("web/index.html");
		expect(html).toMatch(
			/<section aria-labelledby="exec-runtime-logs-title"><pre id="exec-runtime-logs"><\/pre><\/section>/,
		);
	});

	it("pairs every badge state with a symbol", async () => {
		const css = await read("web/style.css");
		expect(css).toContain('.badge[data-state="ok"]::before');
		expect(css).toContain('.badge[data-state="warn"]::before');
		expect(css).toContain('.badge[data-state="checking"]::before');
	});
});
