/**
 * The status bar drawn in the chatbox's top border: a dark band of powerline
 * segments, then the context gauge. Layout follows oh-my-pi's `box` shape and
 * `ui/styles/status/top.ts` (MIT, see LICENSE).
 */
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { SegmentId } from "./config.ts";
import type { IconSet } from "./icons.ts";

export interface GitState {
	branch?: string;
	staged: number;
	unstaged: number;
	untracked: number;
}

export interface BarState {
	modelName?: string;
	/** Thinking level, or undefined when the model does not reason. */
	thinking?: string;
	/** Folder as shown (home shortened to ~). */
	path: string;
	/** Undefined outside a git repository. */
	git?: GitState;
	/** Subscription login (true), pay per token (false). */
	subscription: boolean;
	cost: number;
	/** Context share used, null while unknown. */
	percent: number | null;
	window: number;
	/** Auto-compact on (true), off (false), unknown (undefined). */
	autoCompact?: boolean;
}

export interface Paint {
	/** Theme foreground for a token. Must reset only the foreground. */
	fg(token: string, text: string): string;
	/** The editor's border color. */
	border(text: string): string;
	/** SGR opening the band background. */
	readonly bandBg: string;
	/** SGR setting the foreground to the band color (for the pointed end). */
	readonly bandFg: string;
}

const LEFT = "╭──";
const RIGHT = "──╮";
const RULE = "─";
const BG_RESET = "\x1b[49m";
/** Shortest folder label kept before the folder segment is dropped. */
const MIN_PATH = 8;
/** Default cap on the folder label, cut from the left. */
export const MAX_PATH = 40;

/** Cut `text` from the left to `width` cells, marking the cut with `…`. */
export function clampStart(text: string, width: number): string {
	if (visibleWidth(text) <= width) return text;
	if (width <= 0) return "";
	if (width === 1) return "…";
	const chars = [...text];
	let out = "";
	let used = 1;
	for (let i = chars.length - 1; i >= 0; i--) {
		const w = visibleWidth(chars[i]!);
		if (used + w > width) break;
		out = chars[i] + out;
		used += w;
	}
	return `…${out}`;
}

export function displayPath(cwd: string, home: string | undefined): string {
	if (home && (cwd === home || cwd.startsWith(home.endsWith("/") ? home : `${home}/`))) {
		return `~${cwd.slice(home.length)}`;
	}
	return cwd;
}

/** `Opus 5.6` from `Claude Opus 5.6`, or from the id `claude-opus-5-6`. */
export function shortModelName(name: string | undefined, id: string | undefined): string {
	const raw = (name && name.trim()) || "";
	if (raw) return raw.replace(/^Claude\s+/i, "").replace(/[\r\n\t]+/g, " ");
	if (!id) return "no model";
	const m = /^claude-([a-z]+)-(\d+)(?:-(\d+))?(?:-\d{8})?$/i.exec(id);
	if (m) return `${m[1]![0]!.toUpperCase()}${m[1]!.slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ""}`;
	return id;
}

export function formatWindow(tokens: number): string {
	if (tokens >= 1_000_000) {
		const m = tokens / 1_000_000;
		return `${m >= 10 || Number.isInteger(Math.round(m * 10) / 10) ? Math.round(m) : (Math.round(m * 10) / 10).toFixed(1)}M`;
	}
	if (tokens >= 1000) return `${Math.round(tokens / 1000)}k`;
	return String(Math.max(0, Math.round(tokens)));
}

export function formatPercent(percent: number | null): string {
	if (percent === null || !Number.isFinite(percent)) return "?";
	return `${percent > 0 && percent < 1 ? percent.toFixed(1) : Math.round(percent)}%`;
}

export function formatCost(cost: number): string {
	return `$${(Number.isFinite(cost) ? cost : 0).toFixed(2)}`;
}

interface Segment {
	readonly id: SegmentId;
	readonly text: string;
	readonly width: number;
}

/** The fitting knobs, applied in order while the band is too wide. */
interface FitState {
	pathWidth: number;
	billing: boolean;
	counts: boolean;
	branch: boolean;
	path: boolean;
	modelWidth: number;
	pi: boolean;
}

function gitCounts(git: GitState): string[] {
	const out: string[] = [];
	if (git.staged > 0) out.push(`+${git.staged}`);
	if (git.unstaged > 0) out.push(`*${git.unstaged}`);
	if (git.untracked > 0) out.push(`?${git.untracked}`);
	return out;
}

