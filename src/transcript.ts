/**
 * Show sent pastes as compact chips in the transcript (display only: the
 * session and the model keep the full text). Each pasted expansion is
 * recorded as a custom session entry (head, tail, length and hash, not the
 * text), so the chip comes back after `/resume`.
 */

export const PASTE_ENTRY = "omp-chatbox-paste";

export interface PasteRecord {
	readonly len: number;
	readonly head: string;
	readonly tail: string;
	readonly hash: number;
	readonly n: number;
	readonly caption: string;
}

const EDGE = 48;

export function fnv1a(text: string): number {
	let h = 0x811c9dc5;
	for (let i = 0; i < text.length; i++) {
		h ^= text.charCodeAt(i);
		h = Math.imul(h, 0x01000193);
	}
	return h >>> 0;
}

export function makeRecord(expansion: string, n: number, caption: string): PasteRecord {
	return {
		len: expansion.length,
		head: expansion.slice(0, EDGE),
		tail: expansion.slice(-EDGE),
		hash: fnv1a(expansion),
		n,
		caption,
	};
}

export function isPasteRecord(value: unknown): value is PasteRecord {
	const r = value as PasteRecord;
	return (
		!!r &&
		typeof r.len === "number" &&
		typeof r.head === "string" &&
		typeof r.tail === "string" &&
		typeof r.hash === "number" &&
		typeof r.n === "number" &&
		typeof r.caption === "string"
	);
}

export interface ChipStyler {
	paste(n: number, caption: string): string;
	image(n: number): string;
}

const IMAGE_NOTE = /^\[Image: original \d+x\d+, displayed at \d+x\d+\. Multiply coordinates by \d+(?:\.\d+)? to map to original image\.\]$|^\[Image converted from \S+ to \S+\.\]$/;

/**
 * Drop the notes pi appends after resizing/converting prompt images. pi adds them
 * as `text + "\n\n" + notes.join("\n")`, so only a trailing block made of nothing
 * but such notes, in a message with image chips, and no more notes than images
 * (at most one resize + one conversion each) is removed. Display only.
 */
export function stripImageNotes(markdown: string): string {
	const images = markdown.match(/\[Image #\d+\]/g)?.length ?? 0;
	if (images === 0) return markdown;
	const body = markdown.replace(/\s+$/, "");
	const cut = body.lastIndexOf("\n\n");
	if (cut < 0) return markdown;
	const notes = body.slice(cut + 2).split("\n");
	if (notes.length > images * 2 || !notes.every((l) => IMAGE_NOTE.test(l))) return markdown;
	return body.slice(0, cut);
}

/** Replace recorded pastes and `[Image #N]` in a user message by chips. */
export function collapseMessage(markdown: string, records: readonly PasteRecord[], style: ChipStyler): string {
	let out = stripImageNotes(markdown);
	// Longest first: a wrapped block contains the same text as an inline paste of it.
	const ordered = [...records].sort((a, b) => b.len - a.len);
	for (const r of ordered) {
		if (r.len === 0 || out.length < r.len) continue;
		let from = 0;
		for (;;) {
			const at = out.indexOf(r.head, from);
			if (at < 0) break;
			const candidate = out.slice(at, at + r.len);
			if (candidate.length === r.len && candidate.endsWith(r.tail) && fnv1a(candidate) === r.hash) {
				const chip = style.paste(r.n, r.caption);
				out = out.slice(0, at) + chip + out.slice(at + r.len);
				from = at + chip.length;
			} else from = at + 1;
		}
	}
	return out.replace(/\[Image #(\d+)\]/g, (_m, n: string) => style.image(Number(n)));
}

/** A small string → string cache for the transformer (it runs on every re-render). */
export class LruCache {
	private map = new Map<string, string>();
	private readonly max: number;

	constructor(max = 64) {
		this.max = max;
	}

	get(key: string): string | undefined {
		const v = this.map.get(key);
		if (v !== undefined) {
			this.map.delete(key);
			this.map.set(key, v);
		}
		return v;
	}

	set(key: string, value: string): void {
		this.map.set(key, value);
		if (this.map.size > this.max) this.map.delete(this.map.keys().next().value!);
	}

	clear(): void {
		this.map.clear();
	}
}
