# pi-omp-chatbox

An [oh-my-pi](https://github.com/can1357/oh-my-pi) style chatbox for [pi](https://pi.dev): one global extension that replaces pi's input editor.

```
╭── 󰵗  󰪡 Opus 5.6   …Projects/my-app   feature/new-page *1 ?2  󰙺 ─2%󰁨──────────1M──╮
│  first line of a longer message                                                     │
╰─ last line of the message  #1                                                      ─╯
```

- **A rounded box.** The last text row shares its line with the bottom corners, so an empty prompt is two rows. The border keeps pi's colors, so it still changes with the thinking level and in `!` bash mode. `↑ N more` and `↓ N more` stay visible while the text scrolls, and autocomplete still opens below the box.
- **A powerline status bar** in the top border: pi icon, thinking level and short model name, folder, git branch with staged `+N`, unstaged `*N` and untracked `?N` counts, and billing (the subscription icon, or the session cost). The rest of the border is the context gauge: lit up to the share used, with the percentage, the auto-compact icon, and the window size. On narrow terminals the bar shortens the folder, then drops billing, git counts and the branch.
- **Chips and cards.** Pasted images and large pastes become chips (`<icon> #1`) in the text. Each chip is one character for the cursor, Backspace, Delete, word movement, undo, wrapping and mouse clicks. Above the box, one card per chip shows a preview: the first lines of a paste, or a thumbnail of an image on terminals with Kitty graphics (the image icon elsewhere).
- **Images.** pi's image-paste key (Ctrl+V), a dropped or pasted image path (png, jpg, gif, webp) or a copied file all become chips. On submit the real images go with the message, and each chip becomes `[Image #N]` in attachment order. If the model cannot take images, your draft is kept and you get a warning. In `!` commands and commands that cannot carry images, chips become file paths.
- **Large pastes.**

  | Paste size | What happens |
  | --- | --- |
  | Up to 10 lines and 1,000 characters | Inserted as text |
  | Over that, under 100 lines | A chip |
  | 100 to 2,000 lines | A menu: wrapped block, local file, inline (default, also Esc), editable text |
  | Over 2,000 lines | Saved to `~/.pi/agent/pastes/<session-id>/paste-N.md`, its path inserted |

- **Transcript.** Sent pastes show as their chip (`<icon> #1 +145 lines`) and images as image chips, including after `/resume`. This is display only: the model and the session file keep the full text.
- **Footer.** pi's footer is replaced by one line of the statuses extensions set with `setStatus`. With none, it takes no rows.

It does nothing outside the interactive TUI (`-p`, JSON and RPC modes).

## Install

```sh
pi install git:github.com/mqinville/pi-omp-chatbox
```

Or from a local clone:

```sh
git clone https://github.com/mqinville/pi-omp-chatbox ~/pi-omp-chatbox
pi install ~/pi-omp-chatbox
```

Use a [Nerd Font](https://www.nerdfonts.com/) in your terminal, or set `"icons": "ascii"`. Only one extension can own pi's editor, so do not combine this with another extension that calls `setEditorComponent`.

## Commands

- `/chatbox on|off` turns the chatbox on or off. Off brings back pi's own editor and footer; your draft stays, with chips turned into file paths and text. Text typed on the lines below the command becomes the draft again.

`/reload`, `/new` and `/resume` keep a draft that has chips: type the command on the first line above the draft, or recall the command from history with ↑.

## Configuration

`~/.pi/agent/omp-chatbox.json`. Every field is optional:

```json
{
  "icons": "nerd",
  "bandColor": "#16191d",
  "bandColorLight": "#dfe2e7",
  "segments": ["pi", "model", "path", "git", "billing"],
  "chipLines": 10,
  "chipChars": 1000,
  "menuLines": 100,
  "autoFileLines": 2000,
  "thumbnails": true
}
```

| Field | Meaning |
| --- | --- |
| `icons` | `nerd` (Nerd Font) or `ascii` |
| `bandColor` | Background of the status band with dark themes |
| `bandColorLight` | Background of the status band with light themes |
| `segments` | Which band segments to show, in order |
| `chipLines`, `chipChars` | A paste over this many lines or characters becomes a chip |
| `menuLines` | A paste of at least this many lines opens the menu. `0` turns the menu off |
| `autoFileLines` | A paste of more than this many lines is saved to a file. `0` turns this off |
| `thumbnails` | Image thumbnails in cards on terminals with Kitty graphics |

Changes apply on the next start or `/reload`.

## How it works, and what can break on a pi update

The chatbox subclasses pi's `CustomEditor` and passes every key it does not handle to it. It depends on these private parts of pi-tui's `Editor`, so a pi update can break it:

- **`segment()`**, the private method that keeps `[paste #1]` markers atomic, is wrapped on the editor instance so chips are atomic too. A chip is stored as a marker character plus braille characters that encode a unique id, exactly as wide as its label, so the cursor never drifts.
- **`state`** (`lines`, `cursorLine`, `cursorCol`): after the paste menu, the cursor is put back where it was (pi's dialog restore moves it to the end of the text).
- **`renderTopBorder` / `renderBottomBorder`** (protected) are overridden to find the text rows in pi's output.
- **`fullRedraws`** on the TUI, read to re-send thumbnails after a full redraw. If it is missing, thumbnails are sent once.

The draft also crosses pi's editor swaps, Ctrl+G, queued-message restores and `/reload` as readable labels such as `[image #1]`. `getExpandedText()` returns them and `setText()` turns them back into chips.

## Development

```sh
npm test        # links the installed pi's packages into node_modules, then runs node --test
pi -e ./src/index.ts
```

Node 23.6 or later runs the TypeScript tests directly.

## Credits

- Design, layout and wording from [oh-my-pi](https://github.com/can1357/oh-my-pi) by Can Bölük and contributors (MIT).
- The atomic-chip technique and the transcript image rewrite follow [pi-image-paste-cards](https://www.npmjs.com/package/pi-image-paste-cards) by ImSven (MIT).
- Built on [pi](https://pi.dev) by Mario Zechner and Earendil.

See [LICENSE](LICENSE) for the notices.
