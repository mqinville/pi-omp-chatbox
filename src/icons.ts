/**
 * Icon sets. Nerd Font codepoints follow oh-my-pi's `symbols.json` (MIT, see LICENSE);
 * the ASCII set follows its `ascii` preset.
 */

export type IconSetName = "nerd" | "ascii";

export interface IconSet {
	readonly pi: string;
	/** Thin separator between segments of the band. */
	readonly sep: string;
	/** Solid pointed end of the band. */
	readonly bandEnd: string;
	readonly folder: string;
	readonly branch: string;
	readonly subscription: string;
	readonly autoCompact: string;
	readonly imageChip: string;
	readonly pasteChip: string;
	/** Thinking level icons; `undefined` levels show nothing. */
	readonly thinking: Readonly<Record<string, string>>;
	/** Cursor of the paste menu. */
	readonly menuCursor: string;
}

export const NERD: IconSet = {
	pi: "\u{F0D57}",
	sep: "\u{E0B1}",
	bandEnd: "\u{E0B0}",
	folder: "\u{F115}",
	branch: "\u{F126}",
	subscription: "\u{F067A}",
	autoCompact: "\u{F0068}",
	imageChip: "\u{F03E}",
	pasteChip: "\u{F15C}",
	thinking: {
		off: "\u{F05E}",
		minimal: "\u{F0A9E}",
		low: "\u{F0A9F}",
		medium: "\u{F0AA1}",
		high: "\u{F0AA3}",
		xhigh: "\u{F0AA5}",
		max: "\u{F06D}",
	},
	menuCursor: "\u{F054}",
};

export const ASCII: IconSet = {
	pi: "pi",
	sep: ">",
	bandEnd: ">",
	folder: "[D]",
	branch: "@",
	subscription: "(sub)",
	autoCompact: "[A]",
	imageChip: "img",
	pasteChip: "txt",
	thinking: {
		off: "[off]",
		minimal: "[min]",
		low: "[low]",
		medium: "[med]",
		high: "[high]",
		xhigh: "[xhi]",
		max: "[max]",
	},
	menuCursor: ">",
};

export function iconSet(name: IconSetName | undefined): IconSet {
	return name === "ascii" ? ASCII : NERD;
}