function buildSegments(state: BarState, order: readonly SegmentId[], icons: IconSet, paint: Paint, fit: FitState): Segment[] {
	const segs: Segment[] = [];
	const seg = (id: SegmentId, plain: string, text: string) => segs.push({ id, text, width: visibleWidth(plain) });
	for (const id of order) {
		switch (id) {
			case "pi":
				if (fit.pi) seg(id, icons.pi, paint.fg("muted", icons.pi));
				break;
			case "model": {
				const icon = state.thinking ? icons.thinking[state.thinking] : undefined;
				let name = shortModelName(state.modelName, undefined);
				if (visibleWidth(name) > fit.modelWidth) name = truncateToWidth(name, Math.max(1, fit.modelWidth), "…");
				const plain = icon ? `${icon} ${name}` : name;
				seg(id, plain, paint.fg("text", plain));
				break;
			}
			case "path": {
				if (!fit.path) break;
				const label = clampStart(state.path, fit.pathWidth);
				const plain = `${icons.folder} ${label}`;
				seg(id, plain, paint.fg("accent", plain));
				break;
			}
			case "git": {
				const git = state.git;
				if (!git || !fit.branch) break;
				const counts = fit.counts ? gitCounts(git) : [];
				if (!git.branch && counts.length === 0) break;
				const head = git.branch ? `${icons.branch} ${git.branch}` : icons.branch;
				const plain = [head, ...counts].join(" ");
				seg(id, plain, paint.fg("text", plain));
				break;
			}
			case "billing": {
				if (!fit.billing) break;
				if (state.subscription) seg(id, icons.subscription, paint.fg("warning", icons.subscription));
				else {
					const cost = formatCost(state.cost);
					seg(id, cost, paint.fg("text", cost));
				}
				break;
			}
		}
	}
	return segs;
}

function bandWidth(segs: readonly Segment[], icons: IconSet): number {
	if (segs.length === 0) return 0;
	const sep = visibleWidth(icons.sep) + 2;
	// Leading and trailing space, the segments, the separators, the pointed end.
	return 2 + segs.reduce((n, s) => n + s.width, 0) + sep * (segs.length - 1) + visibleWidth(icons.bandEnd);
}

function paintBand(segs: readonly Segment[], icons: IconSet, paint: Paint): string {
	if (segs.length === 0) return "";
	const sep = ` ${paint.fg("muted", icons.sep)} `;
	return `${paint.bandBg} ${segs.map((s) => s.text).join(sep)} ${BG_RESET}${paint.bandFg}${icons.bandEnd}\x1b[39m`;
}

/** Labels of the gauge: the percentage (with the auto-compact icon) and the window. */
function gaugeLabels(state: BarState, icons: IconSet): { pct: string; win: string } {
	const pct = formatPercent(state.percent) + (state.autoCompact === true ? icons.autoCompact : "");
	const win = state.window > 0 ? formatWindow(state.window) : "";
	return { pct, win };
}

/** Cells the gauge needs to show its labels. */
export function gaugeMinWidth(state: BarState, icons: IconSet): number {
	const { pct, win } = gaugeLabels(state, icons);
	return visibleWidth(pct) + (win ? visibleWidth(win) + 1 : 0) + 3;
}

/**
 * The context gauge, `width` cells: a rule lit up to the share used, the
 * percentage at the end of the lit part, dim after it, the window at the right.
 */
