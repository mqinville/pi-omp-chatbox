import type { GitState } from "./statusbar.ts";

/** Parse `git status --porcelain=v2 --branch` output. */
export function parseGitStatus(output: string): GitState {
	const state: GitState = { staged: 0, unstaged: 0, untracked: 0 };
	let oid: string | undefined;
	for (const line of output.split("\n")) {
		if (line.startsWith("# branch.head ")) {
			const head = line.slice("# branch.head ".length).trim();
			if (head && head !== "(detached)") state.branch = head;
		} else if (line.startsWith("# branch.oid ")) {
			oid = line.slice("# branch.oid ".length).trim();
		} else if (line.startsWith("1 ") || line.startsWith("2 ")) {
			const xy = line.slice(2, 4);
			if (xy[0] && xy[0] !== ".") state.staged++;
			if (xy[1] && xy[1] !== ".") state.unstaged++;
		} else if (line.startsWith("u ")) {
			state.unstaged++;
		} else if (line.startsWith("? ")) {
			state.untracked++;
		}
	}
	if (!state.branch && oid && oid !== "(initial)") state.branch = oid.slice(0, 7);
	return state;
}
