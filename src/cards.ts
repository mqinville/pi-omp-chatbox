/**
 * One card per chip above the chatbox, as oh-my-pi's `ui/styles/composer/chips.ts`
 * (MIT): 12×4 cells inside a rounded border in the chip's color, two columns
 * apart, the label centred in the top border, the caption in the bottom one.
 */
import type { Component, TUI } from "@earendil-works/pi-tui";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { type Attachment, chipLabel, pasteCaption } from "./attachments.ts";
import type { IconSet } from "./icons.ts";
import { chipColor, fgSgr } from "./style.ts";
import { CARD_COLS, CARD_ROWS, type Thumbnails } from "./thumbs.ts";

const GAP = 2;
const CARD_WIDTH = CARD_COLS + 2;

export interface CardsHost {
	/** Attachments of the chips in the draft, in order. */
	attachments(): Attachment[];
	icons(): IconSet;
	colorMode(): string;
	fg(token: string, text: string): string;
	tui(): TUI | undefined;
	thumbnails: Thumbnails;
}

function centred(row: string, width: number, cells: number): string {
	const pad = Math.max(0, width - cells);
	return " ".repeat(Math.floor(pad / 2)) + row + " ".repeat(Math.ceil(pad / 2));
}

function borderRow(caption: string, top: boolean, ink: (s: string) => string): string {
	const left = top ? "╭" : "╰";
	const right = top ? "╮" : "╯";
	if (!caption) return ink(`${left}${"─".repeat(CARD_COLS)}${right}`);
	const cut = truncateToWidth(caption, CARD_COLS - 2, "");
	const fill = CARD_COLS - visibleWidth(cut) - 2;
	const l = Math.max(0, Math.floor(fill / 2));
	return ink(`${left}${"─".repeat(l)} \x1b[1m${cut}\x1b[22m ${"─".repeat(Math.max(0, fill - l))}${right}`);
}

function sanitizeLine(line: string): string {
	let out = "";
	for (const ch of line.replace(/\t/g, "    ")) {
		const cp = ch.codePointAt(0)!;
		if (cp >= 32 && cp !== 127 && !(cp >= 0x80 && cp < 0xa0)) out += ch;
	}
	return out;
}

/** The six rows of one card. */
export function renderCard(att: Attachment, host: CardsHost): string[] {
	const color = fgSgr(chipColor(att.kind, att.n), host.colorMode());
	const ink = (s: string) => `${color}${s}\x1b[39m`;
	let interior: string[];
	let caption: string;
	if (att.kind === "paste") {
		const lines = att.text.split("\n").slice(0, CARD_ROWS);
		interior = Array.from({ length: CARD_ROWS }, (_, i) => {
			const cut = truncateToWidth(sanitizeLine(lines[i] ?? ""), CARD_COLS, "");
			return host.fg("muted", cut + " ".repeat(Math.max(0, CARD_COLS - visibleWidth(cut))));
		});
		caption = pasteCaption(att.text);
	} else {
		const rows = host.thumbnails.rows(att, host.tui());
		if (rows && rows.length > 0) {
			const cols = visibleWidth(rows[0]!);
			const top = Math.floor((CARD_ROWS - rows.length) / 2);
			interior = Array.from({ length: CARD_ROWS }, (_, i) => {
				const row = rows[i - top];
				return row === undefined ? " ".repeat(CARD_COLS) : centred(row, CARD_COLS, cols);
			});
		} else {
			const icon = host.icons().imageChip;
			const w = visibleWidth(icon);
			interior = Array.from({ length: CARD_ROWS }, (_, i) =>
				i === Math.floor((CARD_ROWS - 1) / 2) ? centred(host.fg("muted", icon), CARD_COLS, w) : " ".repeat(CARD_COLS),
			);
		}
		caption = att.width && att.height ? `${att.width}x${att.height}` : att.mimeType.replace("image/", "").toUpperCase();
	}
	const side = ink("│");
	return [
		borderRow(chipLabel(att, host.icons()), true, ink),
		...interior.map((row) => `${side}${row}${side}`),
		borderRow(caption, false, ink),
	];
}

/** Lay out cards side by side in `width`; the ones that do not fit become `+N`. */
export function renderCards(atts: Attachment[], host: CardsHost, width: number): string[] {
	if (atts.length === 0 || width <= 0) return [];
	if (width < CARD_WIDTH) {
		// Too narrow for one card: the labels alone.
		const labels = atts.map((a) => `\x1b[1m${fgSgr(chipColor(a.kind, a.n), host.colorMode())}${chipLabel(a, host.icons())}\x1b[22m\x1b[39m`);
		return [truncateToWidth(labels.join(" "), width, ""), ""];
	}
	const rows = Array.from({ length: CARD_ROWS + 2 }, () => "");
	let x = 0;
	let shown = 0;
	for (const att of atts) {
		const remaining = atts.length - shown - 1;
		const need = (x > 0 ? GAP : 0) + CARD_WIDTH;
		const reserve = remaining > 0 ? GAP + `+${remaining}`.length : 0;
		if (x + need + reserve > width) break;
		const card = renderCard(att, host);
		for (let r = 0; r < rows.length; r++) rows[r] += (x > 0 ? " ".repeat(GAP) : "") + card[r];
		x += need;
		shown++;
	}
	const hidden = atts.length - shown;
	if (hidden > 0) {
		const more = `+${hidden}`;
		if (shown === 0) return [truncateToWidth(host.fg("dim", more), width, ""), ""];
		const mid = Math.floor(rows.length / 2);
		for (let r = 0; r < rows.length; r++) {
			rows[r] += " ".repeat(GAP) + (r === mid ? host.fg("dim", more) : " ".repeat(more.length));
		}
	}
	// A blank row between the cards and the chatbox.
	return [...rows, ""];
}

export class CardsWidget implements Component {
	private readonly host: CardsHost;

	constructor(host: CardsHost) {
		this.host = host;
	}

	render(width: number): string[] {
		return renderCards(this.host.attachments(), this.host, width).map((l) =>
			visibleWidth(l) > width ? truncateToWidth(l, width, "") : l,
		);
	}

	invalidate(): void {}
}