export function renderGauge(state: BarState, icons: IconSet, paint: Paint, width: number): string {
	if (width <= 0) return "";
	const lit = (s: string) => paint.border(s);
	const dim = (s: string) => paint.fg("borderMuted", s);
	const label = (s: string) => paint.fg("muted", s);
	const { pct, win } = gaugeLabels(state, icons);
	const pctW = visibleWidth(pct);
	const winW = visibleWidth(win);
	const clamped = state.percent === null ? 0 : Math.min(100, Math.max(0, state.percent));
	const pctColor = (s: string) => (state.percent !== null && state.percent > 100 ? paint.fg("error", s) : lit(s));

	if (win && width >= pctW + winW + 3) {
		const windowStart = width - winW - 1;
		const scale = windowStart;
		const used = state.percent === null ? 0 : Math.min(scale, Math.max(1, Math.round((clamped / 100) * scale)));
		const pctStart = Math.max(state.percent === null ? 1 : 0, Math.min(used, scale - pctW - 1));
		const before = RULE.repeat(pctStart);
		const litBefore = Math.min(pctStart, used);
		const afterStart = pctStart + pctW;
		const litAfter = Math.max(0, used - afterStart);
		const rest = windowStart - afterStart;
		return (
			lit(before.slice(0, litBefore)) +
			dim(before.slice(litBefore)) +
			pctColor(pct) +
			lit(RULE.repeat(Math.min(litAfter, rest))) +
			dim(RULE.repeat(Math.max(0, rest - litAfter))) +
			label(win) +
			dim(RULE)
		);
	}
	if (width >= pctW + 2) {
		const used = state.percent === null ? 0 : Math.max(1, Math.round((clamped / 100) * (width - pctW)));
		const start = Math.min(used, width - pctW);
		return lit(RULE.repeat(start)) + pctColor(pct) + dim(RULE.repeat(width - start - pctW));
	}
	const used = Math.round((clamped / 100) * width);
	return lit(RULE.repeat(used)) + dim(RULE.repeat(width - used));
}

export interface TopBorderOptions {
	readonly segments: readonly SegmentId[];
	/** `↑ N more` while the text is scrolled. */
	readonly scrollHint?: string;
}

/**
 * The whole top border at `width` cells. The band shrinks in this order:
 * folder, billing, git counts, branch; then folder, model name and pi icon go,
 * then the gauge labels. Never wider than `width`.
 */
export function renderTopBorder(state: BarState, icons: IconSet, paint: Paint, width: number, opts: TopBorderOptions): string {
	if (width <= 0) return "";
	if (width < 2) return paint.border(RULE.repeat(width));
	if (width < LEFT.length + RIGHT.length + 1) {
		return paint.border(`╭${RULE.repeat(width - 2)}╮`);
	}
	const hint = opts.scrollHint ? ` ${opts.scrollHint} ` : "";
	const hintW = visibleWidth(hint);
	const inner = width - LEFT.length - RIGHT.length;
	const fit: FitState = {
		pathWidth: Math.min(MAX_PATH, visibleWidth(state.path)),
		billing: true,
		counts: true,
		branch: true,
		path: true,
		modelWidth: 64,
		pi: true,
	};
	let gaugeMin = gaugeMinWidth(state, icons);
	let segs = buildSegments(state, opts.segments, icons, paint, fit);
	const fits = () => bandWidth(segs, icons) + gaugeMin + hintW <= inner;
	const steps: (() => boolean)[] = [
		() => {
			const over = bandWidth(segs, icons) + gaugeMin + hintW - inner;
			if (!fit.path || fit.pathWidth <= MIN_PATH) return false;
			fit.pathWidth = Math.max(MIN_PATH, fit.pathWidth - over);
			return true;
		},
		() => (fit.billing ? !(fit.billing = false) : false),
		() => (fit.counts ? !(fit.counts = false) : false),
		() => (fit.branch ? !(fit.branch = false) : false),
		() => (fit.path ? !(fit.path = false) : false),
		() => {
			const over = bandWidth(segs, icons) + gaugeMin + hintW - inner;
			if (fit.modelWidth <= 4) return false;
			const current = Math.min(fit.modelWidth, visibleWidth(shortModelName(state.modelName, undefined)));
			fit.modelWidth = Math.max(4, current - over);
			return true;
		},
		() => (gaugeMin > 1 ? ((gaugeMin = 1), true) : false),
		() => (fit.pi ? !(fit.pi = false) : false),
	];
	for (const step of steps) {
		if (fits()) break;
		while (!fits() && step()) segs = buildSegments(state, opts.segments, icons, paint, fit);
	}
	if (!fits()) segs = [];
	const band = bandWidth(segs, icons);
	let hintText = hint;
	let gauge = inner - band - hintW;
	if (gauge < 0) {
		hintText = "";
		gauge = inner - band;
	}
	const row =
		paint.border(LEFT) +
		paintBand(segs, icons, paint) +
		renderGauge(state, icons, paint, Math.max(0, gauge)) +
		(hintText ? paint.border(hintText) : "") +
		paint.border(RIGHT);
	return visibleWidth(row) > width ? truncateToWidth(row, width, "") : row;
}
