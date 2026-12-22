/**
 * Image thumbnails in cards through Kitty graphics Unicode placeholders: the image
 * is sent once, outside render(), as a virtual placement; the card rows then hold
 * only ordinary text cells (U+10EEEE with row/column diacritics), so pi's line
 * renderer never sees a graphics escape sequence.
 */
import { getCapabilities, getCellDimensions, type TUI } from "@earendil-works/pi-tui";
import type { ImageAttachment } from "./attachments.ts";

const PLACEHOLDER = "\u{10EEEE}";
/** Kitty's row/column diacritics (rowcolumn-diacritics.txt), enough for 12 columns. */
const DIACRITICS = [
	0x0305, 0x030d, 0x030e, 0x0310, 0x0312, 0x033d, 0x033e, 0x033f, 0x0346, 0x034a, 0x034b, 0x034c, 0x0350, 0x0351,
	0x0352, 0x0357,
].map((cp) => String.fromCodePoint(cp));

export const CARD_COLS = 12;
export const CARD_ROWS = 4;

export function thumbnailsSupported(): boolean {
	try {
		return getCapabilities().images === "kitty";
	} catch {
		return false;
	}
}

/** Cells a `w`×`h` pixel image takes inside a cols×rows box, keeping its aspect. */
export function fitCells(
	w: number | undefined,
	h: number | undefined,
	cols = CARD_COLS,
	rows = CARD_ROWS,
	cell = { widthPx: 9, heightPx: 18 },
): { cols: number; rows: number } {
	if (!w || !h) return { cols: Math.min(cols, 8), rows };
	const scale = Math.min((cols * cell.widthPx) / w, (rows * cell.heightPx) / h);
	return {
		cols: Math.max(1, Math.min(cols, Math.round((w * scale) / cell.widthPx))),
		rows: Math.max(1, Math.min(rows, Math.round((h * scale) / cell.heightPx))),
	};
}

export function placeholderRow(kittyId: number, row: number, cols: number): string {
	const fg = `\x1b[38;2;${(kittyId >> 16) & 255};${(kittyId >> 8) & 255};${kittyId & 255}m`;
	let s = fg;
	for (let c = 0; c < cols; c++) s += PLACEHOLDER + DIACRITICS[row]! + DIACRITICS[c]!;
	return `${s}\x1b[39m`;
}

function transmit(data: string, kittyId: number, cols: number, rows: number): string {
	const CHUNK = 4096;
	let out = "";
	for (let o = 0; o < data.length; o += CHUNK) {
		const chunk = data.slice(o, o + CHUNK);
		const more = o + CHUNK < data.length ? 1 : 0;
		out +=
			o === 0
				? `\x1b_Ga=T,U=1,f=100,q=2,i=${kittyId},c=${cols},r=${rows},m=${more};${chunk}\x1b\\`
				: `\x1b_Gm=${more};${chunk}\x1b\\`;
	}
	return out;
}

/** Sends thumbnails to the terminal and tracks what it has. */
export class Thumbnails {
	private sent = new Map<number, string>();
	private pending = new Set<number>();
	private redraws: number | undefined;

	/** Prepare a small PNG thumbnail (async). Calls `done` when it changes. */
	async prepare(att: ImageAttachment, done: () => void): Promise<void> {
		if (att.thumb !== undefined || !thumbnailsSupported()) return;
		att.thumb = null;
		try {
			const pi = await import("@earendil-works/pi-coding-agent");
			const bytes = Buffer.from(att.data, "base64");
			let data: string | undefined;
			let mime = att.mimeType;
			const resized = await pi.resizeImage(bytes, att.mimeType, { maxWidth: 288, maxHeight: 144, maxBytes: 400_000 });
			if (resized) {
				data = resized.data;
				mime = resized.mimeType;
			} else if (att.mimeType === "image/png" && att.data.length < 1_500_000) {
				data = att.data;
			}
			if (data && mime !== "image/png") {
				const png = await pi.convertToPng(data, mime);
				data = png?.data;
			}
			if (!data) return;
			att.thumb = { data, kittyId: 1 + Math.floor(Math.random() * 0xfffff0) };
			done();
		} catch {
			att.thumb = null;
		}
	}

	/** Card rows for `att`'s thumbnail, sending it first if needed; undefined to show the icon. */
	rows(att: ImageAttachment, tui: TUI | undefined): string[] | undefined {
		const thumb = att.thumb;
		if (!thumb || !tui || !thumbnailsSupported()) return undefined;
		let cell = { widthPx: 9, heightPx: 18 };
		try {
			cell = getCellDimensions();
		} catch {
			/* default cell size */
		}
		const size = fitCells(att.width, att.height, CARD_COLS, CARD_ROWS, cell);
		const key = `${size.cols}x${size.rows}`;
		// A full redraw in fullscreen mode may delete placements: send again after one.
		const t = tui as unknown as { fullRedraws?: number; fullRedrawCount?: number };
		const redraws = t.fullRedraws ?? t.fullRedrawCount;
		if (redraws !== this.redraws) {
			this.redraws = redraws;
			this.sent.clear();
		}
		if (this.sent.get(thumb.kittyId) !== key && !this.pending.has(thumb.kittyId)) {
			this.pending.add(thumb.kittyId);
			// After this frame is written, never inside render().
			setImmediate(() => {
				this.pending.delete(thumb.kittyId);
				try {
					tui.terminal.write(transmit(thumb.data, thumb.kittyId, size.cols, size.rows));
					this.sent.set(thumb.kittyId, key);
				} catch {
					/* terminal gone */
				}
			});
		}
		const out: string[] = [];
		for (let r = 0; r < size.rows; r++) out.push(placeholderRow(thumb.kittyId, r, size.cols));
		return out;
	}
}
