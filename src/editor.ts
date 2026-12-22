/**
 * The chatbox: pi's CustomEditor drawn as oh-my-pi's rounded `box`, with the
 * status bar in its top border, the last text row merged into the bottom
 * border, and attachment chips kept atomic in the text.
 */
import { CustomEditor, type KeybindingsManager } from "@earendil-works/pi-coding-agent";
import type { EditorTheme, TUI, TuiMouseEvent, TuiMouseEventResult } from "@earendil-works/pi-tui";
import { visibleWidth } from "@earendil-works/pi-tui";
import {
	type Attachment,
	addImage,
	addPaste,
	encodeToken,
	expandToPlain,
	findTokens,
	fromReadable,
	IMAGE_MARK,
	nextNumber,
	normalizeTokens,
	PASTE_MARK,
	restoreSubmitted,
	toReadable,
} from "./attachments.ts";
import type { ChatboxConfig } from "./config.ts";
import type { IconSet } from "./icons.ts";
import { loadImageFile } from "./images.ts";
import { classifyPaste, cleanPaste, imagePathsIn, lineCount } from "./paste.ts";
import { styledChip } from "./style.ts";

const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";
const TOP_SENTINEL = "\u0000omp-chatbox-top\u0000";
const BOTTOM_SENTINEL = "\u0000omp-chatbox-bottom\u0000";
/** Columns left of the text: the side border and the 2-column padding. */
export const TEXT_INDENT = 3;
/** Columns the box takes around the text on both sides. */
export const BOX_CHROME = 6;

/** Built-in interactive commands; chips in them fall back to paths and text. */
const BUILTIN_COMMANDS = new Set([
	"settings", "scoped-models", "model", "thinking", "export", "import", "share", "bug", "copy", "name",
	"session", "changelog", "hotkeys", "fork", "clone", "tree", "trust", "login", "logout", "new", "compact",
	"reload", "debug", "resume", "quit", "chatbox",
]);

export interface ChatboxHost {
	icons(): IconSet;
	config(): ChatboxConfig;
	colorMode(): string;
	cwd(): string;
	/** The whole top border (status bar and gauge) at `width`. */
	topBorder(width: number, border: (s: string) => string, scrollHint?: string): string;
	/** Open the large-paste menu; resolves once the choice is applied. */
	openPasteMenu(editor: ChatboxEditor, text: string): Promise<void>;
	/** Save a paste to a file and return its absolute path. */
	savePasteFile(text: string): string;
	notify(message: string, level: "info" | "warning" | "error"): void;
	/** Whether the current model accepts images; undefined when unknown. */
	modelAcceptsImages(): boolean | undefined;
	/** Source of a slash command (`skill`, `prompt`, `extension`), if registered. */
	commandSource(name: string): string | undefined;
	/** Start thumbnail work for a new image chip. */
	prepareImage(att: Attachment): void;
	/** The editor was created or replaced. */
	attach(editor: ChatboxEditor, tui: TUI): void;
	/** Keep the draft that a `/reload` or `/chatbox` command replaced, to put it back afterwards. */
	stashDraft(text: string): void;
}

type Segment = { segment: string; index: number; input: string; isWordLike?: boolean };
type SegmentFn = (this: unknown, text: string, mode?: string) => Iterable<Segment>;

export class ChatboxEditor extends CustomEditor {
	private readonly host: ChatboxHost;
	private pasteBuffer: string | null = null;
	private hiddenAbove = 0;
	private hiddenBelow = 0;
	private textRows = 1;
	private separateBottom = false;
	private innerWidth = 1;
	/** getExpandedText returns paths and full text instead of readable labels (for `/chatbox off`). */
	plainExport = false;
	/** The last draft that was not a slash command (a history recall of `/reload` replaces it). */
	private lastDraft = "";

	constructor(tui: TUI, theme: EditorTheme, keybindings: KeybindingsManager, host: ChatboxHost) {
		super(tui, theme, keybindings, { paddingX: 0 });
		this.host = host;
		// pi-tui merges `[paste #N]` markers into one segment in its private `segment()`;
		// chips get the same treatment by wrapping it on this instance.
		const original = (CustomEditor.prototype as unknown as { segment?: SegmentFn }).segment;
		if (typeof original === "function") {
			(this as unknown as { segment: SegmentFn }).segment = (text: string, mode?: string) =>
				this.segmentWithChips(original, text, mode);
		}
		host.attach(this, tui);
	}

