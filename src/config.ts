import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { IconSetName } from "./icons.ts";

export type SegmentId = "pi" | "model" | "path" | "git" | "billing";

export interface ChatboxConfig {
	icons: IconSetName;
	/** Background of the status band with dark themes, `#rrggbb`. */
	bandColor: string;
	/** Background of the status band with light themes, `#rrggbb`. */
	bandColorLight: string;
	/** Segments shown in the band, in this order. */
	segments: SegmentId[];
	/** A paste longer than this many lines becomes a chip. */
	chipLines: number;
	/** A paste longer than this many characters becomes a chip. */
	chipChars: number;
	/** A paste of at least this many lines opens the menu. 0 turns the menu off. */
	menuLines: number;
	/** A paste of more than this many lines is saved to a file. 0 turns this off. */
	autoFileLines: number;
	/** Draw image thumbnails in cards when the terminal supports Kitty graphics. */
	thumbnails: boolean;
}

export const DEFAULT_SEGMENTS: SegmentId[] = ["pi", "model", "path", "git", "billing"];

export const DEFAULT_CONFIG: ChatboxConfig = {
	icons: "nerd",
	bandColor: "#16191d",
	bandColorLight: "#dfe2e7",
	segments: DEFAULT_SEGMENTS,
	chipLines: 10,
	chipChars: 1000,
	menuLines: 100,
	autoFileLines: 2000,
	thumbnails: true,
};

const HEX = /^#[0-9a-fA-F]{6}$/;

function count(value: unknown, fallback: number): number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
}

/** Merge a parsed config object over the defaults, ignoring invalid fields. */
export function parseConfig(raw: unknown): { config: ChatboxConfig; warnings: string[] } {
	const warnings: string[] = [];
	const config: ChatboxConfig = { ...DEFAULT_CONFIG, segments: [...DEFAULT_SEGMENTS] };
	if (raw === undefined || raw === null) return { config, warnings };
	if (typeof raw !== "object" || Array.isArray(raw)) {
		warnings.push("config is not a JSON object");
		return { config, warnings };
	}
	const r = raw as Record<string, unknown>;
	if (r.icons !== undefined) {
		if (r.icons === "nerd" || r.icons === "ascii") config.icons = r.icons;
		else warnings.push(`icons must be "nerd" or "ascii"`);
	}
	if (r.bandColor !== undefined) {
		if (typeof r.bandColor === "string" && HEX.test(r.bandColor)) config.bandColor = r.bandColor;
		else warnings.push("bandColor must look like #rrggbb");
	}
	if (r.bandColorLight !== undefined) {
		if (typeof r.bandColorLight === "string" && HEX.test(r.bandColorLight)) config.bandColorLight = r.bandColorLight;
		else warnings.push("bandColorLight must look like #rrggbb");
	}
	if (r.segments !== undefined) {
		const known = new Set<string>(DEFAULT_SEGMENTS);
		if (Array.isArray(r.segments) && r.segments.every((s) => typeof s === "string" && known.has(s))) {
			config.segments = [...new Set(r.segments as SegmentId[])];
		} else warnings.push(`segments must be a list of ${DEFAULT_SEGMENTS.join(", ")}`);
	}
	config.chipLines = Math.max(1, count(r.chipLines, config.chipLines));
	config.chipChars = Math.max(1, count(r.chipChars, config.chipChars));
	config.menuLines = count(r.menuLines, config.menuLines);
	config.autoFileLines = count(r.autoFileLines, config.autoFileLines);
	if (typeof r.thumbnails === "boolean") config.thumbnails = r.thumbnails;
	return { config, warnings };
}

export function configPath(agentDir: string): string {
	return join(agentDir, "omp-chatbox.json");
}

export function loadConfig(agentDir: string): { config: ChatboxConfig; warnings: string[] } {
	let text: string;
	try {
		text = readFileSync(configPath(agentDir), "utf8");
	} catch {
		return parseConfig(undefined);
	}
	try {
		return parseConfig(JSON.parse(text));
	} catch (error) {
		const parsed = parseConfig(undefined);
		parsed.warnings.push(`invalid JSON: ${error instanceof Error ? error.message : String(error)}`);
		return parsed;
	}
}
