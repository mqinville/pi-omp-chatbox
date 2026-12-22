import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { test } from "node:test";
import { CURSOR_MARKER, visibleWidth } from "@earendil-works/pi-tui";
import { addPaste, encodeToken, findTokens, resetRegistryForTests } from "../src/attachments.ts";
import { NERD } from "../src/icons.ts";
import { KEY, makeEditor, makeHost, paste, stripAnsi } from "./helpers.ts";

function chipEditor(before = "ab ", after = " cd") {
	resetRegistryForTests();
	const editor = makeEditor();
	const att = addPaste({ n: 1, text: "x\n".repeat(20), wrapped: false });
	const token = encodeToken(att, NERD);
	editor.setText(before + token + after);
	return { editor, token, att };
}

/** A real PNG file of `w`×`h` pixels. */
export function pngFile(w = 3, h = 2): string {
	const crcTable = Array.from({ length: 256 }, (_, n) => {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		return c >>> 0;
	});
	const crc = (buf: Buffer) => {
		let c = 0xffffffff;
		for (const b of buf) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8);
		return (c ^ 0xffffffff) >>> 0;
	};
	const chunk = (type: string, data: Buffer) => {
		const len = Buffer.alloc(4);
		len.writeUInt32BE(data.length);
		const td = Buffer.concat([Buffer.from(type), data]);
		const c = Buffer.alloc(4);
		c.writeUInt32BE(crc(td));
		return Buffer.concat([len, td, c]);
	};
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(w, 0);
	ihdr.writeUInt32BE(h, 4);
	ihdr[8] = 8;
	ihdr[9] = 2;
	const raw = Buffer.alloc((w * 3 + 1) * h);
	const file = join(mkdtempSync(join(tmpdir(), "omp-chatbox-test-")), "shot.png");
	writeFileSync(
		file,
		Buffer.concat([
			Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
			chunk("IHDR", ihdr),
			chunk("IDAT", deflateSync(raw)),
			chunk("IEND", Buffer.alloc(0)),
		]),
	);
	return file;
}

test("spike: cursor moves over a chip as one character", () => {
	const { editor, token } = chipEditor();
	editor.handleInput(KEY.end);
	editor.handleInput(KEY.left);
	editor.handleInput(KEY.left);
	editor.handleInput(KEY.left);
	assert.equal(editor.getCursor().col, 3 + token.length, "after the chip");
	editor.handleInput(KEY.left);
	assert.equal(editor.getCursor().col, 3, "one step crosses the whole chip");
	editor.handleInput(KEY.right);
	assert.equal(editor.getCursor().col, 3 + token.length);
});

test("spike: Backspace and Delete remove the whole chip, undo brings it back", () => {
	const { editor, token } = chipEditor();
	const original = editor.getText();
	editor.handleInput(KEY.home);
	for (let i = 0; i < 4; i++) editor.handleInput(KEY.right);
	assert.equal(editor.getCursor().col, 3 + token.length);
	editor.handleInput(KEY.backspace);
	assert.equal(editor.getText(), "ab  cd");
	assert.equal(findTokens(editor.getText()).length, 0);
	editor.handleInput(KEY.undo);
	assert.equal(editor.getText(), original);
	editor.handleInput(KEY.home);
	for (let i = 0; i < 3; i++) editor.handleInput(KEY.right);
	editor.handleInput(KEY.delete);
	assert.equal(editor.getText(), "ab  cd");
	editor.handleInput(KEY.undo);
	assert.equal(editor.getText(), original);
});

test("spike: word movement and Ctrl+W treat the chip as one word", () => {
	const { editor, token } = chipEditor("hello ", " world");
	editor.handleInput(KEY.home);
	editor.handleInput(KEY.wordRight);
	assert.equal(editor.getCursor().col, 5);
	editor.handleInput(KEY.wordRight);
	assert.equal(editor.getCursor().col, 6 + token.length, "skips exactly the chip");
	editor.handleInput(KEY.wordLeft);
	assert.equal(editor.getCursor().col, 6);
	editor.handleInput(KEY.wordRight);
	editor.handleInput(KEY.deleteWord);
	assert.equal(editor.getText(), "hello  world");
});