	private segmentWithChips(original: SegmentFn, text: string, mode?: string): Iterable<Segment> {
		if (!text.includes(IMAGE_MARK) && !text.includes(PASTE_MARK)) return original.call(this, text, mode);
		const tokens = findTokens(text);
		if (tokens.length === 0) return original.call(this, text, mode);
		const out: Segment[] = [];
		const plain = (from: number, to: number) => {
			if (to <= from) return;
			for (const s of original.call(this, text.slice(from, to), mode)) {
				const seg: Segment = { segment: s.segment, index: s.index + from, input: text };
				if (s.isWordLike !== undefined) seg.isWordLike = s.isWordLike;
				out.push(seg);
			}
		};
		let at = 0;
		for (const t of tokens) {
			plain(at, t.start);
			const seg: Segment = { segment: text.slice(t.start, t.end), index: t.start, input: text };
			// Word-like without punctuation: word movement skips exactly the chip.
			if (mode === "word") seg.isWordLike = true;
			out.push(seg);
			at = t.end;
		}
		plain(at, text.length);
		return out;
	}

	// pi overwrites the padding with the default editor's; the box has its own.
	override setPaddingX(_padding: number): void {
		super.setPaddingX(0);
	}

	protected override renderTopBorder(_width: number, hiddenLineCount: number): string {
		this.hiddenAbove = hiddenLineCount;
		return TOP_SENTINEL;
	}

	protected override renderBottomBorder(_width: number, hiddenLineCount: number): string {
		this.hiddenBelow = hiddenLineCount;
		return BOTTOM_SENTINEL;
	}

	override render(width: number): string[] {
		if (width < BOX_CHROME + 2) {
			// Too narrow for the box: plain rules, still width-safe.
			const lines = super.render(width).map((l) =>
				l === TOP_SENTINEL || l === BOTTOM_SENTINEL ? this.borderColor("─".repeat(width)) : this.styleChips(l),
			);
			this.textRows = Math.max(1, lines.length - 2);
			this.separateBottom = true;
			this.innerWidth = width;
			return lines;
		}
		const inner = width - BOX_CHROME;
		this.innerWidth = inner;
		const lines = super.render(inner);
		const bottomAt = lines.indexOf(BOTTOM_SENTINEL);
		const text = lines.slice(1, bottomAt < 0 ? lines.length : bottomAt).map((l) => this.styleChips(l));
		const menu = bottomAt < 0 ? [] : lines.slice(bottomAt + 1);
		const b = (s: string) => this.borderColor(s);
		const out: string[] = [];
		out.push(this.host.topBorder(width, b, this.hiddenAbove > 0 ? `↑ ${this.hiddenAbove} more` : undefined));
		this.separateBottom = this.hiddenBelow > 0;
		this.textRows = text.length;
		text.forEach((line, i) => {
			const last = i === text.length - 1 && !this.separateBottom;
			const left = last ? `${b("╰─")} ` : `${b("│")}  `;
			const right = last ? ` ${b("─╯")}` : `  ${b("│")}`;
			out.push(left + line + right);
		});
		if (this.separateBottom) {
			const label = ` ↓ ${this.hiddenBelow} more `;
			const fill = Math.max(0, width - 2 - visibleWidth(label));
			const left = Math.floor(fill / 2);
			out.push(b(`╰${"─".repeat(left)}${label}${"─".repeat(fill - left)}╯`));
		}
		const pad = " ".repeat(TEXT_INDENT);
		for (const line of menu) out.push(pad + line);
		return out;
	}

	private styleChips(line: string): string {
		if (!line.includes(IMAGE_MARK) && !line.includes(PASTE_MARK)) return line;
		const tokens = findTokens(line);
		if (tokens.length === 0) return line;
		const icons = this.host.icons();
		const mode = this.host.colorMode();
		let out = "";
		let at = 0;
		for (const t of tokens) {
			out += line.slice(at, t.start) + styledChip(t.attachment, icons, mode);
			at = t.end;
		}
		return out + line.slice(at);
	}

