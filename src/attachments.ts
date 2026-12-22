/**
 * Attachments and the chip tokens that stand for them in the editor text.
 *
 * A chip is stored as one marker character followed by braille characters
 * (U+2800–U+28FF) that encode the attachment's unique id. The token is
 * exactly as many columns wide as the label it is drawn as (`<icon> #N`),
 * so pi's cursor and wrapping arithmetic stay exact; the editor merges it
 * into one segment so every editing command treats it as a single character.
 * It contains no whitespace or punctuation, so word movement cannot split it.
 *
 * The registry lives on `globalThis`: chips survive `/reload`, queued messages
 * and session switches within the same pi process.
 */
import { visibleWidth } from "@earendil-works/pi-tui";
import type { IconSet } from "./icons.ts";

export const IMAGE_MARK = "\u{F03E}";
export const PASTE_MARK = "\u{F15C}";
const BRAILLE_BASE = 0x2800;
const TOKEN_RE = /([\u{F03E}\u{F15C}])([\u2800-\u28FF]+)/gu;

export interface ImageAttachment {
	readonly kind: "image";
	readonly uid: number;
	/** Number shown on the chip (`#1`), per draft. */
	readonly n: number;
	readonly path: string;
	readonly mimeType: string;
	/** Base64 image data sent to the model. */
	readonly data: string;
	readonly width?: number;
	readonly height?: number;
	/** Thumbnail state, filled in asynchronously. */
	thumb?: { data: string; kittyId: number } | null;
}

export interface PasteAttachment {
	readonly kind: "paste";
	readonly uid: number;
	readonly n: number;
	readonly text: string;
	/** Expand inside `<attachment>` tags instead of as the exact text. */
	readonly wrapped: boolean;
}

export type Attachment = ImageAttachment | PasteAttachment;

export interface FoundToken {
	readonly start: number;
	readonly end: number;
	readonly attachment: Attachment;
}

interface Registry {
	nextUid: number;
	readonly items: Map<number, Attachment>;
	/** Readable label → uid, from the last `toReadable` calls. */
	readonly readable: Map<string, number>;
	/** Model text of submitted messages → their draft text, to restore chips. */
	readonly submitted: { modelText: string; draft: string }[];
}

const REGISTRY_KEY = Symbol.for("pi-omp-chatbox.registry.v1");

export function registry(): Registry {
	const g = globalThis as Record<symbol, unknown>;
	let r = g[REGISTRY_KEY] as Registry | undefined;
	if (!r) {
		r = { nextUid: 1 + Math.floor(Math.random() * 4096), items: new Map(), readable: new Map(), submitted: [] };
		g[REGISTRY_KEY] = r;
	}
	return r;
}

function nextUid(): number {
	const r = registry();
	// Three braille characters hold 24 bits; wrap well before that.
	if (r.nextUid >= 0xfffff0) r.nextUid = 1;
	while (r.items.has(r.nextUid)) r.nextUid++;
	return r.nextUid++;
}

export function addImage(fields: Omit<ImageAttachment, "kind" | "uid">): ImageAttachment {
	const att: ImageAttachment = { kind: "image", uid: nextUid(), ...fields };
	registry().items.set(att.uid, att);
	return att;
}

export function addPaste(fields: Omit<PasteAttachment, "kind" | "uid">): PasteAttachment {
	const att: PasteAttachment = { kind: "paste", uid: nextUid(), ...fields };
	registry().items.set(att.uid, att);
	return att;
}

export function getAttachment(uid: number): Attachment | undefined {
	return registry().items.get(uid);
}

/** The label a chip is drawn as, e.g. `\u{F03E} #1`. */
export function chipLabel(att: Attachment, icons: IconSet): string {
	return `${att.kind === "image" ? icons.imageChip : icons.pasteChip} #${att.n}`;
}

/** The stored token for `att`, as wide as its label. */
export function encodeToken(att: Attachment, icons: IconSet): string {
	const width = visibleWidth(chipLabel(att, icons));
	const length = Math.max(3, width - 1);
	let value = att.uid;
	const chars: string[] = [];
	for (let i = 0; i < length; i++) {
		chars.unshift(String.fromCharCode(BRAILLE_BASE + (value & 0xff)));
		value = Math.floor(value / 256);
	}
	return (att.kind === "image" ? IMAGE_MARK : PASTE_MARK) + chars.join("");
}

function decodeUid(braille: string): number {
	let value = 0;
	for (const ch of braille) value = value * 256 + (ch.charCodeAt(0) - BRAILLE_BASE);
	return value;
}

/** Valid chip tokens in `text`, in order. */
export function findTokens(text: string): FoundToken[] {
	if (!text.includes(IMAGE_MARK) && !text.includes(PASTE_MARK)) return [];
	const found: FoundToken[] = [];
	for (const m of text.matchAll(TOKEN_RE)) {
		const att = getAttachment(decodeUid(m[2]!));
		if (!att) continue;
		if ((att.kind === "image") !== (m[1] === IMAGE_MARK)) continue;
		found.push({ start: m.index!, end: m.index! + m[0].length, attachment: att });
	}
	return found;
}

export function hasTokens(text: string): boolean {
	return findTokens(text).length > 0;
}

