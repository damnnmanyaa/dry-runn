export const REDACTED = "[redacted]";

/**
 * Best-effort redaction for logs, errors and report strings.
 *
 * This is a pattern-based guard, not a general secret scanner: it cannot
 * identify arbitrary high-entropy values without a recognizable key, token
 * prefix or URL form. Multiline structured secrets are redacted when they
 * appear in one string; line-by-line logs can only redact recognizable line
 * fragments. Callers must still avoid reading or supplying secret values.
 */

const SECRET_CORE = [
	"password(?:[_-]?hash)?",
	"passwd",
	"pwd",
	"passphrase",
	"secret(?:[_-]?key|value)?",
	"token(?:[_-]?value)?",
	"api[_-]?key",
	"apikey",
	"access[_-]?key",
	"private[_-]?key",
	"signing[_-]?key",
	"encryption[_-]?key",
	"client[_-]?secret",
	"credential",
	"credentials",
	"authorization",
	"cookie",
	"session[_-]?id",
	"webhook[_-]?secret",
	"access[_-]?token",
	"refresh[_-]?token",
	"auth[_-]?token",
	"id[_-]?token",
	"github[_-]?token",
	"npm[_-]?token",
	"aws[_-]?secret(?:[_-]?access[_-]?key)?",
	"bearer[_-]?token",
].join("|");

const KEY = `(?:[A-Za-z0-9]+[_-])*(?:${SECRET_CORE})(?:_(?:value|hash|id|key|secret|token)|_?[0-9]+)?`;

const QUOTED_ASSIGNMENT = new RegExp(
	`(["'])(?<![A-Za-z0-9_])(${KEY})(?![A-Za-z0-9_])\\1(\\s*:\\s*)(["'])(?:\\\\.|(?!\\4).)*\\4`,
	"gi",
);

const UNQUOTED_ASSIGNMENT = new RegExp(
	`(?<![A-Za-z0-9_"'])(${KEY})(?![A-Za-z0-9_])(\\s*[:=]\\s*)("[^"]*"|'[^']*'|[^\\s,;&]+)`,
	"gi",
);

const AUTHORIZATION_HEADER = /\b(authorization\s*[:=]\s*)([^\r\n,;]+)/gi;

const COOKIE_HEADER = /\b((?:set-)?cookie\s*:\s*)([^\r\n]+)/gi;

const BEARER_TOKEN = /\b(Bearer)\s+[A-Za-z0-9._~+/-]+=*/gi;

const URL_HTTP_USERINFO = /\b(https?:\/\/)([^\s/@]+)@/gi;

const URL_SCHEME_USERINFO =
	/\b([a-z][a-z0-9+.-]*:\/\/)([^\s/@:]+):([^\s/@]*)@/gi;

const KNOWN_TOKEN_PATTERNS: RegExp[] = [
	/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}\b/g,
	/\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{12,}\b/g,
	/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
	/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
	/\bAKIA[0-9A-Z]{16}\b/g,
	/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
	/\bAIza[0-9A-Za-z_-]{20,}\b/g,
	/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
];

const PEM_PRIVATE_KEY =
	/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const PEM_BEGIN_LINE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----.*$/gm;
const PEM_END_LINE = /-----END [A-Z0-9 ]*PRIVATE KEY-----/g;

export function redactText(input: string): string {
	if (typeof input !== "string") return REDACTED;
	if (input.length === 0) return input;
	try {
		let text = input;
		text = text.replace(PEM_PRIVATE_KEY, REDACTED);
		text = text.replace(PEM_BEGIN_LINE, REDACTED);
		text = text.replace(PEM_END_LINE, REDACTED);
		text = text.replace(URL_HTTP_USERINFO, `$1${REDACTED}@`);
		text = text.replace(URL_SCHEME_USERINFO, `$1${REDACTED}@`);
		text = text.replace(QUOTED_ASSIGNMENT, `$1$2$1$3$4${REDACTED}$4`);
		text = text.replace(COOKIE_HEADER, `$1${REDACTED}`);
		text = text.replace(AUTHORIZATION_HEADER, `$1${REDACTED}`);
		text = text.replace(BEARER_TOKEN, `$1 ${REDACTED}`);
		for (const pattern of KNOWN_TOKEN_PATTERNS) {
			text = text.replace(pattern, REDACTED);
		}
		text = text.replace(UNQUOTED_ASSIGNMENT, `$1$2${REDACTED}`);
		return text;
	} catch {
		return REDACTED;
	}
}

export function redactValue<T>(value: T): T {
	try {
		return redactDeep(value, new WeakSet<object>(), 0);
	} catch {
		return REDACTED as T;
	}
}

function redactDeep<T>(value: T, seen: WeakSet<object>, depth: number): T {
	if (typeof value === "string") {
		return redactText(value) as T;
	}
	if (value === null || typeof value !== "object") return value;
	if (depth > 32) return REDACTED as T;
	if (seen.has(value)) return REDACTED as T;
	seen.add(value);
	try {
		if (Array.isArray(value)) {
			return value.map((item) => redactDeep(item, seen, depth + 1)) as T;
		}
		const output: Record<string, unknown> = {};
		for (const [key, entry] of Object.entries(value)) {
			output[key] = redactDeep(entry, seen, depth + 1);
		}
		return output as T;
	} finally {
		seen.delete(value);
	}
}
