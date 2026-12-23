import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import {
	addImage,
	addPaste,
	encodeToken,
	expandForModel,
	expandToPlain,
	findTokens,
	fromReadable,
	nextNumber,
	normalizeTokens,
	resetRegistryForTests,
	restoreSubmitted,
	rememberSubmitted,
	toReadable,
} from "../src/attachments.ts";
import { renderCards, type CardsHost } from "../src/cards.ts";
import { parseConfig } from "../src/config.ts";
import { parseGitStatus } from "../src/git.ts";
import { ASCII, NERD } from "../src/icons.ts";
import { classifyPaste, splitPathCandidates } from "../src/paste.ts";
import {
	type BarState,
	clampStart,
	formatPercent,
	formatWindow,
	type Paint,
	renderGauge,
	renderTopBorder,
	shortModelName,
} from "../src/statusbar.ts";
import { chipColor } from "../src/style.ts";
import { Thumbnails } from "../src/thumbs.ts";
import { collapseMessage, makeRecord, stripImageNotes } from "../src/transcript.ts";
import { stripAnsi } from "./helpers.ts";

const LIMITS = { chipLines: 10, chipChars: 1000, menuLines: 100, autoFileLines: 2000 };
const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}`).join("\n");

test("paste thresholds", () => {
	assert.equal(classifyPaste("hello", LIMITS), "text");
	assert.equal(classifyPaste(lines(10), LIMITS), "text");
	assert.equal(classifyPaste("x".repeat(1000), LIMITS), "text");
	assert.equal(classifyPaste(lines(11), LIMITS), "chip");
	assert.equal(classifyPaste("x".repeat(1001), LIMITS), "chip");
	assert.equal(classifyPaste(lines(99), LIMITS), "chip");
	assert.equal(classifyPaste(lines(100), LIMITS), "menu");
	assert.equal(classifyPaste(lines(2000), LIMITS), "menu");
	assert.equal(classifyPaste(lines(2001), LIMITS), "file");
	assert.equal(classifyPaste(lines(145), { ...LIMITS, menuLines: 0 }), "chip", "menu off");
	assert.equal(classifyPaste(lines(2500), { ...LIMITS, autoFileLines: 0 }), "menu", "auto file off");
	assert.equal(classifyPaste(lines(2500), { ...LIMITS, autoFileLines: 0, menuLines: 0 }), "chip");
});

test("path candidates: quotes, escaped spaces, several files", () => {
	assert.deepEqual(splitPathCandidates("/a/My\\ Shot.png"), ["/a/My Shot.png"]);
	assert.deepEqual(splitPathCandidates("'/a/b c.png' /d/e.jpg"), ["/a/b c.png", "/d/e.jpg"]);
	assert.deepEqual(splitPathCandidates("/x.png\n/y.png"), ["/x.png", "/y.png"]);
});

test("tokens: unique ids, widths match labels in both icon sets", () => {
	resetRegistryForTests();
	for (const icons of [NERD, ASCII]) {
		for (const n of [1, 9, 10, 123]) {
			const att = addPaste({ n, text: "t", wrapped: false });
			const token = encodeToken(att, icons);
			assert.equal(visibleWidth(token), visibleWidth(`${icons.pasteChip} #${n}`));
			assert.equal(findTokens(`a${token}b`)[0]?.attachment.uid, att.uid);
		}
	}
	const a = addPaste({ n: 1, text: "a", wrapped: false });
	const b = addPaste({ n: 1, text: "b", wrapped: false });
	assert.notEqual(encodeToken(a, NERD), encodeToken(b, NERD), "same number, different ids");
	const nerd = encodeToken(a, NERD);
	assert.equal(normalizeTokens(nerd, ASCII), encodeToken(a, ASCII));
});