	override handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		// Our rows: top border, the text rows (the last one shares the bottom border unless
		// a separate bottom row shows "↓ N more"), then the autocomplete menu.
		// pi's Editor expects: top border, text rows, its own bottom border, then the menu.
		const k = this.textRows;
		const menuStart = 1 + k + (this.separateBottom ? 1 : 0);
		let y = event.y;
		if (y >= menuStart) y = y - menuStart + k + 2;
		const x = Math.max(0, event.x - TEXT_INDENT);
		return super.handleMouse({ ...event, x, y, width: this.innerWidth });
	}

	override handleInput(data: string): void {
		if (this.pasteBuffer === null) {
			const start = data.indexOf(PASTE_START);
			if (start === -1) {
				this.handleKey(data);
				return;
			}
			if (start > 0) this.handleInput(data.slice(0, start));
			this.pasteBuffer = "";
			data = data.slice(start + PASTE_START.length);
		}
		this.pasteBuffer += data;
		const end = this.pasteBuffer.indexOf(PASTE_END);
		if (end === -1) return;
		const content = this.pasteBuffer.slice(0, end);
		const rest = this.pasteBuffer.slice(end + PASTE_END.length);
		this.pasteBuffer = null;
		if (content.length > 0) this.handlePastedText(content);
		this.trackDraft();
		if (rest.length > 0) this.handleInput(rest);
	}

	private handleKey(data: string): void {
		const kb = this.keybindings;
		const submit = kb.matches(data, "tui.input.submit") && !this.isShowingAutocomplete();
		const followUp = kb.matches(data, "app.message.followUp");
		if ((submit && !this.backslashBeforeCursor()) || followUp) {
			this.stashForCommand();
			if (!this.prepareSubmit()) return;
		}
		super.handleInput(data);
		this.trackDraft();
	}

	/**
	 * `/reload`, `/new`, `/resume` and `/chatbox` replace the draft. Keep it: either
	 * the draft the command replaced (a history recall), or the lines typed below it.
	 */
	private stashForCommand(): void {
		const text = this.getText().trim();
		const lines = text.split("\n");
		const first = lines[0]!.trim();
		if (/^\/(reload|new|resume)$/.test(first) && lines.length > 1) {
			this.host.stashDraft(lines.slice(1).join("\n").replace(/^\s*\n/, ""));
			this.replaceDraft(first);
			return;
		}
		if (/^\/(reload|new|resume|chatbox)(\s|$)/.test(text) && lines.length === 1) this.host.stashDraft(this.lastDraft);
	}

	private trackDraft(): void {
		const text = this.getText();
		if (!text.trimStart().startsWith("/")) this.lastDraft = text;
	}

	private backslashBeforeCursor(): boolean {
		const { line, col } = this.getCursor();
		return col > 0 && (this.getLines()[line] ?? "")[col - 1] === "\\";
	}

	/**
	 * Get the draft ready for submission. Returns false to keep the draft
	 * (images the model cannot take). Where chips cannot travel (`!` commands,
	 * built-in and extension commands), they become paths and text.
	 */
	private prepareSubmit(): boolean {
		const text = this.getText();
		const tokens = findTokens(text);
		if (tokens.length === 0) return true;
		const trimmed = text.trimStart();
		if (trimmed.startsWith("!")) {
			this.replaceDraft(expandToPlain(text, { quotePaths: true }));
			return true;
		}
		if (trimmed.startsWith("/")) {
			const name = trimmed.slice(1).split(/\s/, 1)[0] ?? "";
			const source = this.host.commandSource(name);
			if (BUILTIN_COMMANDS.has(name) || source === "extension") {
				this.replaceDraft(expandToPlain(text));
				return true;
			}
		}
		const images = tokens.filter((t) => t.attachment.kind === "image").length;
		if (images > 0 && this.host.modelAcceptsImages() === false) {
			this.host.notify(
				`The current model does not accept images. Your draft is kept: switch models (Ctrl+L) or remove the image ${images > 1 ? "chips" : "chip"}.`,
				"warning",
			);
			return false;
		}
		return true;
	}

	/** Replace the draft text (undoable) without going through the chip restoring in setText. */
	private replaceDraft(text: string): void {
		super.setText(text);
	}

	// ---- text in and out -------------------------------------------------

	override setText(text: string): void {
		const host = this.host as ChatboxHost | undefined;
		if (!host) {
			super.setText(text);
			return;
		}
		const icons = host.icons();
		super.setText(normalizeTokens(fromReadable(restoreSubmitted(text), icons), icons));
	}

	override getExpandedText(): string {
		const text = super.getExpandedText();
		return this.plainExport ? expandToPlain(text) : toReadable(text);
	}

	override insertTextAtCursor(text: string): void {
		const host = this.host as ChatboxHost | undefined;
		if (!host || !text) {
			super.insertTextAtCursor(text);
			return;
		}
		const paths = imagePathsIn(text, host.cwd());
		if (paths) {
			this.insertImages(paths);
			return;
		}
		if (classifyPaste(cleanPaste(text), host.config()) !== "text") {
			this.handlePastedText(text);
			return;
		}
		super.insertTextAtCursor(text);
	}

	/** Handle a paste (bracketed paste, or clipboard text routed here). */
	handlePastedText(raw: string): void {
		let text = cleanPaste(raw);
		if (!text) return;
		const paths = imagePathsIn(text, this.host.cwd());
		if (paths) {
			this.insertImages(paths);
			return;
		}
		switch (classifyPaste(text, this.host.config())) {
			case "text": {
				// Like pi: a pasted path after a word character gets a leading space.
				if (/^[/~.]/.test(text)) {
					const before = this.charBeforeCursor();
					if (before && /\w/.test(before)) text = ` ${text}`;
				}
				super.insertTextAtCursor(text);
				return;
			}
			case "chip":
				this.insertPasteChip(text, false);
				return;
			case "menu":
				void this.host.openPasteMenu(this, text);
				return;
			case "file":
				this.insertPasteFile(text, true);
				return;
		}
	}

	private charBeforeCursor(): string {
		const { line, col } = this.getCursor();
		return col > 0 ? ((this.getLines()[line] ?? "")[col - 1] ?? "") : "";
	}

	private charAtCursor(): string {
		const { line, col } = this.getCursor();
		return (this.getLines()[line] ?? "")[col] ?? "";
	}

	/** Insert chip tokens with a space on each side where needed. */
	insertChips(atts: Attachment[]): void {
		if (atts.length === 0) return;
		const icons = this.host.icons();
		const before = this.charBeforeCursor();
		const after = this.charAtCursor();
		const lead = before && !/\s/.test(before) ? " " : "";
		const trail = !after || !/\s/.test(after) ? " " : "";
		super.insertTextAtCursor(lead + atts.map((a) => encodeToken(a, icons)).join(" ") + trail);
	}

	insertPasteChip(text: string, wrapped: boolean): void {
		const att = addPaste({ n: nextNumber(this.getText(), "paste"), text, wrapped });
		this.insertChips([att]);
	}

	insertRawText(text: string): void {
		super.insertTextAtCursor(text);
	}

	/** Save a paste to a file and insert its path. Falls back to a chip, never loses the text. */
	insertPasteFile(text: string, automatic: boolean): void {
		let path: string;
		try {
			path = this.host.savePasteFile(text);
		} catch (error) {
			this.host.notify(
				`Could not save the paste to a file (${error instanceof Error ? error.message : String(error)}); attached it as a chip instead.`,
				"error",
			);
			this.insertPasteChip(text, false);
			return;
		}
		const before = this.charBeforeCursor();
		super.insertTextAtCursor(`${before && !/\s/.test(before) ? " " : ""}${path} `);
		this.host.notify(
			`${automatic ? "Large paste: saved" : "Saved"} ${lineCount(text)} lines to ${path}`,
			"info",
		);
	}

	insertImages(paths: string[]): void {
		const atts: Attachment[] = [];
		let n = nextNumber(this.getText(), "image");
		const failed: string[] = [];
		for (const path of paths) {
			try {
				const img = loadImageFile(path);
				const att = addImage({ n: n++, path, ...img });
				atts.push(att);
				this.host.prepareImage(att);
			} catch (error) {
				failed.push(path);
				this.host.notify(`Could not attach ${path}: ${error instanceof Error ? error.message : String(error)}`, "error");
			}
		}
		this.insertChips(atts);
		// Never drop an image silently: what failed stays as its path.
		if (failed.length > 0) super.insertTextAtCursor(`${failed.join(" ")} `);
	}

	/** Cursor position, for restoring after a dialog replaced the text. */
	snapshot(): { text: string; line: number; col: number } {
		const c = this.getCursor();
		return { text: this.getText(), line: c.line, col: c.col };
	}

	/** Put back the text and cursor of a snapshot (pi's dialog restore moves the cursor to the end). */
	restoreSnapshot(snap: { text: string; line: number; col: number }): void {
		if (this.getText() !== snap.text) super.setText(snap.text);
		const state = (this as unknown as { state?: { lines: string[]; cursorLine: number; cursorCol: number } }).state;
		if (state && Array.isArray(state.lines) && snap.line < state.lines.length) {
			state.cursorLine = snap.line;
			state.cursorCol = Math.min(snap.col, state.lines[snap.line]!.length);
		}
	}
}
