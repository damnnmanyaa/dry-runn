import { describe, expect, it } from "vitest";
import { PREVIEW_PORTS } from "../../src/jobs/preview.js";
import {
	HOSTED_PREVIEW_ENV,
	hostedPreviewEnabledFromEnv,
	MAX_PREVIEW_LIFETIME_MINUTES,
	MIN_PREVIEW_LIFETIME_MINUTES,
	PREVIEW_LIFETIME_ENV,
	PreviewConfigError,
	previewLifetimeMinutesFromEnv,
	previewPublishedPorts,
} from "../../src/jobs/preview-config.js";

describe("preview configuration", () => {
	it("disables hosted previews by default and requires explicit opt-in", () => {
		expect(hostedPreviewEnabledFromEnv({})).toBe(false);
		expect(hostedPreviewEnabledFromEnv({ [HOSTED_PREVIEW_ENV]: "" })).toBe(
			false,
		);
		expect(hostedPreviewEnabledFromEnv({ [HOSTED_PREVIEW_ENV]: "0" })).toBe(
			false,
		);
		expect(hostedPreviewEnabledFromEnv({ [HOSTED_PREVIEW_ENV]: "false" })).toBe(
			false,
		);
		expect(hostedPreviewEnabledFromEnv({ [HOSTED_PREVIEW_ENV]: "1" })).toBe(
			true,
		);
		expect(
			hostedPreviewEnabledFromEnv({ [HOSTED_PREVIEW_ENV]: " TRUE " }),
		).toBe(true);
		expect(() =>
			hostedPreviewEnabledFromEnv({ [HOSTED_PREVIEW_ENV]: "maybe" }),
		).toThrow(PreviewConfigError);
	});

	it("keeps local Docker previews loopback-enabled and gates Modal preview ports behind the opt-in", () => {
		expect(previewPublishedPorts("docker", false)).toEqual([...PREVIEW_PORTS]);
		expect(previewPublishedPorts("docker", true)).toEqual([...PREVIEW_PORTS]);
		expect(previewPublishedPorts("modal", false)).toEqual([]);
		expect(previewPublishedPorts("modal", true)).toEqual([...PREVIEW_PORTS]);
	});

	it("defaults lifetime to 25 minutes and allows 25-30 via env", () => {
		expect(previewLifetimeMinutesFromEnv({})).toBe(25);
		expect(previewLifetimeMinutesFromEnv({})).toBe(
			MIN_PREVIEW_LIFETIME_MINUTES,
		);
		for (const value of [25, 27, 30]) {
			expect(
				previewLifetimeMinutesFromEnv({
					[PREVIEW_LIFETIME_ENV]: String(value),
				}),
			).toBe(value);
		}
		expect(
			previewLifetimeMinutesFromEnv({
				[PREVIEW_LIFETIME_ENV]: String(MAX_PREVIEW_LIFETIME_MINUTES),
			}),
		).toBe(30);
	});

	it("rejects malformed or out-of-range preview lifetimes with the env name", () => {
		for (const value of ["24", "31", "0", "-5", "25.5", "three", "3600"]) {
			expect(
				() => previewLifetimeMinutesFromEnv({ [PREVIEW_LIFETIME_ENV]: value }),
				value,
			).toThrow(PreviewConfigError);
			try {
				previewLifetimeMinutesFromEnv({ [PREVIEW_LIFETIME_ENV]: value });
			} catch (error) {
				expect(String(error)).toContain(PREVIEW_LIFETIME_ENV);
			}
		}
	});
});