function replaceTokens(text: string, replace: (att: Attachment) => string): string {
	const tokens = findTokens(text);
	if (tokens.length === 0) return text;
	let out = "";
	let at = 0;
	for (const t of tokens) {
		out += text.slice(at, t.start) + replace(t.attachment);
		at = t.end;
	}
	return out + text.slice(at);
}

/** Re-encode every token for the current icon set (their widths depend on it). */
export function normalizeTokens(text: string, icons: IconSet): string {
	return replaceTokens(text, (att) => encodeToken(att, icons));
}

/** Unique attachments of the chips in `text`, in order. */
export function attachmentsIn(text: string): Attachment[] {
	const seen = new Set<number>();
	const out: Attachment[] = [];
	for (const t of findTokens(text)) {
		if (seen.has(t.attachment.uid)) continue;
		seen.add(t.attachment.uid);
		out.push(t.attachment);
	}
	return out;
}

/** Next chip number for `kind` in a draft. */
export function nextNumber(text: string, kind: Attachment["kind"]): number {
	let max = 0;
	for (const t of findTokens(text)) if (t.attachment.kind === kind) max = Math.max(max, t.attachment.n);
	return max + 1;
}

export function wrapPaste(att: PasteAttachment): string {
	return `<attachment id="${att.n}">\n${att.text}\n</attachment>`;
}

/** The text a paste chip expands to for the model. */
export function pasteExpansion(att: PasteAttachment): string {
	return att.wrapped ? wrapPaste(att) : att.text;
}

export function pasteCaption(text: string): string {
	const lines = text.split("\n").length;
	return lines > 1 ? `+${lines} lines` : `${text.length} chars`;
}

export interface ImagePayload {
	readonly type: "image";
	readonly data: string;
	readonly mimeType: string;
}

export interface ModelExpansion {
	readonly text: string;
	readonly images: ImagePayload[];
	readonly pastes: { readonly att: PasteAttachment; readonly expansion: string }[];
}

/**
 * Expand chips for the model: each image becomes `[Image #k]`, numbered in the
 * order the images are attached (after `firstImage - 1` images already there);
 * each paste becomes its text.
 */
export function expandForModel(text: string, firstImage = 1): ModelExpansion {
	const images: ImagePayload[] = [];
	const pastes: { att: PasteAttachment; expansion: string }[] = [];
	const out = replaceTokens(text, (att) => {
		if (att.kind === "image") {
			images.push({ type: "image", data: att.data, mimeType: att.mimeType });
			return `[Image #${firstImage + images.length - 1}]`;
		}
		const expansion = pasteExpansion(att);
		pastes.push({ att, expansion });
		return expansion;
	});
	return { text: out, images, pastes };
}

export function shellQuote(path: string): string {
	return /^[\w@%+=:,./-]+$/.test(path) ? path : `'${path.replace(/'/g, `'\\''`)}'`;
}

/** Expand chips where images cannot travel: images become paths, pastes their text. */
export function expandToPlain(text: string, opts: { quotePaths?: boolean } = {}): string {
	return replaceTokens(text, (att) => {
		if (att.kind === "image") return opts.quotePaths ? shellQuote(att.path) : att.path;
		return att.text;
	});
}

function readableLabel(att: Attachment): string {
	if (att.kind === "image") return `[image #${att.n}]`;
	return `[pasted text #${att.n} ${pasteCaption(att.text)}]`;
}

/**
 * Chips as readable labels (for Ctrl+G, other extensions, editor swaps).
 * The labels are remembered so `fromReadable` can turn them back into chips.
 */
export function toReadable(text: string): string {
	const reg = registry();
	return replaceTokens(text, (att) => {
		const label = readableLabel(att);
		reg.readable.set(label, att.uid);
		return label;
	});
}

const READABLE_RE = /\[(?:image #\d+|pasted text #\d+ (?:\+\d+ lines|\d+ chars))\]/g;

/** Turn readable labels produced by `toReadable` back into chip tokens. */
export function fromReadable(text: string, icons: IconSet): string {
	const reg = registry();
	if (reg.readable.size === 0 || !text.includes("[")) return text;
	return text.replace(READABLE_RE, (label) => {
		const uid = reg.readable.get(label);
		const att = uid === undefined ? undefined : getAttachment(uid);
		return att ? encodeToken(att, icons) : label;
	});
}

/** Remember a submitted draft, so a queued message pulled back into the editor gets its chips back. */
export function rememberSubmitted(modelText: string, draft: string): void {
	const list = registry().submitted;
	list.push({ modelText, draft });
	if (list.length > 50) list.shift();
}

/** Replace the model text of remembered submissions in `text` by their drafts. */
export function restoreSubmitted(text: string): string {
	const list = registry().submitted;
	if (list.length === 0 || !text) return text;
	let out = text;
	for (let i = list.length - 1; i >= 0; i--) {
		const { modelText, draft } = list[i]!;
		if (modelText && out.includes(modelText)) out = out.split(modelText).join(draft);
	}
	return out;
}

/** Testing only. */
export function resetRegistryForTests(): void {
	const r = registry();
	r.items.clear();
	r.readable.clear();
	r.submitted.length = 0;
	r.nextUid = 1;
}
