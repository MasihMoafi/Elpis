# Elpis desktop: the design system

See the [chat glossary](GLOSSARY.md), [interaction requirements](SPEC.md#interaction-feedback) and [installed checks](TESTING.md#definition-of-done).

## 1. Stack

The Next 16 static export uses React 19, Tailwind 4 and shadcn/ui base-nova on Base UI in Electron 44.
Choose the existing [shared control](components/ui) for each role. Add missing variants there so every screen inherits the same keyboard, focus, pending and error behavior. Use the same control in full and pinned views, with spacing and text size set by tokens.

### Icon sources

Use the named exports in [elpis-icons.tsx](components/elpis-icons.tsx) on every surface, including registry components.
Missing artwork goes through the project’s `/logo` process. Keep the approved source drawing and trace together.
The registry icon setting is an installation default. Replace supplied glyphs before shipping.
[scripts/check-icon-imports.mts](scripts/check-icon-imports.mts) checks the remaining imports against
[the migration list](scripts/legacy-lucide.txt) after a build. Remove each listed use when its artwork is ready.
Do not add new entries.

## 2. Tokens
Use the shared tokens in [foundation.css](app/styles/foundation.css), imported by [globals.css](app/globals.css).

| Concept | Tokens |
| --- | --- |
| Colour | `--canvas` `--ink` `--background` `--foreground` `--card` `--border` `--hairline` `--hover` `--selected` `--muted-foreground` `--subtle-foreground` `--destructive` |
| Accent | `--primary` (set by `data-accent`: amber default, blue, teal, green, violet, rose, orange), `--accent-text` |
| Type | three sizes, as ChatGPT: `--text-xs` 12 (`--text-small`, the floor), `--text-sm` 13, `--text-base` 14 (Tailwind `text-xs/sm/base` read them); every CSS `font-size` uses one of them, except titles; Inter by default, with separate interface and chat choices in Appearance (`--ui-font` and `--chat-font` follow `lib/reading.ts`), and an independent `--mono` for code and `.hud-label`; thread text `--transcript-size` (Medium 14, Small 13, Large 16; `lib/reading.ts`); replies that need the tighter reading rhythm use `--reply-line-height` 1.45 and `--reply-paragraph-gap` .725em |
| Size | `--icon-size` 16 (one per row and in every `Button`; the one smaller glyph is a 14 px disclosure chevron); chat spacing follows Tailwind `--spacing` (4 px at Medium); `--text-title` 28 for page titles; `--control-h` 28 (the `.composer-controls` row: plus, pills, model, effort, mic, send, stop); `--row-h` 34 for navigation and Settings tabs, with chat list rows sized by [the shared foundation](app/styles/foundation.css); `--header-h` 52 (`.workspace-header`, 14 px title); pages (`.page-scroll`: Settings, Customize, the Guide) `--page-pad` 48 32 64, `--page-content-width` 860, `--page-head-gap` 20, `--page-section-gap` 24 |
| Composer | See [page and chat spacing](#page-and-chat-spacing) for text insets and attachment spacing. Surface one step above the chat: `--composer`, `--composer-edge`, `--elevation-composer`; light `#fff` with an 8% ink ring, dark `#17191d` (chat `#0a0b0d`) with a 14% ink ring. The focus edge uses the theme accent and follows the selected shape |
| Shape | `--cut-sm` 4 px, `--cut` 7 px, `--cut-lg` 10 px; `.hud-cut` on controls, `.hud-cut-sm` on controls 24 px or less, `--cut-lg` on panels. Respect the selected corner style on the surface, hover and focus states |
| Motion | `--motion-fast` .12 s, `--motion` .2 s, `--ease` |

The context chart uses bright, distinct category colours shared by its bar and legend; categories retain their colours across theme accents. The surrounding controls still follow the theme.

Usage stays in the sidebar and Usage & limits settings; do not duplicate it in the chat box.

The current chat has the same two-pixel accent outline and selected corner style in the sidebar and the tab strip. Its outline pulses only while working and stays steady with reduced motion. Other tabs in a multiple selection use a secondary fill.

### Page and chat spacing

The [page scale](app/styles/foundation.css) stays fixed across interface text sizes.

| Space | Use |
| --- | --- |
| `--space-1` | A title and its description, including [empty lists](components/settings/settings.css) |
| `--space-2` | Adjacent actions, a button and its status, or items in a [Customize section](app/styles/conversation.css) |
| `--space-3` | Separate control groups in a [toolbar](components/project-ledger.css) |
| `--space-4`, `--space-5`, `--space-6` | Insets for popovers, dialogs and the top and bottom of empty lists, respectively |
| `--page-row-pad` | Shared vertical and horizontal insets for Settings and [Customize rows](components/customize.css) |
| `--workspace-inset` | The workspace header and section toolbar. A narrow pane can reduce its own toolbar inset. |
| `--page-head-gap`, `--page-section-gap` | Space after a page heading and between sections. [Settings](app/styles/conversation.css) reduces both in short windows. |

Chat uses [text-relative steps](app/styles/foundation.css). Sent messages and inline edits use the compact inset.
The [main draft](app/styles/conversation.css) adds two steps above and beside the text. An empty field reserves two lines and grows with the draft. Plain text and inline math share that minimum.
The [pinned draft](components/matilda-mini-chat.css) adds three when the editor has its own row.
Both keep four steps between attachments and draft text.
[Message actions](components/message-actions.css) reserve the space after a final reply, including the frame inset for rounded corners.

### The chat thread follows the ChatGPT app
Masih, 29 Oct: "map every style feature of chatgpt app into a clear spec that's reusable and make our design match it". [specs/chatgpt-chat-style.md](specs/chatgpt-chat-style.md) holds ChatGPT's measured thread values and maps its scale to the tokens above ("Shared scale"). The thread tokens `--thread-tertiary`, `--thread-hairline`, `--thread-inset`, `--thread-edge-fade` and `--shadow-xl` carry them; change a value there and in the spec together. The Elpis marks stay: your messages are bevelled cards with the gold right edge (Masih, 29 Oct: "That needs to come back.").

## 3. Primitives (`components/ui`): use, do not re-make
`button` (variants: default, outline, secondary, ghost, destructive, link; sizes: xs, sm, default, lg, icon, icon-xs, icon-sm, icon-lg), `input`, `textarea`, `search-field`, `switch`, `checkbox`, `alert-dialog`, `dropdown-menu`, `context-menu`, `popover`, `tooltip`, `select`, `combobox`, `option-select`, `disclosure-summary`, `menu-row` (a menu row whose owner drives its own keys, styled as a dropdown item).

## 4. Shared patterns: reuse before writing
| Need | Use | Where |
| --- | --- | --- |
| Editing text in place | Use the inline variant of `Input` or `Textarea`. Keep the original label or bubble in flow. Match its font, position and dimensions when editing starts. Keep adjacent controls and attachments visible. | `components/ui/input.tsx`, `components/ui/textarea.tsx`, `tests/message-edit.test.cts`, `tests/canvas-keys.test.cts`, `tests/settings-row-layout.test.cts` |
| A settings page | `SettingsHeader`, `SettingsGroup`, `SettingRow`, `SettingsNotice`, `SettingsEmpty`, `SettingsActions`, `Segmented`, `Choice` | `components/settings/rows.tsx` |
| A list of items with a state and an action | `CustomizeRow` in `.customize-list` | `components/customize-view.tsx`, `customize-plugins.tsx` |
| Actions on an item | `MenuAction` with `MoreMenu` / `RightClickMenu`; one action is a button, not a menu | `components/action-menu.tsx`, `thread-actions.tsx` |
| A dialog | `AlertDialog`: title, one sentence, cancel left, the action right | `components/ui/alert-dialog.tsx` |
| A key beside a command | `shortcutHint(id)` and `.kbd-hint` (or `data-shortcut` on a row); follows Settings → Keyboard shortcuts | `lib/shortcuts.ts` |
| A section title | the accent tick + hairline (`.settings-group-heading`, `.customize-title`) | `app/globals.css` |
| Chat rows, agents, projects | `thread-row`, `ReorderItem`, `chat-groups` | `app/page.tsx`, `components/reorder.tsx` |

## 5. Layout
`title-bar` → `aside.sidebar` (brand, nav, search, chat list, footer) + `main.workspace` (header, one page column, composer) + optional side panel (browser, files, terminal). Settings replaces the sidebar and has its own page column. Sidebar footer, left to right: the user's name (shown, never clickable), a status line, the Theme button, the Settings gear.

The accepted Working status: `WorkingPlacement` portals `WorkingStatus` into `.composer-working`, directly above the composer, on its left edge, with an 18 px gap. Keep it there through window resize, full-size restore and opening either side panel. Never position it with viewport or panel offsets. The rotor, dot and six independently phased edge opacities animate. Six visible, thin spokes connect the vertices to the center and rotate with the outline; use full-opacity 2.5 px strokes in the 64 px viewBox.

The prompt rail keeps a 28 px target inside the existing 32 px gutter, so showing it does not resize the transcript.

Use [the shared chat gaps](app/styles/foundation.css) for speaker changes, message actions and tool steps. Align the leading stroke of transcript disclosure arrows with the text edge.

Message actions (reply, copy, read aloud, "More") show under his every message and under each turn's final reply all the time, never only on hover (Masih, 13 Nov: "show for all messages all the time"). They hang in the room the message keeps under it, so nothing moves when the pointer does; `--subtle-foreground` at rest, `--foreground` while the message is hovered or the row holds focus. A reply still arriving shows none; a reply in the middle of a turn offers them in its right-click menu.

Reconnect and error notices follow the last message inside `.chat-content`. Showing, updating or dismissing one never changes the composer or transcript viewport's position or size. Other pages, and a chat hidden behind the side panel, keep their notices at the workspace bottom.

Notices about a chat action (Deleted with its Undo, Undone or Redone after Ctrl+Z, a kept worktree) never cover the transcript or the message box (Masih, 13 Nov: they showed "on top of the last message of any conversation"). `ActionNotices` (`components/workspace-notices.tsx`, `.action-notices`) stacks them small at the sidebar's foot, above its footer; with the sidebar closed, in the window's bottom left corner; where that corner would touch the chat (a narrow window), in the title bar's free middle, the first notice only. They keep `role="status"`, their buttons in the tab order, Ctrl+Z, and their 8 s on screen.

## 6. Rules for every screen
- A shown name or label is not a control.
- A page the user cannot act on is removed or made to work. A hidden page leaves the sidebar and the command menu.
- Lists have a planned order; one setting has one control.

## 7. Adding or changing UI, in order
1. Search for the concept (`rg`) and read its owner; check the tokens and shared patterns above.
2. Extend the owner (a prop or variant) before adding a component; a page-local style is the last resort.
3. Fix the shared source, delete the local overrides it makes obsolete, then check every page that uses it.
4. Test: a UI test through `tests/parity-fixture.cts` (light and dark); anything the real server must serve or the real engine must do needs a test at that boundary.
5. Retained tests change only through `scripts/renderer-artifact-gate.mts` (pin with Masih's words as approval).
6. Follow [desktop verification](TESTING.md) before installation.

The shared static UI check comes from the latest commit in the repository behind `~/Desktop/p/agent-home/dev/ui-check/lint.mjs`. After committing a rule change there, run `node scripts/ui-lint-sync.mts --write` from this app. Each build checks the generated copy against that commit. Builders without the shared checkout verify the embedded digest. Uncommitted edits stay in their owner's workspace.

## 8. Known UI exceptions
The desktop uses one shared component for each control type. Use the existing button, field, select and disclosure components from `components/ui`. Use the button’s `surface` variant for diagram ports and interactive rows that need their own geometry. Each surface keeps the common focus, keyboard and disabled behavior. Ledger’s Checklist and Dependencies use the same header, filters and details. The standalone document remains available for offline reading.

The table below tracks outstanding measurements in `ui-check.known.json`. Static checks on application code allow no per-file exceptions.

| Rule | File or page | Why it stays; what would change it |
| --- | --- | --- |
| R2 | `/` brand row | The 73×36 wordmark and the 28 px Close sidebar button share a centre line; equal boxes means clipping the wordmark or a 38 px hover box on Close |
| R2 | `/` sidebar nav rows (7 keys) | New chat, Workflows, Love Spot, Ledger, Elpis, Observability and Customize are 34 px. Rule R2 arrived on 12 Nov 2026 from the shared system; Elpis's pass to the shared heights (32, 36, 40 px) is a design change Masih sees first |
| R2 | `/` sidebar chat rows (3 keys) | Chat rows use [the thread list height](app/styles/foundation.css). Section headings and rows share a scroll snap interval. |
| R2 | `/` usage summary (1 key) | "Usage unavailable" at the sidebar foot is 34 px. Same reason |
| R2 | `/` composer chips and triggers (7 keys) | Local, Work in a project, Full access, the permissions chip on the phone (icon only), the model picker, Add files and the context gauge are 28 px. Same reason |
| R2 | `/` feature chips (3 keys) | Smart Prune, Subagents and RAG under the composer are 28 px. Same reason |
| R2 | `/` buttons and triggers (4 keys) | The Elpis home wordmark is 38 px; Close sidebar and Pin Matilda are 28 px; Add new project, the theme toggle and Settings are 24 px; the Character, Sort chats and chat-row action menus are 24 px. Same reason |
| R3 | `/` brand row | The same pair: their tops differ by 5 px because they are centred; top-aligning moves the toggle off the wordmark's centre |
| R7 | `/` composer `.model-controls` | Compare the width of the painted lock walls with the SVG stroke of the neighbouring controls at each interface size. |
| R7 | `/` sidebar `.nav-list` | The check reads 1 px on filled Elpis glyphs; drawn, the outlined ones match lucide (1.2–1.3 px), but the Elpis mark is a solid 2 px mark; evening it means redrawing his logo mark |
| R7 | `/` composer `.composer-tray` | Drawn the same (folder 1.04 px, laptop 1.08 px at 13 px), but the folder is filled, so the check reads 1 px; declaring a stroke on Elpis glyphs would also hide the real cases above |
| R7 | `/` composer `.composer-right` | Measure the context gauge on its shared 24-unit grid alongside the other controls. |

### Tool outcomes

- Keep the action on the leading edge and the outcome and duration on the trailing edge. Opening the disclosure must not move a failure into the body or repeat it. At narrow widths both columns can wrap.
- Put the finding first. Use ordinary text for an empty search or a session outside the current profile. Reserve the destructive token for an actual failure, never for the complete log.
- A tool has arguments and a result; a shell command has a script and may have an exit code. Do not use the shell layout for protocol envelopes. Keep full output and input available by disclosure.
