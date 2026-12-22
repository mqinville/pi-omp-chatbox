import type { Attachment } from "./attachments.ts";
import { chipLabel } from "./attachments.ts";
import type { IconSet } from "./icons.ts";

/** oh-my-pi's chip palette (`atoms/format.ts`, MIT). */
export const CHIP_PALETTE = ["#ffb366", "#7dcfff", "#bd93f9", "#69dc9e", "#ff8dbc", "#f0df78"] as const;

export type ColorMode = "truecolor" | "256color" | string;

/** Image 1 takes the first color, paste 1 the fourth (as omp). */
export function chipColor(kind: Attachment["kind"], n: number): string {
	const offset = kind === "image" ? -1 : 2;
	const len = CHIP_PALETTE.length;
	return CHIP_PALETTE[(((n + offset) % len) + len) % len]!;
}

function rgb(hex: string): [number, number, number] {
	const v = Number.parseInt(hex.slice(1), 16);
	return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

function to256([r, g, b]: [number, number, number]): number {
	const q = (c: number) => (c < 48 ? 0 : c < 115 ? 1 : Math.min(5, Math.floor((c - 35) / 40)));
	return 16 + 36 * q(r) + 6 * q(g) + q(b);
}

export function fgSgr(hex: string, mode: ColorMode): string {
	const c = rgb(hex);
	return mode === "truecolor" ? `\x1b[38;2;${c[0]};${c[1]};${c[2]}m` : `\x1b[38;5;${to256(c)}m`;
}

export function bgSgr(hex: string, mode: ColorMode): string {
	const c = rgb(hex);
	return mode === "truecolor" ? `\x1b[48;2;${c[0]};${c[1]};${c[2]}m` : `\x1b[48;5;${to256(c)}m`;
}

/** Bold chip label in its color. Resets only bold and foreground, so a reverse-video cursor survives. */
export function styledChip(att: Attachment, icons: IconSet, mode: ColorMode, suffix = ""): string {
	return `\x1b[1m${fgSgr(chipColor(att.kind, att.n), mode)}${chipLabel(att, icons)}${suffix}\x1b[22m\x1b[39m`;
}
