import { statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface PasteLimits {
	chipLines: number;
	chipChars: number;
	menuLines: number;
	autoFileLines: number;
}

export type PasteAction = "text" | "chip" | "menu" | "file";

export function lineCount(text: string): number {
	return text.split("\n").length;
}

/**
 * What a text paste becomes:
 * - up to `chipLines` lines and `chipChars` characters: plain text;
 * - over `autoFileLines` lines (when > 0): saved to a file;
 * - at least `menuLines` lines (when > 0): the menu;
 * - otherwise: a chip.
 */
export function classifyPaste(text: string, limits: PasteLimits): PasteAction {
	const lines = lineCount(text);
	if (lines <= limits.chipLines && text.length <= limits.chipChars) return "text";
	if (limits.autoFileLines > 0 && lines > limits.autoFileLines) return "file";
	if (limits.menuLines > 0 && lines >= limits.menuLines) return "menu";
	return "chip";
}

/** Clean pasted text the way pi's editor does (CSI-u control bytes, line endings, tabs, control chars). */
export function cleanPaste(raw: string): string {
	const decoded = raw.replace(/\x1b\[(\d+);5u/g, (match, code: string) => {
		const cp = Number(code);
		if (cp >= 97 && cp <= 122) return String.fromCharCode(cp - 96);
		if (cp >= 65 && cp <= 90) return String.fromCharCode(cp - 64);
		return match;
	});
	const normalized = decoded.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\t/g, "    ");
	let out = "";
	for (const ch of normalized) if (ch === "\n" || ch.charCodeAt(0) >= 32) out += ch;
	return out;
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp)$/i;

/** Split a paste into path candidates: quoted strings, backslash-escaped spaces, newlines. */
export function splitPathCandidates(text: string): string[] {
	const out: string[] = [];
	let current = "";
	let quote: string | null = null;
	let any = false;
	const flush = () => {
		if (any) out.push(current);
		current = "";
		any = false;
	};
	for (let i = 0; i < text.length; i++) {
		const ch = text[i]!;
		if (quote) {
			if (ch === quote) quote = null;
			else current += ch;
			continue;
		}
		if (ch === "'" || ch === '"') {
			quote = ch;
			any = true;
			continue;
		}
		if (ch === "\\" && i + 1 < text.length && text[i + 1] !== "\n") {
			current += text[++i];
			any = true;
			continue;
		}
		if (ch === " " || ch === "\n" || ch === "\t") {
			flush();
			continue;
		}
		current += ch;
		any = true;
	}
	flush();
	return out;
}

export function resolveUserPath(candidate: string, cwd: string): string {
	let p = candidate;
	if (p.startsWith("file://")) {
		try {
			p = fileURLToPath(p);
		} catch {
			return p;
		}
	}
	if (p === "~" || p.startsWith("~/")) p = homedir() + p.slice(1);
	return isAbsolute(p) ? p : resolve(cwd, p);
}

/**
 * If `text` is nothing but paths to existing image files, their absolute paths;
 * otherwise undefined.
 */
export function imagePathsIn(text: string, cwd: string): string[] | undefined {
	const trimmed = text.trim();
	if (!trimmed || trimmed.length > 8192) return undefined;
	const candidates = splitPathCandidates(trimmed);
	if (candidates.length === 0 || candidates.length > 16) return undefined;
	const paths: string[] = [];
	for (const c of candidates) {
		if (!IMAGE_EXT.test(c)) return undefined;
		const p = resolveUserPath(c, cwd);
		try {
			if (!statSync(p).isFile()) return undefined;
		} catch {
			return undefined;
		}
		paths.push(p);
	}
	return paths;
}