test("expansion for the model: [Image #N] in attachment order, pastes inline or wrapped", () => {
	resetRegistryForTests();
	const img1 = addImage({ n: 1, path: "/a.png", mimeType: "image/png", data: "AAA" });
	const img2 = addImage({ n: 2, path: "/b.png", mimeType: "image/png", data: "BBB" });
	const inline = addPaste({ n: 1, text: "line1\nline2", wrapped: false });
	const wrapped = addPaste({ n: 2, text: "body", wrapped: true });
	const t = (x: Parameters<typeof encodeToken>[0]) => encodeToken(x, NERD);
	const draft = `see ${t(img2)} and ${t(img1)}: ${t(inline)} ${t(wrapped)}`;
	const out = expandForModel(draft);
	assert.equal(out.text, `see [Image #1] and [Image #2]: line1\nline2 <attachment id="2">\nbody\n</attachment>`);
	assert.deepEqual(
		out.images.map((i) => i.data),
		["BBB", "AAA"],
		"images in the order of their chips",
	);
	assert.equal(expandForModel(t(img1), 3).text, "[Image #3]", "after images already attached");
	assert.equal(expandToPlain(draft), "see /b.png and /a.png: line1\nline2 body");
	assert.equal(nextNumber(draft, "image"), 3);
	assert.equal(nextNumber(draft, "paste"), 3);
});

test("queued messages pulled back get their chips again", () => {
	resetRegistryForTests();
	const img = addImage({ n: 1, path: "/a.png", mimeType: "image/png", data: "AAA" });
	const draft = `look ${encodeToken(img, NERD)}`;
	const sent = expandForModel(draft).text;
	rememberSubmitted(sent, draft);
	assert.equal(restoreSubmitted(`${sent}\n\nnew draft`), `${draft}\n\nnew draft`);
});

test("readable labels", () => {
	resetRegistryForTests();
	const img = addImage({ n: 1, path: "/a.png", mimeType: "image/png", data: "AAA" });
	const p = addPaste({ n: 1, text: "x".repeat(40), wrapped: false });
	const draft = `${encodeToken(img, NERD)} ${encodeToken(p, NERD)}`;
	const readable = toReadable(draft);
	assert.equal(readable, "[image #1] [pasted text #1 40 chars]");
	assert.equal(fromReadable(readable, NERD), draft);
});

const paint: Paint = {
	fg: (_t, s) => `\x1b[38;5;1m${s}\x1b[39m`,
	border: (s) => `\x1b[38;5;2m${s}\x1b[39m`,
	bandBg: "\x1b[48;5;0m",
	bandFg: "\x1b[38;5;0m",
};

const fullState = (): BarState => ({
	modelName: "Opus 5.6",
	thinking: "medium",
	path: "~/Library/Mobile Documents/Code - Projects/my-app",
	git: { branch: "feature/frontend/new-settings-page", staged: 0, unstaged: 1, untracked: 2 },
	subscription: false,
	cost: 0.42,
	percent: 2,
	window: 1_000_000,
	autoCompact: true,
});
const SEGMENTS = ["pi", "model", "path", "git", "billing"] as const;

test("bar: every width from 1 to 260 fits exactly", () => {
	for (const icons of [NERD, ASCII]) {
		for (let w = 1; w <= 260; w++) {
			const row = renderTopBorder(fullState(), icons, paint, w, { segments: [...SEGMENTS] });
			assert.equal(visibleWidth(row), w, `width ${w}`);
			const scrolled = renderTopBorder(fullState(), icons, paint, w, { segments: [...SEGMENTS], scrollHint: "↑ 12 more" });
			assert.ok(visibleWidth(scrolled) <= w, `scrolled ${w}`);
		}
	}
});

test("bar: shortens folder, then billing, git counts, branch", () => {
	const plain = (w: number) => stripAnsi(renderTopBorder(fullState(), NERD, paint, w, { segments: [...SEGMENTS] }));
	const wide = plain(200);
	assert.ok(wide.includes("Opus 5.6"));
	assert.ok(wide.includes("$0.42"));
	assert.ok(wide.includes("*1 ?2"));
	assert.ok(wide.includes("…"), "folder over 40 columns is cut from the left");
	assert.ok(wide.includes("2%"));
	assert.ok(wide.includes("1M"));
	assert.ok(wide.includes(NERD.autoCompact));
	assert.ok(wide.startsWith("╭──"));
	assert.ok(wide.endsWith("──╮"));
	const order: string[] = [];
	let had = { folder: true, billing: true, counts: true, branch: true };
	let lastPathLen = Infinity;
	for (let w = 200; w >= 40; w--) {
		const row = plain(w);
		const pathMatch = new RegExp(`${NERD.folder} (\\S[^${NERD.sep}]*?) ${NERD.sep}`).exec(row);
		const pathLen = pathMatch ? pathMatch[1]!.length : 0;
		if (pathLen < lastPathLen && pathLen > 0 && !order.includes("folder")) order.push("folder");
		lastPathLen = pathLen;
		const now = {
			folder: pathLen > 0,
			billing: row.includes("$0.42"),
			counts: row.includes("*1"),
			branch: row.includes("feature/"),
		};
		for (const k of ["billing", "counts", "branch"] as const) if (had[k] && !now[k]) order.push(k);
		had = now;
	}
	assert.deepEqual(order.slice(0, 4), ["folder", "billing", "counts", "branch"]);
});