test("spike: wrapping never splits a chip and lines fit the width", () => {
	const { editor, token } = chipEditor("x".repeat(30) + " ", " tail");
	for (const width of [20, 40, 60, 100, 200]) {
		const lines = editor.render(width);
		for (const l of lines) assert.ok(visibleWidth(l) <= width, `line wider than ${width}: ${visibleWidth(l)}`);
		const text = lines.map(stripAnsi).join("\n");
		assert.ok(!text.includes(token), "the raw token is never shown");
		assert.ok(text.includes(`${NERD.pasteChip} #1`), `label shown at ${width}`);
	}
});

test("spike: the displayed label is exactly as wide as the stored token", () => {
	const { token } = chipEditor();
	assert.equal(visibleWidth(token), visibleWidth(`${NERD.pasteChip} #1`));
});

test("spike: a mouse click on the chip puts the cursor before it", () => {
	const { editor } = chipEditor();
	editor.focused = true;
	editor.render(60);
	// Text starts after "│  " (3 columns); "ab " is 3 columns; the chip follows.
	const res = editor.handleMouse({ type: "click", button: "left", x: 3 + 4, y: 1, width: 60, height: 2 } as never);
	assert.ok(res?.handled);
	assert.equal(editor.getCursor().col, 3);
	editor.handleMouse({ type: "click", button: "left", x: 3 + 1, y: 1, width: 60, height: 2 } as never);
	assert.equal(editor.getCursor().col, 1);
});

test("box: empty prompt is two rows, keeps the cursor marker, rounded corners", () => {
	resetRegistryForTests();
	const editor = makeEditor();
	editor.focused = true;
	for (const width of [60, 100, 200]) {
		const lines = editor.render(width);
		assert.equal(lines.length, 2);
		assert.ok(lines[0]!.startsWith("╭"));
		assert.ok(lines[1]!.startsWith("╰─ "));
		assert.ok(stripAnsi(lines[1]!).endsWith(" ─╯"));
		assert.ok(lines[1]!.includes(CURSOR_MARKER));
		for (const l of lines) assert.equal(visibleWidth(l), width);
	}
});

