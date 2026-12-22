/**
 * omp-chatbox: an oh-my-pi style chatbox for pi.
 */
import { chmodSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type { Component, TUI } from "@earendil-works/pi-tui";
import { truncateToWidth } from "@earendil-works/pi-tui";
import {
	attachmentsIn,
	expandForModel,
	expandToPlain,
	findTokens,
	fromReadable,
	rememberSubmitted,
} from "./attachments.ts";
import { CardsWidget, type CardsHost } from "./cards.ts";
import { type ChatboxConfig, DEFAULT_CONFIG, loadConfig } from "./config.ts";
import { ChatboxEditor, type ChatboxHost } from "./editor.ts";
import { parseGitStatus } from "./git.ts";
import { type IconSet, iconSet } from "./icons.ts";
import { type PasteChoice, PasteMenu } from "./menu.ts";
import { type BarState, displayPath, renderTopBorder, shortModelName } from "./statusbar.ts";
import { bgSgr, chipColor, fgSgr } from "./style.ts";
import { Thumbnails } from "./thumbs.ts";
import { collapseMessage, isPasteRecord, LruCache, makeRecord, PASTE_ENTRY, type PasteRecord } from "./transcript.ts";

const WIDGET_KEY = "omp-chatbox-cards";
const STATE_KEY = Symbol.for("pi-omp-chatbox.state.v1");

interface GlobalState {
	enabled: boolean;
	/** Draft replaced by a `/reload` or `/chatbox` command, put back afterwards. */
	stash?: string;
	stashAt?: number;
}

/** Survives /reload: whether the chatbox is on, and a stashed draft. */
function globalState(): GlobalState {
	const g = globalThis as Record<symbol, unknown>;
	let s = g[STATE_KEY] as GlobalState | undefined;
	if (!s) {
		s = { enabled: true };
		g[STATE_KEY] = s;
	}
	return s;
}

function sanitizeStatus(text: string): string {
	return text.replace(/[\r\n\t]/g, " ").replace(/ +/g, " ").trim();
}

export default function ompChatbox(pi: ExtensionAPI) {
	let ctx: ExtensionContext | undefined;
	let tui: TUI | undefined;
	let editor: ChatboxEditor | undefined;
	let config: ChatboxConfig = DEFAULT_CONFIG;
	let icons: IconSet = iconSet(config.icons);
	let records: PasteRecord[] = [];
	const mdCache = new LruCache(64);
	const thumbnails = new Thumbnails();
	let unsubscribeBranch: (() => void) | undefined;
	const timers = new Set<ReturnType<typeof setTimeout>>();

	const bar: BarState = {
		path: "",
		subscription: false,
		cost: 0,
		percent: 0,
		window: 0,
	};
	let barVersion = 0;
	let topCache: { key: string; value: string } | undefined;
	const changed = () => {
		barVersion++;
		tui?.requestRender();
	};

	const theme = () => ctx?.ui.theme;
	const colorMode = (): string => {
		try {
			return theme()?.getColorMode() ?? "truecolor";
		} catch {
			return "truecolor";
		}
	};
	const fg = (token: string, text: string): string => {
		try {
			return theme()?.fg(token as never, text) ?? text;
		} catch {
			return text;
		}
	};

	// ---- status state, refreshed on events (never in render) ----------------

	const refreshModel = () => {
		if (!ctx) return;
		const model = ctx.model;
		bar.modelName = model ? shortModelName(model.name, model.id) : "no model";
		bar.thinking = model?.reasoning ? pi.getThinkingLevel() : undefined;
		try {
			bar.subscription =
				!!model && (model.provider === "kimi-coding" || ctx.modelRegistry.isUsingOAuth(model as never));
		} catch {
			bar.subscription = false;
		}
		try {
			const enabledSetting = (pi.getSettings() as { compaction?: { enabled?: boolean } }).compaction?.enabled;
			bar.autoCompact = enabledSetting === undefined ? true : enabledSetting;
		} catch {
			bar.autoCompact = undefined;
		}
		changed();
	};

	const refreshUsage = () => {
		if (!ctx) return;
		let cost = 0;
		try {
			for (const entry of ctx.sessionManager.getEntries() as unknown as Record<string, any>[]) {
				if (entry.type === "usage") cost += entry.usage?.cost?.total ?? 0;
				else if (entry.type === "message") {
					const m = entry.message;
					if (m?.role === "assistant" || m?.role === "toolResult") cost += m.usage?.cost?.total ?? 0;
				} else if ((entry.type === "branch_summary" || entry.type === "compaction") && entry.usage) {
					cost += entry.usage.cost?.total ?? 0;
				}
			}
		} catch {
			/* keep the last cost */
		}
		bar.cost = cost;
		try {
			const usage = ctx.getContextUsage();
			bar.window = usage?.contextWindow ?? ctx.model?.contextWindow ?? 0;
			bar.percent = usage === undefined ? 0 : usage.percent;
		} catch {
			bar.percent = null;
		}
		changed();
	};

	let gitRunning = false;
	let gitAgain = false;
	const refreshGit = async () => {
		if (!ctx) return;
		if (gitRunning) {
			gitAgain = true;
			return;
		}
		gitRunning = true;
		try {
			const result = await pi.exec("git", ["status", "--porcelain=v2", "--branch", "--untracked-files=normal"], {
				cwd: ctx.cwd,
				timeout: 5000,
			});
			bar.git = result.code === 0 ? parseGitStatus(result.stdout) : undefined;
		} catch {
			bar.git = undefined;
		} finally {
			gitRunning = false;
		}
		changed();
		if (gitAgain) {
			gitAgain = false;
			void refreshGit();
		}
	};
	const later = (fn: () => void, ms: number) => {
		const t = setTimeout(() => {
			timers.delete(t);
			fn();
		}, ms);
		timers.add(t);
	};

	// ---- pieces -------------------------------------------------------------

	const bandColor = () => (theme()?.appearance === "light" ? config.bandColorLight : config.bandColor);
	const paint = () => ({
		fg,
		border: (s: string) => s,
		bandBg: bgSgr(bandColor(), colorMode()),
		bandFg: fgSgr(bandColor(), colorMode()),
	});

	const host: ChatboxHost = {
		icons: () => icons,
		config: () => config,
		colorMode,
		cwd: () => ctx?.cwd ?? process.cwd(),
		topBorder(width, border, scrollHint) {
			const key = `${width}|${barVersion}|${border("─")}|${scrollHint ?? ""}|${theme()?.name ?? ""}|${theme()?.appearance ?? ""}|${colorMode()}`;
			if (topCache?.key === key) return topCache.value;
			const value = renderTopBorder(bar, icons, { ...paint(), border }, width, {
				segments: config.segments,
				scrollHint,
			});
			topCache = { key, value };
			return value;
		},
		async openPasteMenu(ed, text) {
			const c = ctx;
			if (!c) {
				ed.insertPasteChip(text, false);
				return;
			}
			const lines = text.split("\n").length;
			const snap = ed.snapshot();
			let choice: PasteChoice = "inline";
			try {
				const picked = await c.ui.custom<PasteChoice>(
					(t, th, kb, done) =>
						new PasteMenu({
							lines,
							theme: {
								fg: (token, s) => th.fg(token as never, s),
								bg: (token, s) => th.bg(token as never, s),
								bold: (s) => th.bold(s),
							},
							keys: kb,
							cursor: icons.menuCursor,
							done,
							requestRender: () => t.requestRender(),
						}) as Component,
					{ blocked: { kind: "question", message: `Pasted ${lines} lines` } } as never,
				);
				if (picked) choice = picked;
			} catch {
				choice = "inline";
			}
			// pi restores the draft with the cursor at the end; put it back where it was.
			ed.restoreSnapshot(snap);
			switch (choice) {
				case "wrapped":
					ed.insertPasteChip(text, true);
					break;
				case "file":
					ed.insertPasteFile(text, false);
					break;
				case "editable":
					ed.insertRawText(text);
					break;
				default:
					ed.insertPasteChip(text, false);
			}
			tui?.requestRender();
		},
		savePasteFile(text) {
			const sessionId = ctx?.sessionManager.getSessionId() ?? "no-session";
			const root = join(getAgentDir(), "pastes");
			const dir = join(root, sessionId.replace(/[^\w.-]/g, "_"));
			mkdirSync(dir, { recursive: true, mode: 0o700 });
			chmodSync(root, 0o700);
			chmodSync(dir, 0o700);
			let n = 0;
			for (const name of readdirSync(dir)) {
				const m = /^paste-(\d+)\.md$/.exec(name);
				if (m) n = Math.max(n, Number(m[1]));
			}
			for (;;) {
				n++;
				const path = join(dir, `paste-${n}.md`);
				try {
					writeFileSync(path, text, { mode: 0o600, flag: "wx" });
					return path;
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
				}
			}
		},
		notify(message, level) {
			ctx?.ui.notify(message, level);
		},
		modelAcceptsImages() {
			const model = ctx?.model;
			if (!model || !Array.isArray(model.input)) return undefined;
			return model.input.includes("image");
		},
		commandSource(name) {
			try {
				return pi.getCommands().find((c) => c.name === name)?.source;
			} catch {
				return undefined;
			}
		},
		prepareImage(att) {
			if (att.kind === "image" && config.thumbnails) void thumbnails.prepare(att, () => tui?.requestRender());
		},
		attach(ed, t) {
			editor = ed;
			tui = t;
		},
		stashDraft(text) {
			const state = globalState();
			state.stash = text.trim() ? text : undefined;
			state.stashAt = Date.now();
		},
	};

	/** Put back a draft stashed before `/reload` or `/chatbox`, if the editor is empty. */
	const restoreStash = (c: ExtensionContext, plain: boolean) => {
		const state = globalState();
		const stash = state.stash;
		const fresh = Date.now() - (state.stashAt ?? 0) < 10 * 60 * 1000;
		state.stash = undefined;
		if (!stash || !fresh || c.ui.getEditorText().trim()) return;
		c.ui.setEditorText(plain ? expandToPlain(stash) : stash);
	};

	const cardsHost: CardsHost = {
		attachments: () => (editor ? attachmentsIn(editor.getText()) : []),
		icons: () => icons,
		colorMode,
		fg,
		tui: () => tui,
		thumbnails,
	};

	const install = (c: ExtensionContext) => {
		c.ui.setEditorComponent((t, th, kb) => new ChatboxEditor(t, th, kb, host));
		c.ui.setFooter((t, _th, footerData) => {
			tui = t;
			unsubscribeBranch?.();
			unsubscribeBranch = footerData.onBranchChange(() => void refreshGit());
			return {
				render(width: number): string[] {
					const statuses = [...footerData.getExtensionStatuses().entries()]
						.sort(([a], [b]) => a.localeCompare(b))
						.map(([, v]) => sanitizeStatus(v))
						.filter(Boolean);
					if (statuses.length === 0 || width <= 0) return [];
					return [truncateToWidth(statuses.join("  "), width, "…")];
				},
				invalidate() {},
				dispose() {
					unsubscribeBranch?.();
					unsubscribeBranch = undefined;
				},
			} as Component;
		});
		c.ui.setWidget(WIDGET_KEY, (t) => {
			tui = t;
			return new CardsWidget(cardsHost);
		});
	};

	const uninstall = (c: ExtensionContext) => {
		// Hand pi's editor a draft it can send: paths and full text instead of chips.
		if (editor) editor.plainExport = true;
		c.ui.setEditorComponent(undefined);
		c.ui.setFooter(undefined);
		c.ui.setWidget(WIDGET_KEY, undefined);
		unsubscribeBranch?.();
		unsubscribeBranch = undefined;
		editor = undefined;
	};

	const loadRecords = (c: ExtensionContext) => {
		records = [];
		try {
			for (const entry of c.sessionManager.getEntries() as unknown as Record<string, any>[]) {
				if (entry.type === "custom" && entry.customType === PASTE_ENTRY && isPasteRecord(entry.data)) {
					records.push(entry.data);
				}
			}
		} catch {
			/* no records */
		}
		mdCache.clear();
	};

	// ---- events -------------------------------------------------------------

	pi.on("session_start", async (_event, c) => {
		if (c.mode !== "tui") return;
		ctx = c;
		const loaded = loadConfig(getAgentDir());
		config = loaded.config;
		icons = iconSet(config.icons);
		if (loaded.warnings.length > 0) c.ui.notify(`omp-chatbox.json: ${loaded.warnings.join("; ")}`, "warning");
		bar.path = displayPath(c.cwd, homedir());
		loadRecords(c);
		refreshModel();
		refreshUsage();
		void refreshGit();
		if (globalState().enabled) {
			install(c);
			restoreStash(c, false);
		} else restoreStash(c, true);
	});

	pi.on("session_shutdown", async () => {
		for (const t of timers) clearTimeout(t);
		timers.clear();
		unsubscribeBranch?.();
		unsubscribeBranch = undefined;
		ctx = undefined;
	});

	pi.on("model_select", async (_e, c) => {
		if (c.mode !== "tui") return;
		ctx = c;
		refreshModel();
		refreshUsage();
	});
	pi.on("thinking_level_select", async (_e, c) => {
		if (c.mode !== "tui") return;
		refreshModel();
	});
	for (const name of ["message_end", "turn_end", "agent_end", "session_compact", "session_tree"] as const) {
		pi.on(name, async (_e: unknown, c: ExtensionContext) => {
			if (c.mode !== "tui") return;
			refreshUsage();
		});
	}
	pi.on("agent_settled", async (_e, c) => {
		if (c.mode !== "tui") return;
		refreshUsage();
		refreshModel();
		void refreshGit();
	});
	pi.on("tool_execution_end", async (_e, c) => {
		if (c.mode !== "tui") return;
		void refreshGit();
	});
	pi.on("user_bash", async (_e, c) => {
		if (c.mode !== "tui") return;
		later(() => void refreshGit(), 1500);
		later(() => void refreshGit(), 6000);
	});

	// Chips become real images and full text for the model.
	pi.on("input", async (event, c) => {
		const readableRestored = fromReadable(event.text, icons);
		const tokens = findTokens(readableRestored);
		if (tokens.length === 0) return { action: "continue" };
		const draft = readableRestored;
		if (tokens.some((t) => t.attachment.kind === "image") && c.model && Array.isArray(c.model.input) && !c.model.input.includes("image")) {
			if (c.hasUI) {
				const current = editor?.getText() ?? "";
				c.ui.setEditorText([draft, current].filter((t) => t.trim()).join("\n\n"));
				c.ui.notify("The current model does not accept images. Your message was put back in the editor; switch models or remove the image chips.", "warning");
			}
			return { action: "handled" };
		}
		const expanded = expandForModel(draft, (event.images?.length ?? 0) + 1);
		rememberSubmitted(expanded.text.trim(), draft.trim());
		for (const { att, expansion } of expanded.pastes) {
			const record = makeRecord(expansion, att.n, `${att.text.split("\n").length > 1 ? `+${att.text.split("\n").length} lines` : `${att.text.length} chars`}`);
			records.push(record);
			try {
				pi.appendEntry(PASTE_ENTRY, record);
			} catch {
				/* display only */
			}
		}
		mdCache.clear();
		return { action: "transform", text: expanded.text, images: [...(event.images ?? []), ...expanded.images] };
	});

	// Display only: the transcript shows chips, the session keeps the text.
	pi.registerMarkdownTransformer(
		(markdown, info) => {
			if (info.messageType !== "user") return markdown;
			if (records.length === 0 && !markdown.includes("[Image #")) return markdown;
			const cached = mdCache.get(markdown);
			if (cached !== undefined) return cached;
			const mode = colorMode();
			let restore = "\x1b[39m";
			try {
				restore = theme()?.getFgAnsi("userMessageText" as never) ?? restore;
			} catch {
				/* default foreground */
			}
			const chip = (kind: "image" | "paste", n: number, label: string) =>
				`\x1b[1m${fgSgr(chipColor(kind, n), mode)}${label}\x1b[22m${restore}`;
			const out = collapseMessage(markdown, records, {
				paste: (n, caption) => chip("paste", n, `${icons.pasteChip} #${n} ${caption}`),
				image: (n) => chip("image", n, `${icons.imageChip} #${n}`),
			});
			mdCache.set(markdown, out);
			return out;
		},
		{ messageTypes: ["user"] },
	);

	pi.registerCommand("chatbox", {
		description: "Turn the omp-style chatbox on or off (/chatbox on|off)",
		getArgumentCompletions: (prefix: string) =>
			["on", "off"].filter((v) => v.startsWith(prefix)).map((v) => ({ value: v, label: v })),
		handler: async (args, c) => {
			if (c.mode !== "tui") {
				c.ui.notify("/chatbox works in the interactive TUI only", "warning");
				return;
			}
			ctx = c;
			// Text after on/off (a draft below the command) goes back into the editor.
			const m = /^\s*(\S*)\s?([\s\S]*)$/.exec(args) ?? ["", "", ""];
			const arg = m[1]!.toLowerCase();
			const rest = m[2]!;
			const state = globalState();
			const want = arg === "on" ? true : arg === "off" ? false : arg === "" ? !state.enabled : undefined;
			if (want === undefined) {
				c.ui.notify("Usage: /chatbox on|off", "warning");
				return;
			}
			const keepDraft = () => {
				if (rest.trim() && !c.ui.getEditorText().trim()) {
					globalState().stash = undefined;
					c.ui.setEditorText(rest);
				} else restoreStash(c, !globalState().enabled);
			};
			if (want === state.enabled && (want ? editor !== undefined : editor === undefined)) {
				keepDraft();
				c.ui.notify(`Chatbox is already ${want ? "on" : "off"}`, "info");
				return;
			}
			state.enabled = want;
			if (want) install(c);
			else uninstall(c);
			keepDraft();
			c.ui.notify(`Chatbox ${want ? "on" : "off"}`, "info");
		},
	});
}
