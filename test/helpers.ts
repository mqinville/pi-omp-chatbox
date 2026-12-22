import { getKeybindings, type TUI } from "@earendil-works/pi-tui";
import type { Attachment } from "../src/attachments.ts";
import { DEFAULT_CONFIG } from "../src/config.ts";
import { ChatboxEditor, type ChatboxHost } from "../src/editor.ts";
import { NERD } from "../src/icons.ts";

export function fakeTui(rows = 40): TUI {
	return {
		terminal: { rows, columns: 100, write() {} },
		requestRender() {},
	} as unknown as TUI;
}

export function makeHost(
	overrides: Partial<ChatboxHost> = {},
): ChatboxHost & { notes: string[]; menus: string[]; stashed: string[] } {
	const notes: string[] = [];
	const menus: string[] = [];
	const stashed: string[] = [];
	const host = {
		notes,
		menus,
		stashed,
		icons: () => NERD,
		config: () => DEFAULT_CONFIG,
		colorMode: () => "truecolor",
		cwd: () => process.cwd(),
		topBorder: (width: number, border: (s: string) => string) => border(`╭${"─".repeat(width - 2)}╮`),
		openPasteMenu: async (_ed: ChatboxEditor, text: string) => {
			menus.push(text);
		},
		savePasteFile: () => "/tmp/paste-1.md",
		notify: (m: string) => {
			notes.push(m);
		},
		modelAcceptsImages: () => true,
		commandSource: () => undefined,
		prepareImage: (_a: Attachment) => {},
		attach: () => {},
		stashDraft: (text: string) => {
			stashed.push(text);
		},
		...overrides,
	};
	return host as ChatboxHost & { notes: string[]; menus: string[]; stashed: string[] };
}

export function makeEditor(host = makeHost(), rows = 40): ChatboxEditor {
	const theme = {
		borderColor: (s: string) => s,
		selectList: {
			selectedPrefix: (s: string) => s,
			selectedText: (s: string) => s,
			description: (s: string) => s,
			scrollInfo: (s: string) => s,
			noMatch: (s: string) => s,
		},
	};
	return new ChatboxEditor(fakeTui(rows), theme as never, getKeybindings() as never, host);
}

export const KEY = {
	left: "\x1b[D",
	right: "\x1b[C",
	backspace: "\x7f",
	delete: "\x1b[3~",
	wordLeft: "\x1b[1;3D",
	wordRight: "\x1b[1;3C",
	deleteWord: "\x17",
	undo: "\x1f",
	home: "\x01",
	end: "\x05",
	enter: "\r",
};

export function paste(text: string): string {
	return `\x1b[200~${text}\x1b[201~`;
}

// biome-ignore lint: test helper
export const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b_[^\x1b]*\x1b\\|\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, "");