test("bar: subscription icon, unknown percent, no git outside a repo", () => {
	const s = { ...fullState(), subscription: true, percent: null, git: undefined, autoCompact: undefined };
	const row = stripAnsi(renderTopBorder(s, NERD, paint, 200, { segments: [...SEGMENTS] }));
	assert.ok(row.includes(NERD.subscription));
	assert.ok(!row.includes("$"));
	assert.ok(row.includes("?"));
	assert.ok(!row.includes(NERD.branch));
	assert.ok(!row.includes(NERD.autoCompact), "auto-compact unknown: no icon");
});

test("gauge: lit part, percentage, window at the right, exact width", () => {
	for (let w = 1; w < 80; w++) {
		for (const percent of [0, 2, 50, 99, 130, null]) {
			const g = renderGauge({ ...fullState(), percent }, NERD, paint, w);
			assert.equal(visibleWidth(g), w, `gauge ${w} ${percent}`);
		}
	}
	const g = stripAnsi(renderGauge(fullState(), NERD, paint, 30));
	assert.ok(g.startsWith("─2%"));
	assert.ok(g.endsWith("1M─"));
});

test("formatters", () => {
	assert.equal(shortModelName("Claude Opus 5.6", "x"), "Opus 5.6");
	assert.equal(shortModelName(undefined, "claude-opus-5-6"), "Opus 5.6");
	assert.equal(shortModelName(undefined, "gpt-5"), "gpt-5");
	assert.equal(formatWindow(1_000_000), "1M");
	assert.equal(formatWindow(200_000), "200k");
	assert.equal(formatWindow(1_500_000), "1.5M");
	assert.equal(formatPercent(null), "?");
	assert.equal(formatPercent(0.4), "0.4%");
	assert.equal(formatPercent(42.6), "43%");
	assert.equal(clampStart("abcdefghij", 5), "…ghij");
	assert.equal(visibleWidth(clampStart("~/Projects/my-app", 12)), 12);
});

test("chip colors follow omp: image 1 first, paste 1 fourth", () => {
	assert.equal(chipColor("image", 1), "#ffb366");
	assert.equal(chipColor("image", 2), "#7dcfff");
	assert.equal(chipColor("paste", 1), "#69dc9e");
	assert.equal(chipColor("paste", 4), "#ffb366");
});

const cardsHost: CardsHost = {
	attachments: () => [],
	icons: () => NERD,
	colorMode: () => "truecolor",
	fg: (_t, s) => s,
	tui: () => undefined,
	thumbnails: new Thumbnails(),
};

test("cards: 12x4 interior, side by side, +N when they do not fit", () => {
	resetRegistryForTests();
	const p = addPaste({ n: 1, text: "# Task: port\n\tFork https://x\n" + lines(143), wrapped: false });
	const i = addImage({ n: 1, path: "/a.png", mimeType: "image/png", data: "", width: 901, height: 200 });
	let rows = renderCards([p, i], cardsHost, 100);
	assert.equal(rows.length, 7);
	for (const r of rows.slice(0, 6)) assert.equal(visibleWidth(r), 30);
	const plain = rows.map(stripAnsi);
	assert.ok(plain[0]!.includes(`${NERD.pasteChip} #1`));
	assert.ok(plain[5]!.includes("+145 lines"));
	assert.ok(plain[5]!.includes("901x200"));
	assert.ok(plain[1]!.startsWith("│# Task: port│"));
	const many = Array.from({ length: 8 }, (_, k) => addPaste({ n: k + 1, text: "abc", wrapped: false }));
	rows = renderCards(many, cardsHost, 60);
	for (const r of rows) assert.ok(visibleWidth(r) <= 60);
	assert.ok(rows.map(stripAnsi).join("\n").includes("+5"));
	for (let w = 1; w < 40; w++) for (const r of renderCards(many, cardsHost, w)) assert.ok(visibleWidth(r) <= w, `cards ${w}`);
});

