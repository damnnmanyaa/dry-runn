# Design tokens

**Feature:** F1.4 (issue #46), Parent epic: #35 E1
**Tokens:** `web/tokens.css` (single source: custom properties on `:root`)
**Applied to:** `web/style.css` and `web/index.html`
**Spec:** §9.1 (terminal identity), §9.2 (visual design), §9.7 (accessibility)

Tokens only. No screen was redesigned, no behaviour changed; the existing page now consumes the tokens instead of hardcoded values.

## Palette

| Token | Value | Use |
| --- | --- | --- |
| `--color-bg` | `#0a0e10` | Page background (near-black) |
| `--color-surface` | `#10171a` | Panels, inputs, code blocks (charcoal) |
| `--color-surface-raised` | `#162024` | Raised surfaces |
| `--color-border` | `#253237` | Decorative separators only (table rows, section edges) |
| `--color-border-strong` | `#5f7a84` | Interactive boundaries: inputs, badges |
| `--color-text` | `#dbe6e2` | Primary text |
| `--color-text-muted` | `#9aada8` | Labels, secondary text |
| `--color-text-faint` | `#788b87` | Placeholder-style “(none)” text |
| `--color-accent` | `#4ade80` | Green primary accent, buttons, links |
| `--color-accent-strong` | `#22c55e` | Accent hover |
| `--color-accent-ink` | `#04140a` | Text on accent backgrounds |

## Status colours

| Token | Value | Paired symbol | Paired background |
| --- | --- | --- | --- |
| `--color-success` | `#4ade80` | `✓` (`--status-success-symbol`) | `--color-success-bg` `#0f2618` |
| `--color-warning` | `#f0b429` | `!` (`--status-warning-symbol`) | `--color-warning-bg` `#2a2110` |
| `--color-error` | `#ff6b6b` | `×` (`--status-error-symbol`) | `--color-error-bg` `#2b1414` |
| `--color-info` | `#7cc4ff` | `i` (`--status-info-symbol`) | `--color-info-bg` `#101f2b` |
| `--color-untrusted` | `--color-error` | `⚠` (`--status-untrusted-symbol`) | `--color-untrusted-bg` |

**Never colour alone.** Every status also carries a symbol from a `--status-*-symbol` token and a text label. The existing page follows this: the stub notice starts with “!”, the untrusted banner with “⚠”, the form error with “×”, and lifecycle/outcome badges show the literal value (`DONE`, `SUCCESS`, …).

## Typography

| Token | Value |
| --- | --- |
| `--font-mono` | `ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace` |
| `--font-ui` | `--font-mono` (the whole product is monospace) |
| `--text-xs` … `--text-2xl` | `0.75rem, 0.875rem, 1rem, 1.125rem, 1.375rem, 1.75rem` |
| `--leading-tight` / `--leading-normal` | `1.3` / `1.55` |
| `--weight-normal` / `--weight-medium` / `--weight-bold` | `400` / `500` / `700` |

## Spacing, borders, focus

| Token | Value |
| --- | --- |
| `--space-1` … `--space-7` | `0.25, 0.5, 0.75, 1, 1.5, 2, 3rem` |
| `--border-width` | `1px` |
| `--radius-sm` / `--radius-md` / `--radius-pill` | `3px` / `6px` / `999px` |
| `--focus-ring-color` / `--focus-ring-width` / `--focus-ring-offset` | `#7cc4ff` / `2px` / `2px` |
| `--measure` | `48rem` |

Focus is visible on every interactive element via `:focus-visible` with the ring tokens.

## Measured contrast (WCAG 2.x)

Computed for the actual token values:

| Pair | Ratio | Requirement |
| --- | --- | --- |
| Text on background | **15.17:1** | AA 4.5:1 |
| Muted text on background | **8.23:1** | AA 4.5:1 |
| Faint text on surface | **5.04:1** | AA 4.5:1 |
| Accent on background (links) | **11.13:1** | AA 4.5:1 |
| Accent hover on background | **8.51:1** | AA 4.5:1 |
| Button text on accent | **10.86:1** | AA 4.5:1 |
| Warning on warning background | **8.51:1** | AA 4.5:1 |
| Error on error background | **6.24:1** | AA 4.5:1 |
| Info on info background | **8.94:1** | AA 4.5:1 |
| Input/badge border on surface | **3.97:1** | UI 3:1 |
| Input/badge border on background | **4.25:1** | UI 3:1 |
| Focus ring on background | **10.34:1** | UI 3:1 |

`--color-border` is decorative (1.47:1) and is never the only thing separating interactive controls; inputs use `--color-border-strong`.

## Rules for later Epics

- Use tokens, not raw colours, in all new screens (E2).
- A status is colour **and** symbol **and** label. Do not add a colour-only indicator.
- Success, warning, error and untrusted each keep their own background token; do not set status text directly on the page background without checking the pair.
- No gradients, glassmorphism, decorative backgrounds, or large-radius “dashboard card” styling. Panels use `--color-surface`, `--radius-md` and 1px borders.
- Motion stays minimal; the product has no decorative animation.
- Any new colour pair must be added to this table with its measured ratio.

## Verification

- `GET /tokens.css` is served by the API (whitelist in `src/api/app.ts`) and asserted in `tests/api/app.test.ts`.
- The page loads `tokens.css` before `style.css`.
- Contrast ratios above were computed from the shipped values, not estimated.
- Lint covers CSS; typecheck, tests and build were run.

## Out of scope

Landing, execution and report screens (E2); dark/light switching (the product is dark-only per §9.2); any behaviour change.
