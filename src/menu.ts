/**
 * The large-paste menu (oh-my-pi's `presentLargePasteMenu`, MIT): four choices
 * with descriptions, "Paste inline" selected first, Esc pastes inline.
 */
import type { Component } from "@earendil-works/pi-tui";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

export type PasteChoice = "wrapped" | "file" | "inline" | "editable";

export const PASTE_OPTIONS: { choice: PasteChoice; label: string; description: string }[] = [
	{ choice: "wrapped", label: "Attach as a wrapped block", description: "Wrap the text in <attachment> tags, collapsed to a chip" },
	{ choice: "file", label: "Attach as local file", description: "Save the text to a file and insert its path" },
	{ choice: "inline", label: "Paste inline", description: "Collapse the text to an inline chip" },
	{ choice: "editable", label: "Insert as editable text", description: "Insert the raw text into the editor, uncollapsed" },
];

export interface MenuTheme {
	fg(token: string, text: string): string;
	bg(token: string, text: string): string;
	bold(text: string): string;
}

export interface MenuKeys {
	matches(data: string, id: string): boolean;
}

export class PasteMenu implements Component {
	private selected = PASTE_OPTIONS.findIndex((o) => o.choice === "inline");
	private readonly title: string;
	private readonly theme: MenuTheme;
	private readonly keys: MenuKeys;
	private readonly cursor: string;
	private readonly done: (choice: PasteChoice) => void;
	private readonly requestRender: () => void;
	private finished = false;
	private inPaste = false;

	constructor(opts: {
		lines: number;
		theme: MenuTheme;
		keys: MenuKeys;
		cursor: string;
		done: (choice: PasteChoice) => void;
		requestRender: () => void;
	}) {
		this.title = `Pasted ${opts.lines} lines`;
		this.theme = opts.theme;
		this.keys = opts.keys;
		this.cursor = opts.cursor;
		this.done = opts.done;
		this.requestRender = opts.requestRender;
	}

	private finish(choice: PasteChoice): void {
		if (this.finished) return;
		this.finished = true;
		this.done(choice);
	}

	handleInput(data: string): void {
		// Swallow everything else, including a second paste: nothing leaks into the draft.
		if (data.includes("\x1b[200~")) this.inPaste = true;
		if (this.inPaste) {
			if (data.includes("\x1b[201~")) this.inPaste = false;
			return;
		}
		const n = PASTE_OPTIONS.length;
		if (this.keys.matches(data, "tui.select.up")) this.selected = (this.selected - 1 + n) % n;
		else if (this.keys.matches(data, "tui.select.down")) this.selected = (this.selected + 1) % n;
		else if (this.keys.matches(data, "tui.select.confirm")) return this.finish(PASTE_OPTIONS[this.selected]!.choice);
		else if (this.keys.matches(data, "tui.select.cancel")) return this.finish("inline");
		else if (/^[1-4]$/.test(data)) return this.finish(PASTE_OPTIONS[Number(data) - 1]!.choice);
		else return;
		this.requestRender();
	}

	render(width: number): string[] {
		const t = this.theme;
		const border = (s: string) => t.fg("borderAccent", s);
		if (width < 8) return [truncateToWidth(t.fg("accent", this.title), width, "")];
		const inner = width - 2;
		const row = (content: string, cells: number, bg = false): string => {
			const pad = " ".repeat(Math.max(0, inner - cells));
			const body = bg ? t.bg("selectedBg", content + pad) : content + pad;
			return border("│") + body + border("│");
		};
		const fit = (s: string, max: number) => truncateToWidth(s, Math.max(0, max), "…");
		const out: string[] = [];
		const title = fit(this.title, inner - 4);
		const fill = Math.max(0, inner - 3 - visibleWidth(title));
		out.push(border("╭─ ") + t.bold(t.fg("borderAccent", title)) + border(` ${"─".repeat(fill)}╮`));
		out.push(row("", 0));
		PASTE_OPTIONS.forEach((o, i) => {
			const sel = i === this.selected;
			const lead = sel ? ` ${this.cursor} ` : "   ";
			const label = fit(o.label, inner - visibleWidth(lead) - 1);
			const desc = fit(o.description, inner - visibleWidth(lead) - 3);
			const labelText = lead + label;
			const descText = `${" ".repeat(visibleWidth(lead))}  ${desc}`;
			out.push(row(sel ? t.fg("accent", labelText) : t.fg("text", labelText), visibleWidth(labelText), sel));
			out.push(row(t.fg("muted", descText), visibleWidth(descText), sel));
		});
		out.push(row("", 0));
		const help = fit(" esc to paste inline · ↑↓ enter to choose", inner);
		out.push(row(t.fg("dim", help), visibleWidth(help)));
		out.push(border(`╰${"─".repeat(inner)}╯`));
		return out.map((l) => (visibleWidth(l) > width ? truncateToWidth(l, width, "") : l));
	}

	invalidate(): void {}
}