test("transcript: pastes collapse to chips, images to image chips", () => {
	const paste = lines(145);
	const wrapped = `<attachment id="2">\n${lines(20)}\n</attachment>`;
	const md = `Here: ${paste}\nand ${wrapped} see [Image #1]`;
	const records = [makeRecord(paste, 1, "+145 lines"), makeRecord(wrapped, 2, "+20 lines")];
	const out = collapseMessage(md, records, {
		paste: (n, c) => `<P${n} ${c}>`,
		image: (n) => `<I${n}>`,
	});
	assert.equal(out, "Here: <P1 +145 lines>\nand <P2 +20 lines> see <I1>");
	const same = lines(30);
	const both = `${same} then <attachment id="2">\n${same}\n</attachment>`;
	const twice = [makeRecord(same, 1, "+30 lines"), makeRecord(`<attachment id="2">\n${same}\n</attachment>`, 2, "+30 lines")];
	assert.equal(
		collapseMessage(both, twice, { paste: (n) => `<P${n}>`, image: (n) => `<I${n}>` }),
		"<P1> then <P2>",
		"a wrapped copy of an inline paste collapses as the wrapped chip",
	);
	assert.equal(collapseMessage("unrelated", records, { paste: () => "", image: () => "" }), "unrelated");
});

test("transcript: pi's trailing image resize notes are hidden, look-alikes are kept", () => {
	const note = "[Image: original 2746x1682, displayed at 2000x1225. Multiply coordinates by 1.37 to map to original image.]";
	const conv = "[Image converted from image/bmp to image/png.]";
	assert.equal(stripImageNotes(`[Image #1] What about this?\n\n${note}`), "[Image #1] What about this?");
	assert.equal(stripImageNotes(`[Image #1] a [Image #2]\n\n${conv}\n${note}\n${note}\n`), "[Image #1] a [Image #2]");
	// No image chips: user text, kept.
	assert.equal(stripImageNotes(`hi\n\n${note}`), `hi\n\n${note}`);
	// Not trailing, not its own block, or mixed with other text: kept.
	assert.equal(stripImageNotes(`[Image #1]\n\n${note}\n\nmore`), `[Image #1]\n\n${note}\n\nmore`);
	assert.equal(stripImageNotes(`[Image #1] ${note}`), `[Image #1] ${note}`);
	assert.equal(stripImageNotes(`[Image #1]\n\nsee\n${note}`), `[Image #1]\n\nsee\n${note}`);
	// More notes than one image can produce: kept.
	assert.equal(stripImageNotes(`[Image #1]\n\n${note}\n${note}\n${note}`), `[Image #1]\n\n${note}\n${note}\n${note}`);
});

test("config: defaults, valid overrides, warnings", () => {
	assert.equal(parseConfig(undefined).config.menuLines, 100);
	const { config, warnings } = parseConfig({ icons: "ascii", bandColor: "#000000", menuLines: 0, segments: ["model", "git"], bogus: 1 });
	assert.equal(config.icons, "ascii");
	assert.equal(config.menuLines, 0);
	assert.deepEqual(config.segments, ["model", "git"]);
	assert.equal(warnings.length, 0);
	assert.equal(parseConfig({ bandColor: "black", icons: "emoji" }).warnings.length, 2);
});

test("git status parsing", () => {
	const out = [
		"# branch.oid abc1234def",
		"# branch.head feature/new-page",
		"1 M. N... 100644 100644 100644 a b staged.ts",
		"1 .M N... 100644 100644 100644 a b unstaged.ts",
		"1 MM N... 100644 100644 100644 a b both.ts",
		"? new1.ts",
		"? new2.ts",
	].join("\n");
	assert.deepEqual(parseGitStatus(out), { branch: "feature/new-page", staged: 2, unstaged: 2, untracked: 2 });
	assert.equal(parseGitStatus("# branch.oid abcdef123\n# branch.head (detached)").branch, "abcdef1");
});