test("box: multi-line text has side borders, last row merged; scrolling shows hints", () => {
	resetRegistryForTests();
	const editor = makeEditor(makeHost(), 20);
	editor.setText("one\ntwo");
	let lines = editor.render(60).map(stripAnsi);
	assert.equal(lines.length, 3);
	assert.ok(lines[1]!.startsWith("│  one"));
	assert.ok(lines[2]!.startsWith("╰─ two"));
	editor.setText(Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n"));
	const raw = editor.render(60);
	for (const l of raw) assert.ok(visibleWidth(l) <= 60);
	for (let i = 0; i < 10; i++) editor.handleInput("\x1b[5~");
	lines = editor.render(60).map(stripAnsi);
	assert.ok(lines.at(-1)!.includes("↓") && lines.at(-1)!.includes("more"), "bottom hint visible");
});

test("paste: thresholds", () => {
	resetRegistryForTests();
	const host = makeHost();
	const editor = makeEditor(host);
	editor.handleInput(paste("short text"));
	assert.equal(editor.getText(), "short text");
	editor.setText("");
	editor.handleInput(paste(Array.from({ length: 50 }, (_, i) => `l${i}`).join("\n")));
	assert.equal(findTokens(editor.getText()).length, 1, "50 lines become a chip");
	editor.setText("");
	editor.handleInput(paste(Array.from({ length: 145 }, (_, i) => `l${i}`).join("\n")));
	assert.equal(host.menus.length, 1, "145 lines open the menu");
	assert.equal(editor.getText(), "", "nothing inserted before the choice");
	editor.handleInput(paste(Array.from({ length: 2500 }, (_, i) => `l${i}`).join("\n")));
	assert.ok(editor.getText().includes("/tmp/paste-1.md"), "2500 lines go to a file");
	assert.ok(host.notes.some((n) => n.includes("/tmp/paste-1.md")), "with a notice");
	editor.setText("");
	editor.handleInput(paste("y".repeat(1500)));
	assert.equal(findTokens(editor.getText()).length, 1, "a long single line becomes a chip");
});

test("paste: split bracketed paste across several input chunks", () => {
	resetRegistryForTests();
	const editor = makeEditor();
	const body = Array.from({ length: 20 }, (_, i) => `row ${i}`).join("\n");
	editor.handleInput(`hi \x1b[200~${body.slice(0, 30)}`);
	editor.handleInput(body.slice(30));
	editor.handleInput("\x1b[201~!");
	const tokens = findTokens(editor.getText());
	assert.equal(tokens.length, 1);
	assert.ok(editor.getText().startsWith("hi "));
	assert.ok(editor.getText().endsWith("!"));
});

test("images: a pasted image path becomes a chip, pi's clipboard path too", () => {
	resetRegistryForTests();
	const editor = makeEditor();
	const file = pngFile(901, 200);
	editor.handleInput(paste(file));
	let tokens = findTokens(editor.getText());
	assert.equal(tokens.length, 1);
	assert.equal(tokens[0]!.attachment.kind, "image");
	assert.equal((tokens[0]!.attachment as { width?: number }).width, 901);
	// pi's image-paste handler inserts the temp file path through insertTextAtCursor.
	editor.insertTextAtCursor(file);
	tokens = findTokens(editor.getText());
	assert.equal(tokens.length, 2);
	assert.deepEqual(
		tokens.map((t) => t.attachment.n),
		[1, 2],
	);
	assert.ok(!editor.getText().includes(file), "never a temp path in the prompt");
});

test("images: model without image input keeps the draft and warns", () => {
	resetRegistryForTests();
	const host = makeHost({ modelAcceptsImages: () => false });
	let submitted: string | undefined;
	const editor = makeEditor(host);
	editor.onSubmit = (t) => {
		submitted = t;
	};
	editor.handleInput(paste(pngFile()));
	const draft = editor.getText();
	editor.handleInput(KEY.enter);
	assert.equal(submitted, undefined);
	assert.equal(editor.getText(), draft);
	assert.ok(host.notes.some((n) => n.includes("does not accept images")));
});

test("bash and built-in commands get paths instead of chips", () => {
	resetRegistryForTests();
	const editor = makeEditor();
	let submitted = "";
	editor.onSubmit = (t) => {
		submitted = t;
	};
	const file = pngFile();
	editor.setText("!open ");
	editor.handleInput(KEY.end);
	editor.handleInput(paste(file));
	editor.handleInput(KEY.enter);
	assert.equal(submitted, `!open ${file}`);
});

test("readable export round-trips chips (Ctrl+G, editor swaps)", () => {
	const { editor } = chipEditor("see ", " please");
	const exported = editor.getExpandedText();
	assert.equal(exported, "see [pasted text #1 +21 lines] please");
	editor.setText("");
	editor.setText(exported);
	assert.equal(findTokens(editor.getText()).length, 1);
	editor.plainExport = true;
	assert.equal(editor.getExpandedText(), `see ${"x\n".repeat(20)} please`);
});

test("/reload keeps the draft: lines below the command, or the draft a history recall replaced", () => {
	resetRegistryForTests();
	const host = makeHost();
	const editor = makeEditor(host);
	let submitted = "";
	editor.onSubmit = (t) => {
		submitted = t;
	};
	const { token } = (() => {
		const att = addPaste({ n: 1, text: "p\n".repeat(30), wrapped: false });
		return { token: encodeToken(att, NERD) };
	})();
	editor.setText(`/reload\nmy draft ${token}`);
	editor.handleInput(KEY.enter);
	assert.equal(submitted, "/reload");
	assert.equal(host.stashed.at(-1), `my draft ${token}`);
	editor.addToHistory("/reload");
	editor.handleInput("draft two");
	editor.handleInput(KEY.home);
	editor.handleInput("\x1b[A"); // up: recall /reload from history
	assert.equal(editor.getText(), "/reload");
	editor.handleInput(KEY.enter);
	assert.equal(host.stashed.at(-1), "draft two");
});
