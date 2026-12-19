# SIANN UI proposal: a modern DAW window with plan review built in


Date: 2026-11-13 (revision 4). Tracked by the GitHub epic "UI redesign: modern DAW shell"; the phase 1 tickets are the `m5-ui-*` features in `.claude/milestones/M5.json`.

Files:

- `2026-11-13-siann-ui-redesign/mockup.html`: the proposed main window and the reference implementation of its styling and markup (section 10). Its stylesheet is shared with the app: it loads `app/renderer/tokens.css` (tokens and the bundled fonts) and `app/renderer/ui/*.css`, so it opens from a checkout of the repository, without the network. `?lang=zh-TW` renders the Traditional Chinese chrome.
- `2026-11-13-siann-ui-redesign/mockup.png` and `mockup-zh-TW.png` (1440x900): screenshots of it at device scale factor 1 with the bundled fonts, the target state, not phase 1.
- `../research/2026-11-13-cubase-reference.md` (primary reference; Steinberg's Cubase Pro 15.0.30 help) and `../research/2026-11-13-logic-reference.md` (secondary; Logic Pro 13.0). Below, `research/cubase.md` and `research/logic.md` name these two files.

The mockup shows the target state, not phase 1. Things in it with no backend yet (markers, fades, record arm, automation R/W, time signature, DSP load, LUFS, insert slots, routing, the "ask the agent" box) are absent in phase 1 by the rule in section 3.0, and their space stays empty until the feature that owns each one lands (decided by the maintainer, 2026-11-15; section 10.5).

What changed in revision 4:

- **Cubase is the reference** for behaviour and default key commands, because the maintainer works in Cubase. Zones, ruler, tools, event handles, mixer strip order, value-control modifiers and the default keymap now follow it (sections 2 and 3). `research/cubase.md` section 9.1's forty must-haves are audited one by one in section 3.7.
- **Key commands are a layer with presets**: "Cubase" by default, "Logic" later (3.6).
- **The loop range is saved with the session** as a revisioned, undoable document entity (engine ticket E-1).
- **Three languages from phase 1**: English, Traditional Chinese and Simplified Chinese (section 6, ticket P1-0).
- Phase 1 grew by two tickets: i18n (P1-0) and basic editing by Cubase gestures (P1-8).

## 0. The decisions in one page

1. **One window of resizable zones, no page scroll, laid out as Cubase's project window.** A project zone that is never hidden (toolbar, info line, ruler, track list, event display), a left zone (Inspector), a lower zone (MixConsole, editor) and a right zone (Plans, media, meter). Every boundary drags, every zone but the project zone collapses, sizes are remembered per user. Zones do not free-dock or float.
2. **Dark graphite theme, colour only where it carries meaning** (approved). Track colours identify tracks; green, red, yellow and blue are play, record, solo and mute; one violet is reserved for everything an agent proposes.
3. **Plan review lives inside the event display and the mixer.** A pending plan draws ghost clips, a ghost track, ghost fader caps and ghost pan markers where each change would land, numbered by step. The right zone holds the list and the decision.
4. **Cubase's hands.** Ruler upper half for locators and cycle, lower half for the cursor and drag-zoom; tools on `1`–`9`; `Ctrl`-click resets a control and `Shift` is fine adjust; `Alt`-drag copies and `Alt`-click splits; fades from the upper corners of an event, resize from the lower corners; `G`/`H` zoom; numpad transport with fallbacks for laptops.
5. **Bars+beats and snap by default**, time as the secondary display. Gain in dB with one decimal, fader top at +6 dB, pan as L35 / C / R40.
6. **English, 繁體中文 and 简体中文 from the first ticket.** Every UI string comes from a typed message catalog; tests fail on a literal or a missing key; the screenshot tour runs per locale.
7. **Rendering: React for chrome, one imperative surface for the event display, one for all meters.** Canvas2D in two layers now, hand-written WebGL2 when the 64-track target needs it; no WebGPU, no OffscreenCanvas worker, no GPU library.
8. **Dependencies:** none for the zones: they are the mockup's CSS grid with SIANN's own dividers (`react-resizable-panels`, used from P1-1, left with `m5-ui-alignment-chrome`: its wrappers cannot sit between the grid and its regions; 8, row 15); `@tanstack/react-virtual` in phase 4. No i18n library. Inter and JetBrains Mono bundled; Chinese text uses the system fonts.
9. **Phase 1 is ten tickets.** Eight need no protocol or engine change. Loop and metronome need one engine ticket (E-1), which is in scope. Bringing the window to the mockup adds six more (P1-9 to P1-14, section 10.6).
10. **Components are ported from the mockup, and the look is reviewed by eye** (decided by the maintainer, 2026-11-17; section 10.9). The app does not have to match the mockup pixel by pixel: each component is built from the mockup's markup, the fidelity comparison is a report that never blocks, the token rules still block, and every UI pull request attaches side-by-side screenshots. The six tickets of item 9 became nine: the token conversion and the chrome (P1-9 and P1-10, section 10.6) and seven component ports (P1-11 to P1-17, section 10.10).

## 1. Design language

### 1.1 Look

Dark, cool graphite, flat, with hairline separators. Depth comes from five surface steps and 1 px black dividers, not from shadows. The only raised objects are the things a hand grabs: fader caps, knobs, transport buttons. Waveforms and meters are the brightest things on screen; the chrome stays quiet around them.

### 1.2 Colour tokens

```css
:root {
  /* surfaces */
  --bg-0: #090A0D;  /* wells: lane background, meter slots */
  --bg-1: #0F1115;  /* panels */
  --bg-2: #14171D;  /* toolbars, headers */
  --bg-3: #1B1F27;  /* controls at rest */
  --bg-4: #242934;  /* buttons, hover */
  --bg-5: #2E3441;  /* pressed, selected segment */
  --line: #22262F;  --line-2: #2F3542;  --divider: #000;
  /* text: 4 steps */
  --tx-1: #E8EBF1;  --tx-2: #A3ABB9;  --tx-3: #6C7483;  --tx-4: #474E5B;
  /* state */
  --play: #3DDC84;  --rec: #FF4D57;  --solo: #FFD23F;  --mute: #5AA9FF;
  --warn: #F5A524;  --ok: #3DDC84;  --err: #FF5C66;
  /* agent proposals, and nothing else */
  --ai: #A78BFF;  --ai-2: #C4B3FF;  --ai-dim: rgb(167 139 255 / .14);
  /* user selection is white, never a hue */
  --select: #FFFFFF;
}
```

Track palette, 12 colours at equal lightness so no track shouts: `#F0675B #F2994A #E6C547 #A8D05A #57C98A #3FC4A8 #3FC4DD #5B8FF5 #7C7CF0 #B57BEA #EC6BB0 #9AA3B2`. Violet `#A78BFF` is kept out of the palette. A clip is drawn from its track colour in three tones: a title strip at 88 % colour with dark text, a body at 26 % colour over `--bg-0`, and a waveform at the colour lightened 25 % (RMS body) with a 50 % alpha peak envelope behind it.

Meters: green to -12 dB, yellow to -3 dB, red above, white 1.5 px peak-hold line, latching clip indicator. A strip meter is drawn as the mockup draws it (10.1): one gradient over the 104 px scale (`--meter-low`, `--play` at 55 %, `--meter-mid` at 78 %, `--err` at 96 %) with a `--tx-0` hold line; where this line and the mockup's parameters differ, the mockup's win (P1-12).

Mute and solo follow review item A16: solo yellow, mute blue, record red. A muted track, and an implicitly muted one (another track is soloed), dims its header to 45 % as the shared rule does (`.th.muted .name` and `.th.muted .r2` at 45 %: the header takes `.muted` in both cases, since m5-ui-port-track-list) and draws its clips at 50 %, as the mockup's `draw()` draws a muted track's clips; its lane is not dimmed, as `draw()` does not dim it (changed by `m5-ui-port-arrange-canvas`, which ports the event display from `draw()`, 10.9; before it the lane was dimmed to 45 % too).

### 1.3 Typography

- **UI: Inter variable** (OFL-1.1), 12 px base, 500 weight, with `tnum` tabular numerals for every readout so digits do not jitter while a fader moves. Inter has `tnum`, `zero` and an optical-size axis [F1].
- **Numeric display: JetBrains Mono** (OFL-1.1), only for the transport position display and hashes. Regular (400) and Medium (500) are bundled; the display values and key hints are drawn in Medium (decided by the maintainer, 2026-11-15).
- Scale: 10 px micro labels (uppercase, +0.1 em tracking), 11 px secondary, 12 px body, 13 px session name, 14 px plan title, 17 px transport position.
- Chinese text uses the system fonts behind Inter; section 6.4 gives the stacks and the rules for size and weight.
- Both fonts are shipped as `.woff2` in `app/renderer/fonts/`. The CSP forbids remote fonts, and a remote browser on a LAN may have no internet.
- OFL fonts may be bundled with software under other free licences; only the font itself stays under the OFL, and its licence text ships with it [F2][F3].

### 1.4 Density and sizing

- 4 px spacing grid. Control height 22–24 px in toolbars, 28 px in the transport, 18 px for M/S/R.
- Track height: 53 px default, presets (26 compact, 53 normal, 96 tall) plus free drag of the header's lower border. Track height is a view setting, not session state.
- Mixer strip: 88 px normal, 56 px narrow.
- Radii: 3 px small controls, 5 px buttons, 8 px cards and the transport display.
- Every size is a CSS custom property so a later "UI scale" setting is one multiplier.

### 1.5 Icons

Lucide (ISC), 16 px grid, 1.6 px stroke, copied as SVG files into the repo and inlined as one sprite; no icon package dependency. It has the DAW glyphs needed: `metronome`, `repeat`, `circle-dot`, `audio-waveform`, `sliders-vertical`, `headphones`, `mic` [F4]. M, S, R, W and the lowercase `e` stay letters in every language, as in Cubase. The mockup uses stand-in drawings.

### 1.6 Motion

- Nothing animates on the audio path: faders, meters, playhead and clip drags follow the pointer or the engine with no easing.
- Panels open and close in 120 ms ease-out. Toasts slide 160 ms. Ghosts fade in over 150 ms when a plan is selected: the DOM ghosts (track headers, strips, the Inspector), by a CSS transition. Ghosts on the event display's canvas appear at once, because a fade there would redraw the content layer every frame for 150 ms (5.2; 10.11).
- Meter ballistics are part of the design: instant attack, release of 20 dB in 1.7 s (the IEC 60268-18 digital PPM return rate [M1]), peak hold 1.5 s (review A17; I found no standard for hold time). After the 1.5 s hold the peak-hold line falls at the same release rate until it meets the bar; the numeric peak value is the maximum since the last reset and, with the clip indicator (latched by any sample peak at or above 0 dBFS), is cleared only by clicking the peak value.
- `prefers-reduced-motion` removes the panel and ghost transitions.

## 2. Layout

Vocabulary follows Cubase: project zone, left zone, lower zone, right zone, Inspector, MixConsole, info line, event display, project cursor, locators (`research/cubase.md` 1.1).

### 2.1 Zones at 1440x900 (as in the mockup)

| Zone | Default size | Holds | Show / hide |
|---|---|---|---|
| Top bar | 48 px | Session name and menu, branch chip (`main r39`), undo/redo, transport buttons, displays (position, time, locators, tempo, signature), metronome, DSP load, the four zone buttons, Plans button with pending count | Always shown |
| **Project zone** | rest | Toolbar (tools `1`–`9`, snap type, grid type, auto-scroll, proposal pill), info line, ruler, marker track, track list (216 px), event display | Never hidden, as in Cubase |
| **Left zone** | 216 px | Inspector for the selected track: name and colour, state buttons, volume, pan, then sections (Routing, Inserts, Sends, Automation, Agent changes, Notepad). Tabs at the bottom: Track, Editor (the Editor tab has no owner in M5b and its box stays empty: 10.11, 11) | `Ctrl+Alt+L` or `Alt+I` |
| **Lower zone** | 280 px | Tabs: MixConsole, Editor (the Editor tab from `m5b-ui-editor-channel` on) | `Ctrl+Alt+E` or `Ctrl+Alt+B`; `Alt+F3` shows it on the MixConsole tab |
| **Right zone** | 348 px | Tabs: Plans, Media, Meter | `Ctrl+Alt+R`; `Ctrl+Alt+P` shows it on the Plans tab (SIANN addition) |
| Channel tab | 96 px, off by default | One full strip for the selected track, beside the Inspector | `Ctrl+Alt+C`, the Channel zone button, and `e` on a strip or in the Inspector (3.4); `m5b-ui-editor-channel` |
| Status bar | 24 px | Engine connection, the device (type, name, sample rate, buffer) and its round-trip latency, xruns, side heard, language, saved revision (the saved mark's baseline, UR-4), and the engine's name, version, commit, licence and source link | Always shown |

- **Four zone buttons** sit at the right end of the top bar in Cubase's order: Channel, Left, Lower, Right.
- **The Channel zone is a zone of its own** (the "Channel tab" of the table above and of 2.3; `m5b-ui-editor-channel`). It sits at the window's left edge, left of the Inspector (as its button's icon draws it), is shown and hidden independently of the left zone, has its own focus frame and comes first in the `Tab` / `F6` order when shown; its boundary with the Inspector is a divider like the others (2.3) and is in its `Tab` order. It fits the three-column grid the window already has: `app/renderer/ui/layout.css` does not change for it.
- **Keyboard focus is per zone.** The focused zone has a light frame (the project zone in the mockup). Clicking a zone focuses it; key commands act on the focused zone. `Ctrl+Alt+Left/Right` step through the tabs of the focused zone (the chord is bound by `m5b-ui-editor-channel`, which gives the lower zone its second tab).
- **Focus keys (maintainer decision, 2026-11-14).** `Tab` and `Shift+Tab` cycle the zones, as in Cubase, only while the focus is on a zone itself (its frame) or on the page. While the focus is on a control inside a zone (a button, a checkbox, a fader, a field, the zone's divider), `Tab` and `Shift+Tab` move between that zone's controls in document order and wrap at the zone's ends, so the focus stays in the zone; `Escape` returns the focus to the zone itself (in the project zone its `edit.cancel` still runs). `Enter` on a zone moves into its first control. One exception: while the project zone itself has the focus and a clip is selected, `Return` opens the editor in the lower zone (3.2, "The sample editor"; command `editor.open`, from `m5b-ui-editor-channel` on) and does not enter the zone; with no clip selected it enters the zone as everywhere else. The event display's canvas is not focusable, so a clicked clip leaves the focus on the project zone's frame, and without the exception `Return` on a clip could never open the editor; `Escape` already has the same kind of exception. Numpad `Enter` stays `transport.start`. `F6` and `Shift+F6` cycle the zones from anywhere, a text field included, as the platform convention has it. Outside the zones (top bar, status bar) `Tab` is the browser's own, and a modal dialog keeps the focus. Every stop (a zone, a control, a divider) shows a visible focus ring.
- **One transport surface.** Cubase has a transport bar, a floating panel, a toolbar group and a pop-up; SIANN has the top bar only (`research/cubase.md` 9.3 lists the overlap as something not to copy).
- **Licence line.** Built only from `engine.about` and the auth reply, never from a string in the renderer. The engine build reports `AGPL-3.0-or-later` for a JUCE desktop build and `GPL-2.0-or-later` otherwise (`native/cmake/SiannBuildInfo.cmake`). It stays visible or one click away (AGPL section 13).
- **Status bar content (P1-1).** The device, its latency and xruns come from `engine.status`, which has no event: the renderer polls it once a second while connected, and only when `engine.capabilities` lists the method. The side heard is the plan store's (`plan.list` and `audition.changed`), shown only when `audition.hear` is listed and a side is known. The session id and the read model's counts (tracks, clips, syncs, connections) of the old status panel are diagnostics, not status: they move to the About panel, beside the licence line.
- **Status bar formats: the mockup's (decided by the maintainer, 2026-11-15; 10.7).** The device segment reads `type · name · kHz / buffer · latency ms`, as in `ASIO · Scarlett 4i4 · 48 kHz / 128 · 5.3 ms`. Type and name are the two halves of the device id (`<type>/<name>`; an id without a slash, the fake device, is shown once). The rate is `sampleRate` in kHz (`48`, `44.1`), the buffer is `bufferFrames`. There is **one** latency, the round trip: input plus output (`inputLatencyFrames + outputLatencyFrames`), in ms with one decimal, so 128 frames each way at 48 kHz read 5.3 ms. With no device the segment shows the device error's code or "no device", as before. The about segment shows the engine's name, version and the first 7 characters of its commit, then the licence and the source link; the whole commit and the mark of a modified tree are in the About panel. (P1-1 shipped the device id alone with input / output latency and a 12-character commit; P1-10 changes them.)
- The MixConsole in the lower zone lists channels in track order, left to right, with the master pinned at the right edge.

### 2.2 Why zones and not free docking

It is the layout the maintainer's DAW uses and the one the others converge on: Cubase's zones, Studio One's F2–F5 panels [D5], Live 12's mixer in the Arrangement view [D1]. It is also far less code than a docking manager: `dockview-core` is 91 kB gzipped [L1], while resizable, collapsible splits on a fixed grid are SIANN's own dividers (5.9). What is fixed is where a zone lives, not how big it is.

### 2.3 Resizing and collapsing (maintainer decision)

Every boundary drags, in both directions, and every zone except the project zone collapses.

| Boundary | Drag | Default | Range | Collapses |
|---|---|---|---|---|
| Left zone / project zone | left-right | 216 px | 180–420 px | Yes |
| Channel tab / Inspector | left-right | 96 px | 80–160 px | Yes |
| Track list / event display | left-right | 216 px | 140–420 px | No; at the minimum a header shows colour, name, M and S, which Cubase also never lets you remove. At 200 px or less the list's head keeps the add button and drops the count ("7 tracks · 17 clips" needs about 175 px), and nothing in the list is wider than the list |
| Project zone / lower zone | up-down | 280 px | 160 px up to the height that leaves the event display 320 px high | Yes, to nothing; the zone button and keys bring it back |
| Project zone / right zone | left-right | 348 px | 300–560 px | Yes; the Plans button keeps the pending count |
| Track height | up-down, on a header's lower border | 53 px | 24–240 px | Per track; `Ctrl`-drag sets all tracks, as in Cubase |
| Mixer strip width | — | 88 px | narrow 56 px / normal 88 px | — |

The Channel tab / Inspector boundary arrives with the Channel zone (`m5b-ui-editor-channel`). The strip width is a two-value setting owned by `m5-ui-mixer`, not a drag. The track list / event display boundary is built with the track list (`m5-ui-arrange`); `m5-ui-shell` builds the three zone boundaries (left, lower, right).

- A divider is a 1 px line with a 7 px hit area and a resize cursor. It is a `role="separator"` with `aria-orientation` and with `aria-valuenow`, `aria-valuemin` and `aria-valuemax` giving its zone's size and range in px, and it is in the `Tab` order of the zone it sizes (2.1, focus keys), with a visible focus ring. Arrow keys move it by 8 px (`Shift` + arrow: 32 px); `Home` and `End` take the zone to its minimum and maximum; `Enter` or double-click restores the default. Dragging a zone below its minimum collapses it; no key on a divider collapses.
- The event display never drops below 320 px high or 360 px wide. The 360 px is measured right of the track list: the zone rule reserves the track list width + 360 px for the project zone. When the window shrinks, the lower zone gives way first, then the right zone, then the left, then the Channel zone (to its 80 px minimum, then hidden).
- **Remembered per user, not per session.** Sizes, collapsed states, active tabs and strip width are stored under one key (`siann.layout.v1`) in the renderer's `localStorage`: the Electron profile of the OS user on the desktop, the browser's profile in a tab. They are never written to the session bundle and never become a revision. Per-track heights are kept per session id in the same store.
- Later (phase 5): named workspaces recalled with `Alt+Num 1..9`, as in Cubase.

### 2.4 Small windows

- Under 1300 px wide (1300 px and less) the top bar gives its side groups only what they hold: its columns change from the mockup's `1fr auto 1fr` to `auto auto minmax(0, 1fr)`, so the transport is no longer centred but follows the left group, and the right group takes the rest, aligned right. The mockup's top bar only just fits 1440 px: two equal halves around a centred transport leave each side group less room than it holds well before 1280 px, so the centred layout is kept only down to 1301 px. The branch chip (landed by `m5b-ui-audition`) and the DSP load (landed by `m5b-ui-meter`), each in the place of its held box, go with it (3.0). The branch chip and the DSP load go under 1300 px as their holds did, and so does the DSP load's empty box on an engine without `features.load` (the status bar keeps the xruns); the Record button does not, because a working Record button is never hidden: `m5b-ui-recording`, which lands it, keeps it under 1300 px and takes its room from the session name, which shortens first (`shell-layout.spec` checks it at 1301, 1280 and 1080 px). On an engine without `features.recording` its box is the landed transport's `.transport-hold-tbtn` (a `.tbtn`'s size), which goes under 1300 px as the hold did. The fidelity gate measures at 1440x900 only, so none of this changes what it compares.
- Under 1280 px wide the right zone becomes an overlay drawer over the project zone; a pending plan shows as the badge on the Plans button and as a toast.
- Under 1100 px wide the left zone starts collapsed, the Channel zone with it, and the top bar drops the brand and the locator, tempo and signature displays (the Sig cell since `m5b-ui-signature`, which took the place of its held box; the time display loses its right border, as the last cell). The session name does not go: it shortens with an ellipsis, with the whole name in its tooltip. The status bar's device segment shortens the same way.
- Under 760 px high the lower zone starts collapsed.
- The toolbar collapses as Cubase's does: the tool buttons and snap stay, the rest fold into a menu.
- Minimum window 960x600. Implemented with container queries on each zone (Chrome 106+ [C1]). The top bar and the status bar span the window, so their widths are the window's, and their rules (1300 px, 1100 px) are media queries on the window in `shell.css`; `test/mockup-fidelity.test.js` holds the breakpoints of `shell.css` to this list and `shell-layout.spec` checks the top bar at 1440, 1301, 1280 and 1080 px.

### 2.5 Second monitor

Phase 5: the MixConsole as its own window on `F3`, as in Cubase (until then `F3` shows the lower-zone MixConsole, the same as `Alt+F3`). It is a second `BrowserWindow` loading the same bundle with `?view=mixer`, with its own protocol connection and read model. The shell denies `window.open` today (`setWindowOpenHandler` in `main.ts`), so this is main-process work behind an IPC call. Plugin editors are already native windows owned by the engine.

## 3. DAW feature and interaction checklist

Status: **P1-n** = that phase 1 ticket; **P2/P3/P4/P5** = later phases of this proposal; **M6a/b/c** = arrives with that milestone; **E-n** = needs that engine ticket (section 7).

What exists today (spec and `native/libs/command`): commands `clip.place/move/trim/remove/set_gain`, `track.add/remove/rename/set_gain/set_pan/set_mute/set_solo/explode`, `media.add/remove`, `plugin.insert/remove/set_bypass`, `session.rename/set_tempo`; methods `transport.play/stop/locate`, `session.undo/redo/save`, `gesture.*`, `plan.*`, `proposal.merge/discard`, `audition.hear`, `engine.status/devices`, `plugin.open_editor`; the realtime socket carries the playhead, the playing flag and per-entity peak and RMS, including a `master` meter.

Checked in the code: `clip.place` and `clip.trim` take `sourceStart` and `length`, so split, slip and copy are compositions of existing commands; `session.fetch {refs, revision}` reads branch revisions and `proposal.changed` announces them.

Naming: the protocol says *clip* where Cubase says *event*. The UI says "clip" in English; the Chinese terms are in section 6.5.

### 3.0 One rule for controls without a backend

**A control whose method or data does not exist is not rendered, and its space stays empty.** No greyed-out placeholders, no "coming soon" tooltips, no label. The box the mockup gives the control stays where it is with nothing in it, so every other control sits where the mockup draws it. (Decided by the maintainer, 2026-11-15. Until then this rule ended "no reserved space", which could not hold together with a gate that compares every part's position with the full mockup: section 10.5.)

- The test is `engine.capabilities`: a control is drawn only when the method or feature it needs is listed (or, for document fields, when the entity has the field).
- "Disabled with a tooltip" is reserved for a control that works in this build but not in this state (no audio device, engine disconnected, plan stale, proposal heard). The tooltip names the reason. A transport button disabled because no device runs is the way into Studio Setup (`m5b-ui-project`): where the engine lists `engine.devices` and `engine.select_device` it is `aria-disabled` rather than `disabled` (it stays focusable and takes the click), its tooltip gives the reason and then, on a line of its own, that a click opens Studio Setup, and a click opens it; disconnected, it stays `disabled`.
- A command that needs the shell (New Project, Open, the recent list: the shell's folder dialogs and its record of bundles) is rendered only when the preload bridge offers it, by the same rule: a plain browser tab has no such item, key or button. Save and Studio Setup need only the engine and stay.
- Why hidden: a disabled button that can never be enabled teaches the user to ignore disabled buttons, and it makes the screenshot tour show a product that does not exist.
- Why the space stays: the window keeps one layout from M5 to the finished product, so nothing a user has learnt moves when a feature lands, and the app's screenshot lines up with the mockup's when the two are reviewed side by side (10.9). Until 2026-11-17 the reason given here was that the fidelity gate could hold every built part to the mockup's position; the gate no longer blocks, and this rule stands.
- **What "its space stays empty" means.**
  - The element that holds the space has the size the mockup gives the part. A row or column the shared rules fix needs nothing more: the 20 px marker track row stays empty until `m5b-ui-markers`; the insert row of a strip stayed empty until `m5b-ui-inserts-master` landed the racks, and stays so on an engine without plugins.
  - A box the mockup sizes by its content (a label, a text block) takes its size from a `--hold-<part>-w` or `--hold-<part>-h` token in `tokens.css`. The token carries the size the gate measures for the part in the mockup, per locale where it differs, and the feature that lands the part deletes it. `test/mockup-fidelity.test.js` fails on a hold token whose part is no longer pending.
  - A part that has landed but can be absent at runtime (its document entity does not exist yet, or the engine does not list its method) and whose box the mockup sizes by its content takes its empty size from a permanent `--<part>-empty-w` token in `tokens.css`. The token carries the size the gate measures for the part in the mockup, per locale where it differs, and it stays: it is not a hold token, and the hold test does not read it. Authorised for `display-locators` in `m5-ui-loop-click` (10.7, 5): a session has no locators until the range is first set, which is the state of every new session, and the transport is centred, so an empty cell without its width would move every part beside it. Authorised too for `dsp-load` and `tab-meter` in `m5b-ui-meter` (10.7, 5; 10.11): `--dsp-load-empty-w` and `--tab-meter-empty-w` carry the values of the hold tokens they replace, `tab-meter` per locale, and keep the two boxes on an engine that does not list `features.load` or `features.loudness`. Authorised too for `tab-media` in `m5b-ui-media` (10.11, 9): `--tab-media-empty-w` carries the values of `--hold-tab-media-w`, per locale, and keeps the tab's box on an engine that does not list `media.import`, so the Meter tab and what follows it in the tab row do not move.
  - A landed part that can be absent at runtime and whose empty box can be computed from existing tokens needs no token of its own: a `shell.css` rule gives the box its size as a `calc()` of the tokens the shared rules size the part with, as `.auto-scroll-empty` does. That is how the agent row (2 x `--space-2` + `--agent-avatar` + `--hairline`), the plan title, the plan title (`--space-2` + `--space` + 1.3 x `--fs-plan`, the h3's margins and one line), the plan intent (two lines, 2 x 1.45 x `--fs-11h`, also for a plan that has no intent, so the count chips do not move; the two lines are the intent's minimum height, so an intent longer than two lines grows the card's head and moves the chips down by the lines it adds, and nothing is cut), the "ask the agent" box and the Inspector's Routing section keep their boxes once `m5b-ui-plan-metadata`, `m5b-ui-composer` and `m5b-ui-sends-buses` delete their hold tokens. The Inspector's Inserts section keeps its box the same way on an engine without plugins (`m5b-ui-inserts-master`: `--section-head-h` + `--hairline` + `--space-7q` + `--space-9q` + 3 x `--control-h` + 2 x `--space`, the 117 px the mockup measures; 10.11, 12). So does the Notepad section on an engine without the command `track.set_notes` (`m5b-ui-notepad`: `--section-head-h` + `--hairline`, the closed section the mockup measures; the part never had a hold token; 10.11, 24). Where a calc cannot give the mockup's box, a permanent token is the maintainer's to authorise (10.11).
  - A held box keeps its space at the mockup's width and down to 1301 px. Small windows (2.4) take the box away with the parts beside it: under 1300 px the branch chip (since `m5b-ui-audition` landed it in its held box), the DSP load and its empty box (since `m5b-ui-meter` landed it) and the box of Record on an engine without `features.recording` go (and under 1100 px the signature display's went, until `m5b-ui-signature` landed the cell, which goes there with the locator and tempo displays), since the window no longer has the mockup's layout to keep. The narrow track header (2.3, a track list of 200 px or less) does the same: the empty boxes of read and write go with the number and the second row, and so does record enable since `m5b-ui-recording` (the strip, the Inspector and `R` still arm the track), so the header keeps colour, name, M and S; the list's head drops the count (`.cnt`) the same way and keeps the add button, so the head, the marker row's box and every header stay inside the list's width. What each of those parts does there once it lands is in 2.4.
  - The empty element draws nothing: no control, no label, no placeholder text, no border or background of its own. It has no role, is not focusable, is hidden from assistive technology, and does not carry the part's `data-part` id, so the gate can never take it for the part.
  - Where nothing follows an absent part in its row or column, nothing needs holding, as long as no compared box grows or shrinks with it (the ghost track under the last track). That holds because the mockup's canvas (60 px of ruler and marker track and 8 lanes of 53 px: 484 px) ends at the 8 px scroll-zoom bar of the 492 px event display: the app ends the project cursor at the top of the scroll-zoom bar, not at the last lane and not at the display's bottom. Two landed parts end their row and fall under the same rule (10.11): the proposal pill, the last element of the toolbar, is not in the DOM while no reviewable plan is selected (`m5b-ui-ghosts`), and the fade fields, the last of the info line, are not in the DOM on an engine without `features.clipFades` or the command `clip.set_fade` (`m5b-ui-fades`). No box replaces them and no empty-width token exists for them. The rack switches (`mixer-racks`, `m5b-ui-inserts-master`) end the lower zone's tab row after its spacer and fall under the same rule on an engine without plugins (10.11, 12).
  - Before the first snapshot nothing is held. Until the read model has its first snapshot the window has no document, so what is missing is not a part of a session but the session: the session name is empty, and the branch chip, whose text is the head revision of main, is not in the DOM. That state is exempt from this rule, for the chip as it always was for the session name: no box replaces the chip and no `--branch-chip-empty-w` exists (10.11, 15). Both parts are sized by the session's own data (the length of its name, the digits of its revision), so a box at the width the mockup measures would hold the place of neither, and undo and redo take their place when the snapshot arrives, as they do when a session of another name opens. The exemption covers that state only: every snapshot has a revision, so from the first one on the chip is always rendered (disconnected, it keeps the last head: 4.3), and a part that can be absent while a session is open keeps its box as the rules above say.
  - The same holds in the finished app on an engine that does not list a method: the control is absent and its space is empty.
- **This rule and "ported from the mockup" (section 10) do not conflict; they apply at different times.** The mockup is what the finished window looks like. Until a part's feature lands, the part is absent under this rule, its space stays empty, and the fidelity run skips it: `app/test/fidelity/manifest.json` lists it as pending under the feature that owns it. A placeholder or a disabled control is never a way to satisfy this rule. When the feature lands, it ports the part from the mockup's markup, so the part arrives looking as the mockup shows it, and its pull request shows it beside the mockup. Every part has an owning feature (10.5). Decided by the maintainer, 2026-11-17 (10.9): the window no longer has to match the mockup pixel by pixel, and this rule is unchanged.

Applied to what the mockup shows:

In this table "hidden" means absent with its space empty. Where a later decision gave a part an owner, the row names it.

| In the mockup | Phase 1 |
|---|---|
| Cycle button, locator band in the ruler, metronome button, locator display | In scope (P1-7). Rendered once the engine lists the E-1 methods; absent before that, by the same rule |
| Record button, record-enable and monitor buttons | Landed with `m5b-ui-recording` (UR-8; 3.1, 3.3, 3.5): Record on the transport bar, record enable on the header, the strip and the Inspector, monitor in the Inspector (the one place the mockup draws it). Rendered when the engine lists `features.recording` and the record methods (monitor: `features.monitoring` and the command `track.set_monitor`); absent otherwise, each box empty (a `.tbtn`'s, an `.msr`'s) |
| R / W automation buttons, Automation section, automation lanes | Landed with M6a's `m6a-ui-automation` (3.2, "Automation lanes"; 3.5). R, the section's head, the lanes and their arrow are rendered when the engine lists `features.automationLanes` and the command `automation.set_read`; W and the section's body also need `features.automationWritePasses` and the methods `automation.arm` and `automation.arm_state`. Absent otherwise, each box empty (an `.msr`'s, the section's `calc()` box `.inspector-hold.automation`); the arrow and the lanes keep no box, because the mockup draws none |
| Marker track | Hidden until `m5b-ui-markers` (E-8, `m5b-engine-markers`). From then on rendered when the engine lists `features.markers` and the marker commands; absent with its 20 px row empty otherwise |
| Fade handles, fade fields in the info line | Landed with `m5b-ui-fades` (the fade half of E-9, `m5b-engine-clip-fades`): shown when the engine lists `features.clipFades` and `clip.set_fade`; absent otherwise, no handle hit-testable and no box for the two fields, which end the info line |
| Time signature display | Hidden in phase 1, when the position display's tooltip said bars are computed as 4/4. Since `m5b-ui-signature` the display's Sig cell shows a read-only 4/4, read from the constant the bar maths uses, and the sentence (this version counts every project in 4/4) is its tooltip, no longer the position display's; editing it waits for E-10 |
| DSP load, LUFS | Hidden in phase 1 (E-13, in M5b: `m5b-engine-load-loudness`, `m5b-ui-meter`); the status bar shows xruns, which `engine.status` has. Since `m5b-ui-meter`: the DSP load shows when the engine lists `features.load`, the master's LUFS-S and the Meter tab when it lists `features.loudness`, each box empty otherwise (`--dsp-load-empty-w`, `--tab-meter-empty-w`, the master's empty `.panrow`) |
| Master fader and its buttons | The fader landed with `m5b-ui-inserts-master` (E-11): the mockup's `.ftrack` with its unity line and cap (`strip-master-fader`, `strip-master-cap`), the track fader's taper and modifiers, one `master.set_gain` per gesture on the `master:master` target, and the level beside the peak value in the readout. An engine without `features.masterGain`, the command `master.set_gain` or the gesture methods keeps the M5 master: a meter with a peak value, the fader column an empty box (P1-12). The master's M, its insert rack and its `e` stay hidden until M6c's `m6c-ui-master-channel` (3.4; 10.11) |
| Insert slots, `e` buttons, Routing and Sends sections, Notepad | Hidden in phase 1. Insert slots landed with `m5b-ui-inserts-master` from `plugin_slot` entities (the track strips' racks, the Inspector's Inserts section, the rack switch), each slot with its own bypass, `e` for the plugin's editor and Remove; an engine without `features.plugins`, `plugin.instantiate` or `plugin.registry` leaves the rack row an empty box, the Inspector's Inserts section its `calc()` box and the tab row without the switches; the `e` of a strip and of the Inspector arrives with `m5b-ui-editor-channel` and opens the Channel zone (3.4); the Routing and Sends sections landed with `m5b-ui-sends-buses` (groups, VCAs and link groups stay M6c; 10.11, 25): The Routing section (`inspector-routing`: head, In row, Out row) is rendered when either row can be: the In row with `features.recording` and `track.set_input`, the Out row with `features.buses` and `track.set_output`; a row that cannot be is an empty `.irow` box. With neither, the section is not in the DOM and its box is kept by a `shell.css` `calc()` of existing tokens (the 91 px `--hold-inspector-routing-h` carried, which is deleted). Without `features.sends` or `send.add` the Sends section is the shut empty box it is today. Without `features.buses` no bus strip, Routing or Sends switch, output selector, Out row, bus menu item or `mixer.bus.*` command is in the DOM or the menu; the In row stays. the Notepad landed with `m5b-ui-notepad` (UR-17; 3.4): rendered when `engine.capabilities` lists the command `track.set_notes`, absent otherwise with its `calc()` box empty (`.inspector-hold.notepad`) |
| Tools `2` and `4`–`9`; snap types other than Grid | Hidden until the owner of each lands (10.11). Tools `4` and `5` and the snap types Grid Relative, Events and Cursor: `m5b-ui-edit-more`. Tools `2`, `6`, `7` and `9` landed with M6a's `m6a-ui-tools` (3.2, "Tools"), each gated by what it sends: Range Selection by the commands `clip.trim`, `clip.place`, `clip.move` and `clip.remove`; Zoom by nothing (it changes the view only, so it is always rendered); Mute by `features.clipMute` and the command `clip.set_mute` (`m6a-engine-clip-mute`); Play by the methods `transport.play`, `transport.stop` and `transport.locate`, and disabled with the transport's reason while no audio device runs. A tool the engine does not allow is absent and its box is the empty `.tool-empty` box. Tool `8` landed with `m6a-ui-automation`, gated by `features.automationLanes` and the commands `automation.add_lane` and `automation.set_points`; `--hold-tool-8-w` is gone. Shuffle stays in phase 3. Tools `1` and `3` are in P1-8 |
| Editor tab, Media and Meter tabs | Hidden until phase 3 (in M5b: `m5b-ui-editor-channel`, `m5b-ui-media`, `m5b-ui-meter`). The Editor tab meant here is the lower zone's. The left zone's Editor tab (the second span of `inspector-tabs`, Cubase's editor Inspector) is not in the usable release: its box in `.z-foot` stays empty through M5b and it has no owner yet (10.11, 11; `docs/harness/follow-ups.md`) |
| Clip titles | The media's name (`media.name`, the imported file's base name, in the document since `m5b-engine-project-media`) and the media id when it has none, from P1-11 (`m5-ui-port-arrange-canvas`). The clip has no name of its own (the clip half of E-4) |
| Agent row, plan title and summary | Landed with `m5b-ui-plan-metadata` (E-7 and E-14, `m5b-engine-plan-metadata`). The agent row is shown when the engine lists `features.agents`, the plan's title and intent when it lists `features.planMetadata`; absent otherwise, with their three boxes empty (`.agent-row-empty`, `.plan-title-empty`, `.plan-intent-empty` in `shell.css`, sized by a `calc()` of existing tokens). The summary line is the count chips ("+1 track", "+1 clip", "1 move", "3 mix"), as the mockup draws them (P1-13; 10.7, 3). With the feature the audition banner, the toast and the history rows name a titled plan by its title; without it, or for a plan without a title, by its first step and "N steps", as in M5 |
| "Ask the agent" box | Hidden in phase 1; in M5b it hands a request to a connected MCP agent (`m5b-engine-agent-requests`, `m5b-ui-composer`; 4.4). Drawn when `engine.capabilities` lists `features.agentRequests` and the method `agent.request`; otherwise its box is empty, sized by a `shell.css` `calc()` of the shared rule's tokens (`--composer-send` + 2 x `--space-9q` + 2 x `--hairline` + `--space-2h`, the 54 px the mockup measures with the bottom margin). With no agent connected it is drawn disabled, its tooltip giving the reason |
| Track colours | Shown: assigned in the renderer from a stable hash of the track id until E-2 |

### 3.1 Transport

| Feature | Cubase convention | Status |
|---|---|---|
| Start / stop | `Space`; `Enter` (numpad) start; `Num 0` stop; laptop fallbacks `Shift+Enter` start and `Shift+0` stop (SIANN additions, `m5b-ui-keymap`) | P1-2; the fallbacks M5b (`m5b-ui-keymap`) |
| Go to project start | `Num .`; laptop fallback `,` (SIANN addition) | P1-2 |
| Position display, primary and secondary format | Bars+Beats, Seconds; `.` exchanges them; `Shift+P` types a position | P1-2. The time format is `hh:mm:ss.mmm` (`00:00:19.000`), as the mockup draws it (decided by the maintainer, 2026-11-15; P1-2 shipped `m:ss.mmm`, P1-10 changes the formatter). A typed time is read as `hh:mm:ss.mmm`, `m:ss.mmm` or seconds |
| Set the cursor | Click in the lower half of the ruler; `Shift+Alt`-click in the event display | P1-2 |
| Auto-scroll | `F`; page mode; suspended while editing | P1-2. Stationary cursor (`Alt+C`) in phase 3 |
| Locate selection start; next / previous clip | `L`; `N` / `B` | P1-8 |
| Tempo | `Shift+T` types it | Display P1-2, with two decimals (`120.00`) as the mockup draws it (decided by the maintainer, 2026-11-15; P1-2 shipped three, P1-10 changes the formatter). Editing M5b (`m5b-ui-keymap`; 10.11, 26): `Shift+T` (`transport.enterTempo`) opens a text field over the tempo cell, as `Shift+P` does over the position; `Enter` sends one `command.execute` with one `session.set_tempo` carrying the whole map in which only the point in force at the cursor has the typed tempo (one revision, undoable); `Escape` or leaving the field cancels. The field reads BPM with up to two decimals, 1.00 to 999.99 (the engine's range); other text marks the field invalid and sends nothing, and the engine's `invalid_tempo` is a refusal line. It stays enabled while a proposal is heard, as the tempo always has (4.5 C5), and is absent where the engine does not list the command `session.set_tempo` (3.0) |
| Time signature | `Shift+C` | Read-only 4/4 display in M5b (`m5b-ui-signature`); editing and the key E-10 |
| Locators and cycle | Section 3.2, "Ruler" | P1-7 on E-1 |
| Go to left / right locator | `Num 1` / `Num 2`; laptop fallback `Shift+1` / `Shift+2` | P1-7 |
| Set the left / right locator to the project cursor | `Ctrl+Num 1` / `Ctrl+Num 2`; laptop fallback `Ctrl+1` / `Ctrl+2` (Cubase's Set Marker 1 and 2, the locators; `m5b-ui-keymap`) | P1-7; the fallbacks M5b |
| Metronome | `C` | P1-7 on E-1; count-in with `m5b-ui-recording` (the record options panel, below) |
| Record, punch in / out, pre-roll | `Num *` and `Ctrl+Shift+R`; `I` / `O`; punch locked to the locators | M5b (`m5b-ui-recording`, on `m5b-engine-record` and `m5b-engine-punch-count-in`). The transport bar has Record (`transport-record`, the mockup's `.tbtn.rec`; lit while recording). Punch in and punch out (`I`, `O`), pre-roll and count-in with their bar counts (1 to 8) are in a record options panel opened from the Record button (its context menu, and the menu key with the button focused), an app-only part styled in `shell.css` on existing tokens, as the metronome's level is; each control shows the engine's state and sends `transport.set_punch`, `transport.set_preroll` or `transport.set_count_in`, and the Record button's tooltip names the options that are on. Record shows `recording` from `record.changed`; punch, pre-roll and count-in follow `transport.changed`; all are read from `engine.status` at connect and after a reconnect (10.11, 16 and 17) |
| Rewind / forward; nudge cursor | `Num -` / `Num +`; `Ctrl+Num -/+`; laptop fallbacks `-` / `=` and `Ctrl+-` / `Ctrl+=` (SIANN additions) | M5b (`m5b-ui-keymap`; 10.11, 26). Rewind and forward (`transport.rewind`, `transport.forward`) move the project cursor one bar back or on per key event, so the key's repeat winds; nudge cursor (`transport.nudgeCursorLeft`, `transport.nudgeCursorRight`) moves it one step of the snap grid (the grid type of the toolbar, Adapt to Zoom at the event display's zoom, whether snap is on or not). Both go through `transport.locate`, clamp at 0, work while playing, change no document revision and need a device as the other transport keys do. Fast rewind and fast forward (`Shift+Num -/+`) stay phase 3 |
| Markers, cycle markers | Marker track; `Insert` adds a position marker at the cursor; `Shift+3..9` and `Num 3..9` go to position markers 3 to 9 (`Shift+1` / `Shift+2` and `Num 1` / `Num 2` stay the locators, 3.6); `Shift+N` / `Shift+B` next / previous marker. The engine numbers markers from 1 per kind, so position markers 1 and 2 have no digit key and are reached with `Shift+N` / `Shift+B` | M5b (`m5b-ui-markers`) on E-8 |

### 3.2 Ruler, zoom and the event display

**Ruler** (`research/cubase.md` 1.4, 2.6, 8.2):

| Gesture | Result | Status |
|---|---|---|
| Click in the lower half | Set the project cursor | P1-2 |
| Drag vertically in the lower half | Zoom: down in, up out, around the pointer | P1-3 |
| Drag in the upper half | Draw the locator range | P1-7 |
| Click the locator range | Toggle cycle | P1-7 |
| Drag the range; drag an end | Move it; adjust it | P1-7 |
| `Ctrl`-click / `Alt`-click the upper half | Set the left / right locator | P1-7 |
| Right-click | Time format menu | Phase 3, with a Seconds ruler: the ruler draws Bars+Beats only (P1-3), so a format menu on it would change nothing it shows; P1-2 exchanges the position display's formats with `.` |

The locator range is shown as a band with L and R flags in the ruler and a tint over the tracks; it is light when cycle is on and grey when off. If the right locator is before the left with cycle on, Cubase skips the range; SIANN refuses that order in E-1's first version.

**Setting one locator (P1-7).** The locators entity is absent until the range is first set, and the engine refuses a pair that is not left < right (`invalid_locators`). So:

- With no locators set, setting the right locator (`Alt`-click in the upper half, `Ctrl+Num 2`) gives the range from 0 to that position. Setting the left one (`Ctrl`-click, `Ctrl+Num 1`) sends nothing, because there is no right end to pair it with.
- A click, key or drag that would not leave left < right sends nothing. The renderer never sends a command it knows the engine will refuse.
- Dragging an end stops one grid step (or one pixel, with snap off) before the other end; drawing a range of zero length sets nothing.

**Cycle, Loop Selection and no device (P1-7).**

- Loop Selection (`Alt+P`) sends, in order, `session.set_locators` for the selection, `transport.set_cycle {enabled: true}`, `transport.locate` to the left locator and `transport.play`: playback starts from the left locator, as in Cubase.
- Without an audio device `Alt+P` does nothing and sends nothing, as the cycle key does. Clicking the locator range, which toggles cycle, does nothing either; dragging the range or an end, and `Ctrl`-click and `Alt`-click, still edit the band, because `session.set_locators` needs no device. `P` (locators to the selection) works without a device for the same reason.
- The band's geometry takes the height of the ruler's upper half from one exported ruler constant, never from a literal: `m5-ui-tokens-spacing` changes `--ruler-h` from 32 px to 40 px (an 18 px locator half and a 22 px cursor half) in the same wave, and either may land first. Tests do not hard-code 16 or 18.
- The locator display is absent while the session has no locators; its cell stays empty at the width of `--display-locators-empty-w` (3.0).

**Zoom and scroll** (`research/cubase.md` 7.6, 8.1):

| Action | Convention | Status |
|---|---|---|
| Horizontal zoom | `H` in / `G` out; `Ctrl`+wheel at the pointer | P1-3. The Editor tab has its own horizontal zoom on `H` / `G` while the lower zone has the focus (`m5b-ui-editor-channel`) |
| Vertical zoom (track heights) | `Shift+H` / `Shift+G`; `Ctrl+Shift`+wheel | P1-3 |
| Zoom Full | `Shift+F` | P1-3 |
| Zoom to Selection; Zoom to Event | `Alt+S`; `Shift+E` | P1-8 |
| Zoom Tracks Exclusive | `Z` | Phase 3 |
| Vertical scroll; horizontal scroll | Wheel; `Shift`+wheel and trackpad horizontal | P1-3 |
| Zoom sliders and waveform zoom | Bottom-right of the event display | Slider P1-3; waveform zoom (`Alt+H` / `Alt+G`) phase 3 |

**Tools** (`research/cubase.md` 2.1). One active tool, chosen on the number row; `1` always returns to the arrow.

| Key | Tool | Status |
|---|---|---|
| `1` | Object Selection: select, move, resize. `Alt`-click splits, `Alt`-drag copies, `Ctrl`-drag constrains the axis, `Ctrl+Alt`-drag slips content | P1-8 (slip in phase 3) |
| `2` | Range Selection, with Delete Time, Cut Time, Insert Silence, Crop, Split Range | M6a (`m6a-ui-tools`; 10.11; "The Range Selection tool" below) |
| `3` | Split | P1-8 |
| `4` | Glue | M5b (`m5b-ui-edit-more`), for adjacent pieces of the same media; anything else needs parts. The joined clip keeps the first piece's fade in and takes the last piece's fade out. The command `edit.glue` joins each such run of the selection; Cubase gives it no key, so it is unbound and reached from the Glue tool and the Edit menu (3.6) |
| `5` | Erase | M5b (`m5b-ui-edit-more`) |
| `6` | Zoom | M6a (`m6a-ui-tools`) |
| `7` | Mute | M6a (`m6a-ui-tools`, on `clip.set_mute`: `m6a-engine-clip-mute`, the mute half of E-9) |
| `8` | Draw (automation points; "Automation lanes" below). Cubase's volume curve of a clip is not in M6a | M6a (`m6a-ui-automation`) |
| `9` | Play (audition from the click point) | M6a (`m6a-ui-tools`) |
| `F9` / `F10` | Previous / next tool | M6a (`m6a-ui-tools`; "Previous and next tool" below) |

**Automation lanes** (`m6a-ui-automation`; decided by Fable, delegated by the maintainer, in the plan phase of M6a's third wave). The mockup draws no lane, so what follows is the app's, on existing tokens.

- **Opening.** The arrow is an app-only button with the mockup's `chev` icon at the track header's lower-left corner, absolutely positioned so that no part of the mockup moves, with `aria-expanded`. It is rendered with `features.automationLanes`. Whether a track's lanes are open is kept per track, per session id, in `siann.layout.v1`.
- **Rows.** Open, the track's block grows by one lane row of `--track-h` per row, under the track's own lane, in the track list (a lane header) and in the event display (`laneTops` counts them): Volume and Pan always, then each lane that exists on one of the track's sends (`level`) and then on its plugin slots, in `sends` and chain order. A row without a lane entity is empty.
- **The lane header** is app-only (`shell.css`, existing tokens). It shows the parameter's name (a plugin slot's parameter by its id until the UI has a parameter list); its `title` is the name and the precision: sample-accurate for gain, pan and level (`features.automation.precision.builtin`) and for a slot whose instance reports `sampleAccurateParameters` in `engine.status`, block-accurate for any other slot (one with no instance in `engine.status` included). Without `features.automation.precision` the title is the name only.
- **The curve** is drawn by the content canvas from the document's points, under the segment rule of the architecture spec ("Automation", Lanes and evaluation: a hold before the first and after the last point). Gain and level are on the fader taper of 4.5 C7, from minus infinity to +6 dB; pan and a slot's normalized value are linear. A point is the 3.2 px disc `draw()` uses for a handle; a lane whose `read` is false is drawn at 45 %. Its colours come from `tokens.ts`.
- **Draw** (`tool.draw`, key `8`, `tool-8`, the mockup's `tool('pen',8)`) is rendered with `features.automationLanes` and the commands `automation.add_lane` and `automation.set_points`; in `F9` / `F10`'s order it stands between Mute and Play. A press on an open lane row adds a point at the frame under the pointer, snapped as an edit's frame is (`Ctrl` / `Cmd` without snap), with the value under the pointer clamped to the target's range as an integer, and a drag before the release moves it; a press on a point drags that point. Outside a lane row the tool does nothing.
- **Object Selection** on a lane row: a click selects a point (`Ctrl`-click toggles), a drag moves the selected points in time and value, a drag on a segment moves its two end points in value only, and `Delete` or `Backspace` removes the selected points.
- **Edits.** A point stays strictly between its neighbours (clamped one frame short) and at or after frame 0. Each release is one `command.execute`: `automation.set_points` with the lane's whole list or, on a row without a lane, `automation.add_lane {laneId, target, points, read: true}` with the id the engine derives for a write pass (`lane_` and the first 16 hex digits of the SHA-256 of `<ref>/<param>`, with `#<n>` on a clash; architecture spec, Write modes, item 8), so that a pass and a drawn point agree on the entity. One undo restores it. Removing the last point leaves the lane. The edit guard applies (4.5 C5).
- **Not in M6a** (`docs/harness/follow-ups.md`): lanes of buses and of the master have no row, because they have no track header; a plan's lane steps get no ghost; lanes on sends and slots are shown and edited but not created from the UI.

**Clip handles**, shown on hover or selection (`research/cubase.md` 2.3, 2.4, 8.3):

| Handle | Gesture | Status |
|---|---|---|
| Lower-left and lower-right corners | Resize; `Ctrl` disables snap | P1-8 (today's trim moves from the whole edge to the corners; the edge stays a 4 px target as well) |
| Upper-left and upper-right triangles | Drag sets the fade in / fade out length: the fade's end snaps to the grid, `Ctrl` disables snap, the two fades together never exceed the clip, one `clip.set_fade` on release (one revision; a release at the starting length sends nothing). A double-click on a fade handle or inside the fade's shaded area switches that side's curve between linear and equal power (one `clip.set_fade`, same length). Shown on the hovered and the selected clip, only when `features.clipFades` and the command `clip.set_fade` are listed. A side that has no fade takes the curve linear when a drag or a typed value gives it a length; a side that has one keeps its curve. On a side without a fade the double-click sends nothing. The fade handle's box (the triangle with the 4 px hit margin of the other handles) is hit before the 4 px edge and the body; the lower corners, the volume control and the repeat handle do not overlap it. Where the two fades meet, the handle nearer the pointer is taken. The handle is hit only with the Object Selection tool; a drag changes the dragged clip only, also when several are selected (10.11, 23) | M5b: `m5b-ui-fades` (UR-6) |
| Volume control at the bottom left | Hold to get a small fader; `Shift` fine; the change is shown in brackets | P1-8 (`clip.set_gain`) |
| Middle of the right border | Drag right to repeat copies: the count is the drag's distance in selection spans, rounded to the nearest whole span (half a span or more is one copy), and the release sends one `command.execute` of the copies (as `Ctrl+K`). Drawn and hit on the selected clips, as `draw()` draws it (a 3.2 px disc in `select` on the border, half way down below the title strip); on an unselected clip that point is the right edge's resize target | M5b (`m5b-ui-edit-more`) |

**How a fade is drawn** (`m5b-ui-fades`). The fade takes `draw()`'s colours and handle: the `bg-0-a550` shade between the curve and the clip's top edge below the title strip, a 1 px `select` line, and the 8 x 6 px `select` triangle at the fade's end on the title strip's lower edge. Its shape is not `draw()`'s decorative curve but the real gain curve of the architecture spec (`x` for linear, `sin(x*pi/2)` for equal power, mirrored for the fade out) at the fade's real length, and the waveform columns are scaled by that gain. A clip that is neither hovered nor selected draws the scaled waveform and the shade without handles.

**Marker track** (`m5b-ui-markers`; `research/cubase.md` 2.7, 7.2). `Alt`-click adds a position marker (snapped); `Ctrl`-drag on empty space draws a cycle marker; a drag moves a marker (snapped, `Ctrl` ignores snap, as for clip edges); dragging a cycle marker's edge resizes it (`marker.move` with `length`); a click selects a marker and `Delete` removes it; a double-click on the name renames it in place; a double-click elsewhere on a cycle marker sets the locators to it with one `session.set_locators`. Each is one `command.execute` and one revision. `Shift+3..9` address position markers only (numbers are unique per kind). `Shift+N` / `Shift+B` walk both kinds in position order: the position markers and the starts of the cycle markers, the nearest one after (or before) the project cursor. Cubase's `Ctrl+1..9`, `Shift+Num 1..9` and `Ctrl+M` are not in M5b.

How markers are drawn: a position marker takes `draw()`'s parameters (the 2 px flag bar, the 14 % tint, the label "N  name"), its tint running to the next position marker or to the end of the last clip. A position marker at or past the end of the last clip (and every one in a session without clips) draws its flag bar and label with no tint. The marker entity has no colour, so its colour is a track-palette token chosen by a stable hash of the marker id, the rule track colours follow until E-2. A cycle marker, which the mockup does not draw, is a tinted range over its own length with a bar at both ends and its name, drawn above the position tints. A ghost marker uses the `ai` tokens with its step number. The pixel result for `marker-track` is reported, not blocking (10.9), and `marker-track` joins `pixels.dynamic` only if the maintainer says so.

**Editing** (`research/cubase.md` 2.2, 2.3, 7.4):

| Operation | Convention | Status |
|---|---|---|
| Select; add; all; none | Click; `Shift`-click; `Ctrl+A`; `Ctrl+Shift+A` (Select None, `edit.selectNone`); a drag on empty space with the Object Selection tool draws a rubber band that selects every clip whose box it touches (edges included), `Shift` adding to the selection; arrow keys step | P1-8 single and `Shift`; rubber band and `Ctrl+Shift+A` M5b (`m5b-ui-edit-more`); arrow-key stepping phase 3 |
| Move, also across tracks | Drag; `Ctrl` constrains | P1-3 (exists); constrain P1-8 |
| Copy | `Alt`-drag | P1-8 (`clip.place`) |
| Duplicate | `Ctrl+D` | P1-8 |
| Repeat | `Ctrl+K`: a dialog asks for the count (1 to 99) and the selection is copied that many times, copy k shifted by k times the selection's span (the start of its earliest clip to the end of its latest), keeping tracks and offsets; one `command.execute` of `clip.place` (and `clip.set_fade` for a clip with fades) | M5b (`m5b-ui-edit-more`) |
| Split at Cursor | `Alt+X`: the selected clips, or every track under the cursor when nothing is selected | P1-8 |
| Delete | `Delete` or `Backspace` | P1-3 (exists) |
| Cut / copy / paste | `Ctrl+X/C/V` at the cursor; `Alt+V` at origin. Copy keeps the selected clips in an in-memory clipboard of the renderer (media, source start, length, volume, fades, track and offset from the earliest start); cut is copy and one `clip.remove` per clip. Paste places the clipboard with its relative positions and tracks: its earliest clip at the project cursor (`Ctrl+V`) or where it was copied from (`Alt+V`), one `command.execute` of `clip.place` and `clip.set_fade`. A clip whose track or media is gone is left out; nothing is sent when none remains. The clipboard is not the system's, and `Ctrl+C` / `Ctrl+V` in a text field keep their own meaning | M5b (`m5b-ui-edit-more`) |
| Nudge position and edges | `Ctrl+Left/Right`; `Alt+Left` start left, `Alt+Shift+Right` start right, `Alt+Shift+Left` end left, `Alt+Right` end right (the key-command table, 3.6). The step is one grid step at the selection's start (the grid type's, also with snap off). Position: `clip.move` of every selected clip, the whole selection stopping at the timeline's start. Start: `clip.trim` and `clip.move` together, the audio staying where it is, clamped at the media's start and the timeline's start and at one frame of length. End: `clip.trim`, clamped to the media's length and one frame. One `command.execute` for the selection | M5b (`m5b-ui-edit-more`) |
| Snap on / off | `J` | P1-8 |
| Snap type | Grid in P1-8; Grid Relative, Events and (Magnetic) Cursor in M5b (`m5b-ui-edit-more`); Shuffle in phase 3. Events is magnetic to the starts and ends of other clips and, from `m5b-ui-markers`, to position markers and the start and end of cycle markers. The snap type menu opens from the snap field's chevron, a right-click on the field, or `Down` / `Alt+Down` on the focused field; a click elsewhere on the field and `J` still turn snap on and off. The field's `<em>` names the type | |
| Grid type | Bar, Beat, Adapt to Zoom | P1-8 |
| Crossfade | `X` | E-9 |
| Mute clips | `Shift+M` / `Shift+U` / `Alt+M` | M6a (`m6a-ui-tools` on `m6a-engine-clip-mute`; "The Mute tool" below) |
| Rename | `F2` | E-4 |
| Undo / redo | `Ctrl+Z` / `Ctrl+Shift+Z` | P1-2 |
| Glue (tool `4`, `edit.glue`) | A click joins the clip with the next clip of its track when the two are adjacent (the next starts where it ends) pieces of the same media with continuous source positions (the next one's source start is this one's source start plus its length): one `command.execute` of `clip.remove` of the next piece and `clip.trim` of the first to the sum of the lengths, and `clip.set_fade` on the first when the pieces carry fades. The joined clip keeps the first piece's fade in and its volume, and takes the last piece's fade out (none when the last has none), so a split followed by a glue restores the clip. Anything else is refused with a toast naming why (no next clip, a gap or an overlap, other media, a source position that does not continue) and sends nothing. `Alt`-click joins every following piece of the run in one list. A click on a selected clip, with more than one selected, joins each run of the selection (`edit.glue`; singletons are left alone) | M5b (`m5b-ui-edit-more`) |
| Erase (tool `5`) | A click removes the clicked clip (one `clip.remove`) | M5b (`m5b-ui-edit-more`) |
| Edit history list | Edit > History | E-16 |
| Info line: show the selection's name (the clip's title, with its track's colour), start, end, length, offset, volume, fade in, fade out. Positions (start, end) read bar.beat.sixteenth.tick: bar, beat and sixteenth 1-based, the tick within the sixteenth 0 to 479 at 1920 ticks per quarter (`9.1.1.0`). Lengths and the offset read bars.beats.sixteenths.ticks counted from zero (`3.3.0.0`). The volume is dB with two decimals (`0.00 dB`). The fade fields read the fade length in whole milliseconds, `<n> ms` (frames * 1000 / sampleRate, rounded half up; `0 ms` for no fade), the same text in every locale, as the mockup's row reads (`Fade In 12 ms`); a typed value is milliseconds, with or without the `ms` suffix, and is converted to media frames, clamped so fade in + fade out never exceeds the clip's length. The fade fields follow the same rule as the other editable fields: `Enter` adds the primary clip's change to the same side of every selected clip, `Ctrl+Enter` sets each to the typed value; each clip's side is clamped to 0 up to its length less its other fade, which does not change; one `command.execute` with one `clip.set_fade` per clip that changes, nothing when the typed value equals the one shown or does not parse. Milliseconds become frames as `round(ms * sampleRate / 1000)` (10.11, 23). The top bar's position display keeps bar.beat.tick (3.1) | `Ctrl+I` toggles it | Read-only P1-3; the name field and the mockup's formats P1-11 (10.8, 2); editing of start, length, offset and volume M5b (`m5b-ui-edit-more`): a click on the value (or `Enter` on it) opens a text field in its `b.num` holding the value; `Enter` applies the typed value relatively to every selected clip (the primary clip's change, the typed value minus its value, added to each), `Ctrl+Enter` (`Cmd+Return` on macOS) absolutely (every selected clip set to the value), `Escape` or leaving the field cancels; one `command.execute`, nothing when nothing changes or the text does not parse. Start is a `clip.move` (the selection stopping at the timeline's start), length a `clip.trim` (one frame up to the media's end), offset a `clip.trim` of the source start (0 up to the media's length less the clip's), the clip staying where it is, and volume a `clip.set_gain` within -60 to +6 dB. A typed position may leave out trailing parts (`9` is `9.1.1.0`), and a volume may leave out `dB`. End stays read-only; the fade fields M5b (`m5b-ui-fades`) |
| Pool: the session's media by name; a click arms placing | `Ctrl+P`; the event display's context menu | P1-16 (`m5-ui-port-toolbar`), a window of its own that the resting window does not show (10.8, 1); the Media tab replaces it in `m5b-ui-media`, and `Ctrl+P` opens that tab |
| Open the editor in the lower zone | Double-click on a clip's body, or `Return` on a selected clip (2.1); both are `editor.open` (3.6), which shows the lower zone on its Editor tab ("The sample editor" below). The double-click is tested after the fade hit test: a double-click on a fade handle or inside a fade's shaded area keeps its fade meaning (`m5b-ui-fades`, which lands first: 10.11, 10), and only what is left, a hit on the body, opens the editor. The volume control, the corner handles, the 4 px edges and the repeat handle do not open it, and neither does a double-click with another tool than Object Selection or with a modifier held (`Alt`-click splits, `Shift` toggles the selection). The double-clicked clip becomes the only selected clip. With several clips selected (`Return`) the editor shows the primary one, the clip the info line reads | M5b (`m5b-ui-editor-channel`) |
| Drag tooltip with the new position and delta | — | P1-3 |
| Drop audio files from the OS | — | E-5 |

**Snap types** (`m5b-ui-edit-more`; `research/cubase.md` 2.5). Snap off, or `Ctrl` held while resizing, leaves every type alone.

- **Grid**: a frame snaps to the nearest line of the grid type (P1-8); a moved selection takes the delta that puts the dragged clip's start on a line.
- **Grid Relative**: a move keeps the dragged clip's offset from its grid line: the delta is a whole number of grid steps (in ticks, through the tempo map). A single frame (a resize, a split, a placement, a locator) snaps as Grid does.
- **Events**: magnetic to the starts and ends of the other clips on any track (the clips being dragged are not targets). A frame within the tolerance of the nearest such edge goes to it; outside the tolerance it stays where it is. A move tries the dragged clip's start, then its end.
- **Magnetic Cursor**: the same against the project cursor.

The tolerance is `SNAP_MAGNET_PX` (8 px) at the current zoom, in frames 8 times the frames per pixel. The snap type is a per-viewer setting of the layout store (`siann.layout.v1`, `snap.type`; an unknown value reads as Grid), as snap and the grid type are.

**The Range Selection tool** (tool `2`, `m6a-ui-tools`; `research/cubase.md` 2.1, 7.4). A drag on the lanes selects a range of time: from the frame under the press to the frame under the pointer, each snapped as an edit's single frame is (the toolbar's snap type and grid; `Ctrl`, `Cmd` on macOS, without snap), never before 0, over every track from the lane under the press to the lane under the pointer, contiguous in track order. A drag under `DRAG_THRESHOLD_PX`, or one that leaves a range of zero length, clears the range; so do `Escape`, choosing another tool and a session without the range's tracks (a removed track leaves the range, and a range without tracks is gone). The range is drawn on the overlay as the rubber band is (a `--select` outline over a 12 % `--select` fill) from its start to its end on its lanes, and drawing it sends nothing. The range is a selection of time, not of clips, and stays in place after an operation. Each operation is one `command.execute` of the existing clip commands (`clip.trim`, `clip.place`, `clip.move`, `clip.remove`, and `clip.set_fade` and `clip.set_mute` for the pieces), at the snapshot's revision: one revision, restored by one undo, and nothing is sent when no clip of the range's tracks changes. Only the audio-domain clips of the range's tracks change:

| Operation | Key (Cubase) | What it sends |
|---|---|---|
| Split Range (`edit.splitRange`) | `Shift+X` | Every clip that strictly crosses an edge of the range is split there, a clip over both edges into three pieces |
| Crop (`edit.crop`) | none (Cubase gives Crop Range no key; Edit > Crop) | Every clip that overlaps the range and reaches past it is trimmed to the range (`clip.trim`, with `clip.move` for a cut start); a clip wholly inside or wholly outside the range is left alone (Cubase's Crop Range) |
| Delete Time (`edit.deleteTime`) | `Shift+Backspace` | The range is taken out and the gap closed: a clip wholly inside is removed, a clip crossing an edge loses the part inside (a clip over both edges keeps its left part where it is and its right part becomes a new clip at the range's start), and every clip that starts at or after the range's end moves left by the range's length |
| Cut Time (`edit.cutTime`) | `Ctrl+Shift+X` | Delete Time's list; the parts inside the range go to the clipboard (Ctrl+C's, 3.2 "Editing"), their origin the range's start, so `Ctrl+V` pastes them |
| Insert Silence (`edit.insertSilence`) | `Ctrl+Shift+E` | A clip crossing the range's start is split there, and every clip that starts at or after the range's start (its right piece too) moves right by the range's length |

A piece takes the clip's source where it lies, its volume and its media. The piece that keeps a clip's start keeps its fade in and the piece that keeps its end keeps its fade out, each shortened to fit the piece (the fade in first, as `clip.trim` does); a piece that loses that end loses that fade (`"0"`). The first piece of a clip keeps the clip's id (`clip.trim`, and `clip.move` where it moves, then `clip.set_fade` for a side the trim's rule does not already leave right); every other piece is a new clip (`clip.place`, then `clip.set_fade` and, for a muted clip, `clip.set_mute {muted: true}`), as split does. The operations are structural: the edit guard holds them while a proposal is heard (4.5 C5); choosing the tool and drawing a range are not edits. The tool and the operations exist only where the engine lists `clip.trim`, `clip.place`, `clip.move` and `clip.remove` (3.0). Paste Time, Adjust Fades to Range and Play Selection Range stay phase 3.

**The Zoom tool** (tool `6`). A click on the lanes zooms in one step (`ZOOM_STEP`, as `H`) about the pointer, an `Alt`-click zooms out one step about it, and a horizontal drag zooms to the dragged frames (the box is drawn on the overlay while dragging, as the rubber band); a drag under `DRAG_THRESHOLD_PX` is a click. It changes the view only, as `H` and `G` do, and sends no request. It needs no engine method, so it is always rendered.

**The Mute tool** (tool `7`). A click toggles the clicked clip's mute. A drag sets every clip the pointer crosses to the state the first one took (the opposite of the first clip's state at the press); clips already in that state are left out, and the release sends one `command.execute` of `clip.set_mute` per clip that changes, nothing when none does. `Shift+M` mutes, `Shift+U` unmutes and `Alt+M` toggles each selected clip, one `command.execute` (Edit > Mute, Unmute, Toggle Mute). A muted clip is drawn at `CLIP_DIMMED_ALPHA`, the alpha `draw()` gives a clip of a muted track, on any track. The tool, the keys and the menu items exist where the engine lists `features.clipMute` and the command `clip.set_mute`; otherwise the tool's box is the empty `.tool-empty` box (3.0). They are structural: disabled with the edit guard's reason while a proposal is heard.

**The Play tool** (tool `9`). A press on a clip plays from the frame under the pointer: `transport.locate` there, then `transport.play`. The release, a cancelled pointer or the window losing focus sends `transport.stop` and then `transport.locate` back to where the project cursor was before the press. A press on empty space, while playing or recording, or while the previous press has not finished sends nothing. Rendered where the engine lists `transport.play`, `transport.stop` and `transport.locate`; with no audio device it is disabled and its tooltip gives the transport's reason (3.0), and a press sends nothing. It changes no document, so the edit guard does not hold it.

**Previous and next tool** (`F9`, `F10`; `tool.previous`, `tool.next`). The previous or the next tool in the toolbar's order (1 to 9) among those this engine renders and that are enabled now (the edit guard and the device as above), wrapping at both ends. `F10` is the key that opens the menu bar on Windows and Linux: the dispatcher prevents its default when it runs `tool.next`, so the menu bar does not open. No tool key fires from a text field: the dispatcher lets only the focus keys through there (3.6).

**The sample editor** (`m5b-ui-editor-channel`; the lower zone's Editor tab, UR-18). The tab shows one clip, the app's selected (primary) clip, the one the info line reads; with no clip selected its body is the catalog's line ("No clip selected") and nothing else, with no placeholder control (3.0). On the MixConsole tab the editor is not mounted. What it draws, top to bottom:

- **A ruler**, the event display's: the session's bars and beats through the tempo map. The editor's x is the session's frame, so the clip's range sits where the clip sits in the project, and the source is drawn from the clip's position less its source start.
- **The whole source's waveform**, not only the clip's part of it: one min/max column per device pixel from the engine's peak pyramid (`PeaksCache`, the level the event display's rule picks), in the track's colour.
- **The clip's range marked**: its two ends as 1 px `select` lines, and the source outside the range dimmed with the fades' shade (`bg-0-a550`).
- **A volume control**: `draw()`'s box at the range's lower left, with its value, as on the clip.

The first view fits the whole source across the width, with the event display's margin. `H` and `G` zoom it in and out about the range's centre (the view's nearest edge while the range is out of view) while the lower zone has the focus (3.6); the view is the editor's own, never the layout store's, and follows the clip when the clip moves.

| Gesture | Result |
|---|---|
| Drag an end of the range (4 px either side of it; the nearer end) | The event display's trim: `clip.trim` on the right end, `clip.trim` with `clip.move` on the left, with the same snap settings and types at the editor's zoom (Magnetic Cursor to the project cursor, read from the realtime playhead), `Ctrl` (`Cmd` on macOS) without snap, never before the timeline's start. The overlay shows where the end would land and the snap guide while snap applies |
| Drag the volume control vertically | `clip.set_gain`, as the clip's volume control on the event display; `Shift` fine. The overlay shows the gain the release would set |

A release is one `command.execute` with the revision the drag began on: one revision, restored by one undo. A release under the drag threshold, or one that changes nothing, sends nothing, and a click sends nothing. A press on the ruler or outside the range hits nothing. Every command goes through the capability rule (the engine lists the op) and the edit guard, as on the event display. The editor reads only the read model, the peak pyramid and the playhead, and adds no protocol request. How it is drawn: 5.2.

### 3.3 Track list

| Feature | Cubase convention | Status |
|---|---|---|
| Header: colour, number, name, M, S, gain and pan readout, mini meter | M and S cannot be removed | P1-3 |
| `M` / `S` act on the selected track | No modifier | P1-8 |
| Exclusive solo; Solo Defeat | `Ctrl`-click S; `Alt`-click S | Exclusive phase 3 (one `command.execute`); defeat E-17 |
| Rename | Double-click the name; `Return` confirms | P1-3 (`track.rename`) |
| Add track | `T`; `+` above the list; double-click empty space | P1-3 |
| Remove selected tracks | `Shift+Delete` | P1-8, with confirmation |
| Select / toggle / range-select tracks | Click / `Ctrl`-click / `Shift`-click | P1-8 |
| Reorder by drag | Green insertion line | E-3 |
| Height | Drag the lower border; `Ctrl` = all | P1-3 |
| Colour | Inherited by clips and channels; `Alt+Shift+C` | Assigned P1-3; chosen by the user with E-2 |
| Record enable, monitor | `R` | M5b (`m5b-ui-recording`). Record enable on the header, the strip and the Inspector (`track-N-record`, `strip-N-record`, `inspector-record`; `R` acts on the selected track); monitor in the Inspector (`inspector-monitor`), the one place the mockup draws it (10.11, 16) |
| Read / write automation; show lanes | R / W; arrow at the lower-left corner | M6a (`m6a-ui-automation`; 3.2, "Automation lanes"; 3.5) |
| Folder tracks, group channels | — | M6c |
| Visibility, type filter, find track | `Ctrl+F` | Phase 4, with virtualisation |

### 3.4 MixConsole

Strip order, top to bottom, as in Cubase (`research/cubase.md` 5.3): (insert rack) · pan · M S e · fader with meter · level and peak values · R W and record · name on the colour.

| Feature | Cubase convention | Status |
|---|---|---|
| Lower-zone MixConsole in track order | `Alt+F3` | P1-4 |
| Fader, -inf to +6 dB, finer near 0 dB | Volume Max defaults to +6 dB (confirmed in the Cubase manual) | P1-4 |
| Reset a control; fine adjust; type a value | `Ctrl`-click; `Shift`-drag; double-click the value | P1-4, for every value control in the app |
| Wheel over a control changes it | Subject to a preference | Phase 3, with the preference (every phase 1 value control sits in a zone that scrolls, where the wheel is off by default, and no preference UI exists yet) |
| Pan | Balance panner; `Ctrl`-click centres | P1-4 |
| Meter with peak hold; click the peak value to reset | Global Meter Settings | P1-4 |
| Clip indication | — | P1-4 |
| M, S shared with the track list | — | P1-4 |
| Master meter | — | P1-4 (the engine publishes `master`) |
| Master fader | — | E-11, in M5b (`m5b-engine-master`, `m5b-ui-inserts-master`) |
| Master mute, master insert rack, the master's `e` | — | M6c (`m6c-engine-master-channel`, `m6c-ui-master-channel`; 10.11) |
| Inspector, Track tab: name, colour, M, S, volume, pan | Left zone | P1-4, drawn with the strip's own controls; sections in phase 3 |
| Notepad: the track's notes | Inspector section | M5b (`m5b-engine-track-notes`, `m5b-ui-notepad`; UR-17) |
| Inserts: slots, bypass, open editor, add, remove | Racks; a slot's own `e` | M5b (`m5b-ui-inserts-master`) |
| Channel zone (the Channel tab); Channel Settings | `Ctrl+Alt+C`; `e` on a strip and in the Inspector | M5b (`m5b-ui-editor-channel`) |
| Sends, bus strips, output routing to a bus | — | M5b (`m5b-engine-buses-sends`, `m5b-ui-sends-buses`; UR-10) |
| Groups, VCA, link groups | — | M6c |
| MixConsole window | `F3` | Phase 5 |
| Mixer undo separate from edit undo | `Alt+Z` | Not planned: SIANN has one journal, and that is the point of it |
| Loudness, DSP load | — | E-13, in M5b (`m5b-ui-meter`) |

**The Notepad** (`m5b-ui-notepad`, UR-17; 10.11, 24) is the mockup's `sec('Notepad','')`, shut by default. Its head toggles it (a click, Enter or Space; `aria-expanded`), and whether it is open is kept in `siann.layout.v1`. Open, its body holds one text area with the selected track's notes; the mockup does not draw the open state, so it is built from the shared `.sec` and `.sec-b` rules with app-only `shell.css` rules on existing tokens, and no new token. Leaving the text area (a click elsewhere, Tab, Shift+Tab, F6, Shift+F6), or Mod+Enter (Ctrl+Enter; Cmd+Return on macOS), commits one `track.set_notes` for the track the draft belongs to (an emptied text sends `""`), and only when typing left the text different from what the area showed. Mod+Enter is handled by the text area itself, not by a preset binding, and then returns the focus to the left zone; it does not collide with `plans.primary` (3.6), because the dispatcher runs no command from a text field. Escape discards the draft and returns the focus to the zone. While the text area has the focus no command key other than the focus keys of 2.1 runs (typing `m` does not mute), and the keys of an input-method composition belong to the input method. A refusal (`invalid_notes`) keeps the draft and shows the refusal line. A change that arrives while a draft is dirty leaves the draft, and a line says the notes changed elsewhere; committing then overwrites that change as one revision, and Escape shows it. A clean area follows the document: the selection, other connections, undo and applied plans. Drafts are per track and in memory only, and a track's draft goes when the track leaves the document. The area shows stored CR LF (and a lone CR) as LF and sends LF. `track.set_notes` is structural for the edit guard (4.5 C5). On an engine that does not list the command `track.set_notes` the section is absent and its box stays empty (3.0).

Decided by Fable, delegated by the maintainer, 2026-11-18 (10.11), where the plan phase of M5b found a part of the strip with no backend or no defined behaviour:

- **`e` is Edit Channel Settings, and in SIANN that is the Channel zone.** The `e` of a track strip (`strip-N-edit`) selects that track and shows the Channel zone (2.1) on it; it is lit while the zone shows that track, and pressed again it hides the zone. The Inspector's `e` (`inspector-edit`) does the same for the selected track. It needs no engine method, so it is on every track strip and is never absent. It lands with `m5b-ui-editor-channel`. A plugin's editor is opened from its slot, which carries its own bypass, `e` and Remove (elements added to the mockup's slot; `m5b-ui-inserts-master`). A slot's `e` is lit after the `editorOpen` of the last `plugin.open_editor` / `plugin.close_editor` result: the engine has no event for a window closed from its title bar (`docs/harness/follow-ups.md`).
- **The master in M5b has a fader and a meter.** The master has gain only (architecture spec, "Gestures": the master has no pan or mute target), and a plugin slot belongs to a track or a bus. So the master's M, its insert rack, its `e` and the row of its buttons (`strip-master-mute`, `strip-master-inserts`, `strip-master-edit`, `strip-master-buttons`) stay absent with their boxes empty (3.0) through M5b, and belong to M6c: `m6c-engine-master-channel` adds `master.set_mute` and plugin slots on the master, `m6c-ui-master-channel` ports the parts. Criterion E of the usable release asks for the master fader, which `m5b-ui-inserts-master` lands.
- **The rack switches** (`mixer-racks`, at the right of the lower zone's tab row) choose what the rack row of the strips shows. `m5b-ui-inserts-master` lands the part with one switch, Inserts, which shows and hides the insert racks (kept in `siann.layout.v1`). `m5b-ui-sends-buses` adds Routing and Sends: the rack row then shows one rack at a time, the one whose switch is lit, so the strip keeps its seven rows and no shared rule or token changes. The Routing rack holds one `.slot`, the output selector, showing the name of the bus the track or bus outputs to, or the master's name; a press opens the list (the master, then the buses in `busOrder`; on a bus strip the other buses, every one of them offered: the engine refuses a loop with `routing_cycle`, shown as a refusal line at that selector and as the error's catalog text, and the selector keeps its value). The second position of the row is an empty box. The Inspector's Out row (`.irow` with `.pick`) is the same selector for the selected track. Pressing a lit switch turns it off and the rack row is then the empty box; pressing another lights it alone. `siann.layout.v1` keeps `racks.shown: "routing" | "inserts" | "sends" | null`; a stored `racks.inserts` true or false reads as `"inserts"` or `null`. A switch is rendered only where its rack can be (Routing: `features.buses` and `track.set_output`; Sends: `features.sends` and `send.add`; Inserts as today). Stacked racks would need a change to `lower-zone.css` and `tokens.css`, which is the maintainer's. "Narrow" and the menu the mockup draws beside the switches have no behaviour defined (the strip width of 2.3 has no narrow layout yet), so neither is rendered; they are in `docs/harness/follow-ups.md`.
- **A bus strip** has the track strip's controls. Where `features.automationWritePasses` is listed, its pan is a gesture on `{ref: bus:<id>, param: pan}` as a track's (it sounds while it is dragged, one revision at its end; `m6a-ui-automation`); otherwise it is one `bus.set_pan` at the release, because an engine from before M6a takes only `gain` on a bus as a gesture. Adding and removing a bus are the commands `mixer.bus.add` and `mixer.bus.remove`, unbound and in the application menu (3.6). A press on a bus strip outside its controls selects the bus: app state beside the track selection, which it does not change (the Inspector keeps showing the selected track); the selected bus strip carries `.sel` and `aria-selected`, and selecting a track, or Escape with the lower zone focused, clears it. `mixer.bus.remove` acts on the selected bus and is disabled in the application menu while none is selected. A bus is renamed by a double-click on its strip's name tag (Enter commits one `bus.rename`, Escape cancels, an empty or unchanged name sends nothing), the rules of the track header's rename. `mixer.bus.add` sends one `bus.add` named "Bus N" (the catalog's word, N the lowest free number). A bus strip's colour is the palette entry of its id, as a track's (timeline/track-colour.ts); its record and `e` boxes stay empty; its R and W are `m6a-ui-automation`'s (3.5), in the mockup's `.btns` automation row with the record box left empty, and the master's automation row holds R and W only, as the mockup's `strip-master-automation` does (its two spans carry no `data-part` id, so the app's two buttons carry none either); its Sends rack is an empty box (a send goes from a track). Bus strips stand after the track strips, in `busOrder`, then the ghost strips of a plan under review, then the master; a bus meters under `bus:<id>`. Removing a bus that has sends or routed tracks or buses asks first in the confirmation dialog, naming the tracks whose sends go and the tracks and buses rerouted to the master; one `bus.remove` is one revision, and one undo restores the bus, its sends and the routing (10.11, 25).
- **The Sends section and the send slot** (`inspector-sends`, `m5b-ui-sends-buses`; 10.11, 25). The Sends section is `sec('Sends', body, count)` with a body whenever `features.sends` and `send.add` are listed: one `.islot` per send of the selected track in `sends` order, then one `.islot.empty` "+ Add send", the count at the right of the head; it is therefore open where the mockup draws it shut, a difference the fidelity report shows and the side-by-side screenshot notes (the gate is `report`). A send slot, in the rack (`.slot`) and in the Inspector (`.islot`), is the insert slot's markup with app-only elements on the `shell.css` rules the insert slot already has (`.slot-btn` / `.islot-btn`, `.slot-name` / `.islot-name`; no shared rule or token changes): an on button (`send.set_enabled`, `aria-pressed`), the target bus's name, which is the level control (a horizontal drag is one gesture on `{ref: send:<id>, param: level}` and one revision, Shift fine, Ctrl-click 0 dB, a double-click types a value, arrow keys step, the value in its tooltip and `aria-valuetext`), a pre/post switch (`send.set_pre`, reading PRE or POST), and Remove (`send.remove`). The empty slot opens a list of the buses in `busOrder` (the plugin picker's popup without the search field) and sends one `send.add` post-fader at 0 dB; with no bus it is `aria-disabled` with the reason. The strip's sends rack follows the insert rack's two-slot rule (3.4). In a strip's 80 px slot the four controls do not fit beside a usable level, so the level keeps the room: hover or focus shows on and Remove beside the bus name, and PRE / POST shows there only while it holds the keyboard focus (it stays in the tab order; the Inspector's slot always shows it); a pre-fader send's name is set in italics and the slot's tooltip names PRE or POST (`shell.css`, `.send-slot`; the review of the feature's first round found the level squeezed to nothing while the slot was hovered).
- **The Inspector's Routing section** (`inspector-routing`) is ported by `m5b-ui-sends-buses`, which depends on `m5b-ui-recording`: its In row hosts the input selector that feature lands, and is empty when `features.recording` is not listed. Until the section lands, `m5b-ui-recording` renders that In row alone, with the mockup's `.irow` markup, at its place inside the box held for the section; the section's head, its Out row and its `data-part` id arrive with `m5b-ui-sends-buses`, which ported them (10.11, 25): `sec('Routing', ...)` with its two `.irow` rows, each a label and a `.pick`; the Out row is the output selector of the Routing rack for the selected track.
- **A lit `e`** (second round, 10.11, 11) is the class `on` and `aria-pressed="true"`. The shared rules have `.msr.m.on`, `.s.on`, `.r.on` and `.rd.on` and no `.msr.e.on`, and the mockup never draws `e` lit, so its look is an app-only rule `.msr.e.on` in `shell.css` on existing tokens (background `--bg-5`, colour `--tx-1`, border `--tx-3`); no shared rule and no token is added. A bus strip gets no `e` in M5b: the Channel zone shows a track, so that box stays empty.
- **The Channel zone with no track selected** is shown empty, without a placeholder, as Cubase's Channel tab is. The strip in the zone does not carry `data-part-item="strip"`, so the MixConsole's `strip-N` numbering (10.3) does not shift while the zone is open. The mockup draws neither the zone's content nor the Editor tab's: both are built from the shared rules and existing tokens, with app-only rules in `shell.css` and no new token.
- **The rack row of a strip holds two slots,** as the mockup draws it (second round, 10.11, 12): `--strip-inserts-h` is 34 px and a `.slot` 14 px. With fewer than two inserts the remaining positions are empty `+` slots (the mockup's `.slot.empty`). With two or more the rack lists every slot in signal order followed by one empty slot and scrolls vertically inside its row: by the wheel, and a focused slot scrolls into view; no scrollbar is drawn. That is one `shell.css` rule on the strip's rack; no shared rule or token changes. Every empty slot inserts at the end of the chain. The Inspector's Inserts section lists every slot without a limit, then one `.islot.empty`. A rack that grows with the chain would need `lower-zone.css` and `tokens.css`, which are the maintainer's.

### 3.5 Automation, recording, plugins

- **Automation (M6a):** R and W on the header and strip, W red when armed; a lane opens from the arrow at the header's lower-left corner; points and segments edited with tools `1` and `8`. Every channel has them, bus strips and the master included. R is the document's (a lane's `read`), so undo and applied plans move it; W is the engine's arm state, which they do not move and which is off after a session is reopened. The write mode is Write, Touch or Latch, with Trim as a modifier of Touch and Latch, chosen in the Inspector's Automation section (architecture spec, "Automation", Write modes; decided by Fable, delegated by the maintainer, 2026-12-05). Cross-Over and an automation panel are not in M6a, and `F6` stays `focus.nextZone` (3.6).
  - **R** is lit while a lane on one of the channel's targets reads. A press on a lit R sends one `command.execute` holding one `automation.set_read {read: false}` per reading lane on the channel's targets; on an unlit R, one `{read: true}` per lane on them (one revision either way). On a channel with no lane on its targets R is `aria-disabled` with the reason (3.0: it works in this build, not in this state). R is rendered with `features.automationLanes` and the command `automation.set_read`, and is under the edit guard (4.5 C5).
  - **W.** The write mode (Write, Touch, Latch) and Trim are one app-wide choice held in memory, Touch without Trim at each launch. A press on an unlit W sends one `automation.arm` for the channel's targets with that mode and trim; on a lit W (any of its targets armed, by any connection) one `automation.arm {mode: "off"}` for them. W is the engine's arm state and commits nothing, so the edit guard does not hold it.
  - **The look of a lit W** is the class `on` and `aria-pressed`. The shared rules light M, S, record and read only, so it is an app-only `shell.css` rule on the existing tokens `--rec`, `--rec-line` and `--rec-ink`, selected without a new class: `[data-part$="-write"].on`, `[data-part-of="write"].on` and the master's second button inside `strip-master-automation`. No shared rule and no token is added.
  - **The Inspector's Automation section** is the mockup's `sec('Automation','',L('Read'))`: its head shows Read or Off at its right (the selected track's R) and toggles like the Notepad's (shut by default, kept in `siann.layout.v1`). The mockup does not draw its body: it is built from the shared `.sec-b`, `.irow` and `.pick` rules with app-only `shell.css` rules on existing tokens and holds the mode selector and a Trim switch. They show the selected track's armed mode and trim while it is armed, else the app's choice. A change sets the app's choice and, when the selected track is armed, re-arms its targets with one `automation.arm`; other armed channels keep theirs. Trim is `aria-disabled` with the reason while the mode is Write, and choosing Write clears it. Without `features.automationWritePasses` the section has its head only.
  - **Refusals.** A refused `automation.arm` (`too_many_armed`, `not_found`, `not_supported`) and an `automation.pass_ended` with `committed: null` raise a toast with the error's catalog text.
  - **The control during a pass.** While a write pass is open on a target the control shows the pass's value: when `gesture.end` answers `writing: true` the overlay stays until `automation.pass_ended` for that target (or an `automation.armed` without it) arrives. A fader does not otherwise move with a reading lane in M6a (`docs/harness/follow-ups.md`).
- **Recording (M5b, `m5b-ui-recording`; M6b's `m6b-ui-loop-record` makes these parts right for a loop recording and adds none; takes in lanes and choosing a take are `m6b-ui-take-lanes`, drawn by `2026-12-20-siann-ux-review/arrange/mockup.html`, section `takes-a`):** record enable on the header, the strip and the Inspector, monitor in the Inspector, and the input selector as the In row of the Inspector's Routing section; a growing red clip with a live waveform; punch at the locators; pre-roll and count-in. While recording, the shell holds `powerSaveBlocker('prevent-app-suspension')` [E3].
  - Loop recording (`m6b-ui-loop-record`, M6b; decided by Fable, delegated by the maintainer, 2026-12-20): the red clip is the running pass (from the left locator after the first wrap); after the commit a track's unmuted clips are drawn over its muted ones and hit-tested in that order; while the record state says `committing`, Record is disabled with the reason.
  - Takes in lanes (`m6b-ui-take-lanes`; decided by the maintainer, 2026-12-20, UX review 11A): each pass is a lane below its track with its number, its time and "選用" (Use). A click on the lane or on Use chooses the whole take; the chosen one is bright, the others dim; Up and Down move the choice. The lanes open once by themselves when a loop recording ends, and the "4 次" (4 takes) button in the header closes and opens them. Closed, the clip's title names the take and opens a menu that changes it. "只保留選用的" (Keep the chosen one) and "拆成音軌" (Takes to tracks) are below the lanes. The listen button in the mockup is left out until the engine can play a take without changing the document.
  - Record enable is a `.msr.r` (lit `on` and `aria-pressed` while armed) that sends one `record.arm`; arming is engine state, read from `record.changed` and from `engine.status` at connect. It is disabled with the reason while recording (the engine answers `invalid_state`) and, aria-disabled with the reason, on a track without an input or with no input open.
  - Monitor is the Inspector's `.msr` with the mockup's `mon` icon. A click sends one `track.set_monitor`: `off` to `input`, `input` or `auto` to `off`. It is lit (`on`, `aria-pressed`) while the mode is not `off`, its tooltip names the mode (so an `auto` set by a plan or another connection shows), and it is rendered only with `features.monitoring` and the command `track.set_monitor`. Its lit look is an app-only rule `.i-btns > [data-part="inspector-monitor"].on` in `shell.css` on existing tokens (`shell.css` names no `.msr` selector, and the button keeps the mockup's class list, so the rule takes the button's `data-part`). A way to choose `auto` in the UI is a follow-up (`docs/harness/follow-ups.md`).
  - The input selector lists the open input's channels (`engine.status` `device.input.channels`) as mono ports and stereo pairs and sends one `track.set_input {port, channels}` (or `null`); a track input beyond the open input is shown as unavailable. It is disabled while the track records (`track_recording`).
  - The red clip starts at the take's `startFrame` (null during a count-in and until the first captured frame, so nothing is drawn before it) and ends at the playhead, drawn by the event display's overlay from the record state, the playhead clock and the input meter (`input:<trackId>`) at display rate, with no React commit per frame. The committed clip (`clp_<takeId>`, one revision) replaces it on `session.changed`. An early end (`endedBy` `overflow`, `disk`, `device`) raises a toast with its reason.
  - The meters of armed tracks (header and strip) read `input:<trackId>` while the legend has it.
  - Pending takes (`pendingTakes` of the auth reply and of `session.sync`) are listed in a dialog with Keep (`record.recover_take {accept: true}`, one revision) and Discard (`accept: false`) per take.
- **Plugin windows:** native editors stay engine-owned windows. The UI's part is the insert slot and later the generic parameter list.

### 3.6 Key commands: one layer, presets on top

Every command has an id (`transport.cycle`, `edit.splitAtCursor`, `zone.left.toggle`). A preset is a table from keys to command ids; menus, tooltips and the future key-command editor read the same table. Tool modifiers (`Alt` = copy, `Ctrl` = constrain) are a second small table, as in Cubase's Tool Modifiers page. The dispatcher sends a key to the focused zone first, then to the window.

- **"Cubase" is the default preset.** Its bindings are the ones in this section and in `research/cubase.md` section 7.
- **SIANN additions**, all on keys Cubase leaves free, and the zone-scoped rows that give a Cubase key a second meaning in one zone:

| Command | Key | Why |
|---|---|---|
| Go to project start | `,` | Laptop fallback for `Num .` |
| Cycle on / off | `/` | Laptop fallback for `Num /` |
| Go to left / right locator | `Shift+1` / `Shift+2` | Laptop fallback for `Num 1` / `Num 2` (Cubase's markers 1 and 2) |
| Record | `Ctrl+Shift+R` | Laptop fallback for `Num *` (M6b) |
| Show Plans | `Ctrl+Alt+P` | |
| Hear the other side while auditioning | `Shift+A` | |
| Run the selected plan's primary action (Approve N of M, Apply or Merge: 4.5 C4) | `Ctrl+Return` (`Mod+Enter` in the preset: `Cmd+Return` on macOS), with the right zone focused | Bound by `m5b-ui-audition`, with `Shift+A`. The `⏎` the mockup draws on the primary button stands for this key; the button shows it once the key is bound (3.0) |
| Show / hide ghosts | `Ctrl+Alt+G` | |
| New Project, Open, Save | `Ctrl+N`, `Ctrl+O`, `Ctrl+S` (`project.new`, `project.open`, `project.save`; Cubase's own keys, window scope, `m5b-ui-project`) | Shown as the File menu's accelerators, never registered there |
| MixConsole | `F3` shows the lower zone until the window exists | |
| Start / Stop | `Shift+Enter` / `Shift+0` (`transport.start`, `transport.stop`; `m5b-ui-keymap`) | Laptop fallbacks for numpad `Enter` and `Num 0`; `Shift` and the digit mirror `Num 0`, as `Shift+1` / `Shift+2` mirror `Num 1` / `Num 2`. `Shift+Enter` stays a line break in a text field (the dispatcher leaves text fields their keys) |
| Set left / right locator to the cursor | `Ctrl+1` / `Ctrl+2` (`transport.setLeftLocator`, `transport.setRightLocator`; `m5b-ui-keymap`) | Laptop fallbacks for `Ctrl+Num 1` / `Ctrl+Num 2`. Cubase's Set Marker 1 and 2, whose markers 1 and 2 are the locators: listed as a difference in the audit, as `Shift+1` / `Shift+2` are |
| Rewind / Forward | `-` / `=` (`transport.rewind`, `transport.forward`; `m5b-ui-keymap`) | Laptop fallbacks for `Num -` / `Num +`, on the keys that carry them on the main block |
| Nudge cursor left / right | `Ctrl+-` / `Ctrl+=` (`transport.nudgeCursorLeft`, `transport.nudgeCursorRight`; `m5b-ui-keymap`) | Laptop fallbacks for `Ctrl+Num -` / `Ctrl+Num +`. The key is always taken where the engine lists `transport.locate` (it does nothing without a device), so a browser tab (5.8) never zooms on it |
| Sample editor zoom in / out | `H` / `G` (`view.zoomIn` / `view.zoomOut`) in the lower zone's scope (`m5b-ui-editor-channel`) | The event display's own keys, bound a second time in the lower zone's scope: while the lower zone has the focus they zoom the sample editor of the Editor tab (3.2), and on the MixConsole tab, where the editor is not mounted, they decline. The project zone's `H` / `G` are unchanged |

- **The zones' and the editor's commands** (`m5b-ui-editor-channel`; 2.1), window scope: `zone.channel.toggle` (`Ctrl+Alt+C`, and the Channel zone button) shows and hides the Channel zone; `zone.tab.next` and `zone.tab.prev` (`Ctrl+Alt+Right` / `Ctrl+Alt+Left`) step to the focused zone's next and previous tab, wrapping, and do nothing in a zone with one tab; `editor.open` shows the lower zone on its Editor tab with the selected clip, and does nothing with no clip selected. `editor.open` has no row of its own in the preset: it is reached from a double-click on a clip's body (3.2) and from `Return` on the project zone with a clip selected, through `focus.enterZone` (the focus keys below). Numpad `Enter` stays `transport.start`.
- **Not copied from Cubase:** `Home` / `End` selecting the top and bottom track stays, but `F2` means only "rename" (there is no transport panel), and the nudge-edge keys follow the key-command table, not the manual's conflicting range page: `Alt+Left` moves the start left, `Alt+Shift+Right` the start right, `Alt+Shift+Left` the end left and `Alt+Right` the end right.
- **Commands without a key.** A command Cubase gives no default key stays unbound in the preset and is reached from its tool or from the application menu, whose items `m5b-ui-keymap` completes: Studio Setup (`studio.setup`) and the ten Open Recent entries (`project.openRecent.1` to `project.openRecent.10`), menu-only, `m5b-ui-project`; Glue (`edit.glue`, `m5b-ui-edit-more`, Edit > Glue), Add Bus and Remove Bus (`mixer.bus.add`, `mixer.bus.remove`, `m5b-ui-sends-buses`, Project > Add Bus and Remove Bus since `m5b-ui-keymap` completed the menus; they were in the Studio menu until then), Key Commands (`help.keyCommands`, Help > Key Commands), Crop (`edit.crop`, `m6a-ui-tools`, Edit > Crop: Cubase gives Crop Range no default key). The key-command audit forbids taking a key Cubase gives to another command, unless the audit lists the difference (below).
- **The rest of the toolbox** (`m6a-ui-tools`; 3.2, "Tools"), all in the project zone's scope, on Cubase's keys: `tool.range` (`2`), `tool.zoom` (`6`), `tool.mute` (`7`), `tool.play` (`9`), `tool.previous` (`F9`), `tool.next` (`F10`); `edit.muteClips` (`Shift+M`), `edit.unmuteClips` (`Shift+U`), `edit.toggleMuteClips` (`Alt+M`); `edit.splitRange` (`Shift+X`), `edit.cutTime` (`Ctrl+Shift+X`), `edit.deleteTime` (`Shift+Backspace`), `edit.insertSilence` (`Ctrl+Shift+E`), and `edit.crop`, unbound. Each exists only where its tool's capabilities are listed (3.0, 3.2). The range operations and the three mute commands are structural: while a proposal is heard (4.5 C5) their keys decline and their menu items are disabled with the guard's reason; the tool keys, Zoom and Play are not. A range operation with no range, and a mute command with no clip selected, does nothing and leaves the key its default.
- **The Draw tool** (`m6a-ui-automation`; 3.2, "Automation lanes"): `tool.draw` (`8`, Cubase's key), in the project zone's scope, where its capabilities are listed; `F9` and `F10` step over it between Mute and Play. A point is removed with `edit.delete`, which takes the selected automation points before the selected clips. R, W and their Alt keys for every track stay without a key in M6a (the audit lists them as `no-backend`).
- **The application menu** (`m5b-ui-keymap`; 10.11, 26). The renderer builds the menu's model (`shell/app-menu.ts`) and the shell turns it into Electron's native menu (`app/src/main/menu.ts`). Seven menus, in this order, each label from the three catalogs; every item carries its command id, shows the chord the preset binds to that command (the window's binding first, then the zone's) as its accelerator and never registers it, and runs through the `CommandRegistry` the same handler the key runs, in the scope of its preset binding (an unbound command in the scope that registers it: `edit.glue` in the project zone's). An item is in the model only where its command can run on this engine (3.0), and a structural item is disabled with the edit guard's reason in its label while a proposal is heard (4.5 C5).
  - **File:** New Project, Open, Open Recent (the ten entries); Save, Rename Project (`project.rename`), Show in File Manager (`project.showInFolder`; "Show in Finder" on macOS); Export Audio Mixdown (`project.exportAudio`); then the platform's Close (macOS) or Quit, a role item with the catalog's label. The last three commands are `m5c-ui-export`'s and have no key. Rename Project is structural. Save As, Export DAWproject and Close Project are absent until the app can do them.
  - **Edit:** Undo, Redo; Cut, Copy, Paste, Paste at Origin, Delete; Duplicate, Repeat, Split at Cursor, Glue; Split Range, Crop, Delete Time, Cut Time, Insert Silence (`m6a-ui-tools`); Mute, Unmute, Toggle Mute (`m6a-ui-tools`, the selected clips); Select All, Select None. Undo, Redo, Cut, Copy, Paste and Select All act on a text field instead while one has the focus: the renderer tells the shell, and the shell calls the web contents' own `undo()`, `redo()`, `cut()`, `copy()`, `paste()` or `selectAll()` for the click (the Edit menu carries no roles, and macOS's text fields need these items).
  - **Project:** Add Track, Remove Selected Tracks; Add Bus, Remove Bus; Add Marker; Media.
  - **Transport:** Start/Stop, Start, Stop, Record; Cycle, Metronome; Go to Project Start, Go to Left Locator, Go to Right Locator, Set Left Locator, Set Right Locator, Locators to Selection; Rewind, Forward; Enter Position, Enter Tempo; Punch In, Punch Out.
  - **Studio:** Studio Setup, MixConsole.
  - **Window:** Left Zone, Lower Zone, Right Zone, Channel Zone, Plans, Show / Hide Ghosts; then the platform's Minimize, a role item with the catalog's label. A View menu (reload, devtools) is added under `SIANN_SHELL_DEVTOOLS=1` only.
  - **Help:** Key Commands (`help.keyCommands`, no key).
- **Tooltips read the same table.** A control whose action is a bound command shows its key in its tooltip after the label (`tipWithKey`: "Stop (Num 0)", "停止（Num 0）"), the key written for the platform by `formatChord` (`Ctrl+Alt+L` on Windows and Linux, `⌘⌥L` on macOS; numpad keys as `Num 0`, `Num -`). No menu, tooltip, `kbd` or catalog string writes a key itself: catalog strings that name a key take it as a `{key}` placeholder. A unit test (`key-literals`) fails on a key literal in the renderer or the shell outside the preset, the tool modifiers and the formatter's name table.
- **The key-command audit** (`m5b-ui-keymap`; acceptance 1). `app/test/unit/support/cubase-reference.ts`, test data outside the code under test, transcribes `research/cubase.md` section 7: one row per default Windows key, with its section, Cubase's command, the key as the research writes it and the chord in the preset's notation, and either the SIANN command id the preset binds to that chord or a reason. The reasons are: **no backend yet** (`no-backend`, naming the ticket or milestone that brings it: an engine ticket `E-n`, a feature id such as `m6a-ui-automation`, or a milestone or phase such as M6a, M6b, M6c, phase 3, phase 5), **not planned** (`not-planned`: a Cubase window or workflow SIANN does not copy, 9.3) and **replaced by a SIANN addition** (`siann-addition`, naming the row of the table above that takes the key). A second list, `DIFFERENCES`, names each preset chord that Cubase gives to another command (`Shift+1` / `Shift+2` and `Ctrl+1` / `Ctrl+2`, the locators on Cubase's markers 1 and 2; `F3`, the lower zone's MixConsole until the window exists; `F6`, zone focus on Cubase's Automation panel; `Ctrl+P`, the Media tab that replaced the Pool; `Return`, the focus key that also opens the editor). The audit test fails on a row whose chord the preset binds to another command without a reason, on a `no-backend` reason that names no ticket or milestone, and on a preset chord that matches a row of another command and is not in `DIFFERENCES`; a guard test parses section 7 of the research file and fails when the keys it writes per subsection differ from the transcription's.
- **The Key Commands list** (`m5b-ui-keymap`; acceptance 6; tour state 39). Help > Key Commands opens a modal dialog on the shell's dialog rules (`shell.css`, existing tokens only): a search field, then every command of `COMMAND_IDS` once, grouped by category (Transport, Markers, Tools, Edit, Track, Zoom, Navigate, Zones and windows, File, Plans), each row the command's name from the catalogs (`command.<id>`) and its keys from the preset formatted for the platform, in scope order; a command without a key shows an empty key cell. The search matches a command's name or a key, in the current language and in the key's written form. The list is read-only: no row takes focus to rebind, and rebinding stays the key-command editor of phase 3. `Escape` closes it.
- **"Logic" preset, later.** A second table, not a hybrid, because the two sets collide. The conflicts found in `research/logic.md` section 9.1:
  1. Tools: one active tool on number keys (Cubase) against two concurrent tools chosen from a pop-up on `T` (Logic).
  2. Bare number keys: tools (Cubase) against screensets (Logic).
  3. Single letters: Cubase spends them on edit commands (`S` solo, `M` mute, `G`/`H` zoom, `X` crossfade); Logic on window toggles (`X` mixer, `E` editor, `I` inspector, `B` browser).
  4. Split and repeat: `Alt+X`, `Ctrl+D`, `Ctrl+K` against `Cmd-T`, `Cmd-R`, `Cmd-J`; Logic's `K` is the metronome.
  5. Return to zero and cycle: numpad `.` and `/` against `Return` and `C`; Cubase's `C` is the metronome.
  6. The lower pane: tabs (Cubase) against one shared slot (Logic).
  7. Inspector: a stack of sections against two channel strips that follow the signal.
  8. Folders: folder track plus group channel plus VCA against folder stack and summing stack.
  9. Comping: lanes and a Comp tool against take folders with Quick Swipe.
  10. Playlists: Track Versions against track alternatives.
  11. Automation: flat modes against modes plus Trim and Relative modifiers.
  12. Fader ceiling: +6 dB in both; no conflict.
  13. Snap: Shuffle is a snap type in Cubase and a drag mode in Logic; Logic's Smart snap follows zoom.
  14. Right-click: context menu with an optional toolbox against a shortcut menu or a third tool.

  Items 1 to 5 are pure key bindings and are what the preset changes. Items 6 to 11 are behaviour; SIANN follows Cubase there and a preset does not change them.
- A key-command editor (rebind, search, export) is phase 3; the table makes it a view, not a rewrite.
- **Focus keys** (2.1) are rows of the same table in the window scope: `Tab` / `Shift+Tab` (`focus.next` / `focus.prev`), `F6` / `Shift+F6` (`focus.nextZone` / `focus.prevZone`), `Enter` (`focus.enterZone`, on a zone only; in the project zone with a clip selected the key is `editor.open` instead, 2.1) and `Escape` (`focus.zoneRoot`, from a control only). They run before any element's own key handler, and where they do not apply (`Tab` in the top bar, `Enter` on a button) the key keeps its default. They are the only keys that act while a text field has focus, as the platform's own `Tab` and `F6` do; `Enter` is not one of them. Keys on a focused divider (arrows, `Home`, `End`, `Enter`) belong to the divider and do not reach the preset, so the track `Home` / `End` above are unaffected. `F6` is Cubase's Automation panel key (3.5): SIANN keeps `F6` for zone focus, and the Automation panel takes another chord when M6a adds it.

**Borrowed from Logic, in later phases** (`research/logic.md` 9.2):

| Idea | Where |
|---|---|
| Zoom history (back, forward) and one key that toggles between fitting the selection and fitting everything | Phase 3 |
| Cycle follows the selection (Logic's Auto Set Locators; also a Cubase preference) | Phase 3 |
| An optional hold-modifier second tool over the number-key tools | Phase 3, off by default |
| Click zones on the arrow tool (Cubase's own Combine Selection Tools is the same idea) | Phase 3 |
| One key that infers fade-in, fade-out or crossfade from the range | With E-9 |
| A gain change on a range that splits at its edges and applies clip gain | Phase 3 |
| Quick Swipe comping, and saved, named comps | After M6b, no milestone yet (decided by the maintainer, 2026-12-20: M6b offers choosing a whole take only). A comp is a small plan: hashable, reviewable, auditioned on a branch, so an agent can propose one |
| Track alternatives sharing one strip, with inline audition | After M6b |
| Folder against summing stack as an explicit choice when grouping | M6c |
| A second inspector strip that follows the signal to the output or send target | M6c |
| Relative automation as a separate offset curve | Considered in M6a |

### 3.7 Audit against the Cubase must-haves

Every row of `research/cubase.md` section 9.1.

| # | Must-have | Where it lands |
|---|---|---|
| 1 | Play / stop on `Space`, visible project cursor | P1-2 |
| 2 | Timeline with a ruler split into locator half and cursor half | P1-3 (cursor half, drag-zoom), P1-7 (locator half) |
| 3 | Object Selection: select, move, resize from the lower corners | P1-3, P1-8. Sizing modes "moves contents" and "time stretch": phase 3 and not planned |
| 4 | Undo / redo with a visible history list | Keys and buttons P1-2; the list needs E-16 |
| 5 | Snap toggle and snap type menu | P1-8 (Grid); Grid Relative, Events and Magnetic Cursor M5b (`m5b-ui-edit-more`); Shuffle phase 3 |
| 6 | Grid type tied to the time format, with Adapt to Zoom | P1-8 |
| 7 | Split at cursor and split tool | P1-8 |
| 8 | `Alt`-drag copy, duplicate, repeat | P1-8; repeat M5b (`m5b-ui-edit-more`) |
| 9 | Horizontal and vertical zoom on keys and wheel | P1-3 |
| 10 | Zoom Full, Zoom to Selection | P1-3, P1-8 |
| 11 | Left and right locators with cycle | P1-7 on E-1 |
| 12 | Header with M, S, record enable, monitor, name | P1-3; record enable and monitor M6b |
| 13 | MixConsole in the lower zone and as a window | P1-4; window phase 5 |
| 14 | Strip: pan, M, S, e, fader, meter, peak value, name, colour | P1-4; `e` M5b (`m5b-ui-editor-channel`: it opens the Channel zone, 3.4) |
| 15 | Fader with +6 dB top, `Ctrl`-click reset, `Shift` fine | P1-4 |
| 16 | Peak-hold meters, clickable peak readout, clip indication | P1-4 |
| 17 | Info line that shows and edits the selection | Shows P1-3; edits M5b (`m5b-ui-edit-more`) |
| 18 | Inspector for the selected track | Basic P1-4; sections phase 3 |
| 19 | Zones that show and hide, with buttons and keys | P1-1 |
| 20 | Editor in the lower zone on double-click | Phase 3 |
| 21 | Fade handles and clip gain on the clip | Gain P1-8; fades M5b (`m5b-engine-clip-fades`, `m5b-ui-fades`: the fade half of E-9) |
| 22 | Crossfade on overlapping clips | E-9 |
| 23 | Range Selection tool with range operations | M6a (`m6a-ui-tools`): Split Range, Crop, Delete Time, Cut Time and Insert Silence, each one `command.execute` composed of existing clip commands (3.2); Paste Time phase 3 |
| 24 | Time display with switchable formats | P1-2 (Bars+Beats, Seconds); Samples phase 3; Timecode not planned |
| 25 | Record with punch and pre-roll | M6b |
| 26 | Metronome with count-in | P1-7 on E-1; count-in M6b |
| 27 | Tempo and time signature | Display P1-2; edit phase 3; signature E-10; tempo track later |
| 28 | Markers and cycle markers | M5b (`m5b-engine-markers`, `m5b-ui-markers`) on E-8 |
| 29 | Automation R / W with lanes | M6a |
| 30 | Automation curve editing | M6a |
| 31 | Automation write modes | M6a |
| 32 | Inserts, EQ and sends as sections | Inserts phase 3; sends M6c; no built-in EQ is planned (an EQ is a plugin) |
| 33 | Folder tracks and group channels | M6c |
| 34 | Track height per track and globally | P1-3 |
| 35 | Track colours inherited by clips and channels | P1-3; user-chosen with E-2 |
| 36 | Track visibility and filtering, synced with the mixer | Phase 4 |
| 37 | Auto-scroll, suspended while editing | P1-2; stationary cursor phase 3 |
| 38 | Exclusive solo and Solo Defeat | Phase 3; defeat E-17 |
| 39 | Nudge on a separate nudge grid | Phase 3 |
| 40 | Rebindable key commands and tool modifiers | The layer and the Cubase preset P1-1; the editor phase 3 |

## 4. The AI-native parts

### 4.1 Principle

A plan is a set of changes to things the user can already see. So it is shown on those things. The right zone is for reading the plan as a whole and for deciding; the event display and the MixConsole are for judging each change in place.

### 4.2 Ghosts

Everything proposed is violet, dashed and hatched, and carries its step number.

| Change | In the event display | In the MixConsole and Inspector |
|---|---|---|
| Add track | Hatched lane and dashed header at its position | Dashed strip labelled "new" |
| Place clip | Ghost clip with waveform (the media already has peaks) | — |
| Move / trim clip | Original dims to 38 %, as the mockup's `draw()` (10.8, 5), ghost at the new place, arrow between them | — |
| Remove clip or track | Original dims, cross-hatched in violet | Strip dims |
| Gain | Readout in the header shows `-9.0 → -6.0` | Ghost cap at the new position, joined to the real cap; the value shows both |
| Pan | — | Violet tick on the knob at the new angle |
| Mute / solo | Dashed ring on the button | Same |
| Rename | Header shows `FX → FX Riser` | Name shows both |
| Locators (with E-1) | Ghost band in the upper ruler | — |
| Fade (with UR-6; `m5b-ui-fades` adds the kind) | Ghost curve on the clip: the proposed fade in / fade out drawn dashed in the agent violet over the clip with its step number; a fade set to 0 shows the current curve cross-hatched | — |
| Marker add / move / rename / remove (with E-8; `m5b-ui-markers` adds the kinds) | Ghost flag or ghost range in the marker track, numbered by step; a moved or removed marker dims. A marker step has its step text in the Plans tab ("Add marker Verse at 5.1.1.0", "Move marker 3 Chorus to 9.1.1.0") and counts under the card's "edit" chip | — |
| Bus or send (with UR-10) | — | Bus add / remove; send add / remove (`m5b-ui-sends-buses` adds the kinds `bus-add`, `bus-remove`, `send-add`, `send-remove`): a dashed strip labelled "new" after the bus strips, in step order (ids `strip-bus-ghost`, then `-2`, ...); a removed bus's strip dims with its step badge, and so do the send slots its removal cascades; a dashed slot numbered by step in the track's sends rack and in the Inspector's Sends section; a removed send's slot dims. |
| Master gain (with E-11; `m5b-ui-inserts-master` adds the kind) | — | Ghost cap on the master fader joined to the real cap; the value shows both |
| Insert add / remove / bypass (`m5b-ui-inserts-master` adds the kinds) | — | Dashed slot numbered by step in the rack and in the Inspector; a removed slot dims; a dashed ring on the bypass button |

Data: `plan.preview` already returns `{ref, before, after}` per entity against the current head. Ghosts are a pure function of the plan's steps, that result, the snapshot and the ticked steps, so **no protocol change is needed for ghosts**. The function lives beside `plans/describe.ts` and is unit-tested. `plan.preview` answers for the whole plan, not per step, so (10.11):

- a ghost's values come from the preview's `before` with the ticked steps applied in order, as `plans/step-rows.ts` already does, never from `after` wholesale;
- the step number is the 1-based index in the full plan;
- a cascade (the clips of a removed track) belongs to the step `plans/entity-homes.ts` homes it to when that step is ticked and on the same track, and otherwise to the `track.remove`. `entity-homes.ts` homes an entity no step names to the first step whose ids its change carries, and a removed clip carries its media id, so it can be homed to an earlier step that only shares that media (a `clip.place` of the same media on another track); the clip goes because its track goes, and its ghost carries the `track.remove`'s number. The Plans card's disclosure keeps `entity-homes.ts`'s home (no entity of the preview is dropped, 10.10), so in that case the disclosure lists the clip under the earlier step while its ghost names the `track.remove`;
- a ghost whose track exists neither in the snapshot nor through a ticked `track.add` is not produced;
- the locator ghost takes its new values from the `session.set_locators` step itself and its before from the preview's `locators:locators` entity, which `plans/entity-homes.ts` homes to no step;
- each proposed track has ids of its own: the first `track.add` of a plan keeps the mockup's (`track-ghost*`, `lane-ghost`, `strip-ghost*`), a later one takes `ghost-2`, `ghost-3` and so on in step order. The ghost strip's insert row stays an empty box: a proposed track has no slots.
- the master-gain ghost takes its new value from the `master.set_gain` step and its old one from the preview's `master:master` entity, or 0 dB when the entity is absent (the master is absent at 0 dB); an insert ghost (`insert-add`, `insert-remove`, `insert-bypass`) needs its track in the snapshot: an insert on a track a ticked `track.add` proposes is not drawn, and the ghost strip's row stays empty.
- the fade ghost (`fade`, `m5b-ui-fades`) is drawn on the clip's box as the ticked steps before it leave it: on the ghost clip of a ticked `clip.place`, `clip.move` or `clip.trim`, else on the clip itself; its old fades are the preview's `before` with the ticked steps applied, a ticked `clip.trim` shortening them by the engine's rule (fade in first); a fade ghost whose clip neither the snapshot nor a ticked `clip.place` holds is not produced (10.11, 23).
- the bus and send ghosts (`m5b-ui-sends-buses`; 10.11, 25): the first `bus.add` of a plan keeps the id `strip-bus-ghost`, a later one takes `-2`, `-3` in step order; a `bus.remove` dims the bus's strip and the send slots that go with it (the bus's sends in the snapshot, on the tracks that hold them). A send ghost needs its track in the snapshot and its bus in the snapshot or in a ticked `bus.add`. The other bus and send steps (`bus.set_*`, `bus.rename`, `send.set_*`, `track.set_output`) get no ghost in M5b and are read on the plan card, whose rows `plans/describe.ts` words in the three catalogs; ghosts for them are in docs/harness/follow-ups.md.

Where they are drawn: in the event display, on the content layer (5.2), because a placed ghost clip has a waveform and a dimmed original changes pixels that layer owns; the overlay carries only the outline of the hovered step's ghosts. The track header carries its own (the gain readout with both values, the dashed ring on M or S as the mockup's `th()` draws `.msr.ghost`, both names on a rename). The header's gain readout writes both values without their unit, as the table does, and its cell grows to hold them; where the name cell left of M and S is narrower than both names, the old name gives way first and the name's title holds both whole. A removed track's header dims as its strip does and carries its step badge, and its lane is cross-hatched under its clips. The mockup has no markup for some ghosts this table asks for: a ghost in the Inspector's Volume and Pan rows, both names on a rename, the dimmed strip of a removed track, the cross-hatched removed clip, the locator ghost band, the header's gain readout. Each is an element or a drawing the app adds, styled in `shell.css` on the existing `--ai*` tokens, and the port test expects no mockup markup for them. In the Inspector's rows the ghost is, as on the strip, a ghost thumb on the Volume slider at each ticked step's new position (the strip's `.cap.ghost` look), joined to the thumb before it by a violet line, and a violet tick on the Pan slider (the knob's ghost needle and its dot), both hidden from assistive technology, with the pending value written after the current one.

Linking: hovering a step outlines its ghosts and scrolls the event display and the MixConsole by the least amount that shows them. A ghost that lives only on a track header (gain, pan, mute, solo, rename) has nothing on the canvas to outline: the event display scrolls vertically, never sideways, to that track's row, and the track list, which follows its vertical scroll, shows the header. The target button on a step row is the keyboard path to the same: it also shows the lower zone's MixConsole when the ghost is on a strip and it is hidden, and it pins the highlight until another step is located or the pointer enters another row. It sends no request. Clicking a ghost pins its step: the row is `.hot` with `aria-current`, the right zone opens on the Plans tab and the row scrolls into view. Unticking a step removes its ghosts, so the picture always shows exactly what "Approve N of M" would do. A pill in the toolbar names the overlaid plan and toggles ghosts (`Ctrl+Alt+G`); until E-7 gives plans a title, the pill and the Inspector's "Agent changes" section name a plan as 4.3 does, by its first step in user wording and "N steps" (through one helper, which `m5b-ui-ghosts` extracts from the audition banner and the banner then uses), so the fidelity report shows their text differing from the mockup's until `m5b-ui-plan-metadata`. The pill is not in the DOM while no reviewable plan is selected (3.0).

The mockup has no markup for the slot ghosts either (`m5b-ui-inserts-master`): the dashed slot of a proposed insert with its step number (in the rack and in the Inspector), the dimmed slot of a removal and the dashed ring on a slot's bypass button. They are app-only rules in `shell.css` on the existing `--ai*` tokens, on the mockup's `.slot` and `.islot`, and the port test expects no mockup markup for them. The master's ghost is the mockup's own: `.gline` and `.cap.ghost` in its `.ftrack`, with both values in its readout, as `strip()` draws a track's. The slot's bypass, `e` and Remove are elements added to the mockup's `.slot` (in a strip's narrow slot the name comes first, and they show while the slot is hovered or holds the focus, a pressed one always); in the Inspector the mockup's `.islot` already holds `<em>e</em>`, which stays the `e` control's place, and only bypass and Remove are added.

### 4.3 Audition

- The hearing switch (Main | Proposal) is at the top of the right zone and repeated in the status bar. `Shift+A` flips sides while a plan is auditioned. It always reflects `audition.changed`, never a guess.
- While the proposal is heard, the window gets a 2 px violet frame and a banner under the top bar: "Hearing proposal: Lift the chorus — main is unchanged. [Hear main] [Merge] [Discard]". Ghosts turn solid (they are what is playing) and the values they replace show as faint outlines. Solid means no hatch and no dash: in the event display a ghost clip, the proposed lane, a removed lane, a removed clip and the locator band; a proposed track's header and strip; the ghost cap, gain line, pan pointer and the ring on M and S; and, since `m5b-ui-inserts-master` landed beside this feature, a proposed insert's slot, the ring on a slot's bypass and the master's ghost cap and gain line (the master's gain is the branch's where the snapshot holds `master:master`); and, since `m5b-ui-fades`, the fade ghost's curve (a solid violet line, no dash and no hatch; main's fade stays drawn by the clip itself, so no faint outline is redrawn). A faint outline (`--ai-a300`) redraws main's value where the ghost would otherwise hide or move it: the fader's cap and the Inspector's Volume thumb at main's gain, and a moved or trimmed clip's original at main's place (instead of the clip at 38 %); a removed clip keeps its original at 38 % under the solid body. Pan, mute, solo and a rename need no redrawn outline: main's value is the control itself (the knob's own pointer, the M or S button's state, the old name before the arrow), next to the solid ghost. While the snapshot is held, every gain, pan, mute or solo value of a track the snapshot holds that differs from main is drawn as a solid ghost with main's value as the faint outline, whether or not a step names it (a gesture made while the proposal is heard); it carries a step number only when a step of the plan sets that field.
- Until E-7 gives plans a title, the banner names the plan by its first step in user wording and "N steps" ("Hearing proposal: Set Keys volume to -3.0 dB, 3 steps"). When the heard branch belongs to no plan the store holds, the banner reads "Hearing a proposal" without a name. P1-5 ships the banner and the hearing switch; the violet frame, solid ghosts, `Shift+A` and the branch chip stay in P2-3, which `m5b-ui-audition` landed.
- The branch chip in the top bar changes from `main r39` to the proposal's name. The chip names the plan as the banner does, through one shared helper (the title once `m5b-ui-plan-metadata` shows it, the first step and the step count before, the generic word when no held plan owns the branch), ellipsised, and returns to `main r<head>` when main is heard. While the engine is disconnected it keeps the last `main r<head>` the read model holds (the side heard is then unknown, and no branch is shown).
- Branch state comes from `proposal.changed` and `session.fetch {refs, revision}` at the branch revision; both exist today. A renderer that connects, reloads or resyncs while a proposal is open cannot learn the branch's head revision (`session.inspect` returns branch ids only and `proposal.changed` is not replayed), so after a reconnect or a sync the snapshot is dropped and is held again only from the next `proposal.changed` of that branch; until then the frame, banner, chip and switches still follow `heard`, and the ghosts stay the dashed ghosts of `plan.preview`, never solid. Branch heads in `session.inspect` would be an engine ticket outside phase 2.

### 4.4 Agent activity

- An agent row at the top of the Plans tab: name, transport (MCP), connected or not, and what it last did (E-7 and E-14, both in M5b's `m5b-engine-plan-metadata`; the row is `m5b-ui-plan-metadata`). The row reads "connected" or "disconnected", then "idle" while the agent's `lastAction` is null and otherwise the last tool in user wording (a catalog entry per MCP tool, with a generic fallback), the time (`lastActionAt`) in the tooltip. With several agents it shows the connected one with the newest `lastActionAt` (an agent that has not acted yet counts as the oldest); when none is connected, the listed one with the newest `lastActionAt`, reading "disconnected"; and "No agent connected" only when `engine.status` lists no agent at all (the engine keeps a disconnected agent listed, `limits.agentsRetained`). The row follows `engine.status` `agents` once connected and every `agent.changed` after, and is cleared when the engine goes away. The "ask the agent" box addresses the agent the row shows, through the same function.
- The Inspector has an "Agent changes" section for the selected track: which applied plans touched it, and what is pending on it.
- A new plan raises a toast and the count on the Plans button. Nothing steals focus or opens by itself during playback.
- The "Ask the agent" box is in M5b (decided by the maintainer, 2026-11-15). SIANN still has no agent runtime of its own: the box hands a request to an agent that is already connected over MCP (`m5b-engine-agent-requests`), and the agent reads it with an MCP tool and answers with a plan, with a message, or by declining it (with a message or without one). A request never changes the session; the plan it leads to is reviewed and approved like any other. With no agent connected the box is disabled and says why. The protocol shape is settled by the human gate `agent-request-shape` (architecture spec, siann-protocol item 32): the box sends `agent.request` with the text and the selected track and clip ids, the agent waits for it with the MCP tool `next_request` (a long poll answered within 25 s), a text holds 1 to 4,000 characters, and at most 16 requests per agent are open, a 17th being refused `agent_busy`, which the box shows. The text is counted in code points against `limits.agentRequestTextChars`, so a 4,000-character Chinese text sends; an empty or whitespace-only text does not send, and a refused text (`agent_busy`, `agent_not_connected`, `invalid_request_text`, or one over the limit) stays in the box with its reason. Enter sends, Shift+Enter breaks the line, and an Enter that confirms an input-method composition does not send; while the box has the focus no command runs but the focus keys of 2.1 (Tab, Shift+Tab, F6, Shift+F6, Escape), and a key that belongs to an input-method composition moves no focus.
- Every open request is listed above the box, oldest first (the order of `agent.requests`), each with its state and a cancel control; under them the most recently closed one, until the next send or until it is dismissed. The states read sent (the protocol's `pending`), taken, answered, declined, cancelled and expired. An answered request selects the plan it led to, or shows the agent's message when it was answered with one; a declined one shows the agent's message when it has one. The list is app-only (the mockup does not draw it): `shell.css` rules naming existing tokens, bounded to three rows and scrolling beyond that, so the box stays at the foot of the tab.
- The box rests at the mockup's one-line height and grows with its text to at most four lines, then scrolls; the growth is a `shell.css` rule computed from existing tokens (no new token), and the empty box on an engine without the feature is the one-line height by the same calc (3.0).

### 4.5 Answers to review section C

| | Question | Answer |
|---|---|---|
| C1 | Approval granularity; split against reject; dropped steps | Default approves the whole plan: the primary button reads "Approve N of M", N the ticked steps ("Approve 6 of 6" with every step ticked), and unticking steps lowers N ("Approve 4 of 6"). The parent is shown as "Split, 4 of 6 approved", from the `parentPlan` sub-plans already carry. Dropped steps and a reason should go back to the agent (E-7) |
| C2 | Where plan review lives; notifications | Right zone, Plans tab (`Ctrl+Alt+P`), with the badge and toast of 4.4; a drawer under 1280 px |
| C3 | Proposal shown inline; branch state while auditioning | Yes to both (4.2, 4.3); no protocol change needed |
| C4 | Apply against Audition then Merge | Decided: one primary button at a time. Not auditioning: the primary button reads "Approve N of M", N being the ticked steps, and runs `plan.approve` then `plan.apply`; with every step ticked it reads "Approve 6 of 6", as the mockup draws it (decided by the maintainer, 2026-11-15; 10.7, 3. Since P1-13, `m5-ui-port-plans`, the label "Approve and apply" is gone; the action is the same: `plan.approve`, then `plan.apply`, and with a proper subset `plan.approve {steps}`, then `plan.apply` of the sub-plan). Auditioning: "Merge". Phase 1 chains today's methods, and the Audition button runs approve, propose, hear with the card reading "approved for audition". Auditioning without approval is E-6 |
| C5 | Editing while auditioning | Edits go to the side that is heard, as the engine already does for fader gestures; the frame and banner say so. Structural edits are disabled while a proposal is heard until `command.execute` can target the branch. The guard is one predicate in the renderer (`model/edit-guard.ts`, from `m5b-ui-audition`); every later feature that adds a structural command, `media.import` or `transport.record` disables its control through it. Track mute, solo, rename and pan sent as `track.*` commands count as structural, and so do an insert, its removal and its bypass (`plugin.instantiate`, `plugin.remove`, `plugin.set_bypass`: the empty slot, the picker's choice and the two buttons of a slot are disabled with the reason; a plugin's editor window stays), and so do the media's import, rename and removal (`media.import`, `media.rename`, `media.remove`, from `m5b-ui-media`: they commit onto main as `track.rename` does; the event display takes no drop and a drop there raises a toast with the reason and sends nothing, and the Media tab's Import, a row's drag to the event display, the double-click rename and Remove are disabled with the reason, while the search and the list stay; an import that began with main heard places no clip once a proposal is heard, and says so with the reason), and so does recording (`m5b-ui-recording`; 10.11, 22): starting a recording (`transport.record`: the Record button, `Num *` and `Ctrl+Shift+R`), the input (`track.set_input`: the Inspector's In selector), the monitor (`track.set_monitor`, a `track.*` command that commits onto main as `track.set_mute` does: the Inspector's monitor button) and Keep of a pending take (`record.recover_take {accept: true}`, which commits the take onto main) are disabled with the reason and send nothing, while stopping a recording already running, record enable (`record.arm`, engine state that no revision holds) and Discard (its files go to the bundle's trash, no revision) stay; and so do a track's notes (`track.set_notes`, from `m5b-ui-notepad`; 10.11, 24): while a proposal is heard the Notepad's text area is read-only with `guard.structural` as its tooltip and sends nothing, and a draft in progress is kept and can be committed once main is heard; and so do the buses, sends and routing (`m5b-ui-sends-buses`; 10.11, 25): every `bus.*` and `send.*` command and `track.set_output` sent through `command.execute` is structural (the selectors, M, S, pan, rename, on, pre/post, Add, Remove and both menu commands are disabled with the reason); the bus fader and the send level are gestures and stay. `session.set_locators`, the tempo and undo / redo stay enabled |
| C6 | Concurrent plans; stale approved plans | Any number may wait; one is auditioned at a time. After a merge, plans whose entities changed show "Stale" with the reason in user units and Approve disabled. An approved plan that goes stale keeps its Approved badge beside the Stale badge; Apply and Audition are disabled with the reason and Reject stays; it becomes valid again if an undo restores the recorded entities (the engine never changes a plan's state on staleness, and `plan.approve` on an approved plan is `invalid_state`) |
| C7 | Fader range; dB everywhere | Decided: -inf to +6 dB, 0 dB at 75 % of travel. The taper (`mixer/taper.ts`) is piecewise linear in dB between these breakpoints of travel: 100 % = +6 dB, 75 % = 0 dB, 50 % = -12 dB, 30 % = -24 dB, 15 % = -40 dB, 5 % = -60 dB; below 5 % it is linear in amplitude from -60 dB down to silence, and 0 % is minus infinity (`INT32_MIN`, `Gain::kMinusInfinity`). So the travel is finer near 0 dB (4.2 % of travel per dB above 0 dB, 2.1 % per dB between -12 and 0 dB, 0.9 % per dB between -40 and -24 dB). Cubase's Volume Max defaults to +6 dB (`research/cubase.md` 5.4); Logic's maximum boost is +6 dB [M4]. A stored value above +6 dB pins the cap at the top and shows the true value in the warning colour. A +12 dB project setting, which Cubase also has, can follow. The mockup's script places its caps and scale labels with the same breakpoints (corrected on 2026-11-15, 10.7, 2: it had -12 dB at 45 % and -6 dB at 60 %) |
| C8 | Restart semantics | The shell reopens the same bundle; a toast gives the recovered revision; selection is cleared. Plans live in engine memory, so a restart loses them and the panel says so (E-12 persists them) |
| C9 | Reject note to the agent | The field is labelled "Reason (sent to agent)". E-7 carries the note in plan status so the agent and every client see it |
| C10 | Seconds or bars and beats; snap | Bars+Beats primary, Seconds secondary, `.` swaps them; snap on (`J`), type Grid, grid Adapt to Zoom; `Ctrl` while resizing disables snap |

## 5. Rendering and performance architecture

### 5.1 What draws what

| Surface | Technology | Why |
|---|---|---|
| Top bar, tool row, track headers, mixer strip controls, inspector, plan panel, menus, dialogs, toasts | DOM with React 19, plain CSS files, tokens as custom properties | Text, focus, accessibility and layout are what the DOM is good at. ADR-0019 already says so |
| Event display: ruler, grid, clips, waveforms, ghosts, automation later | One imperative surface made of two stacked canvases | See 5.2 |
| Playhead, loop brace, selection, drag previews, snap guides | The overlay canvas of that surface (Canvas2D) | Moves every frame; must never re-rasterise waveforms |
| All meters in the mixer | One Canvas2D behind the strips, one draw call per frame for all channels | 64 strips with one canvas each means 64 backing stores and 64 compositor layers |
| Mini meters in the track headers | One canvas over the header column (pointer events off) that paints, inside each header's `.hmeter` well, a horizontal bar with the mockup's `.hmeter i` gradient (`--meter-0`, `--play` at 62 %, `--meter-mid` at 82 %, `--err` at 100 %, over `--header-meter-scale-w`); the well is DOM, drawn by `ui/project-zone.css`, and holds no `<i>` (2026-11-18, m5-ui-port-track-list) | Same reason |
| Fader caps and knobs | DOM elements written by the gesture code in the pointer handler, before React hears of the move, not from React state: the fader's `.cap` by its `style.bottom` (a percentage of its track), the knob's needle by its SVG path's `d` (2026-11-18, m5-ui-port-mixer-strip). The value arc, the readout and the Inspector follow the gesture's overlay when React renders the track | The mockup positions `.cap` with `bottom` and draws knob() as SVG paths, which a `transform` cannot bend into an arc, so the port writes those two properties; each is one element's style or attribute, the move shows in the same frame without a React commit, and the cap and the needle never wait for a React render |
| Clip editor waveform (lower zone) | Same renderer class as the arrange surface | One implementation to make fast |

### 5.2 The event display surface

**One surface for the whole event display, not a canvas per clip or per track.** A canvas per clip multiplies backing stores, makes cross-track drags and range selection awkward, and prevents batching. The surface is sized to the viewport, never to the session; scrolling changes a transform in the renderer, not a DOM scroll offset of a huge element.

**The sample editor is a second instance of the same two-layer surface** (`m5b-ui-editor-channel`; 3.2, "The sample editor"). The lower zone's Editor tab gets a surface of its own, the same class (`timeline/LayeredSurface.ts`: two stacked canvases sized to their container in device pixels, each layer on its own animation frame, no frame pending while idle) and not a canvas inside the event display's. Its content layer holds the ruler, the whole source's waveform from the peak pyramid, the dimmed outside of the range, the range's ends and the volume control, redrawn only when the snapshot, the clip, the zoom, the size or the peaks change; its overlay holds the hover over an end, a held drag's preview with its snap guide and the gain a held volume drag would set. Its view is its own: the event display's zoom and scroll do not move it, nor it theirs.

Layers:

1. **Content layer**: grid, clips, waveforms, ghosts. Redrawn only when the snapshot, zoom, scroll, size, the selection, or the selected plan, its preview, its ticked steps or the ghosts toggle changes (a selected clip is drawn in its selected palette, with its outline and corner handles, as the mockup's `draw()` draws it; m5-ui-port-arrange-canvas).
2. **Overlay layer**: playhead, loop brace, selection, drag preview, snap guides, the outline of the hovered step's ghosts. Redrawn every frame only while playing or during a gesture; otherwise the `requestAnimationFrame` loop is stopped and an idle window does no work.

**Phase 1 keeps Canvas2D for both layers.** It is the code that exists, and it is fast enough for the M5 scenario: at most one min/max column per device pixel, taken from the pyramid level whose bins are the widest that still fit a pixel (the rule the spec already states).

**Phase 4 moves the content layer to WebGL2, hand-written, with no library.**

- Clips are instanced quads: one draw call for all clip bodies, one for all title strips.
- Each media file's peak pyramid is uploaded once as an `R16I`/`RG16I` texture, one row per level. The fragment shader reads min and max for the pixel's column and fills between them, so zooming and scrolling upload nothing and cost one draw call for all visible waveforms.
- Text (clip names, ruler numbers) stays on the Canvas2D overlay. A glyph atlas is what VS Code's terminal did for a 5 to 45 times gain [R1], but a DAW shows a few hundred labels, not a screen of text; it is not worth the code yet.
- The Canvas2D content renderer is kept behind the same interface as the fallback when WebGL2 is unavailable or the context is lost. Figma's WebGPU renderer needed exactly this kind of mid-session fallback path [R2].

**Why not WebGPU.** The workload is a few thousand instanced quads and texture lookups; WebGL2 is not the limit. WebGL2 reaches 97 % of browsers [G1]. WebGPU is around 87 %, on Linux it depends on hardware and Chromium version, and Firefox has it on some platforms only [G2][G3]. The same frontend must serve a browser pointed at a Raspberry Pi class board (M7). Electron 44 ships Chromium 152 [E1], so WebGPU would work on the desktop, but a second renderer for no visible gain is not a good trade for a very small team. Revisit when a compute shader is needed (spectrograms).

**Why not a worker with OffscreenCanvas.** `transferControlToOffscreen` is broadly available [G4], but a worker-rendered canvas is not presented in step with DOM layout: track headers (DOM) and lanes (worker canvas) would drift by a frame during vertical scroll and resize [G5]. Hit-testing and gesture state would also have to cross a message boundary. The main thread is kept light instead: React does nothing per frame, and the heavy non-visual work goes to a worker (5.4). Revisit only if the budget in 5.6 fails on the reference machine after phase 4.

**`desynchronized: true`** is used on the overlay canvas only (low-latency hint for the playhead and drag previews), where tearing against the DOM does not matter. Chrome requires that a canvas with alpha has nothing above it, so toasts and menus must not overlap it or the hint is silently dropped [G6].

### 5.3 Meters at display rate without React

`SMTR` frame → `RealtimeClient` → `MeterStore`, a plain object holding `Float32Array`s for peak, RMS, hold and clip per legend index. No event is emitted to React. The mixer's meter canvas and the header meter canvas (one canvas over the header column, painting a horizontal bar in each header's `.hmeter` well, measured when a header is added or removed and when the list is resized; 5.1) each run one `requestAnimationFrame` callback that reads the arrays, applies ballistics (`peak-hold.ts`) with the frame's time delta, and draws rectangles. A strip meter draws two channels as the mockup does, so the store keeps the level and hold of each channel too (a mono entity shows the same value in both), while the peak value and the clip stay per entity, the louder channel. The same store gives the playhead position to the arrange overlay and to the transport display, which writes its digits with `textContent` on a ref. React hears about transport only when `playing` flips. While the transport is stopped the store reads a frame as silence (the engine repeats its last readings), but the input meters (`input:<trackId>`) and the track meters of the tracks that monitor (monitor `input`, or `auto` and armed; `m5b-ui-recording`), whose graph the engine runs while stopped.

The engine sends one frame per tick and drops frames for a congested socket; the display interpolates nothing and simply draws the newest values. When the window is hidden the loops stop.

Loudness (`m5b-ui-meter`; UR-14): the `SLUD` frame that follows each `SMTR` frame on the same socket ([Protocol events v1](../../schemas/protocol-events-v1.md), "Loudness frame") → `RealtimeClient`, which tells the two apart by the magic → `LoudnessStore`, a plain object holding the master's momentary, short-term and integrated loudness (minus infinity for silence, and after a disconnect). No event reaches React. The MixConsole's meter surface writes the master strip's LUFS-S value with `textContent` from its animation frame, and the Meter tab has a meter surface of its own (the same `MixerMeters` class over the same `MeterStore`, one canvas in the tab) that draws the master's two channels with peak hold and clip, writes its peak value and the three loudness values, and stops when nothing changes or the window is hidden. The values are written as the peak value is (`formatPeakDb`'s rounding: ASCII minus, one decimal, `-inf`). The DSP load is `engine.status`'s `load`, which changes every poll: the `EngineStatusStore` keeps it out of the snapshot React reads, on a channel of its own (`getLoad`, `subscribeLoad`), and the top bar writes the bar's width, the percentage and the tooltip (the peak) through refs, so a poll still causes no React commit (5.6).

### 5.4 Worker use

One worker, plain `postMessage` with transferables, no library:

- fetches and parses peak files (`GET /v0/peaks/<hash>`), handles the `peaks_pending` retry, and hands back `Int16Array`s per level;
- holds the LRU of parsed pyramids;
- later computes ghost waveforms and anything else that would block input.

The realtime socket stays on the main thread: its frames are a few hundred bytes and must reach the draw loop without a hop.

### 5.5 React discipline

- The read model stays the only store (`useSyncExternalStore` with selectors [X1]). A selector returns the same object when its entity did not change, so a fader commit re-renders one strip and one header.
- Lists of headers and strips are keyed by track id and wrapped in `memo`. With `@tanstack/react-virtual` (phase 4) only visible ones are mounted.
- `content-visibility: auto` on plan history rows and off-screen panels [C2].
- No React Compiler for now: it is stable [X2] but ships as a Babel plugin, and the build is esbuild plus `tsc` with no Babel step.

### 5.6 Budgets

| What | Budget | How it is measured |
|---|---|---|
| Frame time while playing, 64 tracks, 2,000 clips, meters running | 60 fps; main-thread work per frame under 4 ms at the median and under 8 ms at the 99th percentile | Playwright perf scenario reading `performance.measure` marks through the test hook |
| Scroll or zoom the event display | no frame over 16.7 ms on the reference machine (phase 4 target; phase 1 target is 32 tracks) | same |
| Fader: pointer move to cap movement | same frame | by construction (transform in the pointer handler) |
| Fader: pointer move to `gesture.update` on the wire | under 20 ms; at most one update per animation frame, latest value wins | unit test on the gesture controller's coalescing |
| Meter: frame received to drawn | under two display frames | timestamp in the test hook |
| React commits while playing with no edits | zero | React Profiler count in the perf scenario. The count is taken on a second bundle built with `react-dom/profiling` (an esbuild alias of `react-dom/client`; the production `react-dom/client` never calls `onRender`), served in place of `renderer.js` only under `SIANN_SHELL_TEST=1` with `SIANN_SHELL_PROFILING=1`; the e2e first proves the counter moves on a commit (a mute click) before asserting zero while playing |
| Idle window (stopped, no pointer) | no `requestAnimationFrame` callbacks | test hook counter |
| Memory | parsed peaks LRU capped at 256 MB; GPU textures at 128 MB; JS heap under 300 MB on the 64-track session | `performance.memory` in the scenario |
| Cold start to first painted session | under 1.5 s after the engine is ready | e2e timing |

### 5.7 Electron settings

- Keep hardware acceleration on (default). At start, read `app.getGPUFeatureStatus()` after `gpu-info-update` and show it in About; if WebGL2 is unavailable, the renderer takes the Canvas2D path and the status bar says "software rendering" [E2].
- `webPreferences.backgroundThrottling: false` for the main window [E4], so meters and the transport display keep running when the DAW is behind a plugin editor window, which is the normal state while mixing. The draw loops still stop on `document.hidden` (minimised).
- `powerSaveBlocker.start('prevent-app-suspension')` while recording or rendering [E3].
- No undocumented Chromium switches. `ignore-gpu-blocklist`, `enable-zero-copy` and similar are not in Electron's documented list [E5] and trade crashes on bad drivers for speed on good ones. `--force_high_performance_gpu` is documented, but it costs laptop battery for a 2D workload; leave the OS choice alone.
- CSP stays as it is. Fonts are local files; add `font-src 'self'` and `worker-src 'self'` explicitly.

### 5.8 Remote browsers

Phase 1 guarantee: the renderer uses web-platform APIs only. Its single contact with Electron is the existing endpoint bridge (`window.siann.engine.current/onChange`, used in `index.tsx` to learn the engine's port and token). Phase 1 adds no other use of the preload, no IPC, and nothing from `electron`. Since `m5b-ui-project` the bridge also carries `window.siann.project` (the current bundle, the recent list, the shell's folder dialogs and the report of a bundle opened) and `window.siann.menu` (the application menu's model and its clicks); both are still read only in `index.tsx`, which hands the rest of the renderer a port object (`ShellPort`), absent in a plain tab. A unit test fails if any renderer file other than `index.tsx` mentions `window.siann`, and an e2e loads the built bundle in a plain Chromium tab (Playwright's browser, not Electron) and checks that the shell renders its disconnected state without an exception.

What phase 1 does not deliver is a tab talking to a real engine. The engine accepts only the Origin `siann://app` today (`allowedOrigins` in `protocol_server.hpp`; I found no command-line option for it), and nothing serves the bundle over HTTP. Both belong to `m7-lan-mode` and are listed as E-15 in section 7. The shell-only settings of 5.7 (`backgroundThrottling`, `powerSaveBlocker`) are main-process code and have no browser counterpart to break.

Same bundle. Differences are capabilities, not forks: WebGL2 or the Canvas2D fallback; no native plugin editors (generic parameter view instead); pointer events cover touch; container queries give a tablet layout where the lower zone becomes full-screen tabs. Safari is the practical floor for iPads: WebGL2 since 15, OffscreenCanvas since 17 [G1][G4]. The CSS used here (container queries, `color-mix()`, `oklch()`, `@property`, Popover) is at or above 94 % support; CSS anchor positioning is still partial and is avoided [C1][C3].

### 5.9 Libraries

| Need | Choice | Licence | Note |
|---|---|---|---|
| Resizable zones | none; SIANN's own dividers on the mockup's CSS grid (`app/renderer/ui/layout.css`), sized from the layout store | — | ADR-0019 point 5 allows a panel library only when hand-rolling would be more code. P1-1 used `react-resizable-panels` 4.x (MIT [L1]); `m5-ui-alignment-chrome` replaced it, because the mockup's `.app` grid places each region as a direct child and the library's wrapper elements cannot sit between them, so the regions could not land on the mockup's boxes (10.1). The dividers keep every behaviour of 2.3: drag, collapse below the minimum, keys, double-click and `siann.layout.v1` (`shell-layout.spec`) |
| Virtual lists | `@tanstack/react-virtual` 3.x, phase 4 only | MIT, 1 dependency (its own core) [L1] | Named in ADR-0019 |
| Docking | none | — | Zones with draggable boundaries (2.2, 2.3) |
| GPU drawing | none; hand-written WebGL2 | — | The renderer needs two shader programs. `regl` (38 kB gz) or `twgl.js` (23 kB gz) would save little; PixiJS (282 kB gz, 10 dependencies) and three.js are scene graphs this does not need [L2] |
| Waveforms | none; the engine's peak pyramid is the format | — | `peaks.js` and `waveform-data` are LGPL-3.0 and bring their own data format; `wavesurfer.js` (BSD-3) is a player widget, not a timeline [L3] |
| Menus, popovers, dialogs, tooltips | none; native `<dialog>`, the Popover API and a small positioning helper | — | If context menus with submenus grow past about 400 lines, adopt Base UI (`@base-ui/react`, MIT) and record it in the ADR [L4] |
| State | none; the read model | — | ADR-0019 |
| Internationalisation | none; typed catalogs and the platform's `Intl` | — | Three locales and a few hundred strings do not need i18next or FormatJS; `tsc` checks completeness (section 6) |
| Icons | Lucide SVG files copied in | ISC [F4] | No package |
| Fonts | Inter, JetBrains Mono `.woff2`; system fonts for Chinese | OFL-1.1 [F1][F2] | Licence files shipped beside them; Noto Sans TC/SC not bundled (6.4) |

All of these are compatible with GPL-2.0-or-later and with AGPLv3 distribution. No code is taken from openDAW or GridSound; both are AGPL-3.0 [L5], which would be compatible with the distributed build but would bind SIANN's own GPL-2.0-or-later frontend code to AGPL terms, and the spec already rules it out.

## 6. Internationalisation

Maintainer decision: three languages from phase 1.

### 6.1 Locales

| Locale | Tag | Chosen when the system language is |
|---|---|---|
| English | `en` | anything else |
| Traditional Chinese | `zh-Hant` (shown as 繁體中文) | `zh-TW`, `zh-HK`, `zh-MO`, `zh-Hant-*` |
| Simplified Chinese | `zh-Hans` (shown as 简体中文) | `zh-CN`, `zh-SG`, `zh-Hans-*`, bare `zh` |

- The locale follows the OS: the renderer reads `navigator.languages`, which Electron fills from the system and a browser from its own settings, so the same code serves both.
- A manual switch in the status bar (and in Settings once a Settings dialog exists) overrides it; the choice is stored per user (`siann.locale`), beside the layout. Switching is live, with no restart.
- `<html lang>` is set to `zh-TW` or `zh-CN` for the Chinese locales. This is not cosmetic: Han characters share code points, and without the language tag the system picks one regional glyph set for all of them. A Cubase 15 forum thread reports exactly that defect, Japanese UI drawn with Chinese glyph shapes [I3].

### 6.2 How strings work

- **No library.** `renderer/i18n/` holds one catalog per locale as a typed object; `en.ts` defines the type, so `tsc` refuses a catalog with a missing or extra key. Messages are strings with named placeholders, or functions where grammar needs one. Plurals use `Intl.PluralRules` (English needs them, Chinese does not), relative times `Intl.RelativeTimeFormat`.
- `t(key, params)` reads a small locale store through `useSyncExternalStore`; the canvas surfaces take the same function and redraw on a locale change.
- **Formatters are locale-aware where language is involved and fixed where it is not.** dB values, pan as `L35` / `C` / `R40`, positions (bar.beat.tick in the top bar; in the info line bar.beat.sixteenth.tick, lengths bars.beats.sixteenths.ticks, the volume with two decimals and the fade lengths as `<n> ms`, 3.2), sample rates and the letters M, S, R, W, e are the same in all three locales, as they are on hardware and in Cubase. Words around them (units spelled out, "muted", "bar") come from the catalog.
- **Plan step descriptions** are built by `plans/describe.ts` from catalog entries, so "Vox BG gain −9.0 dB → −6.0 dB" and "Vox BG 音量 −9.0 dB → −6.0 dB" come from the same code path. Text an agent wrote (a plan's intent, a clip name) is shown as written and never translated. P1-0 keeps today's English wording ("Set gain of Vox BG to -9.00 dB"); the wording shown here arrives with P1-5. Since P1-13 the plan card's step rows are built by `plans/step-rows.ts` (10.10, P1-13 notes), which writes a negative level with U+2212 as the mockup does; `plans/describe.ts` serves the history titles, the banner and the ops `step-rows.ts` has no row for.
- **Engine errors** are shown from their stable `code`, as a refusal line `<code>: <text>` that keeps the code in front in every locale (it is a protocol token, like `track.set_gain` in a step, and what a bug report quotes). In the Chinese locales the text of a known code comes from the catalog. In English it is the engine's own message, which is already English and names the specifics (the stale entities, the missing media); the English catalog entry is used only when the engine sent no message. This keeps today's English wording, as P1-0 does for steps (acceptance of P1-0: no English wording change in the tour). An unknown code shows the engine's message in every locale. The Chinese text does not carry the engine's specifics: the refusal sits beside the surface that shows them (a stale diff row, the clip).
- **Session content is not chrome.** Track, clip, plugin and marker names are the user's.

### 6.3 Tests

- **No literals:** a unit test walks the renderer's `.ts` and `.tsx` sources with the TypeScript compiler API (already a dev dependency) and fails on JSX text, on string literals and on the literal text of template literals in `title`, `aria-label`, `placeholder` and `alt` and in the first argument of `fillText`. An allow-list covers the fixed symbols of 6.2.
- **Catalog completeness:** `tsc` enforces the key set; a unit test adds what types cannot see: every placeholder of the English message appears in the other two, no value is empty, no Chinese catalog value is identical to the English one unless allow-listed, and `zh-Hant` contains no Simplified-only characters and the reverse (a small table of common pairs such as 轨/軌, 声/聲, 发/發, 独/獨, 静/靜, 环/環, 设/設, 档/檔).
- **Fit:** an e2e runs the shell in each locale, and in a pseudo-locale that pads every English string by 40 %, at 1440x900 and 1024x700 and asserts that no labelled control has `scrollWidth > clientWidth` and no text is clipped. Layouts are sized for the longest of the three; controls that hold words grow with their content, and only numeric fields have fixed widths.
- **The tour runs per locale:** `SIANN_UX_LOCALE=en|zh-Hant|zh-Hans` writes the states into a folder per locale. Every ticket attaches its changed states in all three.

### 6.4 Fonts for Chinese: system fonts, not bundled

Recommendation: **use the system's Chinese UI fonts; do not bundle Noto Sans TC and SC.**

```css
:root            { --font-ui: "Inter", "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif; }
:root:lang(zh-TW){ --font-ui: "Inter", "PingFang TC", "Microsoft JhengHei UI", "Noto Sans TC", "Noto Sans CJK TC", sans-serif; }
:root:lang(zh-CN){ --font-ui: "Inter", "PingFang SC", "Microsoft YaHei UI", "Noto Sans SC", "Noto Sans CJK SC", sans-serif; }
```

- Inter stays first, so Latin letters and above all digits are the same in every locale and stay tabular. Han glyphs fall through to the platform font: PingFang on macOS, Microsoft JhengHei UI / YaHei UI on Windows, Noto Sans CJK on Linux.
- Why not bundle: each Noto Sans CJK family is several megabytes per weight even as `woff2`, and the UI uses three weights in two scripts. Install size does not matter here, but a remote browser on a LAN would download it before first paint, and subsetting to keep it small breaks on the first track name outside the subset. The system fonts are hinted for small sizes on their own platform, which matters at 11–12 px.
- Cost of this choice: text metrics differ per OS, so the tour is reviewed per OS for the Chinese locales, and a Linux machine without CJK fonts shows boxes. The About panel checks `document.fonts.check` for a Chinese sample and says which package to install; the M7 board image must include `fonts-noto-cjk`. Bundling one subsetted family is the fallback if that proves fragile.
- Chinese text is never set below 11 px and never letter-spaced or upper-cased; the 10 px upper-case micro labels of the English UI become 11 px plain labels. Line height is 1.4 for Chinese. JhengHei and YaHei have Regular and Bold only, so weight 500 renders as Regular and 600 as Bold; hierarchy must not depend on the difference between 500 and 600.

### 6.5 Glossary

**Status of the Cubase terms.** I could not read Cubase's Chinese interface. Retail listings say Cubase 15 ships a "Chinese" UI without saying which script [I2]. Steinberg's help site publishes no Chinese Cubase manual: its public document list has none, although the site carries a few `zh-CN` and `zh-TW` pages of other kinds [I1]. So the terms below are the ones in common professional use in each region, written to agree with Cubase's vocabulary where I know it, and **every row is to be confirmed by the maintainer against a Cubase running in Chinese** (a human gate in `features.json`). The catalogs make any correction a one-line change.

| English | 繁體中文 (zh-Hant) | 简体中文 (zh-Hans) | Note |
|---|---|---|---|
| Track | 音軌 | 音轨 | |
| Clip (Cubase: event) | 片段 | 片段 | Cubase's Chinese UI is expected to say 事件; SIANN's protocol says clip |
| Project zone / left / lower / right zone | 專案區 / 左側區 / 下方區 / 右側區 | 工程区 / 左区 / 下区 / 右区 | |
| Inspector | 檢視器 | 检查器 | |
| MixConsole (mixer) | 混音台 | 调音台 | |
| Channel | 通道 | 通道 | |
| Fader | 推桿 | 推子 | |
| Volume / level | 音量 / 電平 | 音量 / 电平 | |
| Pan | 聲相 | 声像 | |
| Mute | 靜音 | 静音 | Button stays **M** |
| Solo | 獨奏 | 独奏 | Button stays **S** |
| Record / record enable | 錄音 / 啟用錄音 | 录音 / 录音启用 | |
| Monitor | 監聽 | 监听 | |
| Insert | 插入效果 | 插入效果 | |
| Send | 傳送 | 发送 | |
| Bus | 匯流排 | 总线 | |
| Routing | 路由 | 路由 | |
| Meter / peak / clipping | 電平表 / 峰值 / 削波 | 电平表 / 峰值 / 削波 | |
| Transport | 走帶控制 | 走带控制 | |
| Project cursor | 播放游標 | 播放光标 | |
| Cycle | 循環 | 循环 | |
| Left / right locator | 左 / 右定位點 | 左 / 右定位器 | |
| Metronome / click | 節拍器 | 节拍器 | |
| Tempo / time signature | 速度 / 拍號 | 速度 / 拍号 | |
| Bar / beat | 小節 / 拍 | 小节 / 拍 | |
| Snap / grid | 貼齊 / 格線 | 吸附 / 网格 | |
| Marker | 標記 | 标记 | |
| Tools: select / range / split / glue / erase / zoom / mute / draw / play | 選取 / 範圍 / 分割 / 黏合 / 擦除 / 縮放 / 靜音 / 繪製 / 播放 | 选择 / 范围 / 拆分 / 粘合 / 擦除 / 缩放 / 静音 / 绘制 / 播放 | |
| Fade in / fade out / crossfade | 淡入 / 淡出 / 交叉淡化 | 淡入 / 淡出 / 交叉淡化 | |
| Duplicate / repeat | 再製 / 重複 | 复制 / 重复 | |
| Glue / erase (the tools) | 黏合 / 擦除 | 粘合 / 擦除 | |
| Range operations: split range / crop / delete time / cut time / insert silence | 分割範圍 / 裁切 / 刪除時間 / 剪下時間 / 插入靜音 | 拆分范围 / 裁剪 / 删除时间 / 剪切时间 / 插入静音 | `m6a-ui-tools`; cut keeps 剪下 / 剪切 |
| Mute / unmute / toggle mute (clips) | 靜音 / 取消靜音 / 切換靜音 | 静音 / 取消静音 / 切换静音 | `m6a-ui-tools`; the glossary's mute word |
| Repeat (`Ctrl+K`, its dialog) | 重複 | 重复 | |
| Cut / copy / paste | 剪下 / 拷貝 / 貼上 | 剪切 / 拷贝 / 粘贴 | Copy is 拷貝 / 拷贝 so it differs from Duplicate (再製 / 复制) |
| Select none | 全部不選 | 全不选 | |
| Snap type: Grid / Grid Relative / Events / Magnetic Cursor | 格線 / 相對格線 / 事件 / 磁性游標 | 网格 / 相对网格 / 事件 / 磁性光标 | Events keeps Cubase's word (事件) for the type's name |
| Undo / redo | 復原 / 重做 | 撤销 / 重做 | |
| Automation; read / write | 自動化；讀取 / 寫入 | 自动化；读 / 写 | Buttons stay **R** / **W** |
| Write mode: Write / Touch / Latch | 寫入 / 觸控 / 鎖存 | 写入 / 触控 / 锁存 | `m6a-ui-automation`, the Inspector's Automation section |
| Trim (on Touch or Latch) | 微調 | 微调 | `m6a-ui-automation` |
| Draw (tool) | 繪製 | 绘制 | `m6a-ui-automation` |
| Volume / Pan (a lane's name) | 音量 / 聲相 | 音量 / 声像 | The Inspector's and the knob's words |
| Sample-accurate / block-accurate | 取樣精確 / 區塊精確 | 采样精确 / 块精确 | `m6a-ui-automation`, a lane header's tooltip |
| Session (Cubase: project) | 專案 | 工程 | |
| Revision | 修訂 | 修订 | |
| Plan | 計畫 | 计划 | |
| Proposal | 提案 | 提案 | |
| Step | 步驟 | 步骤 | |
| Approve / reject | 核准 / 拒絕 | 批准 / 拒绝 | |
| Audition | 試聽 | 试听 | |
| Merge / discard | 合併 / 捨棄 | 合并 / 放弃 | |
| Needs review / applied / rejected / stale | 待審核 / 已套用 / 已拒絕 / 已過期 | 待审核 / 已应用 / 已拒绝 / 已过期 | |
| Agent | 代理 | 智能体 | |
| Main (the branch) | 主線 | 主线 | |
| Hearing | 監聽中 | 监听中 | |
| Engine connected / disconnected | 引擎已連線 / 引擎已中斷 | 引擎已连接 / 引擎已断开 | |
| Audio device / sample rate / buffer | 音訊裝置 / 取樣率 / 緩衝區 | 音频设备 / 采样率 / 缓冲区 | |
| Source (code) / licence | 原始碼 / 授權 | 源代码 / 许可证 | |
| Notepad (the Inspector's section) | 記事本 | 记事本 | The mockup's zh-TW term (`m5b-ui-notepad`) |

## 7. Implementation plan

Conventions for every ticket: unit tests run under `node --test` in `app/test/unit`; e2e are Playwright Electron specs in `app/test/e2e`. Existing `data-testid`s keep working or the spec that uses them changes in the same PR. Every string a ticket adds goes into the three catalogs.

**The screenshot tour is the visual gate.** `app/test/e2e/ux-tour.spec.ts` (run with `SIANN_UX_TOUR=1`) stays a scripted tour that writes one PNG per state plus `index.json`, now once per locale. Every phase 1 ticket names the tour states it changes (numbers as in the `index.json` that `ux-tour.spec.ts` writes), and its PR attaches before and after PNGs of each in all three locales. A state the ticket did not name must come out unchanged; an unnamed state that changed blocks the PR. The comparison is by eye, by the reviewer and at the end by the maintainer. Pixel assertions are not added, because font rasterisation differs between Windows, macOS and the Linux runners. New states are appended, never renumbered (one exception, the Pool's state: "Tour states" under the usable release, and 10.11, 8).

**Protocol.** P1-0 to P1-6 and P1-8 need no protocol or engine change; the "Protocol used" line lists what each one calls, all served by the engine today. P1-7 waits on E-1 and nothing else in phase 1 waits on it.

The harness entries for these tickets are in `.claude/milestones/M5.json`.

### Phase 1 — a Cubase-shaped shell for M5 exit

**P1-0 Internationalisation** (`m5-ui-i18n`)

- Scope: `renderer/i18n/` with typed catalogs for `en`, `zh-Hant`, `zh-Hans`; locale store, detection from `navigator.languages`, manual switch, `<html lang>`; `t()` for React and for the canvas surfaces; every existing renderer string moved into the catalogs; creates `plans/describe.ts` (step wording moved out of `plans/diff.ts`) and `format.ts`; adds catalog-backed message builders for toasts, engine error codes and relative times with unit tests per locale (P1-5 adds the toast surface, `shell/toast-store.ts` and `shell/Toasts.tsx`, and the plan-card times; P1-6 uses the toast surface); the switch is added to the existing `StatusPanel` (P1-1 moves it into the status bar); the `:lang(zh-TW)` and `:lang(zh-CN)` font stacks of 6.4 (the `:root` English stack and the tokens come with P1-1); the tour's per-locale run and the pseudo-locale.
- Acceptance: the no-literal test and the completeness test of 6.3 pass; switching the language changes every visible string without a reload and survives a restart; with the OS in `zh-TW` the first launch is in Traditional Chinese; numbers, dB values, pan values and M/S letters are identical in all three locales.
- Tests: unit (no literals; completeness; locale mapping for a table of system tags; step descriptions per locale; plural and relative-time helpers); e2e (switch language; fit check in three locales and the pseudo-locale).
- Tour states changed: in English, 01–22 gain only the language switch in the status panel (no English wording, order or other layout changes); adds the `zh-Hant` and `zh-Hans` sets of 01–22. The English set moves to `<SIANN_UX_OUT>/en/`.
- Protocol used: none.
- Risks: the glossary is unconfirmed (human gate `zh-glossary`); doing this first costs a few days but every later ticket would otherwise have to be retrofitted.

**P1-1 Tokens, fonts, zones and the key-command layer** (`m5-ui-shell`)

- Scope: `tokens.css`; local Inter and JetBrains Mono with licence files; the zone shell of section 2 (project zone never hidden; left, lower and right zones; the three zone boundaries of 2.3 (left zone / project zone, project zone / lower zone, project zone / right zone) draggable and collapsible with `react-resizable-panels`, replaced by SIANN's own dividers in `m5-ui-alignment-chrome` (5.9); `siann.layout.v1`); the zone buttons for the left, lower and right zones (the Channel button arrives with the Channel tab in phase 3, by the rule of 3.0) and `Ctrl+Alt+L` / `Alt+I`, `Ctrl+Alt+E` / `Ctrl+Alt+B` / `Alt+F3` / `F3`, `Ctrl+Alt+R`, `Ctrl+Alt+P`; zone focus with `Tab` / `Shift+Tab` and `F6` / `Shift+F6`, the in-zone `Tab` order with `Enter` and `Escape` (2.1) and the focus frame; the command registry, the "Cubase" preset table and the dispatcher of 3.6; the capability rule of 3.0 as one selector; the status bar of 2.1 (device, latency and xruns polled from `engine.status`, the side heard, the diagnostics moved to About) and About from `engine.about`; `backgroundThrottling: false`.
- Acceptance: at 1440x900 and 1024x700 nothing scrolls the page and every zone scrolls internally; the three zone boundaries of 2.3 (left zone / project zone, project zone / lower zone, project zone / right zone) each drag within their stated range, collapse below their minimum and restore, and work from the keyboard (2.1 and 2.3: reached by `Tab` from its zone, arrows 8 px, `Shift` 32 px, `Home` / `End`, `Enter` restores the default); double-click restores the default; sizes, collapsed states and tabs survive a restart and are the same for a different session; nothing about layout is sent to the engine; the project zone cannot be hidden; each zone key toggles its zone (`Alt+F3` and `F3` show the lower zone on the MixConsole tab, and hide it when it is already showing that tab), `Ctrl+Alt+P` shows the right zone on the Plans tab, and `Tab` (from a zone) and `F6` move the focus frame while `Tab` inside a zone walks its controls and stays there; a key bound in the preset reaches the focused zone first and never fires while typing in a field; the licence line shows exactly what the engine reports; only `index.tsx` references `window.siann` and the bundle renders its disconnected state in a plain Chromium tab.
- Tests: unit (layout reducer; key dispatcher with zone focus; the focus keys' moves; preset table has no duplicate binding per zone; licence line for both licence values and no licence literal in the source; `window.siann` reference check); e2e (resize, collapse, restart persistence, zone keys, focus cycle, every divider and a zone's controls reached by real key presses from the zone, plain-tab load).
- Tour states changed: all of 01–22 (every screenshot gets the new shell); the ticket's own review looks at 01, 02, 03, 05.
- Protocol used: `engine.about`, `engine.capabilities`, the auth reply.
- Risks: existing e2e selectors move; the new dependency needs the two-week-old pin rule.

**P1-2 Transport and project cursor** (`m5-ui-transport`)

- Scope: start/stop, stop, go to start in the top bar; `Space`, numpad `Enter`, `Num 0`, `Num .` and `,`; position display in Bars+Beats and Seconds, `.` to exchange, `Shift+P` to type; the project cursor (drawn by P1-3) follows at display rate with zero React commits; click in the lower half of the ruler or `Shift+Alt`-click in the event display to locate; auto-scroll in page mode on `F`, suspended during a drag; undo and redo with `Ctrl+Z` / `Ctrl+Shift+Z`.
- Acceptance: `Space` toggles playback; the cursor and the display run at display rate with zero React commits; locating while stopped moves the cursor, from the ruler or by `Shift+Alt`-click in the event display; at 120 BPM the display reads 3.1.000 at 4 s; with auto-scroll on, the view pages when the cursor leaves it and does not move during a clip drag; with no audio device the transport is disabled and its tooltip says why.
- Tests: unit (frames to bars.beats.ticks across a tempo change; auto-scroll paging decision); e2e (play, locate, stop on the fake device; typed position).
- Tour states changed: 04; the top bar in every state.
- Protocol used: `transport.play/stop/locate`, the realtime playhead and playing flag, `session.undo/redo`, `root.tempo`.

**P1-3 Track list and event display** (`m5-ui-arrange`)

- Scope: fixed track list (colour, number, name with rename, M, S, gain and pan readout, mini meter; the `T` key, the `+` button above the list or a double-click on the list's empty space below the last track adds a track (`track.add` with a client-chosen id `trk_<16 hex>` as clip ids are chosen, `channels` 2, and the catalog's default track name with the next free number); height by dragging the lower border, `Ctrl` for all); canvas sized to its container; content and overlay layers; the overlay layer draws the project cursor from the realtime playhead (`RealtimeClient` `latest().playheadSamples`); Bars+Beats ruler in two halves with drag-zoom in the lower half; read-only info line (its user units: start and end are Bars+Beats positions, bar.beat.ticks, 1-based, 4/4 until E-10; length and offset are Bars+Beats durations counted from zero; gain is dB with one decimal and an explicit sign; P1-11 changes these to the mockup's formats, 3.2 and 10.8, 2); clip title strips; three-tone clips from the track colour; selection outline; drag tooltip; `H` / `G`, `Shift+H` / `Shift+G`, `Shift+F`, `Ctrl`+wheel, `Ctrl+Shift`+wheel, `Shift`+wheel, zoom slider; dimming of muted and implicitly muted tracks (since `m5-ui-port-arrange-canvas`: the header at 45 % and the clips at 50 %, the lane undimmed, 1.2); empty-session guidance.
- Acceptance: track names are never covered by clips; each zoom and scroll gesture changes the view as section 3.2 says and never scrolls the page; zoom keeps the position under the pointer fixed (`H` and `G` zoom about the project cursor when it is in view and about the view's centre otherwise); a frame in which only the cursor moved does not redraw the content layer; clip move, trim, place and delete still commit one revision each; the track list / event display boundary drags within 140–420 px, never collapses, moves with the arrow keys and restores 216 px on double-click, and its size is stored in `siann.layout.v1`; review items A2, A14, A15, B12, B13, B14 are closed.
- Tests: unit (geometry, zoom about a point, ruler subdivision, colour assignment, info-line values); e2e (each zoom gesture, scroll, drag with tooltip, rename, track height).
- Tour states changed: 01-22 (every state shows the project zone since m5-ui-shell); the review reads 01, 02, 06, 07, 10, 11, 12.
- Protocol used: `command.execute` with `clip.move/trim/place/remove`, `track.rename`, `track.add`, `track.set_mute/solo`; `GET /v0/peaks/<hash>`.
- Risks: the largest ticket; may land as two PRs (track list and layers, then ruler and zoom).

**P1-4 MixConsole and Inspector basics** (`m5-ui-mixer`)

- Scope: lower-zone strips in track order with Cubase's layout (pan, M S, fader with meter, level and peak values, name on the colour); fader on a new `mixer/taper.ts` (breakpoints in 4.5 C7) that replaces m5-mixer's linear -60..+12 dB range input; `Ctrl`-click reset, `Shift` fine, double-click to type, value tooltip, for every value control (the wheel waits for its preference, phase 3); one meter canvas with peak hold, clip indication, and a peak value that resets on click; meter-only master strip; the Inspector's Track tab with name, colour, M, S, volume and pan built from the same controls.
- Acceptance: one revision per fader gesture, as today, and a held fader keeps its lease; values are dB with one decimal and L/C/R; `Ctrl`-click sets 0.0 dB or C in one revision; a stored gain above +6 dB pins the cap at the top and shows the true value; meters draw at display rate with zero React commits; the Inspector and the strip of the selected track always agree; review items A3, A4, A5, A16, A17, B11, B17 are closed.
- Notes: values use one one-decimal formatter (`formatDb`: `+1.5 dB`, `-6.0 dB`, `0.0 dB`, `-inf dB`), rounded half away from zero so a gain and its negation read as mirror images (`-650` mdB reads `-0.7 dB`, like `+650` reads `+0.7 dB`), shared by the track header and info line (P1-3) and the MixConsole and Inspector (P1-4); `formatMilliDb` keeps two decimals for the plan wording of `plans/describe.ts` (P1-5's area). The Inspector shows the app's selected track (a track id), the selection model of P1-3's track list: a selected clip selects its track, a header click selects a track, a reconnect clears it. Track colour is the renderer's stable hash of the track id (3.0) in P1-3's `timeline/track-colour.ts` and its `--track-<n>` tokens; the Inspector shows it and cannot change it (no command until E-2). P1-4 therefore depends on P1-3 and lands after it. The zero-commit count uses the profiling bundle of 5.6.
- Tests: unit (taper with the +6 dB top, format, peak hold, knob mapping); e2e (drag, `Shift`-drag, `Ctrl`-click, typed value).
- Tour states changed: 01-22 (every state shows the lower zone's MixConsole and the left zone's Inspector since m5-ui-shell); the review reads 04, 07, 08, 09.
- Protocol used: `gesture.*`, `command.execute` with `track.set_gain/pan/mute/solo`, realtime meter frames, `meters.legend` including `master`.

**P1-5 Plans tab** (`m5-ui-plan-panel`)

- Scope: plan cards with first step, step count, relative time, state badge and short hash; steps in user wording, numbered from 1, with select all and none; only the actions valid in the current state, one filled primary; "Approve and apply" and "Audition" as chains of today's methods; reason field on reject; hearing switch and a persistent banner while a proposal is heard; stale badge with the reason and Approve disabled; "split" label from `parentPlan`; raw JSON behind a disclosure; toast and badge on a new plan.
- Actions per state (architecture spec, Frontend, plan review): validated: "Approve and apply" (primary; "Approve N of M" with a proper subset ticked: `plan.approve {steps}`, then `plan.apply` of the sub-plan the answer names), "Audition" (approve, propose, hear), Reject; approved: Apply (primary), Audition (propose, hear), Reject; proposed: Merge (primary), Hear main or Hear proposal, Discard. A chain stops at the first refusal and retries nothing. Steps are numbered from 1 and all ticked by default; protocol indexes stay 0-based.
- Card time: no protocol field carries a plan's submission time, so the card shows when this renderer first learnt of the plan through `plan.changed`; for a plan first seen in `plan.list` (after a connect or reload) it shows `rejectedAt` or `approvedAt` when the plan has one and no time otherwise. A submission time from the engine belongs to E-7.
- Naming without ids: in the Plans tab a clip is named by its track and position, a track added by an earlier step by that step's name, a removed or unknown entity by its kind only; every op of the engine's command set gets catalog wording and an unknown op a generic line, with the raw step behind the row's disclosure. Positions in plan wording are seconds (`format.ts`) until m5-ui-transport lands the bars and beats formatter, then follow the primary display format.
- Rejection and split: a rejected plan that another plan names as `parentPlan` shows "Split, N of M approved" instead of the engine's own note ("partially approved as sha256:..."); any other rejected plan shows its `rejectionNote`. Because `plan.changed` carries neither the note nor `approvedAt` (E-7), the renderer re-reads `plan.status` when a held plan becomes rejected or approved. (Note, 2026-11-15: E-7 landed with `m5b-engine-plan-metadata`, and `plan.changed` now carries `rejectionNote`, `title`, `intent` and `actor`, but still not `approvedAt`. Since `m5b-ui-plan-metadata` the store merges the event's state, `proposalBranch`, `title`, `intent`, `actor` and `rejectionNote` into the held plan, and the re-read on rejected ends there: a rejected plan's note comes from `plan.changed` without a request, and only an event without a note, from an engine older than E-7, still re-reads `plan.status`. The re-read on approved stays, for `approvedAt`.)
- Acceptance: no milli-dB, pan units or entity ids are visible without opening a disclosure; "Approve and apply" sends `plan.approve` then `plan.apply`, and a refusal of the second leaves the plan approved and is shown; "Audition" sends approve, propose, hear and the card reads "approved for audition"; the banner is visible from the event display and the MixConsole whenever `audition.changed` reports a branch; review items A6 (banner), A7–A9, A12, A13, B4–B10 are closed.
- Tests: unit (diff, wording per locale, action set per state, chained actions with a refusal at each position, toasts); e2e (MCP submit, partial approve, reject with reason, stale).
- Tour states changed: 13–20.
- Changed by P1-13 (decided by the maintainer, 2026-11-15; 10.7, 3): the card's summary line is the count chips instead of the first step and the step count, the primary button reads "Approve N of M" also when every step is ticked, and the step rows take the mockup's wording, a title and a second line with the old value struck and the new one emphasised. The action sets and their chains are unchanged. P1-13 also changes, as its notes in 10.10 say: one card plus history rows instead of a card per plan, with a default selection; the reason field opens on the first press of Reject; the diff table goes, each preview entity behind its step's disclosure or the "Other changes" row; the split, rejection and part-of wording moves to a history row's detail line or the card's head; step positions are bar.beat. The rest of this section is P1-5 as it landed.
- Protocol used: `plan.list/preview/status/approve/reject/apply/propose`, `audition.hear`, `proposal.merge/discard`; events `plan.changed`, `audition.changed`.

**P1-6 Connection states** (`m5-ui-connection`)

- Scope: full-width banner and inert, dimmed zones while disconnected; toast on reconnect with the recovered revision; selection cleared.
- The start: while the window waits for its first connection to the shell's engine it shows no banner, so a normal launch does not flash one. That wait is bounded: a failed launch the shell reports (its endpoint bridge announces no endpoint after an exit, a protocol error or giving up), a first connection that fails after its socket opened, or 10 s without a connection end it, and from then on the window is disconnected as above. The first connection after a failed start is no reconnect (no toast). A plain tab has no shell and is disconnected from the start.
- Acceptance: no control sends a request while disconnected; review items A10, A11 are closed.
- Tests: e2e on the existing crash scenario, and on a first launch that fails.
- Tour states changed: 21, 22.
- Protocol used: the connection state of `SessionClient`.

**E-1 Engine and protocol: locators, cycle and metronome** (`m5-ui-engine-loop-click`; engine work, its own PR series)

- Scope, for the engine's design review:
  - **Locators are session data** (maintainer decision). A document entity holds the left and right locator as audio-domain frames. A command `session.set_locators {left, right}` changes them through `command.execute`, so the change is one revision, journaled, undoable, reachable from plans and MCP, announced by `session.changed`, and restored when the session opens. Shape (gate locators-entity-shape, resolved 2026-11-13): a singleton entity `locators` with ID `locators`, `{left, right}` as decimal strings, so `changedIds` names `locators:locators`. The document format becomes `siann.session_document.v2`; a v1 bundle opens through a migration that adds nothing (no locators until first set, every recorded hash kept) and is written as v2 at its next checkpoint. `0 <= left < right <= 2^42` is enforced (`invalid_locators`).
  - **Cycle on/off is transport state**: `transport.set_cycle {enabled}`. Playback wraps from the right locator to the left sample-accurately while enabled. Not a revision, so toggling does not fill the undo history. The flag is written into the checkpoint (`transport: {cycle}`, absent means false) with every checkpoint write (`session.save` and the automatic checkpoint every 50 revisions), not when it is toggled, so a reopened session has the cycle state of its last checkpoint (open question 11's default). The engine host keeps it across device changes and takes it from the session on `session.open`.
  - **Metronome**: `transport.set_click {enabled, gainMilliDb?}`. The click is generated by the graph driver from the tempo map at the session rate, added after the graph's output (so after the master meter) and before device-side SRC, only while playing, and never reaches renders or bounces (the offline driver has no click path). Beat n starts at `TempoMap::toAudio(n * 1920)`; until E-10 the accent falls every fourth beat from tick 0. The sound is a 10 ms decaying sine, 1760 Hz accented and 880 Hz otherwise. `gainMilliDb` is an integer in [-60000, 0], default -12000; omitted keeps the current value. The click state is not stored in the bundle.
  - Cycle and click states are reported in the results of the `transport.*` methods and in `engine.status`, and a `transport.changed` event is published when either changes, whoever asked. `engine.capabilities` lists the methods and `features.locators`, `features.cycle`, `features.click`. MCP tools wrap the two transport methods in the propose scope.
  - The renderer's read model and its fixture generator learn the `locators` entity in this ticket (no visible UI; tour states unchanged), so the existing shell keeps working once any client sets locators. The same applies to the Node plan hasher's `ENTITY_TYPES` in `src/hash/plan-hash.js`.
- Acceptance: setting the locators commits one revision whose undo restores the previous pair; a session saved with locators and reopened reports the same pair; a plan step may set them and `plan.preview` shows the entity; a 4-bar cycle plays 100 passes with no gap or drift at the wrap (null test against the same audio laid end to end); the click lands on the beat within one sample across a tempo change; a render started with the click on contains no click; a second client sees `session.changed` for the locators and `transport.changed` for cycle and click.
- Tests: command tests (validation, undo, journal replay); session round trip, a literal v1 bundle, and the cycle flag across a checkpoint; engine integration on the fake device (no click in renders, cycle and click across `engine.select_device`, the cycle flag of a bundle `session.open` opens); protocol tests for the methods, error codes and events; MCP wrapper tests; the renderer read model with a `locators` ref.
- Risks: the wrap interacts with disk-stream read-ahead; `m6b-punch-loop` must reuse these locators for punch, not define another range.

**P1-7 Locators, cycle and metronome in the UI** (`m5-ui-loop-click`; depends on E-1)

- Scope: the upper half of the ruler as section 3.2 describes (draw, move, adjust, `Ctrl`-click and `Alt`-click, click to toggle cycle); the tint over the tracks; cycle button and `Num /` and `/`; `P` locators to selection and `Alt+P` loop selection; `Num 1` / `Num 2` and `Shift+1` / `Shift+2`; `Ctrl+Num 1` / `Ctrl+Num 2`; the locator display; metronome button and `C`, with a level control on right-click. All of it renders only when the engine lists the methods. The locator display is rendered only while the locators entity exists (3.0, document fields); until then its cell is empty and keeps the width of `--display-locators-empty-w` (3.0; 10.7, 5).
- Acceptance: the band and both buttons always show the engine's state, including changes by another client, an undo, or an agent's plan; drawing the range sends one `session.set_locators` on release, dragging an end adjusts it, `Ctrl+Num 1` and `Ctrl+Num 2` set the left and right locator to the cursor, and `Ctrl+Z` restores the previous range; the rules of 3.2 for setting one locator hold; the locator display shows the range in bars and beats; reopening the session shows the same range; against an engine without E-1 none of the controls is rendered, their space stays empty (3.0) and no request is sent.
- Tests: unit (band geometry, snapping, capability gate); e2e (draw, move, toggle, undo, reopen; toggle the click; the same spec against capabilities without the methods).
- Tour states changed: the top bar in every state (01–22 and 25: the cycle button and the metronome button join the transport, because the tour runs on an engine that has listed the E-1 methods since E-1 landed); nothing else in them changes; appends 23 "locators set, cycle on" and 24 "metronome on". (Until 2026-11-15 this line said "none of 01–22", which the rule that an unnamed state must not change made impossible.)
- Without an audio device: the cycle and metronome buttons are disabled with the reason, as the transport buttons are (3.0), and their keys do nothing, because the engine answers `no_device` to `transport.set_cycle` and `transport.set_click`. The locator band stays editable: `session.set_locators` needs no device. `Alt+P` and a click on the range do nothing without a device (3.2).
- Protocol used: `command.execute` with `session.set_locators`, `transport.set_cycle`, `transport.set_click`, `transport.changed`, `engine.status`.

**P1-8 Editing by Cubase's gestures** (`m5-ui-edit-basics`)

- Scope: tools `1` and `3`; `Alt`-drag copy; `Ctrl`-drag constrain; `Alt`-click and `Alt+X` split; `Ctrl+D` duplicate; resize from the lower corners with `Ctrl` to disable snap; the clip volume control; snap on `J` with type Grid and grid types Bar, Beat and Adapt to Zoom; `Shift`-click and `Ctrl+A` selection; `L`, `N`, `B`; `Alt+S` and `Shift+E`; `M` and `S` on the selected track; track selection; `Shift+Delete` with confirmation.
- Acceptance: each operation commits exactly one revision and one undo restores the previous state; a split at bar 3 of a clip with a non-zero source offset yields two clips whose audio is continuous (the right piece's `sourceStart` is the left piece's plus its length); a duplicate of several clips lands as one unit directly after the selection; with snap on and grid Bar, a dragged clip lands on bar lines and `Ctrl` while resizing ignores the grid; Adapt to Zoom changes the grid step when zooming.
- Tests: unit (a command builder per operation, following `clip-commands.test.ts`; snap maths per grid type); e2e (each operation, asserting one revision and a correct undo).
- Tour states changed: 01–22 (every project-zone state shows the edit toolbar: Object Selection and Split, Snap, grid type); 10, 11, 12 also show the corner handles and the snapped drop, and 13–22 keep the snapped clip position; the review reads 01, 10, 11, 12; appends 25 "clip split and duplicated".
- Protocol used: `command.execute` with `clip.place/trim/move/remove/set_gain`, `track.set_mute/solo`, `track.remove`.
- Risks: the largest gesture surface in phase 1; the tool-modifier table (the second small table of 3.6, `keys/tool-modifiers.ts`, created by this ticket: P1-1 created only the key table) keeps it in one place.
- Notes:
  - Key rows (scope project, Cubase preset): `1` select tool, `3` split tool, `Alt+X` split at cursor, `Ctrl+D` duplicate, `J` snap on / off, `Ctrl+A` select all, `L` locate selection start, `N` / `B` next / previous clip, `Alt+S` zoom to selection, `Shift+E` zoom to the selected clip (Zoom to Event), `M` / `S` mute / solo the selected tracks, `Shift+Delete` remove the selected tracks. Tool modifiers: copy `Alt`, split-click `Alt`, constrain `Ctrl` (`Cmd` on macOS), ignore snap while resizing `Ctrl` (`Cmd`), fine `Shift`. A pointer that moves less than the drag threshold (3 px) is a click, so `Alt`-click splits and `Alt`-drag copies; the constrained axis is the dominant one once the pointer is 4 px away.
  - Snap type Grid is absolute: a moved or copied selection moves by the delta that puts the dragged clip's start on the nearest grid line, a resized edge lands on a grid line, a split by click and a placement land on a grid line; `Alt+X` splits at the cursor as it is. Grid Bar is 7680 ticks, Beat 1920 (4/4 until E-10), through `root.tempo`. Adapt to Zoom takes the finest step of 1/64 note, 1/32, 1/16, 1/8, a beat and a bar (120, 240, 480, 960, 1920, 7680 ticks) whose lines are at least 10 px apart at the current zoom, and Bar when none is; so it never goes below 1/64 or above a bar.
  - The snap state (on / off and the grid type) is a view setting kept in `siann.layout.v1` with the zone layout, per user and not per session, and never sent to the engine; a stored layout without it reads as snap on, grid Adapt to Zoom (4.5 C10).
  - `M` and `S` with several tracks selected set every selected track to the opposite of the primary (last clicked) track's state, in one `command.execute`. The track selection is a primary track plus a set (click selects one, `Ctrl`-click toggles, `Shift`-click selects the range from the primary in track order); the Inspector shows the primary.
  - Tour state 25 is numbered explicitly: the tour writes it after 22 and leaves 23 and 24 to P1-7.

Phase 1 ends with the maintainer's review of the tour in three locales (human gate `ui-redesign-review`) and the confirmation of the glossary (`zh-glossary`).

### Phase 2 — plan review in place (no protocol change)

Harness: P2-1 and P2-2 are `m5b-ui-ghosts`, P2-3 is `m5b-ui-audition` (M5b, section "Usable release" below).

- **P2-1 Ghost model.** Pure function from the plan's steps, its `plan.preview` entities and the snapshot to ghost descriptors, filtered by ticked steps (the rules are in 4.2). Tests: unit per change kind. Later features add kinds to the model, each with its unit test: `m5b-ui-fades` the kind `fade`, `m5b-ui-markers` the marker kinds, `m5b-ui-sends-buses` the bus and send kinds; each names `m5b-ui-ghosts` in its `dependsOn`.
- **P2-2 Ghosts in the event display, MixConsole and Inspector.** Drawing of 4.2; step-to-ghost hover and locate; the toolbar pill. Acceptance: unticking a step removes exactly its ghosts.
- **P2-3 Audition presentation.** Violet frame, `Shift+A`, ghosts solid while the proposal is heard, structural edits disabled then; branch snapshot from `proposal.changed` and `session.fetch`. Risk: the branch snapshot must be dropped on `proposal.closed` and on reconnect.

### Phase 3 — the rest of Cubase's editing

Harness: the part of this phase the usable release needs is in M5b (`m5b-ui-edit-more`, `m5b-ui-fades`, `m5b-ui-inserts-master`, `m5b-ui-media`, `m5b-ui-keymap`, and since 2026-11-15 `m5b-ui-editor-channel` and `m5b-ui-notepad`); section "Usable release" below lists what stays here.

Range Selection tool and its operations; Glue, Erase, Zoom and Play tools; snap types Events, Grid Relative, Shuffle and Cursor; repeat, cut/copy/paste and their variants; nudge; slip content; rubber-band selection; exclusive solo; info-line editing; Inspector sections and insert slots with `e`; the Channel tab; the editor in the lower zone; Media tab; stationary cursor; zoom history; context menus and the toolbox on right-click; the key-command editor. Tests: a unit per command builder and an e2e per operation asserting one revision and a correct undo.

### Phase 4 — GPU and scale (with M6c's 64-track criterion)

Peak worker and LRU; WebGL2 content layer with instanced clips and peak textures, Canvas2D kept as fallback, context-loss recovery; virtualised track list and strips with visibility and filtering; the performance scenario (a generated 64-track, 2,000-clip session, with the budgets of 5.6 as assertions on the reference machine; the scenario itself lands in M5b as a nightly report, `m5b-nightly-quality`, and this phase turns its budgets into assertions). Risk: runners without a GPU need SwiftShader or the comparison runs on the Windows and macOS machines only.

### Phase 5 — later milestones and windows

Automation (M6a); recording, takes and comping (M6b); sends, groups, folders and VCA (M6c); generic plugin parameters; the MixConsole window on `F3`; workspaces; the "Logic" key preset; tablet layout for remote control (M7). The agent composer moved to M5b on 2026-11-15 (4.4).

### Engine tickets

E-1 is in scope. The others are separate tickets on the engine side; each control stays hidden (3.0) until its ticket lands. In the order they unblock UI:

| # | Ticket | Unblocks |
|---|---|---|
| E-1 | Locators as a document entity, cycle, metronome | P1-7 (in scope) |
| E-2 | `track.set_color` | User-chosen colours, shared with other clients and agents |
| E-3 | `track.move {id, index}` | Reordering tracks and channels |
| E-4 | `clip.rename`; original file name on the media entity | Clip names, `F2` |
| E-5 | `media.import` | Dropping files, the Media tab |
| E-6 | `plan.propose` on a validated plan | Audition without approval |
| E-7 | Plan metadata: title or intent, actor, rejection note in `plan.status` and `plan.changed` (M5b: `m5b-engine-plan-metadata`) | Plan titles, the agent row, the reject loop |
| E-8 | Marker and cycle-marker entities with their commands (M5b: `m5b-engine-markers`) | Marker track, `Shift+3..9` |
| E-9 | `clip.set_fade` (M5b: `m5b-engine-clip-fades`), crossfades, `clip.set_mute` (M6a: `m6a-engine-clip-mute`) | Fade handles, `X`, the Mute tool |
| E-10 | Time signature map, `session.set_signature` | Editing the signature, correct bars, click accents (the read-only 4/4 display is M5b's `m5b-ui-signature` and needs no engine work) |
| E-11 | Master gain in the document, with a command and a gesture target | Master fader |
| E-12 | Plans persisted in the bundle | Plans that survive a restart |
| E-13 | DSP load in `engine.status`; loudness meter (M5b: `m5b-engine-load-loudness`) | Top-bar load, LUFS on the master, Meter tab |
| E-14 | Connected MCP clients in `engine.status` (M5b, with E-7 in `m5b-engine-plan-metadata`) | Agent presence, the agent row, the "ask the agent" box |
| E-15 | Extra allowed Origins and HTTP serving of the bundle (`m7-lan-mode`) | A browser tab on a real engine |
| E-16 | `session.history` (revision envelopes, paged) and undo to a chosen revision | The edit history list |
| E-17 | Solo Defeat on the track entity | `Alt`-click S |

Not needed, after checking the code: `clip.split` and a slip command (compositions of `clip.trim` and `clip.place`), a master meter (published as `master`), branch read access (`session.fetch` with a branch revision plus `proposal.changed`), exclusive solo (several `track.set_solo` in one `command.execute`).

### Usable release — criteria A to I (M5b)

Goal, set by the maintainer on 2026-11-14 (GitHub #83 is the main line): a version that opens, can be used, and is operated as Cubase is. This section maps the goal's nine criteria to harness features. Phase 1 stays in M5 (`m5-ui-*`). Everything else the goal needs is the milestone **M5b "Usable release"** (`.claude/milestones/M5b.json`), which runs after M5 and before M6a.

| | Criterion | Features | Proof |
|---|---|---|---|
| A | One command or an installer opens the app on Windows; no manual preparation of the engine or the environment. The Mac is checked through `siann-macos` | `m5b-package-windows` | `app/test/e2e/packaged.spec.ts` > "the packaged app starts its own engine, connects, reports AGPL and the commit, plays, and leaves no engine behind"; `test/package/imports.test.js`; `test/package/licences.test.js` (the `package` CI job: build, silent install, smoke run, uninstall); gates `installer-hands-on` and `macos-run` |
| B | New or open a project, import audio by drop or from the Media tab, add tracks, save, reopen: everything is still there | `m5b-engine-project-media`, `m5b-ui-project`, `m5b-ui-media`; tracks from `m5-ui-arrange` | `app/test/e2e/cubase-walkthrough.spec.ts` > "B: project, import, save and reopen" (same document hash after the reopen) |
| C | Bars and beats ruler, grid and snap, zoom and scroll, clip move, copy, split, glue, trim, fades, clip volume, `Ctrl+D`, undo and redo, markers, a cycle range saved in the project | `m5-ui-arrange`, `m5-ui-edit-basics`, `m5-ui-transport` (undo), `m5-ui-engine-loop-click`, `m5-ui-loop-click`; `m5b-ui-edit-more` (glue and the rest), `m5b-engine-clip-fades`, `m5b-ui-fades`, `m5b-engine-markers`, `m5b-ui-markers` | `app/test/e2e/cubase-walkthrough.spec.ts` > "C: ruler, snap, zoom, edits, undo and redo, markers and cycle" |
| D | Play, stop, record, cycle, metronome, count-in, playhead and position display, numeric keypad and laptop keys | `m5-ui-transport`, `m5-ui-loop-click`; `m5b-engine-punch-count-in`, `m5b-ui-recording`, `m5b-ui-keymap` (every keypad command has a second key) | `app/test/e2e/cubase-walkthrough.spec.ts` > "D: transport keys, cycle, metronome, count-in and record" |
| E | MixConsole: vertical faders to +6 dB on a dB scale, pan, M, S, meters with peak hold and clip indication, inserts, sends, bus and master faders | `m5-ui-mixer`; `m5b-engine-master`, `m5b-ui-inserts-master`, `m5b-engine-buses-sends`, `m5b-ui-sends-buses` | `app/test/e2e/cubase-walkthrough.spec.ts` > "E: faders, pan, mute, solo, meters, insert, send, bus and master" |
| F | Recording: choose the input, record enable, monitor, record into a clip | `m5b-engine-record`, `m5b-engine-monitoring`, `m5b-ui-project` (Studio Setup), `m5b-ui-recording` | `app/test/e2e/cubase-walkthrough.spec.ts` > "F: input, arm, monitor and record into a clip" (the fake device's loopback); gate `audio-hardware` |
| G | Agent plans shown as ghosts in the event display and on the MixConsole; audition A/B, approve, partial approve, reject, merge | `m5-ui-plan-panel`; `m5b-ui-ghosts`, `m5b-ui-audition` | `app/test/e2e/cubase-walkthrough.spec.ts` > "G: plan ghosts, audition, partial approval, merge and reject" |
| H | Cubase key commands by default; English, Traditional Chinese, Simplified Chinese | `m5-ui-shell`, `m5-ui-i18n`; `m5b-ui-keymap`; every M5b UI feature adds its strings to the three catalogs | `app/test/unit/key-audit.test.ts` > "every reference row is bound to its chord with the same command, or carries a reason"; `app/test/e2e/keymap.spec.ts`; `app/test/e2e/i18n.spec.ts` > "the system language decides the first launch, the switch is live, the choice survives a restart"; `app/test/e2e/i18n-fit.spec.ts` > "no labelled control overflows or wraps its label in any locale at either window size" |
| I | A Cubase user's walkthrough passes end to end (Playwright, B to G), and the screenshot tour is complete in three languages | `m5b-cubase-walkthrough` | `app/test/e2e/cubase-walkthrough.spec.ts` in the app CI job and against the installed build in the package job; `app/test/e2e/ux-tour.spec.ts` > "UX screenshot tour" and > "Cubase walkthrough tour"; `test/tour-output.test.js`; gate `final-tour-review` |

The Proof column names tests in one form: a backticked repository path (`app/...`, `test/...`), optionally followed by `>` and the title of a test or test step in that file in double quotes; a backticked word without a slash is a gate or a CI job. `test/usable-release-criteria.test.js` (in `npm test`, on every OS) reads this table and fails when a row of A to I is missing, a named file does not exist or a named title is no longer a test or a test step of its file (`m5b-cubase-walkthrough`).

**Order.** Engine and protocol work lands before the UI that uses it, and the manifest's waves say so:

| Wave | Engine, protocol, packaging | UI |
|---|---|---|
| 1 | `m5b-package-windows`, `m5b-engine-project-media`, `m5b-engine-record`, `m5b-engine-plan-metadata` | `m5b-ui-ghosts`, `m5b-ui-signature` |
| 2 | `m5b-engine-clip-fades`, `m5b-engine-master`, `m5b-engine-monitoring`, `m5b-engine-load-loudness`, `m5b-engine-agent-requests` | `m5b-ui-audition`, `m5b-ui-project`, `m5b-ui-plan-metadata` |
| 3 | `m5b-engine-markers`, `m5b-engine-buses-sends`, `m5b-engine-punch-count-in`, `m5b-engine-track-notes` | `m5b-ui-media`, `m5b-ui-edit-more`, `m5b-ui-meter`, `m5b-ui-composer` |
| 4 | | `m5b-ui-fades`, `m5b-ui-inserts-master`, `m5b-ui-recording`, `m5b-ui-notepad` |
| 5 | | `m5b-ui-markers`, `m5b-ui-sends-buses`, `m5b-ui-editor-channel` (after `m5b-ui-fades`: 10.11, 10) |
| 6 | | `m5b-ui-keymap` |
| 7 | | `m5b-cubase-walkthrough` |

**What moved between milestones (2026-11-14).**

- From M6b to M5b: monitoring modes (`m6b-monitoring` is now `m5b-engine-monitoring`), and the punch, pre-roll and count-in half of `m6b-punch-loop` (now `m5b-engine-punch-count-in`). What stays in M6b is `m6b-loop-takes` (loop record with a take per pass and playlists), `m6b-rf64`, `m6b-midi-record` and the one-hour criterion.
- From M6c to M5b: `m6c-buses-sends` is now `m5b-engine-buses-sends`. M6c keeps groups and VCAs, sidechain, bounce and the 64-track criterion.
- New in M5b, owned by no milestone before: recording through the protocol in the engine process (`m5b-engine-record`; until now only `siann-cli record` could record), and the engine tickets E-5, E-8, E-11 and parts of E-4 and E-9.
- Not moved: automation (M6a). Nothing in A to I needs it. Its parts of the mockup are owned by M6a's `m6a-ui-automation` (10.5) and their space stays empty until then.

Where sections 3.0 to 3.7 and "Phase 5" above say M6b for record, record enable, monitor, punch, pre-roll and count-in, or M6c for sends, read M5b. Takes in lanes and comping stay M6b; routing to groups, folders and VCAs stay M6c.

**Tickets.** Acceptance is in the manifest; this is the scope each one settles. Conventions are those of phase 1 (tests, tour, strings in three catalogs, the capability rule of 3.0).

- **UR-1 Launch and installer** (`m5b-package-windows`). Two paths. From a checkout, `npm run app` at the repository root does everything: app dependencies, renderer build, engine build when missing, launch. For a user, an NSIS installer built by electron-builder (MIT; one of the two packagers the architecture spec's Libraries table names; chosen because NSIS is built in, where Electron Forge needs a maker per target) holds the app and the desktop engine. The installer is **unsigned**: no certificate is created, bought or stored, and Windows SmartScreen will warn; signing is a later decision for the maintainer. The package as a whole is AGPL-3.0-or-later because the desktop engine links JUCE (ADR-0017), and it carries the licence texts and the source offer the status bar already shows. macOS keeps `npm run app`; the signed bundle is `m0-macos-bundle` behind its gate.
- **UR-2 Create, import, names** (`m5b-engine-project-media`; E-5 and the media half of E-4). `session.create`; `media.import` as a job with offline conversion to the session rate and peaks; an optional `name` on the media entity so the UI can show file names. Formats are WAV and FLAC, as the decoder has today. Both methods touch paths on the user's disk, so the MCP propose scope does not get them.
- **UR-3 Recording through the protocol** (`m5b-engine-record`). The engine process opens device inputs; a track has an input (document) and an armed flag (engine state, like cycle); `transport.record` captures and commits one revision per stop; pending takes after a crash are offered through the protocol. Recording with cycle on runs straight through until `m6b-loop-takes`.
- **UR-4 Projects and Studio Setup** (`m5b-ui-project`). New, Open, recent, Save, a start view, and the device dialog (output, input, rate, buffer, latency). The dialogs are the shell's; the renderer's only contact with Electron stays `index.tsx`. Save is `session.save`; because every revision is journaled, closing never loses work and there is no "save changes?" prompt. With no bundle to start on (none recorded, or the last one gone) the shell launches the engine on a scratch bundle in user data, never listed as recent, and the renderer shows the start view over the zones until New or Open succeeds. The saved mark (a `•` after the session's name in the top bar and the window title) is the renderer's: its baseline is the head revision at the window's first sync, at each `session.opened` and the revision `session.save` answers, so a session reopened with journaled, unsaved revisions starts unmarked (`docs/harness/follow-ups.md`). The status bar's "Saved · rN" names that baseline, so it never names an unsaved head while the mark shows; the head revision is one of the About panel's diagnostics.
- **UR-5 Import in the UI** (`m5b-ui-media`). Drop from the OS onto the event display, and the Media tab (list, search, import, drag to the event display, rename, remove of unused media). Clip titles become the media name. The Media tab replaces the Pool window of P1-16, and `Ctrl+P` opens it (10.8, 1).
- **UR-6 Fades** (`m5b-engine-clip-fades`, `m5b-ui-fades`). The fade half of E-9: fade in and fade out with a linear or equal-power curve. Crossfades stay in E-9; clip mute is M6a's `m6a-engine-clip-mute` (10.11).
- **UR-7 More editing** (`m5b-ui-edit-more`). The part of phase 3 that criterion C names or that a Cubase user reaches for in the same breath: Glue and Erase tools, cut, copy and paste, repeat, nudge, rubber band, snap types Grid Relative, Events and Magnetic Cursor, an editable info line. The rest of phase 3 is not in the usable release: Range Selection, Zoom and Play tools, Shuffle, slip, zoom history, stationary cursor, context menus and the key-command editor. Of the mockup's nine tools this ticket therefore lands two, Glue and Erase; the boxes of the other five stay empty through M5b, and each has an owner (decided by Fable, delegated by the maintainer, 2026-11-18; 10.11): Range Selection, Zoom, Mute and Play are M6a's `m6a-ui-tools`, Draw is `m6a-ui-automation`. (The lower-zone editor and the Channel tab were on this list until 2026-11-15; they are UR-18 now.)
- **UR-8 Recording in the UI** (`m5b-engine-monitoring`, `m5b-engine-punch-count-in`, `m5b-ui-recording`). Record enable on header, strip and Inspector; monitor and input in the Inspector (10.11, 16); Record on the transport bar, punch, pre-roll and count-in in its record options panel (10.11, 17); the growing red clip; recovery of pending takes.
- **UR-9 Markers** (`m5b-engine-markers`, `m5b-ui-markers`; E-8). Position and cycle markers on one marker track. `Shift+1` and `Shift+2` stay the locators (3.6); markers 3 to 9 take `Shift+3..9` and `Num 3..9`. The engine numbers markers from 1 per kind, so the digit keys address position markers only, and position markers 1 and 2 are reached with `Shift+N` / `Shift+B`.
- **UR-10 Master, inserts, sends, buses** (`m5b-engine-master`, `m5b-ui-inserts-master`, `m5b-engine-buses-sends`, `m5b-ui-sends-buses`; E-11). The master fader; insert racks on the existing plugin methods; buses with their own strips; sends pre or post fader; output routing to a bus. Of the master, M5b lands the fader; its mute, insert rack and `e` are M6c's (`m6c-engine-master-channel`, `m6c-ui-master-channel`; 3.4, 10.11).
- **UR-11 Key commands** (`m5b-ui-keymap`). The Cubase preset audited row by row against `research/cubase.md` section 7 (the reference table, its reasons and the list of differences: 3.6); a second key for every keypad command (the fallbacks of 3.6); the remaining transport keys: wind, nudge cursor and the tempo field (3.1); the application menu's seven menus and every tooltip read the same table, and no key is written anywhere else; a read-only, searchable Key Commands list in the three languages (Help > Key Commands, tour state 39). The decisions are 10.11, 26.
- **UR-12 Walkthrough and tour** (`m5b-cubase-walkthrough`). One Playwright scenario over B to G by real keys and pointer gestures, in three locales, in CI and against the installed build; the tour extended over every new state. Where the window offers no key or pointer path (the application menu's Add Bus, the native file dialogs of New Project and Import, a drop from the OS, the list of a native `<select>`, quit and relaunch), the scenario uses the app's own entry point as the existing specs do, and its input is the fake device's loopback (10.11, 27).

**Added on 2026-11-15: the parts of the mockup that had no owner** (decided by the maintainer; section 10.5). These tickets are not needed by criteria A to I. They are in M5b because the finished window must match the mockup (section 10), and each one's engine work lands first.

- **UR-13 Plan metadata and agent presence** (`m5b-engine-plan-metadata`, `m5b-ui-plan-metadata`; E-7 and E-14). A plan carries an optional title and intent, outside its hash, and the actor the server recorded for it; `engine.status` lists the connected agents. The card leads with the title and intent, and an agent row heads the Plans tab. Tour states: the row and the titled card show in 13 to 22, the Plans states of the M5 tour (in 21 and 22 the engine is lost and restarted, the tour's agent is gone with it, and the row reads "No agent connected"); 26 is the Pool's state and shows no Plans tab change of its own, and 27 and 28 do not exist until `m5b-ui-ghosts` and `m5b-ui-audition` land, which shoot them with the titled plan; 41 is a titled plan with its intent and the agent row connected.
- **UR-14 Load and loudness** (`m5b-engine-load-loudness`, `m5b-ui-meter`; E-13). DSP load in `engine.status`; a BS.1770 loudness meter on the master. DSP load in the top bar, LUFS-S on the master strip, and the Meter tab. The mockup draws the tab's label only; its content is built from the shared rules and tokens (`.z-head`, `.meter`, `.ch`, `.readout`, `.btn`), laid out by `shell.css` with existing tokens. Tour states: the top bar in every state (the DSP load) and the master strip in every state that shows the MixConsole; 40 is the Meter tab while playing.
- **UR-15 Time signature display** (`m5b-ui-signature`). Display only: a read-only 4/4, taken from the constant the bar maths uses. The maintainer left the choice between this and the signature engine work to the author; E-10 stays out of M5b because a signature map changes the tempo map, the grid, snap, the click and every bar the UI prints, which is a milestone's worth of risk for one cell of the display. `Shift+C` stays unbound until E-10.
- **UR-16 Ask the agent** (`m5b-engine-agent-requests`, `m5b-ui-composer`). A request from the user to an agent connected over MCP, as 4.4 describes; no agent runtime is added. Human gate `agent-request-shape`, resolved 2026-11-15: `agent.request` from the UI, `next_request` and `answer_request` for the agent, 4,000 characters and 16 open requests per agent (`agent_busy`).
- **UR-17 Notepad** (`m5b-engine-track-notes`, `m5b-ui-notepad`). A notes field on the track with its command (one revision, undoable, reachable from plans; plain text of at most 16,384 UTF-8 bytes, with tab, LF and CR the only control characters and no display-unsafe character, as a plan's intent, architecture spec "siann-model"), and the Inspector's Notepad section.
- **UR-18 Editor tab and Channel zone** (`m5b-ui-editor-channel`). The lower zone's Editor tab (the selected clip in a sample editor, with the event display's commands) and the Channel zone of 2.1 and 2.3 (one full strip beside the Inspector, `Ctrl+Alt+C`), which the `e` of a strip and of the Inspector opens (3.4). With several clips selected the Editor tab shows the primary one; with no track selected the Channel zone is empty; the mockup draws the content of neither, which is built from the shared rules and existing tokens, as UR-14 says of the Meter tab. The left zone's Editor tab is not part of this ticket (3.0; 10.11, 11). Renderer work only.

**Tour states.** Numbers are reserved here so features that run in the same wave do not collide: 26, 27 `m5b-ui-ghosts`; 28 `m5b-ui-audition`; 29, 30 `m5b-ui-project`; 31 `m5b-ui-media` (until it lands, 31 is the Pool's state of `m5-ui-port-toolbar`, which took 26 on 2026-11-18 against this reservation: `m5b-ui-ghosts` renumbers it once, from 26 to 31, the one exception to "never renumbered", and `m5b-ui-media` turns it into the Media tab's state; 10.11, 8); 32 `m5b-ui-edit-more`; 33 `m5b-ui-fades`; 34 `m5b-ui-inserts-master`; 35, 36 `m5b-ui-recording`; 37 `m5b-ui-markers`; 38 `m5b-ui-sends-buses`; 39 `m5b-ui-keymap`; 40 `m5b-ui-meter`; 41 `m5b-ui-plan-metadata`; 42 `m5b-ui-composer`; 43 `m5b-ui-notepad`; 44, 45 `m5b-ui-editor-channel`; 46 onward `m5b-cubase-walkthrough` (40 onward until 2026-11-15; no walkthrough state existed yet). `m5b-ui-signature` adds no state: it changes the top bar in every one. `m5b-ui-fades` changes every state shot with a clip selected: its info line ends with Fade In and Fade Out, and the selected clip carries the two fade handles at its upper corners (10.11, 23).

**Human gates** (in the manifest): `installer-hands-on` (a clean Windows machine), `macos-run` (through `siann-macos`), `audio-hardware` (a real interface for input, monitoring and take placement), `phase2-tour-review` and `phase3-tour-review` (the maintainer reads the screenshots of each phase in three locales, as `ui-redesign-review` does for phase 1), `zh-glossary-m5b` (the Chinese terms this milestone adds), `final-tour-review`, and `agent-request-shape` (the protocol shape of a request to an agent, before `m5b-engine-agent-requests` is built).

**Left out on purpose,** each still where it was: editing the time signature (E-10; bars stay 4/4 and the display is read-only), track colour and reorder (E-2, E-3), clip rename (the clip half of E-4), audition without approval (E-6), persisted plans (E-12), the edit history list (E-16), Solo Defeat (E-17), automation (M6a), takes and comping (M6b), groups, folders and VCAs (M6c), phase 4.

## 8. Decisions and what is still open

Decided by the maintainer (2026-11-13):

| # | Question | Decision | Where it lands |
|---|---|---|---|
| 1 | The look, with violet reserved for agents | Approved | Section 1; P1-1 |
| 2 | Zones | No fixed sizes: every boundary drags, zones collapse, sizes are remembered per user | 2.3; P1-1 |
| 3 | Approve and audition | As recommended: phase 1 chains today's methods; auditioning a validated plan is E-6 | 4.5 C4; P1-5 |
| 4 | Fader top | +6 dB, Cubase's default | 4.5 C7; P1-4 |
| 5 | Loop and metronome | In scope; the protocol work is its own ticket | E-1, P1-7 |
| 6 | Is the loop range saved with the session? | Yes: a document entity, revisioned, undoable, restored on open | E-1 |
| 7 | Reference DAW | Cubase for behaviour and default keys; Logic as a later preset and a source of ideas | Sections 2, 3 |
| 8 | Languages | English, Traditional Chinese, Simplified Chinese from phase 1; OS locale with a manual switch | Section 6; P1-0 |

Still open, with the default taken meanwhile:

| # | Question | Default while undecided | Cost of reversing |
|---|---|---|---|
| 9 | Chinese terminology | The glossary of 6.5; the maintainer confirms it against Cubase's Chinese UI | One line per term |
| 10 | Chinese fonts | System fonts, not bundled (6.4) | A font file and one line of CSS |
| 11 | Is cycle on/off also restored on open? | Yes, kept beside the document but not as a revision | Engine-side only |
| 12 | Locators as a singleton entity or a field on `root` | Singleton entity | Engine design review decides |
| 13 | Track colours until E-2 | Assigned in the renderer from a hash of the track id | None |
| 14 | `backgroundThrottling: false` for the main window | Set it, in P1-1 | One line in `main.ts` |
| 15 | Dependencies and fonts | Inter and JetBrains Mono bundled; `@tanstack/react-virtual` waits for phase 4. The zones were built on `react-resizable-panels` in P1-1 (pinned to a release at least two weeks old); `m5-ui-alignment-chrome` replaced it with SIANN's own dividers on the mockup's grid (5.9), which the maintainer's fidelity rule of 2026-11-14 (10.1) needs. This changes the default of an open row, not a decision: the maintainer acknowledges it when reviewing that feature's pull request, and until then the row stays open | Small: the library can return if the regions can stay children of the grid |
| 16 | Things Cubase does that SIANN does not copy | One transport surface; `F2` only renames; one undo history for edits and mixer; no built-in channel EQ | Each is a later feature if wanted |

## 9. Sources

Research was done on 2026-11-13. Ableton now lists Live 13 and Apple's guide lists Logic Pro 13; the conventions cited are from the pages as they stood on that date. Items I could not confirm in a primary source are left out; The first research pass could not open most Cubase pages; the second (`research/cubase.md`) read the 15.0.30 manual through the help site's content API, and section 3 now rests on it.

DAW conventions

- [D1] Ableton Live keyboard shortcuts — https://www.ableton.com/en/manual/live-keyboard-shortcuts/ ; Live 12 release notes (mixer in Arrangement view, themes, keyboard navigation) — https://www.ableton.com/en/release-notes/live-12/
- [D2] Bitwig Studio user guide, the Arrange view and tracks (tools 1–5, track headers) — https://www.bitwig.com/userguide/latest/the_arrange_view_and_tracks ; window anatomy — https://www.bitwig.com/userguide/latest/anatomy_of_the_bitwig_studio_window/
- [D3] Logic Pro global key commands — https://support.apple.com/guide/logicpro/global-commands-lgcp02bf31b6/mac ; main window commands — https://support.apple.com/guide/logicpro/lgcpe8314fe2/mac
- [D4] Cubase Pro 14 default key commands (Space, Num *, Num /) — https://www.steinberg.help/r/cubase-pro/14.0/en/cubase_nuendo/topics/key_commands/key_commands_default_c.html ; MixConsole in the lower zone (topic title only) — https://steinberg.help/nuendo/v12/en/cubase_nuendo/topics/project_window/project_window_lower_zone_mixconsole_opening_t.html
- [D5] Studio One Pro 7 key command sheet (F2–F5, Space, Num 0, Num /) — https://pae-web.presonusmusic.com/downloads/products/pdf/Studio_One_Pro_7_Key_Command_Sheet.pdf
- [D6] Reaper shortcut sheet (wheel conventions; a 2008 community sheet) — https://user.cockos.com/~glazfolk/ReaperKeyboardShortcuts.pdf
- [D7] FL Studio playlist manual — https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/playlist.htm
- [D8] Pro Tools shortcuts guide 2025.10 (edit modes, Smart Tool, Tab to Transient) — https://resources.avid.com/SupportFiles/PT/Pro_Tools_Shortcuts_2025.10.pdf

Faders and meters

- [M1] Peak programme meter, IEC 60268-10 and -18 return times — https://en.wikipedia.org/wiki/Peak_programme_meter
- [M2] Sound On Sound, "Are all faders created equal?" (unity near 75 % of travel, logarithmic law) — https://www.soundonsound.com/sound-advice/q-are-all-faders-created-equal
- [M3] EBU Tech 3341, loudness metering — https://tech.ebu.ch/docs/tech/tech3341.pdf
- [M4] Fader maximum. Cubase: "By default, this is set to +6 dB" (Project Setup > Volume Max, Cubase Pro 15 help, via `research/cubase.md` 5.4). Logic: "maximum boost is +6 dB" in the Logic Pro 9 manual; not restated in the 13.0 guide — https://www.manualsdir.com/manuals/547962/apple-logic-pro-9.html?page=767

Rendering

- [G1] WebGL2 support — https://caniuse.com/webgl2
- [G2] WebGPU implementation status — https://github.com/gpuweb/gpuweb/wiki/Implementation-Status
- [G3] WebGPU support — https://caniuse.com/webgpu
- [G4] OffscreenCanvas — https://caniuse.com/offscreencanvas ; https://web.dev/articles/offscreen-canvas
- [G5] Worker canvas and DOM frame synchronisation (seen as search summaries only) — https://lists.w3.org/Archives/Public/public-css-archive/2019Jun/0385.html ; https://wiki.whatwg.org/wiki/WorkerCanvas2
- [G6] Low-latency canvas, `desynchronized` — https://developer.chrome.com/blog/desynchronized
- [R1] VS Code terminal renderer — https://code.visualstudio.com/blogs/2017/10/03/terminal-renderer
- [R2] Figma rendering powered by WebGPU — https://www.figma.com/blog/figma-rendering-powered-by-webgpu/

Electron and React

- [E1] Electron releases (Electron 44 on Chromium 152) — https://releases.electronjs.org/
- [E2] `app.getGPUFeatureStatus` — https://www.electronjs.org/docs/latest/api/app
- [E3] `powerSaveBlocker` — https://www.electronjs.org/docs/latest/api/power-save-blocker
- [E4] `backgroundThrottling` — https://www.electronjs.org/docs/latest/api/browser-window
- [E5] Electron command-line switches — https://www.electronjs.org/docs/latest/api/command-line-switches
- [X1] `useSyncExternalStore` — https://react.dev/reference/react/useSyncExternalStore
- [X2] React Compiler 1.0 — https://react.dev/blog/2025/10/07/react-compiler-1

CSS

- [C1] Container queries — https://caniuse.com/css-container-queries
- [C2] `content-visibility` — https://caniuse.com/css-content-visibility
- [C3] Anchor positioning — https://caniuse.com/css-anchor-positioning ; Popover — https://caniuse.com/mdn-api_htmlelement_popover ; `color-mix()` — https://caniuse.com/mdn-css_types_color_color-mix ; `oklch()` — https://caniuse.com/mdn-css_types_color_oklch

Libraries, fonts, icons (licences and sizes from the npm registry, the repositories and bundlephobia)

- [L1] react-resizable-panels — https://github.com/bvaughn/react-resizable-panels ; dockview — https://github.com/dockview/dockview ; TanStack Virtual — https://www.npmjs.com/package/@tanstack/react-virtual
- [L2] regl — https://www.npmjs.com/package/regl ; twgl.js — https://www.npmjs.com/package/twgl.js ; PixiJS — https://www.npmjs.com/package/pixi.js ; three — https://www.npmjs.com/package/three
- [L3] peaks.js — https://www.npmjs.com/package/peaks.js ; waveform-data.js — https://github.com/bbc/waveform-data.js ; wavesurfer.js — https://www.npmjs.com/package/wavesurfer.js
- [L4] Base UI — https://github.com/mui/base-ui
- [L5] openDAW — https://github.com/andremichelle/openDAW ; GridSound — https://github.com/gridsound/daw
- [F1] Inter — https://rsms.me/inter/
- [F2] OFL FAQ — https://openfontlicense.org/ofl-faq/
- [F3] FSF licence list, SIL OFL 1.1 — https://www.gnu.org/licenses/license-list.html#SILOFL
- [F4] Lucide — https://github.com/lucide-icons/lucide ; JetBrains Mono — https://github.com/JetBrains/JetBrainsMono
Research files and internationalisation

- [R3] `research/cubase.md` — Cubase Pro 15.0.30, from Steinberg's online help at `https://www.steinberg.help/r/cubase-pro/15.0/en/cubase_nuendo/topics/...`; the default key-command tables were checked against 14.0.30. It marks what it could not verify with **[U]**; of the conventions used here, plain wheel = vertical scroll, `Shift`+wheel = horizontal scroll and `Shift`-click to add to a selection carry that mark.
- [R4] `research/logic.md` — Logic Pro 13.0, from Apple's user guide.
- [I1] Steinberg help, content locales and document list (public API, read 2026-11-13): `https://www.steinberg.help/api/khub/locales` lists `zh-CN` (29 items) and `zh-TW` (12 items); `https://www.steinberg.help/api/khub/maps` lists no Chinese Cubase manual.
- [I2] Retail listings giving Cubase Pro 15's languages as "English, German, French, Spanish, Italian, Portuguese, Japanese, Chinese", without naming the script — https://www.sonovente.com/en-gb/steinberg-download-cubase-pro-15-licence-p115094.html ; https://www.thomannmusic.com/steinberg_cubase_pro_15_upgrade_le.htm
- [I3] Steinberg forum: Japanese UI shows Chinese-style glyph shapes in Cubase 15.0.10 on macOS — https://forums.steinberg.net/t/japanese-ui-shows-chinese-style-glyph-shapes-in-cubase-15-0-10-cubase-12-is-correct-on-macos/1025662

## 10. Mockup fidelity

Decided by the maintainer, 2026-11-17 (10.9): the app is built from the mockup's source, component by component, and it does not have to match the mockup pixel by pixel. The comparison this section describes is a visual aid that reports and never blocks; the token rules of layer 1 block, and the maintainer reviews the look by eye from side-by-side screenshots. This supersedes the decision of 2026-11-14 that opened this section ("the finished UI looks exactly like the mockup, and that is checked, not judged by eye") and the pixel-identity parts of 10.2 to 10.8, which are kept below as the record of how the comparison works and of what else was decided. The rule for contributors is in `docs/harness/agent-rules.md`, "UI fidelity"; this section is the design.

### 10.1 The mockup is the reference implementation

The mockup is hand-written HTML and CSS, and the app's renderer is web technology too. So the app does not re-derive the look from screenshots: it reuses the mockup's source.

- **One stylesheet for both.** The mockup's rules live in `app/renderer`: the tokens (colours, type scale, weights, radii, fixed sizes, font stacks, the bundled fonts) in `tokens.css`, the component rules in `ui/base.css`, `ui/layout.css`, `ui/top-bar.css`, `ui/left-zone.css`, `ui/project-zone.css`, `ui/lower-zone.css`, `ui/right-zone.css` and `ui/status-bar.css`. `mockup.html` has no stylesheet of its own; it links exactly those files. The app links the same files, zone by zone as the chrome (10.6) and the component port features (10.10) land; a component that is not ported yet still uses `shell.css`.
- **Markup is ported, not reinvented.** Each React component takes its DOM structure and class names from the corresponding mockup markup: top bar, transport, toolbar, info line, track headers, Inspector, MixConsole strip, plan card, status bar. A component that needs an element the mockup does not have (an input for typing a value, a focus ring, an ARIA wrapper) adds it without changing the boxes the mockup draws.
- **Canvas surfaces copy the mockup's drawing parameters**: the ruler's two halves (18 px and 22 px), the 20 px marker track, 53 px lanes, the lane and clip colours, the 13 px clip title strip, the selection outline and handles, the project cursor and its head. They read them from `app/src/renderer/tokens.ts`, the generated mirror of `tokens.css` (`node scripts/gen-ui-tokens.js`).
- **Changing the reference needs the maintainer.** `tokens.css`, `app/renderer/ui`, `mockup.html`, the PNGs, and the gate's manifest rules and thresholds are changed only when the maintainer asks. Asked for on 2026-11-15 (10.5): the token conversion of `m5-ui-tokens-spacing` with the mockup edits it needs, the four token values of the ledger, the Medium face, the hold tokens of 3.0, and the owners of the parts that had none. Asked for in the second round of 2026-11-15 (10.7): the two corrections of the mockup's MixConsole and its PNGs retaken, the ids of the ghost adornments and of the step titles that name a clip, the masks of the Plans tab, the app-only tokens of the closing ticket (`m5-ui-port-cleanup` since 10.9), and the empty-width token of the locator display.
- The mockup is rendered with the fonts the app bundles: Inter variable, JetBrains Mono Regular and JetBrains Mono Medium (500), which its rules ask for in the display values and key hints. Medium is bundled by `m5-ui-alignment-chrome` (decided by the maintainer, 2026-11-15); until it lands both sides draw Regular there. No rule asks for 600, and it is not bundled.

### 10.2 The gate: three layers

Literal pixel identity of the whole window is not attainable (real waveforms against drawn ones, live meters and times, per-OS font rasterisation), so the comparison has three layers. **Only layer 1 blocks** (decided by the maintainer, 2026-11-17; 10.9). Layers 2 and 3 are measured and reported as a visual aid: their limits are what the report measures against, not pass marks.

| Layer | What must hold | Where |
|---|---|---|
| 1. Tokens | One token source. The mockup links the shared stylesheets and nothing else; the shared rules name tokens for every colour, font size and radius; every colour, font size and weight of the mockup's canvas code is a token's value; every fixed size of the layout equals its token; renderer CSS and TypeScript hold no colour or size literal (the conditions of media and container queries are not counted: CSS cannot name a custom property there; 10.7, 4); `tokens.ts` is the generated mirror | `test/ui-tokens.test.js`, in `npm test` |
| 2. Geometry and styles | For every `data-region` / `data-part` id of the mockup: the app carries the same id, its bounding box is within 1 px on x, y, width and height, and the computed styles listed in the manifest (colours, font, borders, radii, padding, shadow, opacity) are identical | `app/test/e2e/mockup-fidelity.spec.ts` |
| 3. Pixels | Per region, at most 0.5 % of the unmasked pixels differ (a pixel differs when a channel is more than 16 apart). Chrome only: waveform interiors, dynamic content (times, meter levels, counts, hashes) and skipped parts are masked entirely | the same spec |

Layer 1 is the gate. Layer 2 says where a ported component's boxes and styles differ from the mockup's, and layer 3 shows what layer 2 cannot see: icons, gradients, canvas drawing, a stacking mistake. Both go into `report.md` and the region images, which the side-by-side review uses.

The gate compares absolute boxes against the full mockup, and that stays (decided by the maintainer, 2026-11-15). It works because an absent part keeps its space empty (3.0): a part that sits after one is where the mockup draws it. The alternatives were a mockup with the skipped parts removed, which would need a second layout in the shared rules, and moving every displaced part to a later gate, which would leave most of the window unenforced in M5. Since 2026-11-17 nothing is enforced; the comparison stays absolute because the report and the side-by-side screenshots read best when both windows have one layout.

How layers 2 and 3 run: the spec opens `mockup.html` in Chromium and the app in Electron, both at 1440x900 and device scale factor 1 (forced, whatever the display's scaling), in English and in Traditional Chinese (`mockup.html?lang=zh-TW`). The app runs on the real engine with a session that reproduces the mockup's: "Night Drive", the same 7 tracks with their colours, levels, pans and mute, 17 clips on the same bars at the same zoom, the same track and clip selected, a reading volume lane with one point at the channel's level on every track and the master, so R is lit as the mockup draws it (`m6a-ui-automation`), and the same pending 6-step plan submitted over MCP. Waveform content is not compared. The session also carries what the mockup shows around the plan and the transport (10.7): every clip has a media of the mockup's clip name; the locators are set to bars 9.1 and 13.1 with cycle on; one undoable command has run, so undo is lit and redo is dim; and three earlier plans were submitted before the pending one, one applied (4 steps), one rejected with the mockup's note and one made stale, none of which changes what the window draws. The submission order is stale, rejected, applied, pending, so the history rows read Applied, Rejected, Stale from the top; the stale plan is approved before the applied plan changes its entity (an approved stale plan is not counted by the Plans button, which counts validated plans), and the applied plan's four steps bring seeded values to the mockup's, so the window shows the mockup's session; the pending plan is the card by the default selection (10.10, P1-13 notes). The pointer rests on step 3 of the plan, which the mockup draws as the hovered step; everywhere else nothing is hovered.

**Device and build data are not part of the session** (decided by the maintainer, 2026-11-15). The gate runs the engine on the fake device, and CI builds an engine without JUCE, so neither the device nor the build can be the mockup's. For the fidelity run alone, the shell answers `engine.status`'s `device` and `engine.about`'s name, version, licence and commit with the mockup's values: `ASIO/Scarlett 4i4` at 48 kHz with 128 frames of buffer and 128 frames of latency each way, and `siann-engine 0.1.0`, commit `308d846`, `AGPL-3.0-or-later`. The values are test data (`environment` in `app/test/fidelity/manifest.json`), handed over in `SIANN_FIDELITY_ENVIRONMENT`, which the shell reads only under `SIANN_SHELL_TEST=1`; a unit test proves the switch is inert otherwise. Outside that run the licence line is built only from `engine.about`, as 2.1 requires, and no licence is named in the renderer's source.

A masked part is masked with the shadow it casts beside its box (the glow of a ghost fader cap). It writes `report.md`, `report.json` and, per region, the mockup's, the app's and the diff image.

### 10.3 Ids

Every region and key component has a stable id, the same in the mockup and in the app: `data-region` on the six regions (`top-bar`, `left-zone`, `project-zone`, `lower-zone`, `right-zone`, `status-bar`), `data-part` on components. A repeated component is numbered in document order: `track-3`, `track-3-mute`, `strip-3-cap`, `plan-step-2`; in the app the item carries `data-part-item="strip"` and its children `data-part-of="mute"`, and the gate numbers them (`data-part-key` names an unnumbered one, as `strip-master`). Parts drawn on a canvas (`ruler-upper`, `ruler-lower`, `marker-track`, `lane-N`, `clip-N`, `cursor`, `locator-band`) are reported by the surface: the mockup's script records them, the app's timeline test hooks give them.

### 10.4 The manifest: who owns each part

`app/test/fidelity/manifest.json` owns every id through ordered rules (the first match wins). Each rule names the feature that builds the part and the gate: the feature that ports the part from the mockup's markup and attaches its side-by-side screenshot. A gate is `pending` (its parts are skipped: the feature has not landed) or `report` (measured and reported, never failing). There was a third mode, `enforce` (a mismatch fails); it is gone since 2026-11-17 (10.9), and `test/mockup-fidelity.test.js` fails on a gate that carries it. A mockup id that no rule owns is listed in the report, and every rule names a feature: no part is unowned (10.5). The parts M5 built answer to the feature that ports them (10.6, 10.10); every other part answers to the feature that builds it.

| Gate | Mode today | Parts |
|---|---|---|
| `m5-ui-alignment-chrome` | report | Top bar and status bar: session name, undo and redo, transport and displays (position, time, locators, tempo), cycle and metronome, the left, lower and right zone buttons, Plans button, every status bar item |
| `m5-ui-port-arrange-canvas` | report | The event display: ruler, lanes, clips, locator band, cursor, the scroll-zoom bar; the project zone's frame |
| `m5-ui-port-track-list` | report | Track list: its head, the add button, the count, the headers |
| `m5-ui-port-toolbar` | report | Toolbar and info line: tools 1 and 3, snap, grid type, auto-scroll, the info fields |
| `m5-ui-port-mixer-strip` | report | Lower zone: its tab row, MixConsole strips and the master meter |
| `m5-ui-port-inspector` | report | Left zone: Inspector basics |
| `m5-ui-port-plans` | report | Right zone: the Plans tab and its card |
| `m5b-ui-ghosts` | report | Every ghost (track, clip, cap, strip, lane), what a pending plan adds to a strip (step badges, the ghost needle and value of pan, the line to the ghost cap), the proposal pill, the Inspector's "Agent changes" |
| `m5b-ui-recording` | report | Record buttons, the monitor button |
| `m5b-ui-inserts-master` | report | Insert slots of the track strips and of the Inspector, the master fader, the rack switches |
| `m5b-ui-sends-buses` | report | Routing and Sends sections |
| `m5b-ui-markers` | report | Marker track and its head |
| `m5b-ui-fades` | report | Fade fields of the info line |
| `m5b-ui-media` | report | Media tab; the titles of the plan steps that name a clip (`plan-step-N-title`) |
| `m5b-ui-edit-more` | pending | Tools 4 and 5 |
| `m5b-ui-audition` | report | Branch chip |
| `m5b-ui-signature` | report | Time signature display |
| `m5b-ui-meter` | report | DSP load, LUFS on the master, the Meter tab |
| `m5b-ui-plan-metadata` | report | Agent row, plan title and intent |
| `m5b-ui-composer` | report | "Ask the agent" box |
| `m5b-ui-notepad` | report | Notepad section |
| `m5b-ui-editor-channel` | report | Editor tab, Channel zone button, the `e` of a track strip and of the Inspector |
| `m6a-ui-automation` | report | R and W automation buttons and their row on a strip, the Automation section; tool 8 (Draw) |
| `m6a-ui-tools` | report | Tools 2, 6, 7 and 9 |
| `m6c-ui-master-channel` | pending | The master's M, insert rack, `e` and the row of its buttons |

A feature sets its own gate from `pending` to `report` in the pull request that lands it; the gates of M5's parts are `report` already. No gate is ever `enforce`, and the run never fails CI (decided by the maintainer, 2026-11-17; 10.9).

Layer 3 masks beyond the pending parts are the manifest's `pixels.dynamic` list. Two entries were there because M5 cannot show the mockup's text, and each names the feature that removes it (10.7, 3): the history rows `plan-history-1` to `plan-history-3` (removed by `m5b-ui-plan-metadata`, which shows the titles and the agent's name) and the step titles `plan-step-*-title` (`m5b-ui-media` unmasks `plan-step-6-title`; `plan-step-2-title` stays masked until clip names exist: 10.7, 3). The history rows stay parts of the Plans tab's feature (`m5-ui-port-plans`), so layer 2 reports their boxes and styles in M5.

### 10.5 Decisions of 2026-11-15

The plan phase of the alignment stopped on a contradiction, and on three decisions this section had left open. Each of the four below is **decided by the maintainer, 2026-11-15**.

**1. An absent part keeps its space empty.** The contradiction: 3.0 said an absent part leaves "no reserved space", while the gate compares each part's box with the full mockup, and many parts M5 built sit after an absent one. The mockup's canvas has a 20 px marker track above the first lane, so every track, lane and clip is 20 px lower in the mockup than in a window without markers; the insert row of a strip does the same to pan, the buttons and the fader. Decided: the part's box stays, empty (no control, no label, no placeholder), so every other part lands where the mockup draws it. 3.0 says how. The gate is unchanged (10.2).

**2. Every literal becomes a token; there is no allowlist.** All 423 size and spacing literals of `app/renderer/ui/*.css`, and the 19 size and 74 colour literals of the mockup's script, become named tokens of `tokens.css`, mirrored to TypeScript by `scripts/gen-ui-tokens.js`. The maintainer authorises the token additions and the mockup edits this needs, on one condition: nothing the mockup draws changes, and that is proven by the gate's own measurement of the mockup before and after (equal boxes, equal styles, equal region images). The four token values the ledger names take the mockup's value, because the mockup wins: `--ruler-h` 40 px, `--zone-tabs` 26 px, `--meter-w` 6 px, `--focus` 20 %. `app/test/fidelity/debt.json` ends empty, as `test/ui-tokens.test.js` requires once the closing ticket is done (`m5-ui-mockup-alignment` then, `m5-ui-port-cleanup` since 10.9). The work is `m5-ui-tokens-spacing` (10.6), ahead of the alignment so that the ported components and the canvas code have token names to use.

**3. JetBrains Mono Medium (500) is bundled.** The font file (OFL, the same release as the Regular file), its `@font-face`, and font tests, in `m5-ui-alignment-chrome`; the CSP already allows a local font. The mockup and the app both draw 500 where the mockup's rules ask for it. The mockup's PNGs are retaken once in that pull request.

**4. No part is unowned.**

| Parts | Owner | Engine work, landing first |
|---|---|---|
| R and W automation buttons, their row on a strip, the Automation section (`*-read`, `*-write`, `strip-*-automation`, `inspector-automation`) | M6a: `m6a-ui-automation` | M6a's `m6a-lanes` and `m6a-write-passes` |
| DSP load, LUFS on the master, the Meter tab (`dsp-load`, `strip-master-loudness`, `tab-meter`) | `m5b-ui-meter` | `m5b-engine-load-loudness` (E-13) |
| Time signature display (`display-signature`) | `m5b-ui-signature` | None: a read-only 4/4 (below) |
| Agent row, plan title and intent (`agent-row`, `plan-title`, `plan-intent`) | `m5b-ui-plan-metadata` | `m5b-engine-plan-metadata` (E-7, E-14) |
| "Ask the agent" box (`composer`) | `m5b-ui-composer` | `m5b-engine-agent-requests` |
| Notepad section (`inspector-notepad`) | `m5b-ui-notepad` | `m5b-engine-track-notes` |
| Editor tab, Channel zone button (`tab-editor`, `zone-button-channel`) | `m5b-ui-editor-channel` | None |

Until its owner lands, each of these parts is absent and its space stays empty (decision 1); the automation parts stay that way through M5b. The manifest has no unowned rule, and `test/mockup-fidelity.test.js` fails on one.

Three things the maintainer left to the author (decided by Fable, 2026-11-15):

- **The time signature is display only in M5b.** The cell shows the 4/4 the bar maths uses and is not a control. E-10 stays out of M5b (UR-15 gives the reason).
- **The alignment is split by region** (10.6), because it is a port of the whole renderer: at the baseline none of the 282 compared parts matched. Each region's feature enforces its own gate when it lands, so a later region cannot undo an earlier one unnoticed; `m5-ui-mockup-alignment` closes the series. Superseded on 2026-11-17 (10.9): the work is split by component, and no gate is enforced.
- **DSP load and the master's loudness value are dynamic content.** They joined the manifest's layer 3 masks with the other meter levels when they got an owner; layers 1 and 2 still hold them to the mockup.

### 10.6 The alignment tickets (P1-9 and P1-10)

The harness entries are in `.claude/milestones/M5.json`; acceptance is there. Order: the token conversion first, then the chrome. This section listed six tickets until 2026-11-17; P1-11 to P1-14 were replaced by the component port tickets of 10.10 (10.9).

| Ticket | Feature | Wave | After | What it settles |
|---|---|---|---|---|
| P1-9 | `m5-ui-tokens-spacing` | 8 | `m5-ui-transport`, `m5-ui-edit-basics` | Decision 2: every literal of the shared rules and of the mockup's script is a token, the four token values change, and the mockup is proven unchanged. The app changes by those four values only |
| P1-10 | `m5-ui-alignment-chrome` | 9 | P1-9, `m5-ui-loop-click`, `m5-ui-transport` | The app links `tokens.css`, `base.css`, `layout.css`, `top-bar.css` and `status-bar.css`; the zone frames, the top bar and the status bar are ported; JetBrains Mono Medium (decision 3). The mockup's text formats of 10.7, 1 (time, tempo, the device and about segments) and the fidelity run's environment data. Its gate stays `report` (10.9): it enforced the first gate while in review, and that was taken back |

Rules for both:

- The chrome's ticket links its stylesheets, ports its components from the mockup's markup, removes the rules of `shell.css` it replaces, and leaves the zones not ported yet looking as they did.
- An absent part keeps its space empty (3.0). The ticket's acceptance lists the absent parts of the top bar.
- The pull request attaches the fidelity report for `en` and `zh-TW` and the side-by-side screenshot of 10.9, 4; no gate is set to `enforce`.
- Tour states: each names the states it changes.

### 10.7 Decisions of 2026-11-15, second round

The plan phase stopped a second time, on four questions of the alignment features and one of `m5-ui-loop-click`. Decisions 1 to 4 are **decided by the maintainer, 2026-11-15**; decision 5 was taken the same day under two of the maintainer's rulings and is marked so.

**1. Chrome text: the mockup's format wins.** The boxes of the time and tempo displays and of the status bar's device and about segments are as wide as their text, and the transport is centred, so one text of another width moves every part beside it by more than the gate's pixel. Decided:

- The time display reads `hh:mm:ss.mmm` and the tempo has two decimals (3.1). This changes the formatting `m5-ui-transport` shipped (`m:ss.mmm`, three decimals); `m5-ui-alignment-chrome` changes the formatters and their tests.
- The status bar's device segment reads `type · name · kHz / buffer · latency ms` with one latency, the round trip, and the about segment shows a 7-character commit (2.1).
- For the fidelity run only, the shell reports the mockup's device and build (10.2): a real run cannot have an ASIO interface or, on CI, an AGPL build. Nothing outside that run changes: the licence line is still built from `engine.about` alone.

**2. MixConsole: the mockup was wrong in two places and is corrected.**

- The taper. The mockup's script placed fader caps and scale labels with -12 dB at 45 % of travel and -6 dB at 60 %; 4.5 C7 and `mixer/taper.ts` put -12 dB at 50 %. The script's table now equals C7's. The app's fader law does not change.
- The FX strip. The step badge of the plan's unmute sat in the button row before M and replaced the `e` button, which moved M and S by 20.5 px on that strip alone. The badge is now out of the flow, as the gain badge of strip 6 is, M and S sit where they do on every strip, and the `e` button stays.
- `mockup.png` and `mockup-zh-TW.png` were retaken. The gate's measurement of the mockup before and after, in both locales: no part changed its styles; the only parts that moved are the caps of strips 2, 3, 4, 6 and 7 and the ghost cap of strip 6 (1.0 to 5.2 px up) and M and S of strip 7 (20.5 px left); the pixels that changed (8,787 of 1,296,000) all lie in the fader areas of the strips and in the button row of strip 7.

**3. Plans tab: M5 shows the mockup's text where it can derive it, and the rest is masked.** With text of its own the right zone would differ in about 3 % of its pixels against a limit of 0.5 %. Decided:

- Derived in M5: the summary line is the count chips, from the plan's steps ("+1 track", "+1 clip", "1 move", "3 mix"); the primary button reads "Approve N of M" also with every step ticked (4.5 C4); the step rows take the mockup's wording, a title and a second line with the old value struck and the new one emphasised; "Earlier" and its count.
  - Chips, in this order, a kind with no step omitted: "+N track" (`track.add`), "−N track" (`track.remove`), "+N clip" (`clip.place`), "−N clip" (`clip.remove`), "N move" (`clip.move`), "N mix" (`track.set_gain`, `set_pan`, `set_mute`, `set_solo`, `clip.set_gain`, `plugin.set_bypass`), "N edit" (every other op: trim, rename, input, explode, plugin insert and remove, media, tempo, session). zh-Hant: 音軌, 片段, 移動, 混音, 編輯; zh-Hans: 音轨, 片段, 移动, 混音, 编辑. The word for "edit" falls under the zh glossary gate like the rest of the catalog.
  - A step that names a clip draws its title in M5's wording, the clip named by its track ("Place a clip on Pad", "Move a clip on FX"), directly in `.t`, without the `plan-step-N-title` wrapper or id.
  - The detail lines M5 derives: `track.add` "<mono or stereo> · after <last track>"; `clip.place` "bar A → B · <the media's name>" (the name left out when the media has none: no id is shown); gain and pan "<s>old</s> → <em>new</em>" (one decimal dB, L/R/C as the strip shows them); mute and solo "<s>muted</s> → <em>on</em>" (zh-Hant 靜音 → 開啟); `clip.move` "<s>bar A</s> → <em>bar B</em> · ends on C". Old values come from `plan.preview`'s `before` with the plan's earlier steps applied; with no preview (an applied, rolled-back or refused plan) the line gives the new value only.
- Masked in layer 3, each until the feature that can show the text removes the mask: the history rows (`plan-history-1` to `plan-history-3`), whose titles and agent name need E-7 and E-14, by `m5b-ui-plan-metadata`; the titles of the two steps that name a clip (`plan-step-2-title`, `plan-step-6-title`), by `m5b-ui-media`. A clip has no name of its own before the clip half of E-4, which M5b leaves out, so in M5b a step names a clip by its media's name and `m5b-ui-media`, the feature that shows media names, owns those titles. `m5b-ui-media` unmasks `plan-step-6-title` ("Move Riser on FX": the media is named Riser) and narrows the mask to `plan-step-2-title`, whose mockup text names the clip "Pad swell" while its media is `pad_swell.wav`: the mockup's own detail line reads `pad_swell.wav`, so one media name cannot give both texts. That title stays masked until the clip half of E-4 has an owner; it stays `m5b-ui-media`'s part, carries its id and reads the media's name, so layer 2 reports its box (10.11). For the history rows, `m5b-ui-plan-metadata` removes `plan-history-1` to `plan-history-3` from the masks: titles and the agent's name then match, and what still differs (the time, the revision, "Roll back", the stale row's detail) is reported, not masked. The app never translates an agent's text, so the fidelity session submits, per locale, the words the mockup draws in it (`app/test/e2e/support/fidelity-text.ts`, from the mockup's ZH table for `zh-TW`): the plans' titles, the pending plan's intent and the rejection note, and the zh-TW rows read 收緊低頻, 疊加主唱 and 修剪鼓組的空白 as the mockup's do. Nothing else was added to the masks; the history head is derived and compared.
- The mockup marks a step's title as a part of its own (`plan-step-N-title`) only where it names a clip. Those two parts are pending, so M5 does not carry their ids; the history rows remain parts of `m5-ui-alignment-plans`, and their boxes and styles are held in M5 (one title line and one detail line each).

**4. Token debt of the closing ticket: both changes are authorised**, for `m5-ui-mockup-alignment`.

- (a) App-only tokens. `tokens.css` gains tokens for the values of the rules `shell.css` keeps for things the mockup does not draw: the toast's maximum width, slide and shadow, the dialog's width and margin, the 2 px focus ring, the drawer's shadow and the 45 % scrim behind a dialog. No existing token changes its value, and the mockup is not touched. Left to that feature. The 2 px focus ring was applied early in `m5-ui-tokens-spacing` by the main session under the maintainer's 2026-11-15 authorisation 4a: with `--focus` at 20 % (the mockup wins), the 2 px keyboard ring of controls and dividers takes the app-only token `--focus-ring` at 55 %, so every stop keeps a visible focus ring (2.1).
- (b) The literal scanner of `test/ui-tokens.test.js` no longer counts the condition of a container query, as it never counted a media query's: CSS cannot name a custom property there, and 2.3 and 2.4 are built on container queries. Done with this decision; the ledger's entry for `shell.css` fell from 94 to 92 sizes.

**5. A landed part that can be absent at runtime keeps its width through a permanent token.** Taken on 2026-11-15 under the maintainer's rulings "an absent part keeps its space empty" (10.5, 1) and "app-only tokens are allowed" (4a above). The locator display is content-sized and empty in every new session, its gate (`m5-ui-alignment-chrome`) is not pending, and `m5-ui-loop-click` is the feature that lands it, so a hold token, which names a pending part and is deleted by the feature that lands it, cannot serve. Its empty cell takes its width from `--display-locators-empty-w`, the mockup's measured width per locale (3.0). Authorised the same way on 2026-11-18 (10.11), for `m5b-ui-meter`: the DSP load and the Meter tab are content-sized and absent on an engine without `features.load` or `features.loudness`, so `--dsp-load-empty-w` and `--tab-meter-empty-w` replace their hold tokens with the same values (`tab-meter` per locale). And in the second round of that day (10.11, 9), for `m5b-ui-media`: the Media tab is content-sized, absent on an engine without `media.import`, and followed in its row by the Meter tab, so `--tab-media-empty-w` replaces `--hold-tab-media-w` with the same values per locale.

Settled by the author with these (Fable, 2026-11-15), none of them a change of the reference's look:

- **Clip titles show the media's name from P1-11.** The mockup names every clip in its title strip and in the info line, neither of which is masked, and a media id cannot hold such a name. The engine has had `media.name` and `media.rename` since `m5b-engine-project-media`, so `m5-ui-alignment-arrange` shows the name (the media id when there is none) and the fidelity session names each clip's media as the mockup names the clip. `m5b-ui-media` keeps import and rename.
- **What a pending plan adds to a strip belongs to the ghosts.** The step badges, the ghost needle and value of the pan control and the line to the ghost cap had no ids, so the gate counted them against the lower zone: 0.69 % of its unmasked pixels in a window that matched the mockup everywhere else. They now carry ids with "ghost" in them, which the rule of `m5b-ui-ghosts` owns, and a masked part is masked with its shadow. What is left of a ghost in an enforced region (the dashed ring on M of the FX strip and of its track header) is under 0.06 %.
- **The hovered step.** The mockup draws step 3 of the plan as hovered (class `hot`). The Plans tab marks the row under the pointer so, without any ghost, and the fidelity session rests the pointer there (10.2). Highlighting the step's ghosts stays with `m5b-ui-ghosts`.
- **Hold boxes of the chrome.** A hold token is for any box that is not a row or column the layout fixes, so the Record button has one too (its size comes from a class the empty element does not carry). The one rule that applies hold tokens lives in `shell.css`, not in `app/renderer/ui`.
- **Fonts.** "No weight that is not bundled" is a statement about JetBrains Mono (400 and 500 only); Inter is a variable font and the mockup's rules use 600 and 700 of it. Regular and Medium have the same advance width, so the font test reads the face Chromium actually used, not a text width.
- **`shell.css` at the end.** It may keep rules for elements the mockup does not draw and for states of drawn elements the mockup does not show (a narrow track header, offline zones, hidden and collapsed zones, the small-window drawers, divider hover and focus), each naming tokens.

### 10.8 Decisions of 2026-11-15, third round

Since 2026-11-17 the work this section gives to `m5-ui-alignment-arrange` is in `m5-ui-port-toolbar` (items 1 to 3), `m5-ui-port-track-list` (item 4) and `m5-ui-port-arrange-canvas` (item 5), and where it argues from what layer 3 could pass, the decisions stand without that argument (10.9).

The plan of `m5-ui-alignment-arrange` stopped on one question (where the media pool goes) and four spec issues. All five are **decided under the maintainer's rulings of 2026-11-15**, "the mockup's format wins" (10.7, 1) and "Cubase is the reference for behaviour". None is the maintainer's own decision.

**1. The media pool is Cubase's Pool, a window of its own.** The toolbar held one button per media, which was M5's only UI path to place a clip. The mockup's toolbar has no such buttons, and the fidelity session holds 12 named media, so a pool in the toolbar could not pass layer 3. Decided:

- The Pool is an app-only window, a popover over the project zone like the dialogs and menus. The mockup does not show it, so neither the resting window nor the mockup changes.
- It opens with `Ctrl+P` (`Cmd+P` on macOS). That is Cubase's default Open Pool key (`research/cubase.md` 7.8), and the Cubase preset (`keys/preset-cubase.ts`) does not bind it yet. It also opens from the event display's context menu.
- It lists the session's media by name (the media id when there is none). A click arms placing, as the toolbar's buttons did. The test ids `media-pool` and `pool-<media id>` move into it.
- The toolbar's media buttons are removed.
- The Media tab of `m5b-ui-media` replaces the Pool later, and `Ctrl+P` then opens that tab.
- The architecture spec's Frontend section names the Pool as the place where a clip's media is chosen.

**2. Info line: the mockup's formats.** The mockup reads `Start 9.1.1.0`, `End 12.4.1.0`, `Length 3.3.0.0`, `Offset 1.0.2.0` and `Volume 0.00 dB`. The app printed `9.1.000` and `0.0 dB`. The fields are as wide as their text and `.num` is not a monospace face, so each field was about 4 px off and the error added up along the row. Decided (3.2, 6.2):

- Positions read bar.beat.sixteenth.tick. Bar, beat and sixteenth are 1-based, and the tick within the sixteenth runs from 0 to 479 at 1920 ticks per quarter.
- Lengths and the offset read bars.beats.sixteenths.ticks, counted from zero.
- The volume is dB with two decimals. The rounding and `-inf dB` rules of `formatDb` stay. The track header, the MixConsole and the Inspector keep one decimal.
- The top bar's position display stays bar.beat.tick, as decided for the chrome.
- The fade fields, which `m5b-ui-fades` lands, read whole milliseconds, `<n> ms`, as the mockup's `Fade In 12 ms` and `Fade Out 180 ms` do; they are the exception to "lengths read bars.beats.sixteenths.ticks" (3.2; 10.11).
- This changes the formatting `m5-ui-arrange` shipped. `m5-ui-alignment-arrange` changes it, with unit tests on `timeline/info-line.ts` and `timeline/musical-time.ts`, and updates every spec that reads these texts. Every value now has four numbers and three periods, so the fidelity session needs no particular offset.

**3. The toolbar's other app-only controls.**

- The "Delete clip" button is removed. `Delete` and `Backspace` stay (3.2), and the specs that clicked `delete-clip` press the key instead.
- `timeline-error` stays as an app-only element. It is empty and draws nothing unless a refusal is shown, which is a state the mockup does not show.

**4. The track list head gains its count.** The mockup's head reads "7 tracks · 17 clips" (`track-count`). The app had no such element. The id `track-count` was the test id of a row in the About panel's diagnostics, so two elements would have answered to it. Decided:

- The count is added, from new catalog strings in `en`, `zh-Hant` and `zh-Hans`. English uses plurals ("1 track · 1 clip"). Chinese has none ("7 條音軌 · 17 個片段", "7 条音轨 · 17 个片段").
- The head's count carries the mockup's id, as `data-part` and as `data-testid`.
- The diagnostics row's test id is renamed `about-track-count`. The specs that read the track count through it change in the same pull request.

**5. Known item, no change: the Riser's opacity.** The mockup draws `clip-16` (Riser, moved by the pending plan) at 38 % opacity, a ghost effect M5 does not have. The app draws it as a clip of a muted track, at 50 %. About 520 px of its title strip are unmasked, roughly 0.2 % of the project zone's unmasked pixels. Together with the FX mute ring that stays inside the 0.5 % limit. If the measured total exceeds the limit, the remedy is a mask in the manifest for the ghost that `m5b-ui-ghosts` owns, and the maintainer decides it. The feature does not dim the clip to pass.

### 10.9 Decision of 2026-11-17: components are ported, and the gate is a visual aid

**Decided by the maintainer, 2026-11-17.** It supersedes the pixel-identity parts of the decisions of 2026-11-14 (the opening of this section, 10.2) and of 2026-11-15 (10.4 to 10.8): wherever those say that a part must be within 1 px of the mockup, that a region may differ in at most 0.5 % of its pixels, that a feature sets its gate to `enforce`, or that a mismatch fails CI, this section replaces them. Everything else in them stands.

In the maintainer's words: the app does not have to match the mockup pixel by pixel; take the HTML that produced the screenshot and use it, build each component with frontend technology, and split the work into frontend tasks.

What led to it: `m5-ui-alignment-chrome` enforced the first gate, and CI on Linux failed on parts that look the same as the mockup's. Fonts lay text out a pixel or two apart between Windows and Linux, and boxes sized by their text move with it. Holding every part to one pixel on two operating systems cost more than the look it protected.

**1. Components are ported from the mockup's source.** The mockup's panels are real DOM, built by its script: the `app.innerHTML` template for the top bar, the Inspector, the toolbar, the info line, the Plans tab and the status bar, and the functions `th()` (a track header), `strip()` and `knob()` (a MixConsole strip and its pan control), `step()` (a plan step), `tool()` (a toolbar tool) and `sec()` (an Inspector section). A port turns one function or one block of that template into a React component that returns the same elements with the same class names, is styled by the shared rules of `app/renderer/ui` and by nothing else, reads its values from the read model and the protocol where the mockup has constants, and keeps the mockup's `data-part` ids (10.3). Only the arrange area is painted: `draw()` fills the `#tl` canvas, with waveforms from a noise function. The app follows `draw()`'s parameters (10.1) and draws real waveforms from the media's peak pyramids.

**2. The fidelity run is a visual aid.** Layers 2 and 3 of 10.2 are measured and reported, and they never block. Every gate that is measured is `report`, for good. There is no `enforce` mode: no feature sets one, and `test/mockup-fidelity.test.js` fails on a gate that is. A feature that lands sets its gate from `pending` to `report`. check-all runs the fidelity run after the app's tests and notes a run that did not pass without failing; CI's step is `continue-on-error` and uploads the report and its images as `fidelity-<os>`. The thresholds of the manifest (1 px, 0.5 %) stay as what the report measures against; they are not pass marks.

**3. Layer 1 still blocks.** No colour or size literal outside `app/renderer/tokens.css`: `test/ui-tokens.test.js` fails otherwise, in `npm test` on every OS. `app/test/fidelity/debt.json` is the ledger of what does not hold yet, and debt.json only shrinks; `m5-ui-port-cleanup` ends with it empty.

**4. The maintainer reviews by eye.** Every UI pull request attaches, for each state it changes, a side-by-side screenshot of the app and the mockup: the same region at 1440x900 and device scale factor 1, in `en` and `zh-TW`. The fidelity run writes both images per region and locale (`<locale>/<region>.app.png` and `<region>.mockup.png`, and `app.png` and `mockup.png` for the whole window), so one run gives them. The mockup shows one state; a state it does not show is attached from the app alone. `report.md` goes with them: it says what differs and by how much.

**5. What does not change.**

- An absent part keeps its space empty (3.0; 10.5, 1). The window keeps one layout from M5 to the finished product, and the app's screenshot lines up with the mockup's.
- Every part has an owner, and a part whose feature has not landed is `pending` (10.4, 10.5).
- Changing the reference (`tokens.css`, `app/renderer/ui`, `mockup.html`, its PNGs, the manifest's rules, thresholds and masks) needs the maintainer (10.1), and so does adding to `debt.json`.
- The decisions of 2026-11-15 on what the window shows: the text formats of the chrome and of the info line, the fader taper of 4.5 C7 and the corrected mockup, the Plans tab's derived text and its masks in the report, the Pool on `Ctrl+P`, the track list's count, clip titles from the media's name, the app-only tokens and the empty-width token (10.7, 10.8).
- A component's behaviour: gestures, keys, modifiers and one revision per gesture are what the earlier tickets shipped.

**6. The remaining alignment features are replaced by component port features** (10.10). `m5-ui-alignment-chrome` was in review when this was decided and stays; its gate goes back to `report`. Where 10.5 to 10.8 name one of the replaced features, read the port feature that took its work over:

| Replaced | Its work is now in |
|---|---|
| `m5-ui-alignment-arrange` (P1-11) | `m5-ui-port-arrange-canvas` (the canvas, clip titles), `m5-ui-port-track-list` (the list and its count), `m5-ui-port-toolbar` (toolbar, info line and its formats, the Pool) |
| `m5-ui-alignment-mixer-inspector` (P1-12) | `m5-ui-port-mixer-strip`, `m5-ui-port-inspector` |
| `m5-ui-alignment-plans` (P1-13) | `m5-ui-port-plans` |
| `m5-ui-mockup-alignment` (P1-14) | `m5-ui-port-cleanup` (the ledger, the app-only tokens of 10.7, 4, the retaken tour) |

Decided by the author, as the maintainer left the split open (Fable, 2026-11-17): the seven features, their waves and their dependencies in 10.10; that the first feature of the project zone is the canvas, because it sets the row geometry and the clip title the track list and the toolbar use; and that `pending` stays a mode, so that a part that is not built is skipped in the report instead of being listed as missing.

### 10.10 The component port tickets (P1-11 to P1-17)

The harness entries are in `.claude/milestones/M5.json`; acceptance is there. Each ticket ports one function or one block of the mockup's script (10.9, 1). The first component of each zone runs in wave 10, side by side, except the MixConsole and the Inspector, which run in wave 11 after the canvas: their M and S take `.msr`, whose rules are in `project-zone.css`, which the canvas links (linking that file earlier would restyle the unported arrange area, and a second copy of the rule in `shell.css` is not allowed); the track list and the toolbar follow the canvas, which links the project zone's stylesheet and sets the rows; the closing ticket is last.

| Ticket | Feature | Wave | After | Ports | On real data |
|---|---|---|---|---|---|
| P1-11 | `m5-ui-port-arrange-canvas` | 10 | P1-10, `m5-ui-edit-basics`, `m5-ui-loop-click` | `draw()`: the ruler's two halves, the marker row (empty), lanes, clips with title strips and handles, the locator band, the cursor. Links `project-zone.css` | Real waveforms from the peak pyramids, in the mockup's two tones; clip titles from the media's name |
| P1-12 | `m5-ui-port-mixer-strip` | 11 | P1-10, P1-11 | `strip()`, `knob()`, the master strip and the lower zone's tab row. Links `lower-zone.css` (`.msr` comes with P1-11's `project-zone.css`) | Gain, pan, mute and solo from the read model; meters from the meter frames, outside React; the taper of 4.5 C7 |
| P1-13 | `m5-ui-port-plans` | 10 | P1-10 | The Plans tab: tab row, hearing switch, the card, `step()`, the actions, the history rows. Links `right-zone.css` | The plan store; the text M5 can derive (10.7, 3) |
| P1-14 | `m5-ui-port-inspector` | 11 | P1-10, P1-11 | The left zone: head, track block, volume and pan rows, the empty rows of `sec()`, the foot. Links `left-zone.css` | The selected track; the same commands as the strip |
| P1-15 | `m5-ui-port-track-list` | 11 | P1-11 | The list head and `th()` | Tracks in document order; the count of tracks and clips (10.8, 4) |
| P1-16 | `m5-ui-port-toolbar` | 11 | P1-11, `m5-ui-edit-basics` | `tool()`, the snap, grid type and auto-scroll fields, the info line | The tool, snap and follow state; the selected clip in the mockup's formats (10.8, 2); the Pool on `Ctrl+P` (10.8, 1) |
| P1-17 | `m5-ui-port-cleanup` | 12 | P1-10 to P1-16 | Nothing new: the old components, class names and `shell.css` rules the port left over are removed, and the app's stylesheet links equal the mockup's | `debt.json` empty; the app-only tokens of 10.7, 4; the tour retaken for the `ui-redesign-review` gate |

Status: P1-17 (`m5-ui-port-cleanup`) landed, closing the port for M5's parts: the app links the mockup's nine stylesheets and then `shell.css`, which holds only rules for what the mockup does not draw, each naming tokens (the app-only tokens of 10.7, 4); no leftover component, class name or catalog string; `debt.json` is empty. The zone frames are the mockup's region elements (`aside.leftzone`, `section.arrange`, `section.lower`, `aside.plans`), laid out by their shared rules: the project zone's content is `section.arrange`'s direct children and its focus frame is `.arrange::after`, shown while the zone has the focus. The left, lower and right zones keep one app element inside the region, `div.zone-body`, the scroll container for content longer than the zone (a state the mockup does not show); `shell.css` gives it overflow and the region's column or row, and restates none of the region's rules.

Rules for all of them:

- The component's DOM structure and class names are the mockup's, and the rules of `shell.css` it replaces are removed. A component not ported yet looks as it did.
- An absent part keeps its space empty (3.0). Each ticket's acceptance lists the absent parts of its component and the feature that owns each.
- Tests: unit tests hold the rendered structure, classes and ids to the mockup's markup and cover the values and formats; an e2e covers each user path against the real engine and finds the component's ids and no id of a pending part; the existing e2e of the component's behaviour passes.
- Review: the side-by-side screenshot and the report of 10.9, 4. The feature's gate is `report` and stays `report`.
- Layer 1 blocks as before, and the ledger only shrinks: P1-11 clears the entry of `TimelineCanvas.ts`, P1-12 that of `MixerMeters.ts`, and P1-17 what is left of `shell.css`.
- Tour states: each names the states it changes; P1-17 retakes the whole tour once, in the three locales.

P1-13 notes (settled by the author, 2026-11-17, from the spec check of `m5-ui-port-plans`; the same kind of decision as the Pool of 10.8, 1: nothing the mockup draws changes):

- **Which plan is the card.** The card is the panel's selected plan. With none selected (first load, after a reconnect) it is the newest plan that awaits a decision (validated or approved, a non-stale one first), else the newest plan. Every other plan is a history row, newest first; clicking a row or pressing Enter on it selects it (the row keeps `data-testid` `plan-<hash8>`). With no plan the tab shows "No plans yet" and no card or history head. Besides the label, the summary and the step wording, the selection gesture and the place of the split, rejection and part-of wording change (below); the action sets and chains do not. A history row shows one badge: Stale wins over Approved in a row; the card keeps both (4.5 C6).
- **App-only elements** are added without changing the mockup's structure: (a) the stale reasons and the refusal line are rows between `.steps` and `.acts`, drawn only when there is something to say; (b) the reason field is a row above `.acts` that opens when Reject is first pressed (the focus goes into the field; Enter or Reject again sends `plan.reject` with the note, Escape closes it), so a resting card has the mockup's height; (c) each step row's raw step and the preview entities it touches (ref, before, after, the stale mark) are behind that row's disclosure, opened by a click on the row's text (`.t` is a button with `aria-expanded`) and drawn as a row under the step; the diff table as a separate block goes and its test ids (`diff-*`) move to those rows. No entity of the preview is dropped (the review shows the whole diff, architecture spec "Frontend"): an entity is under each step that names its ref; one no step names is under the first step whose ids its change carries, which is how a cascade lands under its cause (`track.remove`'s clips, plugin slots and sends carry the track's id; `plugin.remove`'s track lists the slot in the inserts it changes); the rest (a stale ref the preview does not list, an entity nothing names) are in an "Other changes (N)" row between `.steps` and `.acts`, a disclosure of its own, drawn only when there is such an entity (`plans/entity-homes.ts`); (d) the split label, the rejection note and "part of" are the detail line (`small`) of a history row, and for the plan on the card a row under `.top` in `.card-h`; "applied at <revision>" is the badge text ("Applied · r31", as the mockup has it); (e) `.acts` keeps the mockup's three columns in every state: the secondary action, the primary, and the icon-only danger button (Reject or Discard, its label and tooltip from the catalog); a state with fewer actions leaves its cell empty, and the ids `plan-audition`, `plan-approve` and `plan-reject` are on those three actions only; (f) `shell.css` may set `overflow-y: auto` on `.plans .p-scroll` for a list longer than the zone, a state the mockup does not show (10.7).
- **The steps head** reads "Steps · N of M selected" and has one link: "Select none" while every step is ticked, "Select all" otherwise (test ids `steps-none` and `steps-all` on the link as it reads). A plan that cannot be approved (not validated, or no `plan.approve`) has no link, and its `.cb` column draws nothing (no box, no outline: 3.0, an empty box draws no border of its own); the column stays. The zh-Hant words are the mockup's: 全部取消, 核准 {count} / {total}, 步驟 · 已選 {count} / {total}, 先前, {count} 個計畫.
- **Controls without a backend (3.0).** `span.go` is rendered empty (no icon, no role) until `m5b-ui-ghosts` lands the locate action, and the primary button's `kbd` is not rendered until `m5b-ui-audition` binds `Ctrl+Return` (3.6); since it landed, the primary shows it.
- **Holds.** The absent parts of the tab took their boxes from `--hold-agent-row-h`, `--hold-plan-title-h`, `--hold-plan-intent-h`, `--hold-composer-h`, `--hold-tab-media-w` and `--hold-tab-meter-w`, each the box the fidelity run measures in the mockup including the margins the shared rules give the part; only the two tabs differ per locale and are set again under `:root:lang(zh-TW)` and `:lang(zh-CN)`, as the font stacks are (the intent's two lines are the same height in every locale, and its hold was never set again). `shell.css` applies them. Since `m5b-ui-plan-metadata` the first three are gone: the agent row, the title and the intent are landed parts that can be absent at runtime, and `shell.css` sizes their empty boxes by a `calc()` of existing tokens (3.0). Since `m5b-ui-meter` `--hold-tab-meter-w` is gone too: the Meter tab is a landed part that can be absent at runtime, and its empty box takes the same values, per locale, from the permanent `--tab-meter-empty-w` (3.0; 10.7, 5; 10.11). Since `m5b-ui-composer` `--hold-composer-h` is gone too: the "ask the agent" box is a landed part that can be absent at runtime, and `.composer-empty` takes its box from the same kind of `calc()`.
- **The tab row.** The hearing switch moves from the panel's header into the right zone's tab row (`.p-head`), which `Shell` owns. The row keeps the tab semantics (`role="tablist"` on `.p-head`, `role="tab"` and `aria-selected` on the tab), as the lower zone's `.tabs` does. The port lands after P1-11 and P1-12, which link `project-zone.css` and `lower-zone.css`: the Plans tab's `.tab`, `.seg` and `.stepn` are drawn by those shared rules, with `right-zone.css` over them in the mockup's order, and `shell.css` holds no rule of its own for them. The right zone is ported, so `shell.css`'s rule that pins the old text styles of the zones not ported yet excludes it (`.zone:where(:not(.zone-lower)):where(:not(.plans))`): the Plans tab inherits `base.css`'s page, as the mockup's does.

The UI features of M5b, M6a and M6c that own parts of the mockup follow the same rule: their acceptance says "ported from the mockup's markup", their gate goes from `pending` to `report` when they land, and they attach the side-by-side screenshot.

### 10.11 Decisions of 2026-11-18: the plan phase of M5b

The plan phase of M5b stopped on two questions and on six features whose acceptance contradicted the spec. Everything in this section is **decided by Fable, delegated by the maintainer, 2026-11-18**. None of it is the maintainer's own decision, none reverses an ADR, and the maintainer may overrule any of it on the eye review. The rule that guided each: 3.0 stands, so no control is rendered that does nothing, and the usable release stays what criteria A to I ask for.

**1. The toolbar in M5b has four tools; the other five have owners.** The manifest gave all of tools 2 and 4 to 9 to `m5b-ui-edit-more`, but UR-7 leaves the Range Selection, Zoom and Play tools out of the usable release, the Mute tool needs `clip.set_mute`, which no milestone owned, and the Draw tool is automation. Rendering them without behaviour would break 3.0. Decided:

| Tools | Owner | Engine work, landing first |
|---|---|---|
| 4 Glue, 5 Erase (`tool-4`, `tool-5`) | `m5b-ui-edit-more` | None |
| 8 Draw (`tool-8`) | M6a: `m6a-ui-automation` | M6a's `m6a-lanes` and `m6a-write-passes` |
| 2 Range Selection, 6 Zoom, 7 Mute, 9 Play (`tool-2`, `tool-6`, `tool-7`, `tool-9`) | M6a: `m6a-ui-tools`, a new feature | `m6a-engine-clip-mute`, a new feature (the mute half of E-9), for the Mute tool only |

Until its owner lands, each of the five is absent and its box stays empty under its hold token. They are in M6a, not M5b, because UR-7's scope is the maintainer's and stands, and in M6a rather than a later milestone because M6a already lands the Draw tool: the toolbox is complete after one milestone. Widening `m5b-ui-edit-more` to the Zoom and Play tools was the alternative; it would still leave three boxes empty and it adds work criterion C does not ask for.

**2. The master in M5b has a fader; its mute, insert rack and `e` are M6c's.** The master has gain only, and a plugin slot belongs to a track or a bus, so `strip-master-mute`, `strip-master-inserts`, `strip-master-edit` and `strip-master-buttons` cannot be wired to real data in M5b. They stay absent with their boxes empty and belong to `m6c-ui-master-channel`, after `m6c-engine-master-channel` (both new, in M6c "Mixing structure", where the master becoming a full channel belongs). Adding that engine work to M5b first was the alternative; criterion E asks for the master fader, not for a master insert rack. `test/mockup-fidelity.test.js` now reads M6c's manifest among the owners.

**3. `e` opens the Channel zone.** The strip's and the Inspector's `e` had no defined behaviour, and the plan's proposal was to open the editor of the track's first insert. Decided instead: `e` is Cubase's Edit Channel Settings, which in SIANN is the Channel zone (3.4), as the 3.4 table already paired them. It needs no engine method, so the button is on every track strip and is never a dead control, and it gives the Channel zone, off by default, a visible way in. `strip-N-edit` and `inspector-edit` therefore move from `m5b-ui-inserts-master` to `m5b-ui-editor-channel`. A plugin's editor opens from its slot.

**4. The rack switches** land with Inserts alone (`m5b-ui-inserts-master`), gain Routing and Sends with `m5b-ui-sends-buses`, and show one rack at a time (3.4). "Narrow" and the menu are not rendered.

**5. Permanent empty-width tokens for the DSP load and the Meter tab** (`m5b-ui-meter`), on the precedent of 10.7, 5; the alternative without a token moves parts between 1301 and 1439 px. Three other features keep their empty boxes by a `calc()` of existing tokens and add none (3.0).

**6. Corrections to the acceptance of six features,** each applied in the manifest and in the section named:

- `m5b-ui-ghosts`: ghosts are drawn on the content layer, not the overlay (5.1, 5.2); the original of a moved clip dims to 38 %, the mockup's value (4.2); the model takes the plan's steps (4.2); linking is specified (4.2); the canvas ghosts do not fade (1.6); tour states 13 to 18 change, not 13 to 16; the pill needs no box when absent (3.0).
- `m5b-ui-media`: `plan-step-2-title` cannot be drawn as the mockup has it and cannot have a pending rule of its own, so the mask narrows to it and the part stays the feature's (10.7, 3; 10.4); the Media tab replaces the Pool; the placements of a drop follow all its imports.
- `m5b-ui-edit-more`: decision 1; Glue keeps the pieces' fades and is the unbound command `edit.glue`, whose menu item is `m5b-ui-keymap`'s, because the app has no Edit menu of commands before that feature (3.2, 3.6); the four edge-nudge keys are spelled out.
- `m5b-ui-meter`: decision 5; silence reads `-inf`.
- `m5b-ui-fades`: the fade fields read milliseconds (3.2, 6.2, 10.8, 2); the handles' gestures and the drawing of a fade are specified (3.2); a fade ghost row (4.2); it depends on `m5b-ui-ghosts`; the fields need no box when absent (3.0).
- `m5b-ui-editor-channel`: `Return` on a selected clip opens the editor instead of entering the project zone (2.1, 3.6); the Channel zone is a zone of its own with a place in the focus order and in the give-way order (2.1, 2.3, 2.4); decision 3.
- `m5b-ui-markers`: the digit keys are `Shift+3..9`, everywhere (3.1, the E-8 row); the marker track's gestures and drawing are specified (3.2); Events snaps to markers (3.2); a marker ghost row (4.2); it depends on `m5b-ui-ghosts`.

**7. From the plans that were ready,** the corrections that change what a feature must build were applied the same way: the `Ctrl+Return` row (3.6), the branch chip's name, the snapshot after a reconnect and the edit guard (4.3, 4.5 C5) for `m5b-ui-audition`; the agent row's wording (4.4) and the empty intent box (3.0) for `m5b-ui-plan-metadata`; the request states for `m5b-ui-composer`; the saved mark, the shell-only commands and the way into Studio Setup for `m5b-ui-project`; the rack row, the bus pan, the unbound bus commands and the In row for `m5b-ui-sends-buses` (3.4, 3.6), which now depends on `m5b-ui-recording` and `m5b-ui-ghosts`. Text that only becomes true when a feature lands (a gate going to `report`, a hold token named in 2.4 or 10.10) is that feature's own `docs:` commit, as before, and so are the architecture spec's additions for the engine features.

Not decided here, because each needs the maintainer: nothing. No question of the plan phase needed a secret, a repository setting, money or hardware; the human gates of the manifest are unchanged.

**Second round, 2026-11-18.** The plan phase ran again on the corrected manifest and stopped on four features: `m5b-ui-ghosts`, `m5b-ui-editor-channel` and `m5b-ui-inserts-master` on text that contradicted the spec or the code that had landed, and `m5b-ui-media` on a question. Decisions 8 to 13 are, like the rest of this section, **decided by Fable, delegated by the maintainer, 2026-11-18**; none reverses an ADR and the maintainer may overrule any of them on the eye review.

**8. The Pool's tour state moves from 26 to 31, once.** "Tour states" reserved 26 and 27 for `m5b-ui-ghosts` on 2026-11-14; `m5-ui-port-toolbar`, landed on 2026-11-18, wrote the Pool's state as 26. `m5b-ui-ghosts` renumbers that one state to 31 in its pull request (`ux-tour.spec.ts` and the `m5-ui-port-toolbar` row of the test matrix) and appends its own 26 and 27; 31 is the number of `m5b-ui-media`, which replaces the Pool with the Media tab, so the state is replaced where it stands. This is the one exception to "appended, never renumbered" (7). The alternative kept the rule and moved every reservation of M5b up by one: sixteen tour items, the walkthrough's first state and both tour gates, for a state that goes away two waves later. The gates `phase2-tour-review` (13 to 20, 26 to 28) and `phase3-tour-review` (29 to 45) keep their text.

**9. A permanent `--tab-media-empty-w` for the Media tab** (`m5b-ui-media`), per locale, carrying the values of `--hold-tab-media-w`. This was the feature's question: on an engine without `media.import` nothing of the feature is in the DOM, the tab is as wide as its label, so no `calc()` gives its box, and the Meter tab follows it in the row. It is the case of `--tab-meter-empty-w` (decision 5; 10.7, 5) and is decided the same way. The alternative, a Media tab that is always rendered with only Import and the drop gated, changes what an absent method means in 3.0 for one tab and was not taken.

**10. `m5b-ui-editor-channel` follows `m5b-ui-fades`: wave 5.** Both add the first double-click to the event display, and the editor's acceptance refers to the fade handle, which does not exist on a branch cut before `m5b-ui-fades` lands. The feature now depends on it; `m5b-ui-keymap` (wave 6) is unaffected. The double-click is also made unambiguous (3.2): on a fade handle or inside a fade's shaded area it switches the curve, on the rest of the body it opens the editor, and the volume control, the corner handles, the 4 px edges and the repeat handle do neither.

**11. The rest of `m5b-ui-editor-channel`'s gaps.** The left zone's Editor tab (the second span of `inspector-tabs`; Cubase's editor Inspector) is not in the usable release: no criterion of A to I asks for it and nothing defines its content, so its box stays empty through M5b, it is recorded in `docs/harness/follow-ups.md` without an owner, and the left zone has one tab (2.1, 3.0). A lit `e` is `.on` with `aria-pressed`, drawn by an app-only rule on existing tokens; a bus strip gets no `e` (3.4). With several clips selected the Editor tab shows the primary one; with no track selected the Channel zone is empty and its strip is not counted among the MixConsole's (3.4, UR-18). The content of both is built from the shared rules, as the Meter tab's is.

**12. Corrections to `m5b-ui-inserts-master`.** The rack row of a strip holds two slots, as the mockup draws it, and scrolls inside its row when a track has more; the Inspector lists them all (3.4). Master gain and insert add, remove and bypass get ghost rows (4.2), as fades, markers and sends did in decision 6, and the feature depends on `m5b-ui-ghosts`. On an engine without plugins the Inspector's Inserts section keeps its box by a `calc()` and the rack switches need none (3.0). The insert, bypass and remove e2e run on the core engine, gated on `SIANN_TEST_PLUGIN_CLAP` alone, and `check-all` and CI build the test plugin in the core build so the block runs on the three OSes; only the editor block needs the desktop engine. An approval the engine refuses is shown with its code, and choosing among the plugins of one library is a follow-up. "Each strip" reads "each track strip": the master's rack is M6c's (decision 2). The capabilities fixture takes the engine's real `features.plugins`.

**13. Wording taken with them.** The pill and the Agent changes section name a plan through one helper, which `m5b-ui-ghosts` extracts from the audition banner (4.2); the locator ghost reads its step, and several proposed tracks get distinct ids (4.2). The Media tab removes unused media (UR-5); a file whose content the session already holds imports without a revision and is placed with the returned id. What stays each feature's own `docs:` commit is unchanged (decision 7): the architecture spec's Frontend text on the Pool, the gates going to `report`, and the test-matrix rows of the features.

**14. `m5b-ui-audition`'s tour states.** Its acceptance named 17 to 20 and 28, but the branch chip lands in the top bar of every state at 1301 px and wider (all but 05, where 2.4 takes it away) and the mockup's `kbd` lands on the primary button of every card that has one (13 to 15, 17, 18, 20, 21, 26 and 27), while 18 to 20 hear main. The manifest item now names those states, 17 and the appended 28, the same class of correction as decision 6 for `m5b-ui-ghosts`; the gate `phase2-tour-review` keeps its text. Decided by Fable, delegated by the maintainer, 2026-11-18.

**15. The branch chip before the first snapshot is exempt from the empty box** (`m5b-ui-audition`). The review of the feature found that the chip renders nothing while the read model has no snapshot, so undo and redo stand further left until one arrives. Read by its letter, 3.0 asked for the chip's box there, and no `calc()` of existing tokens gives a box sized by the word `main` and a revision, so the choice was a permanent `--branch-chip-empty-w` per locale or an exemption. The exemption is taken, for three reasons. The permanent tokens of 10.7, 5 and of decisions 5 and 9 hold a box in a state a user works in for a whole session (no locators yet, an engine without a method); this state is the window before it has a document and ends with the first `session.sync`. The session name beside the chip is empty in the same state and was never held, so a box for the chip alone would not keep undo and redo still: the name arrives with the same snapshot and moves them by its own length. And the mockup's width is that of `main r39`, while the chip's follows the digits of the session's revision, so the held box would not be the chip's either. The rule is in 3.0: the state before the first snapshot is exempt for both parts, the chip has no box and no token there, and the exemption reaches no part that can be absent while a session is open. At 1301 px and wider the transport is centred by the top bar's columns and does not move when the snapshot arrives; under 1300 px the chip is not shown (2.4). A unit test holds that without a snapshot the name is empty and the chip absent with nothing in its place and that a snapshot brings both, and `test/mockup-fidelity.test.js` holds this text and the absence of the token. Decided by Fable, delegated by the maintainer, 2026-11-19.

Not decided in the second round, because each needs the maintainer: nothing. No secret, repository setting, money or hardware was involved, and the human gates of the manifest are unchanged.

**Third round, 2026-11-19: `m5b-ui-recording`.** The spec check of the feature's plan found its acceptance asking for parts the mockup does not draw and behaviour nothing defined. Decisions 16 to 21 were taken in that check, under the delegation of this section, and the feature's `docs:` commit applies them; none reverses an ADR, none changes a token, a shared rule or the mockup, and the maintainer may overrule any of them on the eye review.

**16. Monitor is in the Inspector only.** The acceptance put monitor on the header, the strip and the Inspector, but `mockup.html` draws a monitor button in the Inspector alone (`inspector-monitor`): `th()` has five `.msr` (M, S, record, read, write) and `strip()`'s `.btns` three (R, W, record), and a fourth `.msr` does not fit a strip (4 x `--ms-w` + 3 x `--space-3q` is 89 px in an 88 px `--strip-w`). Widening the strip needs `tokens.css` and `lower-zone.css`, which are the maintainer's. Record enable stays on all three (`track-N-record`, `strip-N-record`, `inspector-record`). The monitor button's behaviour (one `track.set_monitor`: `off` to `input`, `input` or `auto` to `off`; lit while not `off`; the mode in its tooltip) and its lit look (an app-only `.i-btns > .mon.on` in `shell.css` on existing tokens; `shell.css` names no `.msr` selector) are in 3.5; choosing `auto` in the UI is a follow-up.

**17. Punch, pre-roll and count-in are in a record options panel.** The mockup's transport holds start, cycle, stop, play, record, the display and the metronome, and the top bar only just fits 1440 px (2.4): four more `.tbtn` are 136 px before the bar counts, and no section gives their markup, icons or place. On the precedent of the metronome's level (its right-click panel, `ClickLevel`), they are an app-only panel opened from the Record button (its context menu, and the menu key with the button focused), styled in `shell.css` on existing tokens, with `I` and `O` for the punch and the Record button's tooltip naming the options that are on (3.1). Four toggles in the bar would need a mockup and a token change, which is the maintainer's.

**18. Where each transport control reads its state.** `transport.changed` carries cycle, click, punch, pre-roll and count-in only (Protocol events v1). Record shows `recording` from `record.changed`, and the armed set comes from it too; all of them are read from `engine.status` at connect and after a reconnect, and from each transport method's result.

**19. Record disabled.** With no device or no input open (`engine.status` `device.input` null) Record is `aria-disabled` with the reason and the Studio Setup hint, and a click opens Studio Setup (3.0, as the other transport buttons since `m5b-ui-project`); with no armed track it is `aria-disabled` with that reason only. On an engine without `features.recording` its box is the existing `.transport-hold-tbtn`, so deleting `--hold-transport-record-w` and `-h` needs no new token (2.4).

**20. The recording e2e uses the fake device's loopback.** `siann-engine`'s fake device is paced and loops its outputs back to its inputs; it has no generated input reachable from the command line, and a stop clicked on a paced device cannot land on an exact frame. So the e2e records the loopback of a seeded clip playing on another track: after a one-bar count-in the take starts exactly at the record position; a stop once the playhead has passed four bars gives one clip that starts at the record position and is at least four bars long; punch in and out at the locators gives a clip of exactly `[left, right)`; with monitor on the monitored track's meter shows the input while the seeded clip plays, and nothing with monitor off (its fader lowered, so the loop through its own output decays). Stopped, the loopback carries nothing to monitor, so the stopped case is unit-tested: while the transport is stopped and a track monitors (monitor `input`, or `auto` on an armed track) the engine runs the graph and meters the track's input through its strip (protocol-engine-v0, "Monitoring"), so the `MeterStore` keeps that track's `track:<trackId>` reading live while every other track's stopped reading stays silent, and the header well reads the same reading (`mixer-meters`, `header-meters`); an armed track reads `input:<trackId>`, which the engine measures whether the transport plays or not. A `--fake-input` flag would be engine work outside the feature.

**21. Pending takes are tested end to end.** The engine is killed while recording (as `crash.spec` and `connection.spec` kill it); the restarted engine opens the bundle and its auth reply and `session.sync` list the take in `pendingTakes`; the window lists it with Keep (`record.recover_take {accept: true}`, one revision) and Discard (`accept: false`). The list's model has a unit test.

**22. Recording under the edit guard.** The review of `m5b-ui-recording` found that Record, the input selector, the monitor and Keep stayed enabled while a proposal is heard, though each commits onto main while the branch is what sounds (4.5 C5). They go through the guard as the other structural controls do: `RecordController` takes the guard's predicate (`blocked`, as `MediaImporter` does) and sends nothing while it holds, so the keys decline too, and each control is disabled with `guard.structural` as its tooltip (`useEditGuard`). `track.set_monitor` joins the guard's table: it is a `track.*` command that commits onto main as `track.set_mute` does, and the monitoring mode is in the document. Three stay enabled, because none of them commits onto main: stopping a recording that runs (the take a recording started on main ends; holding the stop would leave the device recording with no way to end it from the transport but Stop), record enable (`record.arm` is engine state, outside the document and every revision) and Discard of a pending take (its files move to the bundle's `trash/`). Unit tests (`record-store`, `recording-port`, `edit-guard`) and an e2e in `recording.spec` hold this.

**Fourth round, 2026-11-24: `m5b-ui-fades`.** The spec check of the feature's plan found one factual error in its acceptance and gaps that left its tests without an outside expectation. Decision 23 was taken in that check, under the delegation of this section, and the feature's `docs:` commit applies it; it reverses no ADR, changes no token, shared rule or the mockup, and the maintainer may overrule it on the eye review.

**23. Corrections to `m5b-ui-fades`.**

- Tour states. The acceptance said the feature changes none of the earlier states, but the tour selects the Keys clip in state 10 and keeps it selected (the info line names it at 10, 12 and again from 25; the engine restart of 21 clears it). Every state shot with a clip selected therefore gains the two fade fields (`Fade In 0 ms`, `Fade Out 0 ms`) and the selected clip's fade handles; the feature appends 33 (a clip with a fade in and a fade out, its handles shown). The manifest's item names those states ("Tour states", 7).
- A new fade's curve. A side of length 0 is omitted from the clip, so its curve is not stored: a side that has no fade takes `linear` when a drag or a typed value gives it a length; a side that has one keeps its curve. A double-click on the handle of a side without a fade sends nothing (3.2).
- Hit-test precedence. A zero-length fade's triangle sits on the clip's upper corner, inside the 4 px edge target that runs the whole height, so the fade handle is hit first: its box (the triangle with the 4 px margin of the other handles) before the edge and the body; the lower corners, the volume control and the repeat handle do not overlap it; where the two fades meet the nearer handle is taken; only the Object Selection tool hits it, and a drag changes the dragged clip alone (3.2).
- The fade fields follow the info line's rule for typed values: relative with `Enter`, absolute with `Ctrl+Enter`, per-clip clamping, one `command.execute`, milliseconds to frames as `round(ms * sampleRate / 1000)` (3.2), as the shared tooltip `info.editHint` already promises for every editable field.
- The fade ghost's place and old lengths when the same plan places, moves or trims the clip (4.2), and its solid form while the proposal is heard (4.3).
- The wording of a `clip.set_fade` step: no feature owned it, so `plans/describe.ts` fell to `step.unknown`; the feature describes it in the three catalogs by its clip and its lengths in milliseconds (fade in, fade out, removed at 0), as `m5b-engine-track-notes` owned its step's wording.

**Fifth round, 2026-11-24: `m5b-ui-notepad`.** The spec check of the feature's plan found its behaviour only in the manifest. Decision 24 was taken in that check, under the delegation of this section, and the feature's `docs:` commit applies it; it reverses no ADR, changes no token, shared rule or the mockup, and the maintainer may overrule it on the eye review.

**24. The Notepad, corrected in its plan phase.** The spec check of `m5b-ui-notepad` found five gaps, settled by the precedent of the features before it and applied to 3.0, 3.4, 4.5 C5 and the manifest: (1) 3.4 said nothing about the Notepad, whose behaviour existed only in the manifest's acceptance; it now has a row and a paragraph. (2) The acceptance said no command key reaches the dispatcher while the text area has the focus, though 2.1 and `keys/dispatcher.ts` let the focus keys run from a text field and the acceptance itself relies on Escape: no command key other than the focus keys of 2.1 runs; Tab, Shift+Tab, F6 and Shift+F6 leave the area and so commit, Escape discards and returns to the zone, and the keys of an input-method composition belong to the input method. (3) The commit key was written as Ctrl+Enter without the platform mapping: it is Mod+Enter (Ctrl+Enter; Cmd+Return on macOS), handled by the text area and not by a preset binding, so it does not collide with `plans.primary` (3.6). (4) 4.5 C5 and `model/edit-guard.ts` did not name `track.set_notes`, a command that commits onto main as `track.rename` does (the gap 22 found for recording): it joins the guard's table, and while a proposal is heard the text area is read-only with `guard.structural` as its tooltip, sends nothing and keeps its draft. (5) The acceptance said the part's `--hold-*` tokens are deleted, but `inspector-notepad` never had one: its box is the `shell.css` rule `.inspector-hold.notepad` (`--section-head-h` + `--hairline`), which stays as the empty box of an engine without the command (3.0). The gate `m5b-ui-notepad` goes to `report` (10.4). Unit tests (`notepad`, `notepad-port`, `layout`, `edit-guard`, `key-dispatcher`) and `notepad.spec` hold this.

**Sixth round, 2026-11-24: `m5b-ui-sends-buses`.** The spec check of the feature's plan found its acceptance asking for UI behaviour the spec never states: how a bus is selected and renamed, the markup of the Sends section and of a send slot (the mockup draws `sec('Sends','','0')` shut and no send slot), what the Routing rack holds and how three rack switches behave, which bus and send steps get a ghost, and whether the Routing section is rendered when only one of its rows can be. Decision 25 was taken in that check, under the delegation of this section, and the feature's `docs:` commit applies it; it reverses no ADR, changes no token, shared rule or the mockup (the one hold token of the feature, `--hold-inspector-routing-h`, is deleted as every landed part's is), and the maintainer may overrule it on the eye review.

**25. Corrections to `m5b-ui-sends-buses`.**

- Bus selection and rename (3.4, acceptance 1). A press on a bus strip outside its controls selects the bus: app state beside the track selection, which it does not change (the Inspector keeps showing the selected track); the selected bus strip carries `.sel` and `aria-selected`, and selecting a track, or Escape with the lower zone focused, clears it. `mixer.bus.remove` acts on the selected bus and is disabled in the application menu while none is selected. A bus is renamed by a double-click on its strip's name tag (Enter commits one `bus.rename`, Escape cancels, an empty or unchanged name sends nothing), the rules of the track header's rename. `mixer.bus.add` sends one `bus.add` named "Bus N" (the catalog's word, N the lowest free number). A bus strip's colour is the palette entry of its id, as a track's (timeline/track-colour.ts); its R, W, record and `e` boxes stay empty (R and W until `m6a-ui-automation`, 3.4), and its Sends rack is an empty box (a send goes from a track).
- The Sends section and the send slot (3.4, acceptance 2 and 8). The Sends section is `sec('Sends', body, count)` with a body whenever `features.sends` and `send.add` are listed: one `.islot` per send of the selected track in `sends` order, then one `.islot.empty` "+ Add send", the count at the right of the head; it is therefore open where the mockup draws it shut, a difference the fidelity report shows and the side-by-side screenshot notes (the gate is `report`). A send slot, in the rack (`.slot`) and in the Inspector (`.islot`), is the insert slot's markup with app-only elements on the `shell.css` rules the insert slot already has (`.slot-btn` / `.islot-btn`, `.slot-name` / `.islot-name`; no shared rule or token changes): an on button (`send.set_enabled`, `aria-pressed`), the target bus's name, which is the level control (a horizontal drag is one gesture on `{ref: send:<id>, param: level}` and one revision, Shift fine, Ctrl-click 0 dB, a double-click types a value, arrow keys step, the value in its tooltip and `aria-valuetext`), a pre/post switch (`send.set_pre`, reading PRE or POST), and Remove (`send.remove`). The empty slot opens a list of the buses in `busOrder` (the plugin picker's popup without the search field) and sends one `send.add` post-fader at 0 dB; with no bus it is `aria-disabled` with the reason. The strip's sends rack follows the insert rack's two-slot rule (3.4). In a strip's 80 px slot the four controls do not fit beside a usable level, so the level keeps the room: hover or focus shows on and Remove beside the bus name, and PRE / POST shows there only while it holds the keyboard focus (it stays in the tab order; the Inspector's slot always shows it); a pre-fader send's name is set in italics and the slot's tooltip names PRE or POST (`shell.css`, `.send-slot`; the review of the feature's first round found the level squeezed to nothing while the slot was hovered).
- The Routing rack and the switches (3.4, acceptance 1; 3.6). The Routing rack holds one `.slot`, the output selector, showing the name of the bus the track or bus outputs to, or the master's name; a press opens the list (the master, then the buses in `busOrder`; on a bus strip the other buses, every one of them offered: the engine refuses a loop with `routing_cycle`, shown as a refusal line at that selector and as the error's catalog text, and the selector keeps its value). The second position of the row is an empty box. The Inspector's Out row (`.irow` with `.pick`) is the same selector for the selected track. Pressing a lit switch turns it off and the rack row is then the empty box; pressing another lights it alone. `siann.layout.v1` keeps `racks.shown: "routing" | "inserts" | "sends" | null`; a stored `racks.inserts` true or false reads as `"inserts"` or `null`. A switch is rendered only where its rack can be (Routing: `features.buses` and `track.set_output`; Sends: `features.sends` and `send.add`; Inserts as today). Add Bus and Remove Bus are in the application menu's Studio menu until `m5b-ui-keymap` completes the menus.
- The ghost kinds (4.2, acceptance 5). Bus add / remove; send add / remove (`m5b-ui-sends-buses` adds the kinds `bus-add`, `bus-remove`, `send-add`, `send-remove`): a dashed strip labelled "new" after the bus strips, in step order (ids `strip-bus-ghost`, then `-2`, ...); a removed bus's strip dims with its step badge, and so do the send slots its removal cascades; a dashed slot numbered by step in the track's sends rack and in the Inspector's Sends section; a removed send's slot dims. A send ghost needs its track in the snapshot and its bus in the snapshot or in a ticked `bus.add`. The other bus and send steps (`bus.set_*`, `bus.rename`, `send.set_*`, `track.set_output`) get no ghost in M5b and are read on the plan card, whose rows `plans/describe.ts` words in the three catalogs; ghosts for them are in docs/harness/follow-ups.md.
- The capability rule (3.0, acceptance 6 and 8). The Routing section (`inspector-routing`: head, In row, Out row) is rendered when either row can be: the In row with `features.recording` and `track.set_input`, the Out row with `features.buses` and `track.set_output`; a row that cannot be is an empty `.irow` box. With neither, the section is not in the DOM and its box is kept by a `shell.css` `calc()` of existing tokens (the 91 px `--hold-inspector-routing-h` carried, which is deleted). Without `features.sends` or `send.add` the Sends section is the shut empty box it is today. Without `features.buses` no bus strip, Routing or Sends switch, output selector, Out row, bus menu item or `mixer.bus.*` command is in the DOM or the menu; the In row stays.
- The edit guard (4.5 C5). Every `bus.*` and `send.*` command and `track.set_output` sent through `command.execute` is structural (the selectors, M, S, pan, rename, on, pre/post, Add, Remove and both menu commands are disabled with the reason); the bus fader and the send level are gestures and stay. A disabled control keeps its place: the bus pan knob stays in the strip, `aria-disabled` with the reason as its tooltip (the empty box of 3.0 is for a part the engine cannot show), and Add Bus and Remove Bus stay in the Studio menu, disabled, the reason in their label, since a native menu item has no tooltip on Windows or Linux; the renderer rebuilds the menu when the side heard changes. Escape with the lower zone focused is that zone's `edit.cancel` (a press on a bus strip leaves the focus on the zone's frame), which clears the bus selection.

**26. The key commands, the menus and the Key Commands list (`m5b-ui-keymap`).** The spec check of `m5b-ui-keymap` found that its acceptance does not contradict the spec: 3.1 marked wind, nudge cursor and tempo editing "phase 3", but the phase-3 note puts `m5b-ui-keymap`'s part of that phase in M5b and UR-7's list of what stays in phase 3 does not name them; `session.set_tempo` and `transport.locate` exist, so no engine work is needed. What the spec lacked is the detail the acceptance asks this feature to write into 3.6. Settled in the plan phase of `m5b-ui-keymap`, within its acceptance; the maintainer may overrule any of it on the eye review:

- The fallbacks (3.6): `Shift+Enter` start, `Shift+0` stop, `Ctrl+1` / `Ctrl+2` set the locators, `-` / `=` rewind and forward, `Ctrl+-` / `Ctrl+=` nudge the cursor. Shift and a digit mirror the numpad digit, as `Shift+1` / `Shift+2` already did; every key but `Ctrl+1` / `Ctrl+2` is free in research section 7, and those two are Cubase's Set Marker 1 and 2, which set the locators there, listed as differences in the audit.
- Wind and nudge (3.1): one bar per key event for rewind and forward, one snap-grid step for nudge cursor, through `transport.locate`, clamped at 0, while playing too, no document revision.
- The tempo field (3.1): the point in force at the cursor is replaced in the whole map, one `session.set_tempo`, one revision; two decimals, 1.00 to 999.99 BPM; enabled while a proposal is heard, as 4.5 C5 keeps the tempo.
- The menus (3.6): seven, with the items listed there; Add Bus and Remove Bus move from Studio to Project. The Edit menu's text items act on a focused text field through the web contents, since the menu no longer carries Electron's edit roles.
- The audit's vocabulary (3.6): `no-backend` with its ticket or milestone, `not-planned`, `siann-addition`; and the list of differences.
- The Key Commands list (3.6): a modal dialog on the shell's dialog rules and existing tokens (no new token), searchable, read-only, grouped in ten categories. The mockup draws neither the list nor the menus, so their pull request attaches the app's screenshots alone.

**Seventh round, 2026-12-01: `m5b-cubase-walkthrough`.** The spec check of the feature's plan found its acceptance written before decision 20 and asking for paths the window does not have. Decision 27 was taken in that check, under the delegation of this section, and the feature's `docs:` commit applies it to the manifest, UR-12 and the criteria table; it reverses no ADR, changes no token, shared rule or the mockup, and the maintainer may overrule it on the eye review.

**27. The walkthrough's input, its five non-pointer entry points and its order.**

- Input. The acceptance asked for "the fake device with a generated input", but `siann-engine`'s fake device has no generated input reachable from the command line (decision 20; `native/apps/engine/src/engine.cpp` takes `--device`, `--fake-callback-nanos` and `--fake-open-failures` only), and a `--fake-input` flag would be engine work outside the feature. The walkthrough runs on the paced fake device, whose outputs loop back to its inputs: the input of D and F is the loopback of the session's own clips playing. Because a stop pressed on a paced device cannot land on an exact frame, F records from the left locator and stops once the playhead has passed four bars, and asserts one clip that starts at the record position and is at least four bars long.
- Five entry points that are not a key or a pointer gesture in the window. The test hooks read state and never send a protocol request. Where the window offers no key or pointer path, the scenario uses the app's own entry point as the existing specs do: an application menu item is clicked in the main process through Electron's `Menu` (Project > Add Bus: `mixer.bus.add` has no key in the Cubase preset and no control in the window, and a native menu is the operating system's, which no Playwright event reaches; as `sends-buses.spec.ts`, `keymap.spec.ts` and `studio-setup.spec.ts`), a native file dialog is answered in the main process (New Project and the Media tab's Import, as `project.spec.ts` and `media.spec.ts`), a drop from the OS is the window's drag events through CDP (`Input.dispatchDragEvent` with file paths, as `media.spec.ts`), a native `<select>` (Studio Setup's output and input, the Inspector's input) is set with Playwright's `selectOption`, and quit and relaunch are the driver's close and launch. The list a `<select>` opens is not the page's: an operating system menu on macOS and a popup widget of its own on Windows and Linux, which no Playwright pointer event reaches, and the keys on a closed `<select>` differ by platform (the arrows open the list on macOS) or match the options' text, which changes with the locale; `selectOption` chooses the option as the list does and fires its `input` and `change`, as `studio-setup.spec.ts` and the recording specs do. Everything else is a key press or a pointer gesture in the window: the focus moves with F6 and clicks, never a programmatic `focus()`, text is typed, and a Media tab row is dragged to a lane with the mouse, so the row's own `dragstart` runs (fix round 1 of the feature's review; `test/walkthrough-guard.test.js` fails on a synthetic DOM event, a programmatic focus, a value filled without typing or a `<select>` this list does not name). The plans of G come from an MCP client over `POST /v0/mcp`, which is the agent, not a hook. Giving Add Bus a key or an in-window control instead would change 3.6, the key audit and the MixConsole ported from the mockup, and no criterion needs it.
- Order and reading. One session per locale, the criteria in the order B, C, D, E, F, G, one test per criterion, so a failed criterion names itself and the rest of that locale is skipped. After every step the document is asserted through a second engine client that may only read (`session.sync`, `session.fetch`, `session.inspect`, `engine.status`, `plugin.registry`, `plan.status`) and through the read-only hooks of `SIANN_SHELL_TEST=1` (`__siannTimeline`, `__siannClient`, `__siannMeters`, `__siannTransport`, `__siannGhosts`). A transport setting is asserted by what the engine does with it, not only by its button: cycle and the metronome by `engine.status` (`cycle`, `click.enabled`), the playhead wrapping from the right locator to the left one with cycle on, and the click heard on the armed track's input meter (the loopback) past the last clip with the metronome on; the count-in by its clicks on that meter while the playhead holds at the record position and no take has started, before the take of D and of F. Controls are found by test id, role and data attributes, never by text, so the scenario runs unchanged in en, zh-Hant and zh-Hans. The tour shoots the scenario's states from 46 on, each with the criterion it belongs to, and states 01 to 45 do not change.

## 11. UX review: the approved redesign (M5c)

The maintainer found choosing an audio interface and its inputs and outputs unintuitive and asked for every module to be compared with Cubase and Logic. The comparison, the proposals and their mockups are in `2026-12-20-siann-ux-review/` (`audio-setup/`, `arrange/`, `mix-ai/`, each with `report.md`, `mockup.html` and `shots/`). **Decided by the maintainer, 2026-12-20: every recommendation is accepted.**

### 11.1 Decisions of 2026-12-20

| Module | Accepted design | Mockup section |
|---|---|---|
| Studio Setup | 1A: device, inputs and outputs, rate and buffer on one page; a choice takes effect at once | `audio-setup-a`, `setup-*` |
| Input and output names | One layer: a name on the hardware channel, kept on this computer; a stereo pair has one name | `audio-setup-a` |
| Track input and output | Menu with names and live levels; an input slot in the MixConsole's routing rack | `track-io` |
| Status bar, first start | The device segment is a button that says what is wrong in plain words; the last device is remembered | `status-bar`, `first-run` |
| From plugged in to recording | A blocked Record or arm button says why and offers the next step | `record-path` |
| Start view | 1A: new project form and recent projects | `start-a` |
| Transport | 2A: recording options in the bar; below about 1360 px they collapse into one button (2B) | `transport-a` |
| Toolbar | 3A: the nine tools stay; grid values, visible zoom | `toolbar-a` |
| Ruler and markers | One direction | `ruler-markers` |
| Adding a track | 5A: a small panel; T, then Enter, repeats the last choice | `add-track-a` |
| Inspector | 6A: stays at the left, sections collapse to a summary line | `inspector-a` |
| Event display | 7A: info line and context menu | `event-display-a` |
| Automation lanes | 8A: separate lanes below the track | `automation-a` |
| Application menu, export | One direction | `menu-export` |
| Take lanes | 11A: choosing a whole take (M6b, `m6b-ui-take-lanes`); 11B, swipe comping, is not planned yet | `takes-a` |
| Small dialogs | One direction | `dialogs` in both |
| MixConsole strips | 1A: two racks at once, the master pinned | `mixconsole-a` |
| Inserts and plugin picker | 2A: a search list at the slot | `inserts-a`, `inserts-states` |
| Sends and buses | 3A: a menu at the slot, which can add the bus | `sends-a` |
| Channel zone | 4A: docked, 148 px, every rack | `channel-a` |
| Meter tab, DSP, Media tab, window | One direction each | `meter`, `media`, `window` |
| AI plans | 7A: the plan card at the right | `plans-a` |
| Messages | 8A: at the project zone's lower edge, with a message history | `feedback-a` |

Words: "AI 助手" for the agent's side, "匯流排" for a bus. The default loudness target is -14 LUFS.

Decided by the main session within those recommendations, 2026-12-20; the maintainer may overrule any of it:

- The window keeps its name, Studio Setup ("工作室設定"), as its mockup draws it, and every button that opens it uses that name.
- On macOS the input opens at the first record enable or monitor, not at launch, so the system's microphone question comes when the user wants to record, as `first-run` says. Windows opens the default input at the first start.
- An ASIO driver found at the first start is offered, never switched to.
- The source link stays visible in the status bar, because ADR-0017, point 4, has the UI show it. The engine's version and the licence move into About.
- Names kept on this computer are not seen by the agent. The document stores channel numbers, as today.
- Choosing which output pair the main output uses is in M5c but not in its first wave. The maintainer has not said which outputs the speakers are on.
- Export Audio Mixdown has no key in the Cubase preset: `Ctrl+Shift+E` stays Insert Silence (3.6; Cubase gives the export no default key). Its menu item has no accelerator.
- The export dialog shows the job's state (queued, rendering) with an indeterminate bar. It shows a percentage only when `job.status` carries `progress {framesDone, framesTotal}`, which a render job does not today. Render progress in the engine is not in M5c.
- The protocol has no `job.cancel`, so a render cannot be cancelled. Cancel closes the export dialog before Export is pressed; while the job runs the button is disabled and the dialog stays until the job ends.
- An exported file's name is the engine's (`^[A-Za-z0-9._-]{1,64}# SIANN UI proposal: a modern DAW window with plan review built in


Date: 2026-11-13 (revision 4). Tracked by the GitHub epic "UI redesign: modern DAW shell"; the phase 1 tickets are the `m5-ui-*` features in `.claude/milestones/M5.json`.

Files:

- `2026-11-13-siann-ui-redesign/mockup.html`: the proposed main window and the reference implementation of its styling and markup (section 10). Its stylesheet is shared with the app: it loads `app/renderer/tokens.css` (tokens and the bundled fonts) and `app/renderer/ui/*.css`, so it opens from a checkout of the repository, without the network. `?lang=zh-TW` renders the Traditional Chinese chrome.
- `2026-11-13-siann-ui-redesign/mockup.png` and `mockup-zh-TW.png` (1440x900): screenshots of it at device scale factor 1 with the bundled fonts, the target state, not phase 1.
- `../research/2026-11-13-cubase-reference.md` (primary reference; Steinberg's Cubase Pro 15.0.30 help) and `../research/2026-11-13-logic-reference.md` (secondary; Logic Pro 13.0). Below, `research/cubase.md` and `research/logic.md` name these two files.

The mockup shows the target state, not phase 1. Things in it with no backend yet (markers, fades, record arm, automation R/W, time signature, DSP load, LUFS, insert slots, routing, the "ask the agent" box) are absent in phase 1 by the rule in section 3.0, and their space stays empty until the feature that owns each one lands (decided by the maintainer, 2026-11-15; section 10.5).

What changed in revision 4:

- **Cubase is the reference** for behaviour and default key commands, because the maintainer works in Cubase. Zones, ruler, tools, event handles, mixer strip order, value-control modifiers and the default keymap now follow it (sections 2 and 3). `research/cubase.md` section 9.1's forty must-haves are audited one by one in section 3.7.
- **Key commands are a layer with presets**: "Cubase" by default, "Logic" later (3.6).
- **The loop range is saved with the session** as a revisioned, undoable document entity (engine ticket E-1).
- **Three languages from phase 1**: English, Traditional Chinese and Simplified Chinese (section 6, ticket P1-0).
- Phase 1 grew by two tickets: i18n (P1-0) and basic editing by Cubase gestures (P1-8).

## 0. The decisions in one page

1. **One window of resizable zones, no page scroll, laid out as Cubase's project window.** A project zone that is never hidden (toolbar, info line, ruler, track list, event display), a left zone (Inspector), a lower zone (MixConsole, editor) and a right zone (Plans, media, meter). Every boundary drags, every zone but the project zone collapses, sizes are remembered per user. Zones do not free-dock or float.
2. **Dark graphite theme, colour only where it carries meaning** (approved). Track colours identify tracks; green, red, yellow and blue are play, record, solo and mute; one violet is reserved for everything an agent proposes.
3. **Plan review lives inside the event display and the mixer.** A pending plan draws ghost clips, a ghost track, ghost fader caps and ghost pan markers where each change would land, numbered by step. The right zone holds the list and the decision.
4. **Cubase's hands.** Ruler upper half for locators and cycle, lower half for the cursor and drag-zoom; tools on `1`–`9`; `Ctrl`-click resets a control and `Shift` is fine adjust; `Alt`-drag copies and `Alt`-click splits; fades from the upper corners of an event, resize from the lower corners; `G`/`H` zoom; numpad transport with fallbacks for laptops.
5. **Bars+beats and snap by default**, time as the secondary display. Gain in dB with one decimal, fader top at +6 dB, pan as L35 / C / R40.
6. **English, 繁體中文 and 简体中文 from the first ticket.** Every UI string comes from a typed message catalog; tests fail on a literal or a missing key; the screenshot tour runs per locale.
7. **Rendering: React for chrome, one imperative surface for the event display, one for all meters.** Canvas2D in two layers now, hand-written WebGL2 when the 64-track target needs it; no WebGPU, no OffscreenCanvas worker, no GPU library.
8. **Dependencies:** none for the zones: they are the mockup's CSS grid with SIANN's own dividers (`react-resizable-panels`, used from P1-1, left with `m5-ui-alignment-chrome`: its wrappers cannot sit between the grid and its regions; 8, row 15); `@tanstack/react-virtual` in phase 4. No i18n library. Inter and JetBrains Mono bundled; Chinese text uses the system fonts.
9. **Phase 1 is ten tickets.** Eight need no protocol or engine change. Loop and metronome need one engine ticket (E-1), which is in scope. Bringing the window to the mockup adds six more (P1-9 to P1-14, section 10.6).
10. **Components are ported from the mockup, and the look is reviewed by eye** (decided by the maintainer, 2026-11-17; section 10.9). The app does not have to match the mockup pixel by pixel: each component is built from the mockup's markup, the fidelity comparison is a report that never blocks, the token rules still block, and every UI pull request attaches side-by-side screenshots. The six tickets of item 9 became nine: the token conversion and the chrome (P1-9 and P1-10, section 10.6) and seven component ports (P1-11 to P1-17, section 10.10).

## 1. Design language

### 1.1 Look

Dark, cool graphite, flat, with hairline separators. Depth comes from five surface steps and 1 px black dividers, not from shadows. The only raised objects are the things a hand grabs: fader caps, knobs, transport buttons. Waveforms and meters are the brightest things on screen; the chrome stays quiet around them.

### 1.2 Colour tokens

```css
:root {
  /* surfaces */
  --bg-0: #090A0D;  /* wells: lane background, meter slots */
  --bg-1: #0F1115;  /* panels */
  --bg-2: #14171D;  /* toolbars, headers */
  --bg-3: #1B1F27;  /* controls at rest */
  --bg-4: #242934;  /* buttons, hover */
  --bg-5: #2E3441;  /* pressed, selected segment */
  --line: #22262F;  --line-2: #2F3542;  --divider: #000;
  /* text: 4 steps */
  --tx-1: #E8EBF1;  --tx-2: #A3ABB9;  --tx-3: #6C7483;  --tx-4: #474E5B;
  /* state */
  --play: #3DDC84;  --rec: #FF4D57;  --solo: #FFD23F;  --mute: #5AA9FF;
  --warn: #F5A524;  --ok: #3DDC84;  --err: #FF5C66;
  /* agent proposals, and nothing else */
  --ai: #A78BFF;  --ai-2: #C4B3FF;  --ai-dim: rgb(167 139 255 / .14);
  /* user selection is white, never a hue */
  --select: #FFFFFF;
}
```

Track palette, 12 colours at equal lightness so no track shouts: `#F0675B #F2994A #E6C547 #A8D05A #57C98A #3FC4A8 #3FC4DD #5B8FF5 #7C7CF0 #B57BEA #EC6BB0 #9AA3B2`. Violet `#A78BFF` is kept out of the palette. A clip is drawn from its track colour in three tones: a title strip at 88 % colour with dark text, a body at 26 % colour over `--bg-0`, and a waveform at the colour lightened 25 % (RMS body) with a 50 % alpha peak envelope behind it.

Meters: green to -12 dB, yellow to -3 dB, red above, white 1.5 px peak-hold line, latching clip indicator. A strip meter is drawn as the mockup draws it (10.1): one gradient over the 104 px scale (`--meter-low`, `--play` at 55 %, `--meter-mid` at 78 %, `--err` at 96 %) with a `--tx-0` hold line; where this line and the mockup's parameters differ, the mockup's win (P1-12).

Mute and solo follow review item A16: solo yellow, mute blue, record red. A muted track, and an implicitly muted one (another track is soloed), dims its header to 45 % as the shared rule does (`.th.muted .name` and `.th.muted .r2` at 45 %: the header takes `.muted` in both cases, since m5-ui-port-track-list) and draws its clips at 50 %, as the mockup's `draw()` draws a muted track's clips; its lane is not dimmed, as `draw()` does not dim it (changed by `m5-ui-port-arrange-canvas`, which ports the event display from `draw()`, 10.9; before it the lane was dimmed to 45 % too).

### 1.3 Typography

- **UI: Inter variable** (OFL-1.1), 12 px base, 500 weight, with `tnum` tabular numerals for every readout so digits do not jitter while a fader moves. Inter has `tnum`, `zero` and an optical-size axis [F1].
- **Numeric display: JetBrains Mono** (OFL-1.1), only for the transport position display and hashes. Regular (400) and Medium (500) are bundled; the display values and key hints are drawn in Medium (decided by the maintainer, 2026-11-15).
- Scale: 10 px micro labels (uppercase, +0.1 em tracking), 11 px secondary, 12 px body, 13 px session name, 14 px plan title, 17 px transport position.
- Chinese text uses the system fonts behind Inter; section 6.4 gives the stacks and the rules for size and weight.
- Both fonts are shipped as `.woff2` in `app/renderer/fonts/`. The CSP forbids remote fonts, and a remote browser on a LAN may have no internet.
- OFL fonts may be bundled with software under other free licences; only the font itself stays under the OFL, and its licence text ships with it [F2][F3].

### 1.4 Density and sizing

- 4 px spacing grid. Control height 22–24 px in toolbars, 28 px in the transport, 18 px for M/S/R.
- Track height: 53 px default, presets (26 compact, 53 normal, 96 tall) plus free drag of the header's lower border. Track height is a view setting, not session state.
- Mixer strip: 88 px normal, 56 px narrow.
- Radii: 3 px small controls, 5 px buttons, 8 px cards and the transport display.
- Every size is a CSS custom property so a later "UI scale" setting is one multiplier.

### 1.5 Icons

Lucide (ISC), 16 px grid, 1.6 px stroke, copied as SVG files into the repo and inlined as one sprite; no icon package dependency. It has the DAW glyphs needed: `metronome`, `repeat`, `circle-dot`, `audio-waveform`, `sliders-vertical`, `headphones`, `mic` [F4]. M, S, R, W and the lowercase `e` stay letters in every language, as in Cubase. The mockup uses stand-in drawings.

### 1.6 Motion

- Nothing animates on the audio path: faders, meters, playhead and clip drags follow the pointer or the engine with no easing.
- Panels open and close in 120 ms ease-out. Toasts slide 160 ms. Ghosts fade in over 150 ms when a plan is selected: the DOM ghosts (track headers, strips, the Inspector), by a CSS transition. Ghosts on the event display's canvas appear at once, because a fade there would redraw the content layer every frame for 150 ms (5.2; 10.11).
- Meter ballistics are part of the design: instant attack, release of 20 dB in 1.7 s (the IEC 60268-18 digital PPM return rate [M1]), peak hold 1.5 s (review A17; I found no standard for hold time). After the 1.5 s hold the peak-hold line falls at the same release rate until it meets the bar; the numeric peak value is the maximum since the last reset and, with the clip indicator (latched by any sample peak at or above 0 dBFS), is cleared only by clicking the peak value.
- `prefers-reduced-motion` removes the panel and ghost transitions.

## 2. Layout

Vocabulary follows Cubase: project zone, left zone, lower zone, right zone, Inspector, MixConsole, info line, event display, project cursor, locators (`research/cubase.md` 1.1).

### 2.1 Zones at 1440x900 (as in the mockup)

| Zone | Default size | Holds | Show / hide |
|---|---|---|---|
| Top bar | 48 px | Session name and menu, branch chip (`main r39`), undo/redo, transport buttons, displays (position, time, locators, tempo, signature), metronome, DSP load, the four zone buttons, Plans button with pending count | Always shown |
| **Project zone** | rest | Toolbar (tools `1`–`9`, snap type, grid type, auto-scroll, proposal pill), info line, ruler, marker track, track list (216 px), event display | Never hidden, as in Cubase |
| **Left zone** | 216 px | Inspector for the selected track: name and colour, state buttons, volume, pan, then sections (Routing, Inserts, Sends, Automation, Agent changes, Notepad). Tabs at the bottom: Track, Editor (the Editor tab has no owner in M5b and its box stays empty: 10.11, 11) | `Ctrl+Alt+L` or `Alt+I` |
| **Lower zone** | 280 px | Tabs: MixConsole, Editor (the Editor tab from `m5b-ui-editor-channel` on) | `Ctrl+Alt+E` or `Ctrl+Alt+B`; `Alt+F3` shows it on the MixConsole tab |
| **Right zone** | 348 px | Tabs: Plans, Media, Meter | `Ctrl+Alt+R`; `Ctrl+Alt+P` shows it on the Plans tab (SIANN addition) |
| Channel tab | 96 px, off by default | One full strip for the selected track, beside the Inspector | `Ctrl+Alt+C`, the Channel zone button, and `e` on a strip or in the Inspector (3.4); `m5b-ui-editor-channel` |
| Status bar | 24 px | Engine connection, the device (type, name, sample rate, buffer) and its round-trip latency, xruns, side heard, language, saved revision (the saved mark's baseline, UR-4), and the engine's name, version, commit, licence and source link | Always shown |

- **Four zone buttons** sit at the right end of the top bar in Cubase's order: Channel, Left, Lower, Right.
- **The Channel zone is a zone of its own** (the "Channel tab" of the table above and of 2.3; `m5b-ui-editor-channel`). It sits at the window's left edge, left of the Inspector (as its button's icon draws it), is shown and hidden independently of the left zone, has its own focus frame and comes first in the `Tab` / `F6` order when shown; its boundary with the Inspector is a divider like the others (2.3) and is in its `Tab` order. It fits the three-column grid the window already has: `app/renderer/ui/layout.css` does not change for it.
- **Keyboard focus is per zone.** The focused zone has a light frame (the project zone in the mockup). Clicking a zone focuses it; key commands act on the focused zone. `Ctrl+Alt+Left/Right` step through the tabs of the focused zone (the chord is bound by `m5b-ui-editor-channel`, which gives the lower zone its second tab).
- **Focus keys (maintainer decision, 2026-11-14).** `Tab` and `Shift+Tab` cycle the zones, as in Cubase, only while the focus is on a zone itself (its frame) or on the page. While the focus is on a control inside a zone (a button, a checkbox, a fader, a field, the zone's divider), `Tab` and `Shift+Tab` move between that zone's controls in document order and wrap at the zone's ends, so the focus stays in the zone; `Escape` returns the focus to the zone itself (in the project zone its `edit.cancel` still runs). `Enter` on a zone moves into its first control. One exception: while the project zone itself has the focus and a clip is selected, `Return` opens the editor in the lower zone (3.2, "The sample editor"; command `editor.open`, from `m5b-ui-editor-channel` on) and does not enter the zone; with no clip selected it enters the zone as everywhere else. The event display's canvas is not focusable, so a clicked clip leaves the focus on the project zone's frame, and without the exception `Return` on a clip could never open the editor; `Escape` already has the same kind of exception. Numpad `Enter` stays `transport.start`. `F6` and `Shift+F6` cycle the zones from anywhere, a text field included, as the platform convention has it. Outside the zones (top bar, status bar) `Tab` is the browser's own, and a modal dialog keeps the focus. Every stop (a zone, a control, a divider) shows a visible focus ring.
- **One transport surface.** Cubase has a transport bar, a floating panel, a toolbar group and a pop-up; SIANN has the top bar only (`research/cubase.md` 9.3 lists the overlap as something not to copy).
- **Licence line.** Built only from `engine.about` and the auth reply, never from a string in the renderer. The engine build reports `AGPL-3.0-or-later` for a JUCE desktop build and `GPL-2.0-or-later` otherwise (`native/cmake/SiannBuildInfo.cmake`). It stays visible or one click away (AGPL section 13).
- **Status bar content (P1-1).** The device, its latency and xruns come from `engine.status`, which has no event: the renderer polls it once a second while connected, and only when `engine.capabilities` lists the method. The side heard is the plan store's (`plan.list` and `audition.changed`), shown only when `audition.hear` is listed and a side is known. The session id and the read model's counts (tracks, clips, syncs, connections) of the old status panel are diagnostics, not status: they move to the About panel, beside the licence line.
- **Status bar formats: the mockup's (decided by the maintainer, 2026-11-15; 10.7).** The device segment reads `type · name · kHz / buffer · latency ms`, as in `ASIO · Scarlett 4i4 · 48 kHz / 128 · 5.3 ms`. Type and name are the two halves of the device id (`<type>/<name>`; an id without a slash, the fake device, is shown once). The rate is `sampleRate` in kHz (`48`, `44.1`), the buffer is `bufferFrames`. There is **one** latency, the round trip: input plus output (`inputLatencyFrames + outputLatencyFrames`), in ms with one decimal, so 128 frames each way at 48 kHz read 5.3 ms. With no device the segment shows the device error's code or "no device", as before. The about segment shows the engine's name, version and the first 7 characters of its commit, then the licence and the source link; the whole commit and the mark of a modified tree are in the About panel. (P1-1 shipped the device id alone with input / output latency and a 12-character commit; P1-10 changes them.)
- The MixConsole in the lower zone lists channels in track order, left to right, with the master pinned at the right edge.

### 2.2 Why zones and not free docking

It is the layout the maintainer's DAW uses and the one the others converge on: Cubase's zones, Studio One's F2–F5 panels [D5], Live 12's mixer in the Arrangement view [D1]. It is also far less code than a docking manager: `dockview-core` is 91 kB gzipped [L1], while resizable, collapsible splits on a fixed grid are SIANN's own dividers (5.9). What is fixed is where a zone lives, not how big it is.

### 2.3 Resizing and collapsing (maintainer decision)

Every boundary drags, in both directions, and every zone except the project zone collapses.

| Boundary | Drag | Default | Range | Collapses |
|---|---|---|---|---|
| Left zone / project zone | left-right | 216 px | 180–420 px | Yes |
| Channel tab / Inspector | left-right | 96 px | 80–160 px | Yes |
| Track list / event display | left-right | 216 px | 140–420 px | No; at the minimum a header shows colour, name, M and S, which Cubase also never lets you remove. At 200 px or less the list's head keeps the add button and drops the count ("7 tracks · 17 clips" needs about 175 px), and nothing in the list is wider than the list |
| Project zone / lower zone | up-down | 280 px | 160 px up to the height that leaves the event display 320 px high | Yes, to nothing; the zone button and keys bring it back |
| Project zone / right zone | left-right | 348 px | 300–560 px | Yes; the Plans button keeps the pending count |
| Track height | up-down, on a header's lower border | 53 px | 24–240 px | Per track; `Ctrl`-drag sets all tracks, as in Cubase |
| Mixer strip width | — | 88 px | narrow 56 px / normal 88 px | — |

The Channel tab / Inspector boundary arrives with the Channel zone (`m5b-ui-editor-channel`). The strip width is a two-value setting owned by `m5-ui-mixer`, not a drag. The track list / event display boundary is built with the track list (`m5-ui-arrange`); `m5-ui-shell` builds the three zone boundaries (left, lower, right).

- A divider is a 1 px line with a 7 px hit area and a resize cursor. It is a `role="separator"` with `aria-orientation` and with `aria-valuenow`, `aria-valuemin` and `aria-valuemax` giving its zone's size and range in px, and it is in the `Tab` order of the zone it sizes (2.1, focus keys), with a visible focus ring. Arrow keys move it by 8 px (`Shift` + arrow: 32 px); `Home` and `End` take the zone to its minimum and maximum; `Enter` or double-click restores the default. Dragging a zone below its minimum collapses it; no key on a divider collapses.
- The event display never drops below 320 px high or 360 px wide. The 360 px is measured right of the track list: the zone rule reserves the track list width + 360 px for the project zone. When the window shrinks, the lower zone gives way first, then the right zone, then the left, then the Channel zone (to its 80 px minimum, then hidden).
- **Remembered per user, not per session.** Sizes, collapsed states, active tabs and strip width are stored under one key (`siann.layout.v1`) in the renderer's `localStorage`: the Electron profile of the OS user on the desktop, the browser's profile in a tab. They are never written to the session bundle and never become a revision. Per-track heights are kept per session id in the same store.
- Later (phase 5): named workspaces recalled with `Alt+Num 1..9`, as in Cubase.

### 2.4 Small windows

- Under 1300 px wide (1300 px and less) the top bar gives its side groups only what they hold: its columns change from the mockup's `1fr auto 1fr` to `auto auto minmax(0, 1fr)`, so the transport is no longer centred but follows the left group, and the right group takes the rest, aligned right. The mockup's top bar only just fits 1440 px: two equal halves around a centred transport leave each side group less room than it holds well before 1280 px, so the centred layout is kept only down to 1301 px. The branch chip (landed by `m5b-ui-audition`) and the DSP load (landed by `m5b-ui-meter`), each in the place of its held box, go with it (3.0). The branch chip and the DSP load go under 1300 px as their holds did, and so does the DSP load's empty box on an engine without `features.load` (the status bar keeps the xruns); the Record button does not, because a working Record button is never hidden: `m5b-ui-recording`, which lands it, keeps it under 1300 px and takes its room from the session name, which shortens first (`shell-layout.spec` checks it at 1301, 1280 and 1080 px). On an engine without `features.recording` its box is the landed transport's `.transport-hold-tbtn` (a `.tbtn`'s size), which goes under 1300 px as the hold did. The fidelity gate measures at 1440x900 only, so none of this changes what it compares.
- Under 1280 px wide the right zone becomes an overlay drawer over the project zone; a pending plan shows as the badge on the Plans button and as a toast.
- Under 1100 px wide the left zone starts collapsed, the Channel zone with it, and the top bar drops the brand and the locator, tempo and signature displays (the Sig cell since `m5b-ui-signature`, which took the place of its held box; the time display loses its right border, as the last cell). The session name does not go: it shortens with an ellipsis, with the whole name in its tooltip. The status bar's device segment shortens the same way.
- Under 760 px high the lower zone starts collapsed.
- The toolbar collapses as Cubase's does: the tool buttons and snap stay, the rest fold into a menu.
- Minimum window 960x600. Implemented with container queries on each zone (Chrome 106+ [C1]). The top bar and the status bar span the window, so their widths are the window's, and their rules (1300 px, 1100 px) are media queries on the window in `shell.css`; `test/mockup-fidelity.test.js` holds the breakpoints of `shell.css` to this list and `shell-layout.spec` checks the top bar at 1440, 1301, 1280 and 1080 px.

### 2.5 Second monitor

Phase 5: the MixConsole as its own window on `F3`, as in Cubase (until then `F3` shows the lower-zone MixConsole, the same as `Alt+F3`). It is a second `BrowserWindow` loading the same bundle with `?view=mixer`, with its own protocol connection and read model. The shell denies `window.open` today (`setWindowOpenHandler` in `main.ts`), so this is main-process work behind an IPC call. Plugin editors are already native windows owned by the engine.

## 3. DAW feature and interaction checklist

Status: **P1-n** = that phase 1 ticket; **P2/P3/P4/P5** = later phases of this proposal; **M6a/b/c** = arrives with that milestone; **E-n** = needs that engine ticket (section 7).

What exists today (spec and `native/libs/command`): commands `clip.place/move/trim/remove/set_gain`, `track.add/remove/rename/set_gain/set_pan/set_mute/set_solo/explode`, `media.add/remove`, `plugin.insert/remove/set_bypass`, `session.rename/set_tempo`; methods `transport.play/stop/locate`, `session.undo/redo/save`, `gesture.*`, `plan.*`, `proposal.merge/discard`, `audition.hear`, `engine.status/devices`, `plugin.open_editor`; the realtime socket carries the playhead, the playing flag and per-entity peak and RMS, including a `master` meter.

Checked in the code: `clip.place` and `clip.trim` take `sourceStart` and `length`, so split, slip and copy are compositions of existing commands; `session.fetch {refs, revision}` reads branch revisions and `proposal.changed` announces them.

Naming: the protocol says *clip* where Cubase says *event*. The UI says "clip" in English; the Chinese terms are in section 6.5.

### 3.0 One rule for controls without a backend

**A control whose method or data does not exist is not rendered, and its space stays empty.** No greyed-out placeholders, no "coming soon" tooltips, no label. The box the mockup gives the control stays where it is with nothing in it, so every other control sits where the mockup draws it. (Decided by the maintainer, 2026-11-15. Until then this rule ended "no reserved space", which could not hold together with a gate that compares every part's position with the full mockup: section 10.5.)

- The test is `engine.capabilities`: a control is drawn only when the method or feature it needs is listed (or, for document fields, when the entity has the field).
- "Disabled with a tooltip" is reserved for a control that works in this build but not in this state (no audio device, engine disconnected, plan stale, proposal heard). The tooltip names the reason. A transport button disabled because no device runs is the way into Studio Setup (`m5b-ui-project`): where the engine lists `engine.devices` and `engine.select_device` it is `aria-disabled` rather than `disabled` (it stays focusable and takes the click), its tooltip gives the reason and then, on a line of its own, that a click opens Studio Setup, and a click opens it; disconnected, it stays `disabled`.
- A command that needs the shell (New Project, Open, the recent list: the shell's folder dialogs and its record of bundles) is rendered only when the preload bridge offers it, by the same rule: a plain browser tab has no such item, key or button. Save and Studio Setup need only the engine and stay.
- Why hidden: a disabled button that can never be enabled teaches the user to ignore disabled buttons, and it makes the screenshot tour show a product that does not exist.
- Why the space stays: the window keeps one layout from M5 to the finished product, so nothing a user has learnt moves when a feature lands, and the app's screenshot lines up with the mockup's when the two are reviewed side by side (10.9). Until 2026-11-17 the reason given here was that the fidelity gate could hold every built part to the mockup's position; the gate no longer blocks, and this rule stands.
- **What "its space stays empty" means.**
  - The element that holds the space has the size the mockup gives the part. A row or column the shared rules fix needs nothing more: the 20 px marker track row stays empty until `m5b-ui-markers`; the insert row of a strip stayed empty until `m5b-ui-inserts-master` landed the racks, and stays so on an engine without plugins.
  - A box the mockup sizes by its content (a label, a text block) takes its size from a `--hold-<part>-w` or `--hold-<part>-h` token in `tokens.css`. The token carries the size the gate measures for the part in the mockup, per locale where it differs, and the feature that lands the part deletes it. `test/mockup-fidelity.test.js` fails on a hold token whose part is no longer pending.
  - A part that has landed but can be absent at runtime (its document entity does not exist yet, or the engine does not list its method) and whose box the mockup sizes by its content takes its empty size from a permanent `--<part>-empty-w` token in `tokens.css`. The token carries the size the gate measures for the part in the mockup, per locale where it differs, and it stays: it is not a hold token, and the hold test does not read it. Authorised for `display-locators` in `m5-ui-loop-click` (10.7, 5): a session has no locators until the range is first set, which is the state of every new session, and the transport is centred, so an empty cell without its width would move every part beside it. Authorised too for `dsp-load` and `tab-meter` in `m5b-ui-meter` (10.7, 5; 10.11): `--dsp-load-empty-w` and `--tab-meter-empty-w` carry the values of the hold tokens they replace, `tab-meter` per locale, and keep the two boxes on an engine that does not list `features.load` or `features.loudness`. Authorised too for `tab-media` in `m5b-ui-media` (10.11, 9): `--tab-media-empty-w` carries the values of `--hold-tab-media-w`, per locale, and keeps the tab's box on an engine that does not list `media.import`, so the Meter tab and what follows it in the tab row do not move.
  - A landed part that can be absent at runtime and whose empty box can be computed from existing tokens needs no token of its own: a `shell.css` rule gives the box its size as a `calc()` of the tokens the shared rules size the part with, as `.auto-scroll-empty` does. That is how the agent row (2 x `--space-2` + `--agent-avatar` + `--hairline`), the plan title, the plan title (`--space-2` + `--space` + 1.3 x `--fs-plan`, the h3's margins and one line), the plan intent (two lines, 2 x 1.45 x `--fs-11h`, also for a plan that has no intent, so the count chips do not move; the two lines are the intent's minimum height, so an intent longer than two lines grows the card's head and moves the chips down by the lines it adds, and nothing is cut), the "ask the agent" box and the Inspector's Routing section keep their boxes once `m5b-ui-plan-metadata`, `m5b-ui-composer` and `m5b-ui-sends-buses` delete their hold tokens. The Inspector's Inserts section keeps its box the same way on an engine without plugins (`m5b-ui-inserts-master`: `--section-head-h` + `--hairline` + `--space-7q` + `--space-9q` + 3 x `--control-h` + 2 x `--space`, the 117 px the mockup measures; 10.11, 12). So does the Notepad section on an engine without the command `track.set_notes` (`m5b-ui-notepad`: `--section-head-h` + `--hairline`, the closed section the mockup measures; the part never had a hold token; 10.11, 24). Where a calc cannot give the mockup's box, a permanent token is the maintainer's to authorise (10.11).
  - A held box keeps its space at the mockup's width and down to 1301 px. Small windows (2.4) take the box away with the parts beside it: under 1300 px the branch chip (since `m5b-ui-audition` landed it in its held box), the DSP load and its empty box (since `m5b-ui-meter` landed it) and the box of Record on an engine without `features.recording` go (and under 1100 px the signature display's went, until `m5b-ui-signature` landed the cell, which goes there with the locator and tempo displays), since the window no longer has the mockup's layout to keep. The narrow track header (2.3, a track list of 200 px or less) does the same: the empty boxes of read and write go with the number and the second row, and so does record enable since `m5b-ui-recording` (the strip, the Inspector and `R` still arm the track), so the header keeps colour, name, M and S; the list's head drops the count (`.cnt`) the same way and keeps the add button, so the head, the marker row's box and every header stay inside the list's width. What each of those parts does there once it lands is in 2.4.
  - The empty element draws nothing: no control, no label, no placeholder text, no border or background of its own. It has no role, is not focusable, is hidden from assistive technology, and does not carry the part's `data-part` id, so the gate can never take it for the part.
  - Where nothing follows an absent part in its row or column, nothing needs holding, as long as no compared box grows or shrinks with it (the ghost track under the last track). That holds because the mockup's canvas (60 px of ruler and marker track and 8 lanes of 53 px: 484 px) ends at the 8 px scroll-zoom bar of the 492 px event display: the app ends the project cursor at the top of the scroll-zoom bar, not at the last lane and not at the display's bottom. Two landed parts end their row and fall under the same rule (10.11): the proposal pill, the last element of the toolbar, is not in the DOM while no reviewable plan is selected (`m5b-ui-ghosts`), and the fade fields, the last of the info line, are not in the DOM on an engine without `features.clipFades` or the command `clip.set_fade` (`m5b-ui-fades`). No box replaces them and no empty-width token exists for them. The rack switches (`mixer-racks`, `m5b-ui-inserts-master`) end the lower zone's tab row after its spacer and fall under the same rule on an engine without plugins (10.11, 12).
  - Before the first snapshot nothing is held. Until the read model has its first snapshot the window has no document, so what is missing is not a part of a session but the session: the session name is empty, and the branch chip, whose text is the head revision of main, is not in the DOM. That state is exempt from this rule, for the chip as it always was for the session name: no box replaces the chip and no `--branch-chip-empty-w` exists (10.11, 15). Both parts are sized by the session's own data (the length of its name, the digits of its revision), so a box at the width the mockup measures would hold the place of neither, and undo and redo take their place when the snapshot arrives, as they do when a session of another name opens. The exemption covers that state only: every snapshot has a revision, so from the first one on the chip is always rendered (disconnected, it keeps the last head: 4.3), and a part that can be absent while a session is open keeps its box as the rules above say.
  - The same holds in the finished app on an engine that does not list a method: the control is absent and its space is empty.
- **This rule and "ported from the mockup" (section 10) do not conflict; they apply at different times.** The mockup is what the finished window looks like. Until a part's feature lands, the part is absent under this rule, its space stays empty, and the fidelity run skips it: `app/test/fidelity/manifest.json` lists it as pending under the feature that owns it. A placeholder or a disabled control is never a way to satisfy this rule. When the feature lands, it ports the part from the mockup's markup, so the part arrives looking as the mockup shows it, and its pull request shows it beside the mockup. Every part has an owning feature (10.5). Decided by the maintainer, 2026-11-17 (10.9): the window no longer has to match the mockup pixel by pixel, and this rule is unchanged.

Applied to what the mockup shows:

In this table "hidden" means absent with its space empty. Where a later decision gave a part an owner, the row names it.

| In the mockup | Phase 1 |
|---|---|
| Cycle button, locator band in the ruler, metronome button, locator display | In scope (P1-7). Rendered once the engine lists the E-1 methods; absent before that, by the same rule |
| Record button, record-enable and monitor buttons | Landed with `m5b-ui-recording` (UR-8; 3.1, 3.3, 3.5): Record on the transport bar, record enable on the header, the strip and the Inspector, monitor in the Inspector (the one place the mockup draws it). Rendered when the engine lists `features.recording` and the record methods (monitor: `features.monitoring` and the command `track.set_monitor`); absent otherwise, each box empty (a `.tbtn`'s, an `.msr`'s) |
| R / W automation buttons, Automation section, automation lanes | Landed with M6a's `m6a-ui-automation` (3.2, "Automation lanes"; 3.5). R, the section's head, the lanes and their arrow are rendered when the engine lists `features.automationLanes` and the command `automation.set_read`; W and the section's body also need `features.automationWritePasses` and the methods `automation.arm` and `automation.arm_state`. Absent otherwise, each box empty (an `.msr`'s, the section's `calc()` box `.inspector-hold.automation`); the arrow and the lanes keep no box, because the mockup draws none |
| Marker track | Hidden until `m5b-ui-markers` (E-8, `m5b-engine-markers`). From then on rendered when the engine lists `features.markers` and the marker commands; absent with its 20 px row empty otherwise |
| Fade handles, fade fields in the info line | Landed with `m5b-ui-fades` (the fade half of E-9, `m5b-engine-clip-fades`): shown when the engine lists `features.clipFades` and `clip.set_fade`; absent otherwise, no handle hit-testable and no box for the two fields, which end the info line |
| Time signature display | Hidden in phase 1, when the position display's tooltip said bars are computed as 4/4. Since `m5b-ui-signature` the display's Sig cell shows a read-only 4/4, read from the constant the bar maths uses, and the sentence (this version counts every project in 4/4) is its tooltip, no longer the position display's; editing it waits for E-10 |
| DSP load, LUFS | Hidden in phase 1 (E-13, in M5b: `m5b-engine-load-loudness`, `m5b-ui-meter`); the status bar shows xruns, which `engine.status` has. Since `m5b-ui-meter`: the DSP load shows when the engine lists `features.load`, the master's LUFS-S and the Meter tab when it lists `features.loudness`, each box empty otherwise (`--dsp-load-empty-w`, `--tab-meter-empty-w`, the master's empty `.panrow`) |
| Master fader and its buttons | The fader landed with `m5b-ui-inserts-master` (E-11): the mockup's `.ftrack` with its unity line and cap (`strip-master-fader`, `strip-master-cap`), the track fader's taper and modifiers, one `master.set_gain` per gesture on the `master:master` target, and the level beside the peak value in the readout. An engine without `features.masterGain`, the command `master.set_gain` or the gesture methods keeps the M5 master: a meter with a peak value, the fader column an empty box (P1-12). The master's M, its insert rack and its `e` stay hidden until M6c's `m6c-ui-master-channel` (3.4; 10.11) |
| Insert slots, `e` buttons, Routing and Sends sections, Notepad | Hidden in phase 1. Insert slots landed with `m5b-ui-inserts-master` from `plugin_slot` entities (the track strips' racks, the Inspector's Inserts section, the rack switch), each slot with its own bypass, `e` for the plugin's editor and Remove; an engine without `features.plugins`, `plugin.instantiate` or `plugin.registry` leaves the rack row an empty box, the Inspector's Inserts section its `calc()` box and the tab row without the switches; the `e` of a strip and of the Inspector arrives with `m5b-ui-editor-channel` and opens the Channel zone (3.4); the Routing and Sends sections landed with `m5b-ui-sends-buses` (groups, VCAs and link groups stay M6c; 10.11, 25): The Routing section (`inspector-routing`: head, In row, Out row) is rendered when either row can be: the In row with `features.recording` and `track.set_input`, the Out row with `features.buses` and `track.set_output`; a row that cannot be is an empty `.irow` box. With neither, the section is not in the DOM and its box is kept by a `shell.css` `calc()` of existing tokens (the 91 px `--hold-inspector-routing-h` carried, which is deleted). Without `features.sends` or `send.add` the Sends section is the shut empty box it is today. Without `features.buses` no bus strip, Routing or Sends switch, output selector, Out row, bus menu item or `mixer.bus.*` command is in the DOM or the menu; the In row stays. the Notepad landed with `m5b-ui-notepad` (UR-17; 3.4): rendered when `engine.capabilities` lists the command `track.set_notes`, absent otherwise with its `calc()` box empty (`.inspector-hold.notepad`) |
| Tools `2` and `4`–`9`; snap types other than Grid | Hidden until the owner of each lands (10.11). Tools `4` and `5` and the snap types Grid Relative, Events and Cursor: `m5b-ui-edit-more`. Tools `2`, `6`, `7` and `9` landed with M6a's `m6a-ui-tools` (3.2, "Tools"), each gated by what it sends: Range Selection by the commands `clip.trim`, `clip.place`, `clip.move` and `clip.remove`; Zoom by nothing (it changes the view only, so it is always rendered); Mute by `features.clipMute` and the command `clip.set_mute` (`m6a-engine-clip-mute`); Play by the methods `transport.play`, `transport.stop` and `transport.locate`, and disabled with the transport's reason while no audio device runs. A tool the engine does not allow is absent and its box is the empty `.tool-empty` box. Tool `8` landed with `m6a-ui-automation`, gated by `features.automationLanes` and the commands `automation.add_lane` and `automation.set_points`; `--hold-tool-8-w` is gone. Shuffle stays in phase 3. Tools `1` and `3` are in P1-8 |
| Editor tab, Media and Meter tabs | Hidden until phase 3 (in M5b: `m5b-ui-editor-channel`, `m5b-ui-media`, `m5b-ui-meter`). The Editor tab meant here is the lower zone's. The left zone's Editor tab (the second span of `inspector-tabs`, Cubase's editor Inspector) is not in the usable release: its box in `.z-foot` stays empty through M5b and it has no owner yet (10.11, 11; `docs/harness/follow-ups.md`) |
| Clip titles | The media's name (`media.name`, the imported file's base name, in the document since `m5b-engine-project-media`) and the media id when it has none, from P1-11 (`m5-ui-port-arrange-canvas`). The clip has no name of its own (the clip half of E-4) |
| Agent row, plan title and summary | Landed with `m5b-ui-plan-metadata` (E-7 and E-14, `m5b-engine-plan-metadata`). The agent row is shown when the engine lists `features.agents`, the plan's title and intent when it lists `features.planMetadata`; absent otherwise, with their three boxes empty (`.agent-row-empty`, `.plan-title-empty`, `.plan-intent-empty` in `shell.css`, sized by a `calc()` of existing tokens). The summary line is the count chips ("+1 track", "+1 clip", "1 move", "3 mix"), as the mockup draws them (P1-13; 10.7, 3). With the feature the audition banner, the toast and the history rows name a titled plan by its title; without it, or for a plan without a title, by its first step and "N steps", as in M5 |
| "Ask the agent" box | Hidden in phase 1; in M5b it hands a request to a connected MCP agent (`m5b-engine-agent-requests`, `m5b-ui-composer`; 4.4). Drawn when `engine.capabilities` lists `features.agentRequests` and the method `agent.request`; otherwise its box is empty, sized by a `shell.css` `calc()` of the shared rule's tokens (`--composer-send` + 2 x `--space-9q` + 2 x `--hairline` + `--space-2h`, the 54 px the mockup measures with the bottom margin). With no agent connected it is drawn disabled, its tooltip giving the reason |
| Track colours | Shown: assigned in the renderer from a stable hash of the track id until E-2 |

### 3.1 Transport

| Feature | Cubase convention | Status |
|---|---|---|
| Start / stop | `Space`; `Enter` (numpad) start; `Num 0` stop; laptop fallbacks `Shift+Enter` start and `Shift+0` stop (SIANN additions, `m5b-ui-keymap`) | P1-2; the fallbacks M5b (`m5b-ui-keymap`) |
| Go to project start | `Num .`; laptop fallback `,` (SIANN addition) | P1-2 |
| Position display, primary and secondary format | Bars+Beats, Seconds; `.` exchanges them; `Shift+P` types a position | P1-2. The time format is `hh:mm:ss.mmm` (`00:00:19.000`), as the mockup draws it (decided by the maintainer, 2026-11-15; P1-2 shipped `m:ss.mmm`, P1-10 changes the formatter). A typed time is read as `hh:mm:ss.mmm`, `m:ss.mmm` or seconds |
| Set the cursor | Click in the lower half of the ruler; `Shift+Alt`-click in the event display | P1-2 |
| Auto-scroll | `F`; page mode; suspended while editing | P1-2. Stationary cursor (`Alt+C`) in phase 3 |
| Locate selection start; next / previous clip | `L`; `N` / `B` | P1-8 |
| Tempo | `Shift+T` types it | Display P1-2, with two decimals (`120.00`) as the mockup draws it (decided by the maintainer, 2026-11-15; P1-2 shipped three, P1-10 changes the formatter). Editing M5b (`m5b-ui-keymap`; 10.11, 26): `Shift+T` (`transport.enterTempo`) opens a text field over the tempo cell, as `Shift+P` does over the position; `Enter` sends one `command.execute` with one `session.set_tempo` carrying the whole map in which only the point in force at the cursor has the typed tempo (one revision, undoable); `Escape` or leaving the field cancels. The field reads BPM with up to two decimals, 1.00 to 999.99 (the engine's range); other text marks the field invalid and sends nothing, and the engine's `invalid_tempo` is a refusal line. It stays enabled while a proposal is heard, as the tempo always has (4.5 C5), and is absent where the engine does not list the command `session.set_tempo` (3.0) |
| Time signature | `Shift+C` | Read-only 4/4 display in M5b (`m5b-ui-signature`); editing and the key E-10 |
| Locators and cycle | Section 3.2, "Ruler" | P1-7 on E-1 |
| Go to left / right locator | `Num 1` / `Num 2`; laptop fallback `Shift+1` / `Shift+2` | P1-7 |
| Set the left / right locator to the project cursor | `Ctrl+Num 1` / `Ctrl+Num 2`; laptop fallback `Ctrl+1` / `Ctrl+2` (Cubase's Set Marker 1 and 2, the locators; `m5b-ui-keymap`) | P1-7; the fallbacks M5b |
| Metronome | `C` | P1-7 on E-1; count-in with `m5b-ui-recording` (the record options panel, below) |
| Record, punch in / out, pre-roll | `Num *` and `Ctrl+Shift+R`; `I` / `O`; punch locked to the locators | M5b (`m5b-ui-recording`, on `m5b-engine-record` and `m5b-engine-punch-count-in`). The transport bar has Record (`transport-record`, the mockup's `.tbtn.rec`; lit while recording). Punch in and punch out (`I`, `O`), pre-roll and count-in with their bar counts (1 to 8) are in a record options panel opened from the Record button (its context menu, and the menu key with the button focused), an app-only part styled in `shell.css` on existing tokens, as the metronome's level is; each control shows the engine's state and sends `transport.set_punch`, `transport.set_preroll` or `transport.set_count_in`, and the Record button's tooltip names the options that are on. Record shows `recording` from `record.changed`; punch, pre-roll and count-in follow `transport.changed`; all are read from `engine.status` at connect and after a reconnect (10.11, 16 and 17) |
| Rewind / forward; nudge cursor | `Num -` / `Num +`; `Ctrl+Num -/+`; laptop fallbacks `-` / `=` and `Ctrl+-` / `Ctrl+=` (SIANN additions) | M5b (`m5b-ui-keymap`; 10.11, 26). Rewind and forward (`transport.rewind`, `transport.forward`) move the project cursor one bar back or on per key event, so the key's repeat winds; nudge cursor (`transport.nudgeCursorLeft`, `transport.nudgeCursorRight`) moves it one step of the snap grid (the grid type of the toolbar, Adapt to Zoom at the event display's zoom, whether snap is on or not). Both go through `transport.locate`, clamp at 0, work while playing, change no document revision and need a device as the other transport keys do. Fast rewind and fast forward (`Shift+Num -/+`) stay phase 3 |
| Markers, cycle markers | Marker track; `Insert` adds a position marker at the cursor; `Shift+3..9` and `Num 3..9` go to position markers 3 to 9 (`Shift+1` / `Shift+2` and `Num 1` / `Num 2` stay the locators, 3.6); `Shift+N` / `Shift+B` next / previous marker. The engine numbers markers from 1 per kind, so position markers 1 and 2 have no digit key and are reached with `Shift+N` / `Shift+B` | M5b (`m5b-ui-markers`) on E-8 |

### 3.2 Ruler, zoom and the event display

**Ruler** (`research/cubase.md` 1.4, 2.6, 8.2):

| Gesture | Result | Status |
|---|---|---|
| Click in the lower half | Set the project cursor | P1-2 |
| Drag vertically in the lower half | Zoom: down in, up out, around the pointer | P1-3 |
| Drag in the upper half | Draw the locator range | P1-7 |
| Click the locator range | Toggle cycle | P1-7 |
| Drag the range; drag an end | Move it; adjust it | P1-7 |
| `Ctrl`-click / `Alt`-click the upper half | Set the left / right locator | P1-7 |
| Right-click | Time format menu | Phase 3, with a Seconds ruler: the ruler draws Bars+Beats only (P1-3), so a format menu on it would change nothing it shows; P1-2 exchanges the position display's formats with `.` |

The locator range is shown as a band with L and R flags in the ruler and a tint over the tracks; it is light when cycle is on and grey when off. If the right locator is before the left with cycle on, Cubase skips the range; SIANN refuses that order in E-1's first version.

**Setting one locator (P1-7).** The locators entity is absent until the range is first set, and the engine refuses a pair that is not left < right (`invalid_locators`). So:

- With no locators set, setting the right locator (`Alt`-click in the upper half, `Ctrl+Num 2`) gives the range from 0 to that position. Setting the left one (`Ctrl`-click, `Ctrl+Num 1`) sends nothing, because there is no right end to pair it with.
- A click, key or drag that would not leave left < right sends nothing. The renderer never sends a command it knows the engine will refuse.
- Dragging an end stops one grid step (or one pixel, with snap off) before the other end; drawing a range of zero length sets nothing.

**Cycle, Loop Selection and no device (P1-7).**

- Loop Selection (`Alt+P`) sends, in order, `session.set_locators` for the selection, `transport.set_cycle {enabled: true}`, `transport.locate` to the left locator and `transport.play`: playback starts from the left locator, as in Cubase.
- Without an audio device `Alt+P` does nothing and sends nothing, as the cycle key does. Clicking the locator range, which toggles cycle, does nothing either; dragging the range or an end, and `Ctrl`-click and `Alt`-click, still edit the band, because `session.set_locators` needs no device. `P` (locators to the selection) works without a device for the same reason.
- The band's geometry takes the height of the ruler's upper half from one exported ruler constant, never from a literal: `m5-ui-tokens-spacing` changes `--ruler-h` from 32 px to 40 px (an 18 px locator half and a 22 px cursor half) in the same wave, and either may land first. Tests do not hard-code 16 or 18.
- The locator display is absent while the session has no locators; its cell stays empty at the width of `--display-locators-empty-w` (3.0).

**Zoom and scroll** (`research/cubase.md` 7.6, 8.1):

| Action | Convention | Status |
|---|---|---|
| Horizontal zoom | `H` in / `G` out; `Ctrl`+wheel at the pointer | P1-3. The Editor tab has its own horizontal zoom on `H` / `G` while the lower zone has the focus (`m5b-ui-editor-channel`) |
| Vertical zoom (track heights) | `Shift+H` / `Shift+G`; `Ctrl+Shift`+wheel | P1-3 |
| Zoom Full | `Shift+F` | P1-3 |
| Zoom to Selection; Zoom to Event | `Alt+S`; `Shift+E` | P1-8 |
| Zoom Tracks Exclusive | `Z` | Phase 3 |
| Vertical scroll; horizontal scroll | Wheel; `Shift`+wheel and trackpad horizontal | P1-3 |
| Zoom sliders and waveform zoom | Bottom-right of the event display | Slider P1-3; waveform zoom (`Alt+H` / `Alt+G`) phase 3 |

**Tools** (`research/cubase.md` 2.1). One active tool, chosen on the number row; `1` always returns to the arrow.

| Key | Tool | Status |
|---|---|---|
| `1` | Object Selection: select, move, resize. `Alt`-click splits, `Alt`-drag copies, `Ctrl`-drag constrains the axis, `Ctrl+Alt`-drag slips content | P1-8 (slip in phase 3) |
| `2` | Range Selection, with Delete Time, Cut Time, Insert Silence, Crop, Split Range | M6a (`m6a-ui-tools`; 10.11; "The Range Selection tool" below) |
| `3` | Split | P1-8 |
| `4` | Glue | M5b (`m5b-ui-edit-more`), for adjacent pieces of the same media; anything else needs parts. The joined clip keeps the first piece's fade in and takes the last piece's fade out. The command `edit.glue` joins each such run of the selection; Cubase gives it no key, so it is unbound and reached from the Glue tool and the Edit menu (3.6) |
| `5` | Erase | M5b (`m5b-ui-edit-more`) |
| `6` | Zoom | M6a (`m6a-ui-tools`) |
| `7` | Mute | M6a (`m6a-ui-tools`, on `clip.set_mute`: `m6a-engine-clip-mute`, the mute half of E-9) |
| `8` | Draw (automation points; "Automation lanes" below). Cubase's volume curve of a clip is not in M6a | M6a (`m6a-ui-automation`) |
| `9` | Play (audition from the click point) | M6a (`m6a-ui-tools`) |
| `F9` / `F10` | Previous / next tool | M6a (`m6a-ui-tools`; "Previous and next tool" below) |

**Automation lanes** (`m6a-ui-automation`; decided by Fable, delegated by the maintainer, in the plan phase of M6a's third wave). The mockup draws no lane, so what follows is the app's, on existing tokens.

- **Opening.** The arrow is an app-only button with the mockup's `chev` icon at the track header's lower-left corner, absolutely positioned so that no part of the mockup moves, with `aria-expanded`. It is rendered with `features.automationLanes`. Whether a track's lanes are open is kept per track, per session id, in `siann.layout.v1`.
- **Rows.** Open, the track's block grows by one lane row of `--track-h` per row, under the track's own lane, in the track list (a lane header) and in the event display (`laneTops` counts them): Volume and Pan always, then each lane that exists on one of the track's sends (`level`) and then on its plugin slots, in `sends` and chain order. A row without a lane entity is empty.
- **The lane header** is app-only (`shell.css`, existing tokens). It shows the parameter's name (a plugin slot's parameter by its id until the UI has a parameter list); its `title` is the name and the precision: sample-accurate for gain, pan and level (`features.automation.precision.builtin`) and for a slot whose instance reports `sampleAccurateParameters` in `engine.status`, block-accurate for any other slot (one with no instance in `engine.status` included). Without `features.automation.precision` the title is the name only.
- **The curve** is drawn by the content canvas from the document's points, under the segment rule of the architecture spec ("Automation", Lanes and evaluation: a hold before the first and after the last point). Gain and level are on the fader taper of 4.5 C7, from minus infinity to +6 dB; pan and a slot's normalized value are linear. A point is the 3.2 px disc `draw()` uses for a handle; a lane whose `read` is false is drawn at 45 %. Its colours come from `tokens.ts`.
- **Draw** (`tool.draw`, key `8`, `tool-8`, the mockup's `tool('pen',8)`) is rendered with `features.automationLanes` and the commands `automation.add_lane` and `automation.set_points`; in `F9` / `F10`'s order it stands between Mute and Play. A press on an open lane row adds a point at the frame under the pointer, snapped as an edit's frame is (`Ctrl` / `Cmd` without snap), with the value under the pointer clamped to the target's range as an integer, and a drag before the release moves it; a press on a point drags that point. Outside a lane row the tool does nothing.
- **Object Selection** on a lane row: a click selects a point (`Ctrl`-click toggles), a drag moves the selected points in time and value, a drag on a segment moves its two end points in value only, and `Delete` or `Backspace` removes the selected points.
- **Edits.** A point stays strictly between its neighbours (clamped one frame short) and at or after frame 0. Each release is one `command.execute`: `automation.set_points` with the lane's whole list or, on a row without a lane, `automation.add_lane {laneId, target, points, read: true}` with the id the engine derives for a write pass (`lane_` and the first 16 hex digits of the SHA-256 of `<ref>/<param>`, with `#<n>` on a clash; architecture spec, Write modes, item 8), so that a pass and a drawn point agree on the entity. One undo restores it. Removing the last point leaves the lane. The edit guard applies (4.5 C5).
- **Not in M6a** (`docs/harness/follow-ups.md`): lanes of buses and of the master have no row, because they have no track header; a plan's lane steps get no ghost; lanes on sends and slots are shown and edited but not created from the UI.

**Clip handles**, shown on hover or selection (`research/cubase.md` 2.3, 2.4, 8.3):

| Handle | Gesture | Status |
|---|---|---|
| Lower-left and lower-right corners | Resize; `Ctrl` disables snap | P1-8 (today's trim moves from the whole edge to the corners; the edge stays a 4 px target as well) |
| Upper-left and upper-right triangles | Drag sets the fade in / fade out length: the fade's end snaps to the grid, `Ctrl` disables snap, the two fades together never exceed the clip, one `clip.set_fade` on release (one revision; a release at the starting length sends nothing). A double-click on a fade handle or inside the fade's shaded area switches that side's curve between linear and equal power (one `clip.set_fade`, same length). Shown on the hovered and the selected clip, only when `features.clipFades` and the command `clip.set_fade` are listed. A side that has no fade takes the curve linear when a drag or a typed value gives it a length; a side that has one keeps its curve. On a side without a fade the double-click sends nothing. The fade handle's box (the triangle with the 4 px hit margin of the other handles) is hit before the 4 px edge and the body; the lower corners, the volume control and the repeat handle do not overlap it. Where the two fades meet, the handle nearer the pointer is taken. The handle is hit only with the Object Selection tool; a drag changes the dragged clip only, also when several are selected (10.11, 23) | M5b: `m5b-ui-fades` (UR-6) |
| Volume control at the bottom left | Hold to get a small fader; `Shift` fine; the change is shown in brackets | P1-8 (`clip.set_gain`) |
| Middle of the right border | Drag right to repeat copies: the count is the drag's distance in selection spans, rounded to the nearest whole span (half a span or more is one copy), and the release sends one `command.execute` of the copies (as `Ctrl+K`). Drawn and hit on the selected clips, as `draw()` draws it (a 3.2 px disc in `select` on the border, half way down below the title strip); on an unselected clip that point is the right edge's resize target | M5b (`m5b-ui-edit-more`) |

**How a fade is drawn** (`m5b-ui-fades`). The fade takes `draw()`'s colours and handle: the `bg-0-a550` shade between the curve and the clip's top edge below the title strip, a 1 px `select` line, and the 8 x 6 px `select` triangle at the fade's end on the title strip's lower edge. Its shape is not `draw()`'s decorative curve but the real gain curve of the architecture spec (`x` for linear, `sin(x*pi/2)` for equal power, mirrored for the fade out) at the fade's real length, and the waveform columns are scaled by that gain. A clip that is neither hovered nor selected draws the scaled waveform and the shade without handles.

**Marker track** (`m5b-ui-markers`; `research/cubase.md` 2.7, 7.2). `Alt`-click adds a position marker (snapped); `Ctrl`-drag on empty space draws a cycle marker; a drag moves a marker (snapped, `Ctrl` ignores snap, as for clip edges); dragging a cycle marker's edge resizes it (`marker.move` with `length`); a click selects a marker and `Delete` removes it; a double-click on the name renames it in place; a double-click elsewhere on a cycle marker sets the locators to it with one `session.set_locators`. Each is one `command.execute` and one revision. `Shift+3..9` address position markers only (numbers are unique per kind). `Shift+N` / `Shift+B` walk both kinds in position order: the position markers and the starts of the cycle markers, the nearest one after (or before) the project cursor. Cubase's `Ctrl+1..9`, `Shift+Num 1..9` and `Ctrl+M` are not in M5b.

How markers are drawn: a position marker takes `draw()`'s parameters (the 2 px flag bar, the 14 % tint, the label "N  name"), its tint running to the next position marker or to the end of the last clip. A position marker at or past the end of the last clip (and every one in a session without clips) draws its flag bar and label with no tint. The marker entity has no colour, so its colour is a track-palette token chosen by a stable hash of the marker id, the rule track colours follow until E-2. A cycle marker, which the mockup does not draw, is a tinted range over its own length with a bar at both ends and its name, drawn above the position tints. A ghost marker uses the `ai` tokens with its step number. The pixel result for `marker-track` is reported, not blocking (10.9), and `marker-track` joins `pixels.dynamic` only if the maintainer says so.

**Editing** (`research/cubase.md` 2.2, 2.3, 7.4):

| Operation | Convention | Status |
|---|---|---|
| Select; add; all; none | Click; `Shift`-click; `Ctrl+A`; `Ctrl+Shift+A` (Select None, `edit.selectNone`); a drag on empty space with the Object Selection tool draws a rubber band that selects every clip whose box it touches (edges included), `Shift` adding to the selection; arrow keys step | P1-8 single and `Shift`; rubber band and `Ctrl+Shift+A` M5b (`m5b-ui-edit-more`); arrow-key stepping phase 3 |
| Move, also across tracks | Drag; `Ctrl` constrains | P1-3 (exists); constrain P1-8 |
| Copy | `Alt`-drag | P1-8 (`clip.place`) |
| Duplicate | `Ctrl+D` | P1-8 |
| Repeat | `Ctrl+K`: a dialog asks for the count (1 to 99) and the selection is copied that many times, copy k shifted by k times the selection's span (the start of its earliest clip to the end of its latest), keeping tracks and offsets; one `command.execute` of `clip.place` (and `clip.set_fade` for a clip with fades) | M5b (`m5b-ui-edit-more`) |
| Split at Cursor | `Alt+X`: the selected clips, or every track under the cursor when nothing is selected | P1-8 |
| Delete | `Delete` or `Backspace` | P1-3 (exists) |
| Cut / copy / paste | `Ctrl+X/C/V` at the cursor; `Alt+V` at origin. Copy keeps the selected clips in an in-memory clipboard of the renderer (media, source start, length, volume, fades, track and offset from the earliest start); cut is copy and one `clip.remove` per clip. Paste places the clipboard with its relative positions and tracks: its earliest clip at the project cursor (`Ctrl+V`) or where it was copied from (`Alt+V`), one `command.execute` of `clip.place` and `clip.set_fade`. A clip whose track or media is gone is left out; nothing is sent when none remains. The clipboard is not the system's, and `Ctrl+C` / `Ctrl+V` in a text field keep their own meaning | M5b (`m5b-ui-edit-more`) |
| Nudge position and edges | `Ctrl+Left/Right`; `Alt+Left` start left, `Alt+Shift+Right` start right, `Alt+Shift+Left` end left, `Alt+Right` end right (the key-command table, 3.6). The step is one grid step at the selection's start (the grid type's, also with snap off). Position: `clip.move` of every selected clip, the whole selection stopping at the timeline's start. Start: `clip.trim` and `clip.move` together, the audio staying where it is, clamped at the media's start and the timeline's start and at one frame of length. End: `clip.trim`, clamped to the media's length and one frame. One `command.execute` for the selection | M5b (`m5b-ui-edit-more`) |
| Snap on / off | `J` | P1-8 |
| Snap type | Grid in P1-8; Grid Relative, Events and (Magnetic) Cursor in M5b (`m5b-ui-edit-more`); Shuffle in phase 3. Events is magnetic to the starts and ends of other clips and, from `m5b-ui-markers`, to position markers and the start and end of cycle markers. The snap type menu opens from the snap field's chevron, a right-click on the field, or `Down` / `Alt+Down` on the focused field; a click elsewhere on the field and `J` still turn snap on and off. The field's `<em>` names the type | |
| Grid type | Bar, Beat, Adapt to Zoom | P1-8 |
| Crossfade | `X` | E-9 |
| Mute clips | `Shift+M` / `Shift+U` / `Alt+M` | M6a (`m6a-ui-tools` on `m6a-engine-clip-mute`; "The Mute tool" below) |
| Rename | `F2` | E-4 |
| Undo / redo | `Ctrl+Z` / `Ctrl+Shift+Z` | P1-2 |
| Glue (tool `4`, `edit.glue`) | A click joins the clip with the next clip of its track when the two are adjacent (the next starts where it ends) pieces of the same media with continuous source positions (the next one's source start is this one's source start plus its length): one `command.execute` of `clip.remove` of the next piece and `clip.trim` of the first to the sum of the lengths, and `clip.set_fade` on the first when the pieces carry fades. The joined clip keeps the first piece's fade in and its volume, and takes the last piece's fade out (none when the last has none), so a split followed by a glue restores the clip. Anything else is refused with a toast naming why (no next clip, a gap or an overlap, other media, a source position that does not continue) and sends nothing. `Alt`-click joins every following piece of the run in one list. A click on a selected clip, with more than one selected, joins each run of the selection (`edit.glue`; singletons are left alone) | M5b (`m5b-ui-edit-more`) |
| Erase (tool `5`) | A click removes the clicked clip (one `clip.remove`) | M5b (`m5b-ui-edit-more`) |
| Edit history list | Edit > History | E-16 |
| Info line: show the selection's name (the clip's title, with its track's colour), start, end, length, offset, volume, fade in, fade out. Positions (start, end) read bar.beat.sixteenth.tick: bar, beat and sixteenth 1-based, the tick within the sixteenth 0 to 479 at 1920 ticks per quarter (`9.1.1.0`). Lengths and the offset read bars.beats.sixteenths.ticks counted from zero (`3.3.0.0`). The volume is dB with two decimals (`0.00 dB`). The fade fields read the fade length in whole milliseconds, `<n> ms` (frames * 1000 / sampleRate, rounded half up; `0 ms` for no fade), the same text in every locale, as the mockup's row reads (`Fade In 12 ms`); a typed value is milliseconds, with or without the `ms` suffix, and is converted to media frames, clamped so fade in + fade out never exceeds the clip's length. The fade fields follow the same rule as the other editable fields: `Enter` adds the primary clip's change to the same side of every selected clip, `Ctrl+Enter` sets each to the typed value; each clip's side is clamped to 0 up to its length less its other fade, which does not change; one `command.execute` with one `clip.set_fade` per clip that changes, nothing when the typed value equals the one shown or does not parse. Milliseconds become frames as `round(ms * sampleRate / 1000)` (10.11, 23). The top bar's position display keeps bar.beat.tick (3.1) | `Ctrl+I` toggles it | Read-only P1-3; the name field and the mockup's formats P1-11 (10.8, 2); editing of start, length, offset and volume M5b (`m5b-ui-edit-more`): a click on the value (or `Enter` on it) opens a text field in its `b.num` holding the value; `Enter` applies the typed value relatively to every selected clip (the primary clip's change, the typed value minus its value, added to each), `Ctrl+Enter` (`Cmd+Return` on macOS) absolutely (every selected clip set to the value), `Escape` or leaving the field cancels; one `command.execute`, nothing when nothing changes or the text does not parse. Start is a `clip.move` (the selection stopping at the timeline's start), length a `clip.trim` (one frame up to the media's end), offset a `clip.trim` of the source start (0 up to the media's length less the clip's), the clip staying where it is, and volume a `clip.set_gain` within -60 to +6 dB. A typed position may leave out trailing parts (`9` is `9.1.1.0`), and a volume may leave out `dB`. End stays read-only; the fade fields M5b (`m5b-ui-fades`) |
| Pool: the session's media by name; a click arms placing | `Ctrl+P`; the event display's context menu | P1-16 (`m5-ui-port-toolbar`), a window of its own that the resting window does not show (10.8, 1); the Media tab replaces it in `m5b-ui-media`, and `Ctrl+P` opens that tab |
| Open the editor in the lower zone | Double-click on a clip's body, or `Return` on a selected clip (2.1); both are `editor.open` (3.6), which shows the lower zone on its Editor tab ("The sample editor" below). The double-click is tested after the fade hit test: a double-click on a fade handle or inside a fade's shaded area keeps its fade meaning (`m5b-ui-fades`, which lands first: 10.11, 10), and only what is left, a hit on the body, opens the editor. The volume control, the corner handles, the 4 px edges and the repeat handle do not open it, and neither does a double-click with another tool than Object Selection or with a modifier held (`Alt`-click splits, `Shift` toggles the selection). The double-clicked clip becomes the only selected clip. With several clips selected (`Return`) the editor shows the primary one, the clip the info line reads | M5b (`m5b-ui-editor-channel`) |
| Drag tooltip with the new position and delta | — | P1-3 |
| Drop audio files from the OS | — | E-5 |

**Snap types** (`m5b-ui-edit-more`; `research/cubase.md` 2.5). Snap off, or `Ctrl` held while resizing, leaves every type alone.

- **Grid**: a frame snaps to the nearest line of the grid type (P1-8); a moved selection takes the delta that puts the dragged clip's start on a line.
- **Grid Relative**: a move keeps the dragged clip's offset from its grid line: the delta is a whole number of grid steps (in ticks, through the tempo map). A single frame (a resize, a split, a placement, a locator) snaps as Grid does.
- **Events**: magnetic to the starts and ends of the other clips on any track (the clips being dragged are not targets). A frame within the tolerance of the nearest such edge goes to it; outside the tolerance it stays where it is. A move tries the dragged clip's start, then its end.
- **Magnetic Cursor**: the same against the project cursor.

The tolerance is `SNAP_MAGNET_PX` (8 px) at the current zoom, in frames 8 times the frames per pixel. The snap type is a per-viewer setting of the layout store (`siann.layout.v1`, `snap.type`; an unknown value reads as Grid), as snap and the grid type are.

**The Range Selection tool** (tool `2`, `m6a-ui-tools`; `research/cubase.md` 2.1, 7.4). A drag on the lanes selects a range of time: from the frame under the press to the frame under the pointer, each snapped as an edit's single frame is (the toolbar's snap type and grid; `Ctrl`, `Cmd` on macOS, without snap), never before 0, over every track from the lane under the press to the lane under the pointer, contiguous in track order. A drag under `DRAG_THRESHOLD_PX`, or one that leaves a range of zero length, clears the range; so do `Escape`, choosing another tool and a session without the range's tracks (a removed track leaves the range, and a range without tracks is gone). The range is drawn on the overlay as the rubber band is (a `--select` outline over a 12 % `--select` fill) from its start to its end on its lanes, and drawing it sends nothing. The range is a selection of time, not of clips, and stays in place after an operation. Each operation is one `command.execute` of the existing clip commands (`clip.trim`, `clip.place`, `clip.move`, `clip.remove`, and `clip.set_fade` and `clip.set_mute` for the pieces), at the snapshot's revision: one revision, restored by one undo, and nothing is sent when no clip of the range's tracks changes. Only the audio-domain clips of the range's tracks change:

| Operation | Key (Cubase) | What it sends |
|---|---|---|
| Split Range (`edit.splitRange`) | `Shift+X` | Every clip that strictly crosses an edge of the range is split there, a clip over both edges into three pieces |
| Crop (`edit.crop`) | none (Cubase gives Crop Range no key; Edit > Crop) | Every clip that overlaps the range and reaches past it is trimmed to the range (`clip.trim`, with `clip.move` for a cut start); a clip wholly inside or wholly outside the range is left alone (Cubase's Crop Range) |
| Delete Time (`edit.deleteTime`) | `Shift+Backspace` | The range is taken out and the gap closed: a clip wholly inside is removed, a clip crossing an edge loses the part inside (a clip over both edges keeps its left part where it is and its right part becomes a new clip at the range's start), and every clip that starts at or after the range's end moves left by the range's length |
| Cut Time (`edit.cutTime`) | `Ctrl+Shift+X` | Delete Time's list; the parts inside the range go to the clipboard (Ctrl+C's, 3.2 "Editing"), their origin the range's start, so `Ctrl+V` pastes them |
| Insert Silence (`edit.insertSilence`) | `Ctrl+Shift+E` | A clip crossing the range's start is split there, and every clip that starts at or after the range's start (its right piece too) moves right by the range's length |

A piece takes the clip's source where it lies, its volume and its media. The piece that keeps a clip's start keeps its fade in and the piece that keeps its end keeps its fade out, each shortened to fit the piece (the fade in first, as `clip.trim` does); a piece that loses that end loses that fade (`"0"`). The first piece of a clip keeps the clip's id (`clip.trim`, and `clip.move` where it moves, then `clip.set_fade` for a side the trim's rule does not already leave right); every other piece is a new clip (`clip.place`, then `clip.set_fade` and, for a muted clip, `clip.set_mute {muted: true}`), as split does. The operations are structural: the edit guard holds them while a proposal is heard (4.5 C5); choosing the tool and drawing a range are not edits. The tool and the operations exist only where the engine lists `clip.trim`, `clip.place`, `clip.move` and `clip.remove` (3.0). Paste Time, Adjust Fades to Range and Play Selection Range stay phase 3.

**The Zoom tool** (tool `6`). A click on the lanes zooms in one step (`ZOOM_STEP`, as `H`) about the pointer, an `Alt`-click zooms out one step about it, and a horizontal drag zooms to the dragged frames (the box is drawn on the overlay while dragging, as the rubber band); a drag under `DRAG_THRESHOLD_PX` is a click. It changes the view only, as `H` and `G` do, and sends no request. It needs no engine method, so it is always rendered.

**The Mute tool** (tool `7`). A click toggles the clicked clip's mute. A drag sets every clip the pointer crosses to the state the first one took (the opposite of the first clip's state at the press); clips already in that state are left out, and the release sends one `command.execute` of `clip.set_mute` per clip that changes, nothing when none does. `Shift+M` mutes, `Shift+U` unmutes and `Alt+M` toggles each selected clip, one `command.execute` (Edit > Mute, Unmute, Toggle Mute). A muted clip is drawn at `CLIP_DIMMED_ALPHA`, the alpha `draw()` gives a clip of a muted track, on any track. The tool, the keys and the menu items exist where the engine lists `features.clipMute` and the command `clip.set_mute`; otherwise the tool's box is the empty `.tool-empty` box (3.0). They are structural: disabled with the edit guard's reason while a proposal is heard.

**The Play tool** (tool `9`). A press on a clip plays from the frame under the pointer: `transport.locate` there, then `transport.play`. The release, a cancelled pointer or the window losing focus sends `transport.stop` and then `transport.locate` back to where the project cursor was before the press. A press on empty space, while playing or recording, or while the previous press has not finished sends nothing. Rendered where the engine lists `transport.play`, `transport.stop` and `transport.locate`; with no audio device it is disabled and its tooltip gives the transport's reason (3.0), and a press sends nothing. It changes no document, so the edit guard does not hold it.

**Previous and next tool** (`F9`, `F10`; `tool.previous`, `tool.next`). The previous or the next tool in the toolbar's order (1 to 9) among those this engine renders and that are enabled now (the edit guard and the device as above), wrapping at both ends. `F10` is the key that opens the menu bar on Windows and Linux: the dispatcher prevents its default when it runs `tool.next`, so the menu bar does not open. No tool key fires from a text field: the dispatcher lets only the focus keys through there (3.6).

**The sample editor** (`m5b-ui-editor-channel`; the lower zone's Editor tab, UR-18). The tab shows one clip, the app's selected (primary) clip, the one the info line reads; with no clip selected its body is the catalog's line ("No clip selected") and nothing else, with no placeholder control (3.0). On the MixConsole tab the editor is not mounted. What it draws, top to bottom:

- **A ruler**, the event display's: the session's bars and beats through the tempo map. The editor's x is the session's frame, so the clip's range sits where the clip sits in the project, and the source is drawn from the clip's position less its source start.
- **The whole source's waveform**, not only the clip's part of it: one min/max column per device pixel from the engine's peak pyramid (`PeaksCache`, the level the event display's rule picks), in the track's colour.
- **The clip's range marked**: its two ends as 1 px `select` lines, and the source outside the range dimmed with the fades' shade (`bg-0-a550`).
- **A volume control**: `draw()`'s box at the range's lower left, with its value, as on the clip.

The first view fits the whole source across the width, with the event display's margin. `H` and `G` zoom it in and out about the range's centre (the view's nearest edge while the range is out of view) while the lower zone has the focus (3.6); the view is the editor's own, never the layout store's, and follows the clip when the clip moves.

| Gesture | Result |
|---|---|
| Drag an end of the range (4 px either side of it; the nearer end) | The event display's trim: `clip.trim` on the right end, `clip.trim` with `clip.move` on the left, with the same snap settings and types at the editor's zoom (Magnetic Cursor to the project cursor, read from the realtime playhead), `Ctrl` (`Cmd` on macOS) without snap, never before the timeline's start. The overlay shows where the end would land and the snap guide while snap applies |
| Drag the volume control vertically | `clip.set_gain`, as the clip's volume control on the event display; `Shift` fine. The overlay shows the gain the release would set |

A release is one `command.execute` with the revision the drag began on: one revision, restored by one undo. A release under the drag threshold, or one that changes nothing, sends nothing, and a click sends nothing. A press on the ruler or outside the range hits nothing. Every command goes through the capability rule (the engine lists the op) and the edit guard, as on the event display. The editor reads only the read model, the peak pyramid and the playhead, and adds no protocol request. How it is drawn: 5.2.

### 3.3 Track list

| Feature | Cubase convention | Status |
|---|---|---|
| Header: colour, number, name, M, S, gain and pan readout, mini meter | M and S cannot be removed | P1-3 |
| `M` / `S` act on the selected track | No modifier | P1-8 |
| Exclusive solo; Solo Defeat | `Ctrl`-click S; `Alt`-click S | Exclusive phase 3 (one `command.execute`); defeat E-17 |
| Rename | Double-click the name; `Return` confirms | P1-3 (`track.rename`) |
| Add track | `T`; `+` above the list; double-click empty space | P1-3 |
| Remove selected tracks | `Shift+Delete` | P1-8, with confirmation |
| Select / toggle / range-select tracks | Click / `Ctrl`-click / `Shift`-click | P1-8 |
| Reorder by drag | Green insertion line | E-3 |
| Height | Drag the lower border; `Ctrl` = all | P1-3 |
| Colour | Inherited by clips and channels; `Alt+Shift+C` | Assigned P1-3; chosen by the user with E-2 |
| Record enable, monitor | `R` | M5b (`m5b-ui-recording`). Record enable on the header, the strip and the Inspector (`track-N-record`, `strip-N-record`, `inspector-record`; `R` acts on the selected track); monitor in the Inspector (`inspector-monitor`), the one place the mockup draws it (10.11, 16) |
| Read / write automation; show lanes | R / W; arrow at the lower-left corner | M6a (`m6a-ui-automation`; 3.2, "Automation lanes"; 3.5) |
| Folder tracks, group channels | — | M6c |
| Visibility, type filter, find track | `Ctrl+F` | Phase 4, with virtualisation |

### 3.4 MixConsole

Strip order, top to bottom, as in Cubase (`research/cubase.md` 5.3): (insert rack) · pan · M S e · fader with meter · level and peak values · R W and record · name on the colour.

| Feature | Cubase convention | Status |
|---|---|---|
| Lower-zone MixConsole in track order | `Alt+F3` | P1-4 |
| Fader, -inf to +6 dB, finer near 0 dB | Volume Max defaults to +6 dB (confirmed in the Cubase manual) | P1-4 |
| Reset a control; fine adjust; type a value | `Ctrl`-click; `Shift`-drag; double-click the value | P1-4, for every value control in the app |
| Wheel over a control changes it | Subject to a preference | Phase 3, with the preference (every phase 1 value control sits in a zone that scrolls, where the wheel is off by default, and no preference UI exists yet) |
| Pan | Balance panner; `Ctrl`-click centres | P1-4 |
| Meter with peak hold; click the peak value to reset | Global Meter Settings | P1-4 |
| Clip indication | — | P1-4 |
| M, S shared with the track list | — | P1-4 |
| Master meter | — | P1-4 (the engine publishes `master`) |
| Master fader | — | E-11, in M5b (`m5b-engine-master`, `m5b-ui-inserts-master`) |
| Master mute, master insert rack, the master's `e` | — | M6c (`m6c-engine-master-channel`, `m6c-ui-master-channel`; 10.11) |
| Inspector, Track tab: name, colour, M, S, volume, pan | Left zone | P1-4, drawn with the strip's own controls; sections in phase 3 |
| Notepad: the track's notes | Inspector section | M5b (`m5b-engine-track-notes`, `m5b-ui-notepad`; UR-17) |
| Inserts: slots, bypass, open editor, add, remove | Racks; a slot's own `e` | M5b (`m5b-ui-inserts-master`) |
| Channel zone (the Channel tab); Channel Settings | `Ctrl+Alt+C`; `e` on a strip and in the Inspector | M5b (`m5b-ui-editor-channel`) |
| Sends, bus strips, output routing to a bus | — | M5b (`m5b-engine-buses-sends`, `m5b-ui-sends-buses`; UR-10) |
| Groups, VCA, link groups | — | M6c |
| MixConsole window | `F3` | Phase 5 |
| Mixer undo separate from edit undo | `Alt+Z` | Not planned: SIANN has one journal, and that is the point of it |
| Loudness, DSP load | — | E-13, in M5b (`m5b-ui-meter`) |

**The Notepad** (`m5b-ui-notepad`, UR-17; 10.11, 24) is the mockup's `sec('Notepad','')`, shut by default. Its head toggles it (a click, Enter or Space; `aria-expanded`), and whether it is open is kept in `siann.layout.v1`. Open, its body holds one text area with the selected track's notes; the mockup does not draw the open state, so it is built from the shared `.sec` and `.sec-b` rules with app-only `shell.css` rules on existing tokens, and no new token. Leaving the text area (a click elsewhere, Tab, Shift+Tab, F6, Shift+F6), or Mod+Enter (Ctrl+Enter; Cmd+Return on macOS), commits one `track.set_notes` for the track the draft belongs to (an emptied text sends `""`), and only when typing left the text different from what the area showed. Mod+Enter is handled by the text area itself, not by a preset binding, and then returns the focus to the left zone; it does not collide with `plans.primary` (3.6), because the dispatcher runs no command from a text field. Escape discards the draft and returns the focus to the zone. While the text area has the focus no command key other than the focus keys of 2.1 runs (typing `m` does not mute), and the keys of an input-method composition belong to the input method. A refusal (`invalid_notes`) keeps the draft and shows the refusal line. A change that arrives while a draft is dirty leaves the draft, and a line says the notes changed elsewhere; committing then overwrites that change as one revision, and Escape shows it. A clean area follows the document: the selection, other connections, undo and applied plans. Drafts are per track and in memory only, and a track's draft goes when the track leaves the document. The area shows stored CR LF (and a lone CR) as LF and sends LF. `track.set_notes` is structural for the edit guard (4.5 C5). On an engine that does not list the command `track.set_notes` the section is absent and its box stays empty (3.0).

Decided by Fable, delegated by the maintainer, 2026-11-18 (10.11), where the plan phase of M5b found a part of the strip with no backend or no defined behaviour:

- **`e` is Edit Channel Settings, and in SIANN that is the Channel zone.** The `e` of a track strip (`strip-N-edit`) selects that track and shows the Channel zone (2.1) on it; it is lit while the zone shows that track, and pressed again it hides the zone. The Inspector's `e` (`inspector-edit`) does the same for the selected track. It needs no engine method, so it is on every track strip and is never absent. It lands with `m5b-ui-editor-channel`. A plugin's editor is opened from its slot, which carries its own bypass, `e` and Remove (elements added to the mockup's slot; `m5b-ui-inserts-master`). A slot's `e` is lit after the `editorOpen` of the last `plugin.open_editor` / `plugin.close_editor` result: the engine has no event for a window closed from its title bar (`docs/harness/follow-ups.md`).
- **The master in M5b has a fader and a meter.** The master has gain only (architecture spec, "Gestures": the master has no pan or mute target), and a plugin slot belongs to a track or a bus. So the master's M, its insert rack, its `e` and the row of its buttons (`strip-master-mute`, `strip-master-inserts`, `strip-master-edit`, `strip-master-buttons`) stay absent with their boxes empty (3.0) through M5b, and belong to M6c: `m6c-engine-master-channel` adds `master.set_mute` and plugin slots on the master, `m6c-ui-master-channel` ports the parts. Criterion E of the usable release asks for the master fader, which `m5b-ui-inserts-master` lands.
- **The rack switches** (`mixer-racks`, at the right of the lower zone's tab row) choose what the rack row of the strips shows. `m5b-ui-inserts-master` lands the part with one switch, Inserts, which shows and hides the insert racks (kept in `siann.layout.v1`). `m5b-ui-sends-buses` adds Routing and Sends: the rack row then shows one rack at a time, the one whose switch is lit, so the strip keeps its seven rows and no shared rule or token changes. The Routing rack holds one `.slot`, the output selector, showing the name of the bus the track or bus outputs to, or the master's name; a press opens the list (the master, then the buses in `busOrder`; on a bus strip the other buses, every one of them offered: the engine refuses a loop with `routing_cycle`, shown as a refusal line at that selector and as the error's catalog text, and the selector keeps its value). The second position of the row is an empty box. The Inspector's Out row (`.irow` with `.pick`) is the same selector for the selected track. Pressing a lit switch turns it off and the rack row is then the empty box; pressing another lights it alone. `siann.layout.v1` keeps `racks.shown: "routing" | "inserts" | "sends" | null`; a stored `racks.inserts` true or false reads as `"inserts"` or `null`. A switch is rendered only where its rack can be (Routing: `features.buses` and `track.set_output`; Sends: `features.sends` and `send.add`; Inserts as today). Stacked racks would need a change to `lower-zone.css` and `tokens.css`, which is the maintainer's. "Narrow" and the menu the mockup draws beside the switches have no behaviour defined (the strip width of 2.3 has no narrow layout yet), so neither is rendered; they are in `docs/harness/follow-ups.md`.
- **A bus strip** has the track strip's controls. Where `features.automationWritePasses` is listed, its pan is a gesture on `{ref: bus:<id>, param: pan}` as a track's (it sounds while it is dragged, one revision at its end; `m6a-ui-automation`); otherwise it is one `bus.set_pan` at the release, because an engine from before M6a takes only `gain` on a bus as a gesture. Adding and removing a bus are the commands `mixer.bus.add` and `mixer.bus.remove`, unbound and in the application menu (3.6). A press on a bus strip outside its controls selects the bus: app state beside the track selection, which it does not change (the Inspector keeps showing the selected track); the selected bus strip carries `.sel` and `aria-selected`, and selecting a track, or Escape with the lower zone focused, clears it. `mixer.bus.remove` acts on the selected bus and is disabled in the application menu while none is selected. A bus is renamed by a double-click on its strip's name tag (Enter commits one `bus.rename`, Escape cancels, an empty or unchanged name sends nothing), the rules of the track header's rename. `mixer.bus.add` sends one `bus.add` named "Bus N" (the catalog's word, N the lowest free number). A bus strip's colour is the palette entry of its id, as a track's (timeline/track-colour.ts); its record and `e` boxes stay empty; its R and W are `m6a-ui-automation`'s (3.5), in the mockup's `.btns` automation row with the record box left empty, and the master's automation row holds R and W only, as the mockup's `strip-master-automation` does (its two spans carry no `data-part` id, so the app's two buttons carry none either); its Sends rack is an empty box (a send goes from a track). Bus strips stand after the track strips, in `busOrder`, then the ghost strips of a plan under review, then the master; a bus meters under `bus:<id>`. Removing a bus that has sends or routed tracks or buses asks first in the confirmation dialog, naming the tracks whose sends go and the tracks and buses rerouted to the master; one `bus.remove` is one revision, and one undo restores the bus, its sends and the routing (10.11, 25).
- **The Sends section and the send slot** (`inspector-sends`, `m5b-ui-sends-buses`; 10.11, 25). The Sends section is `sec('Sends', body, count)` with a body whenever `features.sends` and `send.add` are listed: one `.islot` per send of the selected track in `sends` order, then one `.islot.empty` "+ Add send", the count at the right of the head; it is therefore open where the mockup draws it shut, a difference the fidelity report shows and the side-by-side screenshot notes (the gate is `report`). A send slot, in the rack (`.slot`) and in the Inspector (`.islot`), is the insert slot's markup with app-only elements on the `shell.css` rules the insert slot already has (`.slot-btn` / `.islot-btn`, `.slot-name` / `.islot-name`; no shared rule or token changes): an on button (`send.set_enabled`, `aria-pressed`), the target bus's name, which is the level control (a horizontal drag is one gesture on `{ref: send:<id>, param: level}` and one revision, Shift fine, Ctrl-click 0 dB, a double-click types a value, arrow keys step, the value in its tooltip and `aria-valuetext`), a pre/post switch (`send.set_pre`, reading PRE or POST), and Remove (`send.remove`). The empty slot opens a list of the buses in `busOrder` (the plugin picker's popup without the search field) and sends one `send.add` post-fader at 0 dB; with no bus it is `aria-disabled` with the reason. The strip's sends rack follows the insert rack's two-slot rule (3.4). In a strip's 80 px slot the four controls do not fit beside a usable level, so the level keeps the room: hover or focus shows on and Remove beside the bus name, and PRE / POST shows there only while it holds the keyboard focus (it stays in the tab order; the Inspector's slot always shows it); a pre-fader send's name is set in italics and the slot's tooltip names PRE or POST (`shell.css`, `.send-slot`; the review of the feature's first round found the level squeezed to nothing while the slot was hovered).
- **The Inspector's Routing section** (`inspector-routing`) is ported by `m5b-ui-sends-buses`, which depends on `m5b-ui-recording`: its In row hosts the input selector that feature lands, and is empty when `features.recording` is not listed. Until the section lands, `m5b-ui-recording` renders that In row alone, with the mockup's `.irow` markup, at its place inside the box held for the section; the section's head, its Out row and its `data-part` id arrive with `m5b-ui-sends-buses`, which ported them (10.11, 25): `sec('Routing', ...)` with its two `.irow` rows, each a label and a `.pick`; the Out row is the output selector of the Routing rack for the selected track.
- **A lit `e`** (second round, 10.11, 11) is the class `on` and `aria-pressed="true"`. The shared rules have `.msr.m.on`, `.s.on`, `.r.on` and `.rd.on` and no `.msr.e.on`, and the mockup never draws `e` lit, so its look is an app-only rule `.msr.e.on` in `shell.css` on existing tokens (background `--bg-5`, colour `--tx-1`, border `--tx-3`); no shared rule and no token is added. A bus strip gets no `e` in M5b: the Channel zone shows a track, so that box stays empty.
- **The Channel zone with no track selected** is shown empty, without a placeholder, as Cubase's Channel tab is. The strip in the zone does not carry `data-part-item="strip"`, so the MixConsole's `strip-N` numbering (10.3) does not shift while the zone is open. The mockup draws neither the zone's content nor the Editor tab's: both are built from the shared rules and existing tokens, with app-only rules in `shell.css` and no new token.
- **The rack row of a strip holds two slots,** as the mockup draws it (second round, 10.11, 12): `--strip-inserts-h` is 34 px and a `.slot` 14 px. With fewer than two inserts the remaining positions are empty `+` slots (the mockup's `.slot.empty`). With two or more the rack lists every slot in signal order followed by one empty slot and scrolls vertically inside its row: by the wheel, and a focused slot scrolls into view; no scrollbar is drawn. That is one `shell.css` rule on the strip's rack; no shared rule or token changes. Every empty slot inserts at the end of the chain. The Inspector's Inserts section lists every slot without a limit, then one `.islot.empty`. A rack that grows with the chain would need `lower-zone.css` and `tokens.css`, which are the maintainer's.

### 3.5 Automation, recording, plugins

- **Automation (M6a):** R and W on the header and strip, W red when armed; a lane opens from the arrow at the header's lower-left corner; points and segments edited with tools `1` and `8`. Every channel has them, bus strips and the master included. R is the document's (a lane's `read`), so undo and applied plans move it; W is the engine's arm state, which they do not move and which is off after a session is reopened. The write mode is Write, Touch or Latch, with Trim as a modifier of Touch and Latch, chosen in the Inspector's Automation section (architecture spec, "Automation", Write modes; decided by Fable, delegated by the maintainer, 2026-12-05). Cross-Over and an automation panel are not in M6a, and `F6` stays `focus.nextZone` (3.6).
  - **R** is lit while a lane on one of the channel's targets reads. A press on a lit R sends one `command.execute` holding one `automation.set_read {read: false}` per reading lane on the channel's targets; on an unlit R, one `{read: true}` per lane on them (one revision either way). On a channel with no lane on its targets R is `aria-disabled` with the reason (3.0: it works in this build, not in this state). R is rendered with `features.automationLanes` and the command `automation.set_read`, and is under the edit guard (4.5 C5).
  - **W.** The write mode (Write, Touch, Latch) and Trim are one app-wide choice held in memory, Touch without Trim at each launch. A press on an unlit W sends one `automation.arm` for the channel's targets with that mode and trim; on a lit W (any of its targets armed, by any connection) one `automation.arm {mode: "off"}` for them. W is the engine's arm state and commits nothing, so the edit guard does not hold it.
  - **The look of a lit W** is the class `on` and `aria-pressed`. The shared rules light M, S, record and read only, so it is an app-only `shell.css` rule on the existing tokens `--rec`, `--rec-line` and `--rec-ink`, selected without a new class: `[data-part$="-write"].on`, `[data-part-of="write"].on` and the master's second button inside `strip-master-automation`. No shared rule and no token is added.
  - **The Inspector's Automation section** is the mockup's `sec('Automation','',L('Read'))`: its head shows Read or Off at its right (the selected track's R) and toggles like the Notepad's (shut by default, kept in `siann.layout.v1`). The mockup does not draw its body: it is built from the shared `.sec-b`, `.irow` and `.pick` rules with app-only `shell.css` rules on existing tokens and holds the mode selector and a Trim switch. They show the selected track's armed mode and trim while it is armed, else the app's choice. A change sets the app's choice and, when the selected track is armed, re-arms its targets with one `automation.arm`; other armed channels keep theirs. Trim is `aria-disabled` with the reason while the mode is Write, and choosing Write clears it. Without `features.automationWritePasses` the section has its head only.
  - **Refusals.** A refused `automation.arm` (`too_many_armed`, `not_found`, `not_supported`) and an `automation.pass_ended` with `committed: null` raise a toast with the error's catalog text.
  - **The control during a pass.** While a write pass is open on a target the control shows the pass's value: when `gesture.end` answers `writing: true` the overlay stays until `automation.pass_ended` for that target (or an `automation.armed` without it) arrives. A fader does not otherwise move with a reading lane in M6a (`docs/harness/follow-ups.md`).
- **Recording (M5b, `m5b-ui-recording`; M6b's `m6b-ui-loop-record` makes these parts right for a loop recording and adds none; takes in lanes and choosing a take are `m6b-ui-take-lanes`, drawn by `2026-12-20-siann-ux-review/arrange/mockup.html`, section `takes-a`):** record enable on the header, the strip and the Inspector, monitor in the Inspector, and the input selector as the In row of the Inspector's Routing section; a growing red clip with a live waveform; punch at the locators; pre-roll and count-in. While recording, the shell holds `powerSaveBlocker('prevent-app-suspension')` [E3].
  - Loop recording (`m6b-ui-loop-record`, M6b; decided by Fable, delegated by the maintainer, 2026-12-20): the red clip is the running pass (from the left locator after the first wrap); after the commit a track's unmuted clips are drawn over its muted ones and hit-tested in that order; while the record state says `committing`, Record is disabled with the reason.
  - Takes in lanes (`m6b-ui-take-lanes`; decided by the maintainer, 2026-12-20, UX review 11A): each pass is a lane below its track with its number, its time and "選用" (Use). A click on the lane or on Use chooses the whole take; the chosen one is bright, the others dim; Up and Down move the choice. The lanes open once by themselves when a loop recording ends, and the "4 次" (4 takes) button in the header closes and opens them. Closed, the clip's title names the take and opens a menu that changes it. "只保留選用的" (Keep the chosen one) and "拆成音軌" (Takes to tracks) are below the lanes. The listen button in the mockup is left out until the engine can play a take without changing the document.
  - Record enable is a `.msr.r` (lit `on` and `aria-pressed` while armed) that sends one `record.arm`; arming is engine state, read from `record.changed` and from `engine.status` at connect. It is disabled with the reason while recording (the engine answers `invalid_state`) and, aria-disabled with the reason, on a track without an input or with no input open.
  - Monitor is the Inspector's `.msr` with the mockup's `mon` icon. A click sends one `track.set_monitor`: `off` to `input`, `input` or `auto` to `off`. It is lit (`on`, `aria-pressed`) while the mode is not `off`, its tooltip names the mode (so an `auto` set by a plan or another connection shows), and it is rendered only with `features.monitoring` and the command `track.set_monitor`. Its lit look is an app-only rule `.i-btns > [data-part="inspector-monitor"].on` in `shell.css` on existing tokens (`shell.css` names no `.msr` selector, and the button keeps the mockup's class list, so the rule takes the button's `data-part`). A way to choose `auto` in the UI is a follow-up (`docs/harness/follow-ups.md`).
  - The input selector lists the open input's channels (`engine.status` `device.input.channels`) as mono ports and stereo pairs and sends one `track.set_input {port, channels}` (or `null`); a track input beyond the open input is shown as unavailable. It is disabled while the track records (`track_recording`).
  - The red clip starts at the take's `startFrame` (null during a count-in and until the first captured frame, so nothing is drawn before it) and ends at the playhead, drawn by the event display's overlay from the record state, the playhead clock and the input meter (`input:<trackId>`) at display rate, with no React commit per frame. The committed clip (`clp_<takeId>`, one revision) replaces it on `session.changed`. An early end (`endedBy` `overflow`, `disk`, `device`) raises a toast with its reason.
  - The meters of armed tracks (header and strip) read `input:<trackId>` while the legend has it.
  - Pending takes (`pendingTakes` of the auth reply and of `session.sync`) are listed in a dialog with Keep (`record.recover_take {accept: true}`, one revision) and Discard (`accept: false`) per take.
- **Plugin windows:** native editors stay engine-owned windows. The UI's part is the insert slot and later the generic parameter list.

### 3.6 Key commands: one layer, presets on top

Every command has an id (`transport.cycle`, `edit.splitAtCursor`, `zone.left.toggle`). A preset is a table from keys to command ids; menus, tooltips and the future key-command editor read the same table. Tool modifiers (`Alt` = copy, `Ctrl` = constrain) are a second small table, as in Cubase's Tool Modifiers page. The dispatcher sends a key to the focused zone first, then to the window.

- **"Cubase" is the default preset.** Its bindings are the ones in this section and in `research/cubase.md` section 7.
- **SIANN additions**, all on keys Cubase leaves free, and the zone-scoped rows that give a Cubase key a second meaning in one zone:

| Command | Key | Why |
|---|---|---|
| Go to project start | `,` | Laptop fallback for `Num .` |
| Cycle on / off | `/` | Laptop fallback for `Num /` |
| Go to left / right locator | `Shift+1` / `Shift+2` | Laptop fallback for `Num 1` / `Num 2` (Cubase's markers 1 and 2) |
| Record | `Ctrl+Shift+R` | Laptop fallback for `Num *` (M6b) |
| Show Plans | `Ctrl+Alt+P` | |
| Hear the other side while auditioning | `Shift+A` | |
| Run the selected plan's primary action (Approve N of M, Apply or Merge: 4.5 C4) | `Ctrl+Return` (`Mod+Enter` in the preset: `Cmd+Return` on macOS), with the right zone focused | Bound by `m5b-ui-audition`, with `Shift+A`. The `⏎` the mockup draws on the primary button stands for this key; the button shows it once the key is bound (3.0) |
| Show / hide ghosts | `Ctrl+Alt+G` | |
| New Project, Open, Save | `Ctrl+N`, `Ctrl+O`, `Ctrl+S` (`project.new`, `project.open`, `project.save`; Cubase's own keys, window scope, `m5b-ui-project`) | Shown as the File menu's accelerators, never registered there |
| MixConsole | `F3` shows the lower zone until the window exists | |
| Start / Stop | `Shift+Enter` / `Shift+0` (`transport.start`, `transport.stop`; `m5b-ui-keymap`) | Laptop fallbacks for numpad `Enter` and `Num 0`; `Shift` and the digit mirror `Num 0`, as `Shift+1` / `Shift+2` mirror `Num 1` / `Num 2`. `Shift+Enter` stays a line break in a text field (the dispatcher leaves text fields their keys) |
| Set left / right locator to the cursor | `Ctrl+1` / `Ctrl+2` (`transport.setLeftLocator`, `transport.setRightLocator`; `m5b-ui-keymap`) | Laptop fallbacks for `Ctrl+Num 1` / `Ctrl+Num 2`. Cubase's Set Marker 1 and 2, whose markers 1 and 2 are the locators: listed as a difference in the audit, as `Shift+1` / `Shift+2` are |
| Rewind / Forward | `-` / `=` (`transport.rewind`, `transport.forward`; `m5b-ui-keymap`) | Laptop fallbacks for `Num -` / `Num +`, on the keys that carry them on the main block |
| Nudge cursor left / right | `Ctrl+-` / `Ctrl+=` (`transport.nudgeCursorLeft`, `transport.nudgeCursorRight`; `m5b-ui-keymap`) | Laptop fallbacks for `Ctrl+Num -` / `Ctrl+Num +`. The key is always taken where the engine lists `transport.locate` (it does nothing without a device), so a browser tab (5.8) never zooms on it |
| Sample editor zoom in / out | `H` / `G` (`view.zoomIn` / `view.zoomOut`) in the lower zone's scope (`m5b-ui-editor-channel`) | The event display's own keys, bound a second time in the lower zone's scope: while the lower zone has the focus they zoom the sample editor of the Editor tab (3.2), and on the MixConsole tab, where the editor is not mounted, they decline. The project zone's `H` / `G` are unchanged |

- **The zones' and the editor's commands** (`m5b-ui-editor-channel`; 2.1), window scope: `zone.channel.toggle` (`Ctrl+Alt+C`, and the Channel zone button) shows and hides the Channel zone; `zone.tab.next` and `zone.tab.prev` (`Ctrl+Alt+Right` / `Ctrl+Alt+Left`) step to the focused zone's next and previous tab, wrapping, and do nothing in a zone with one tab; `editor.open` shows the lower zone on its Editor tab with the selected clip, and does nothing with no clip selected. `editor.open` has no row of its own in the preset: it is reached from a double-click on a clip's body (3.2) and from `Return` on the project zone with a clip selected, through `focus.enterZone` (the focus keys below). Numpad `Enter` stays `transport.start`.
- **Not copied from Cubase:** `Home` / `End` selecting the top and bottom track stays, but `F2` means only "rename" (there is no transport panel), and the nudge-edge keys follow the key-command table, not the manual's conflicting range page: `Alt+Left` moves the start left, `Alt+Shift+Right` the start right, `Alt+Shift+Left` the end left and `Alt+Right` the end right.
- **Commands without a key.** A command Cubase gives no default key stays unbound in the preset and is reached from its tool or from the application menu, whose items `m5b-ui-keymap` completes: Studio Setup (`studio.setup`) and the ten Open Recent entries (`project.openRecent.1` to `project.openRecent.10`), menu-only, `m5b-ui-project`; Glue (`edit.glue`, `m5b-ui-edit-more`, Edit > Glue), Add Bus and Remove Bus (`mixer.bus.add`, `mixer.bus.remove`, `m5b-ui-sends-buses`, Project > Add Bus and Remove Bus since `m5b-ui-keymap` completed the menus; they were in the Studio menu until then), Key Commands (`help.keyCommands`, Help > Key Commands), Crop (`edit.crop`, `m6a-ui-tools`, Edit > Crop: Cubase gives Crop Range no default key). The key-command audit forbids taking a key Cubase gives to another command, unless the audit lists the difference (below).
- **The rest of the toolbox** (`m6a-ui-tools`; 3.2, "Tools"), all in the project zone's scope, on Cubase's keys: `tool.range` (`2`), `tool.zoom` (`6`), `tool.mute` (`7`), `tool.play` (`9`), `tool.previous` (`F9`), `tool.next` (`F10`); `edit.muteClips` (`Shift+M`), `edit.unmuteClips` (`Shift+U`), `edit.toggleMuteClips` (`Alt+M`); `edit.splitRange` (`Shift+X`), `edit.cutTime` (`Ctrl+Shift+X`), `edit.deleteTime` (`Shift+Backspace`), `edit.insertSilence` (`Ctrl+Shift+E`), and `edit.crop`, unbound. Each exists only where its tool's capabilities are listed (3.0, 3.2). The range operations and the three mute commands are structural: while a proposal is heard (4.5 C5) their keys decline and their menu items are disabled with the guard's reason; the tool keys, Zoom and Play are not. A range operation with no range, and a mute command with no clip selected, does nothing and leaves the key its default.
- **The Draw tool** (`m6a-ui-automation`; 3.2, "Automation lanes"): `tool.draw` (`8`, Cubase's key), in the project zone's scope, where its capabilities are listed; `F9` and `F10` step over it between Mute and Play. A point is removed with `edit.delete`, which takes the selected automation points before the selected clips. R, W and their Alt keys for every track stay without a key in M6a (the audit lists them as `no-backend`).
- **The application menu** (`m5b-ui-keymap`; 10.11, 26). The renderer builds the menu's model (`shell/app-menu.ts`) and the shell turns it into Electron's native menu (`app/src/main/menu.ts`). Seven menus, in this order, each label from the three catalogs; every item carries its command id, shows the chord the preset binds to that command (the window's binding first, then the zone's) as its accelerator and never registers it, and runs through the `CommandRegistry` the same handler the key runs, in the scope of its preset binding (an unbound command in the scope that registers it: `edit.glue` in the project zone's). An item is in the model only where its command can run on this engine (3.0), and a structural item is disabled with the edit guard's reason in its label while a proposal is heard (4.5 C5).
  - **File:** New Project, Open, Open Recent (the ten entries), Save; then the platform's Close (macOS) or Quit, a role item with the catalog's label.
  - **Edit:** Undo, Redo; Cut, Copy, Paste, Paste at Origin, Delete; Duplicate, Repeat, Split at Cursor, Glue; Split Range, Crop, Delete Time, Cut Time, Insert Silence (`m6a-ui-tools`); Mute, Unmute, Toggle Mute (`m6a-ui-tools`, the selected clips); Select All, Select None. Undo, Redo, Cut, Copy, Paste and Select All act on a text field instead while one has the focus: the renderer tells the shell, and the shell calls the web contents' own `undo()`, `redo()`, `cut()`, `copy()`, `paste()` or `selectAll()` for the click (the Edit menu carries no roles, and macOS's text fields need these items).
  - **Project:** Add Track, Remove Selected Tracks; Add Bus, Remove Bus; Add Marker; Media.
  - **Transport:** Start/Stop, Start, Stop, Record; Cycle, Metronome; Go to Project Start, Go to Left Locator, Go to Right Locator, Set Left Locator, Set Right Locator, Locators to Selection; Rewind, Forward; Enter Position, Enter Tempo; Punch In, Punch Out.
  - **Studio:** Studio Setup, MixConsole.
  - **Window:** Left Zone, Lower Zone, Right Zone, Channel Zone, Plans, Show / Hide Ghosts; then the platform's Minimize, a role item with the catalog's label. A View menu (reload, devtools) is added under `SIANN_SHELL_DEVTOOLS=1` only.
  - **Help:** Key Commands (`help.keyCommands`, no key).
- **Tooltips read the same table.** A control whose action is a bound command shows its key in its tooltip after the label (`tipWithKey`: "Stop (Num 0)", "停止（Num 0）"), the key written for the platform by `formatChord` (`Ctrl+Alt+L` on Windows and Linux, `⌘⌥L` on macOS; numpad keys as `Num 0`, `Num -`). No menu, tooltip, `kbd` or catalog string writes a key itself: catalog strings that name a key take it as a `{key}` placeholder. A unit test (`key-literals`) fails on a key literal in the renderer or the shell outside the preset, the tool modifiers and the formatter's name table.
- **The key-command audit** (`m5b-ui-keymap`; acceptance 1). `app/test/unit/support/cubase-reference.ts`, test data outside the code under test, transcribes `research/cubase.md` section 7: one row per default Windows key, with its section, Cubase's command, the key as the research writes it and the chord in the preset's notation, and either the SIANN command id the preset binds to that chord or a reason. The reasons are: **no backend yet** (`no-backend`, naming the ticket or milestone that brings it: an engine ticket `E-n`, a feature id such as `m6a-ui-automation`, or a milestone or phase such as M6a, M6b, M6c, phase 3, phase 5), **not planned** (`not-planned`: a Cubase window or workflow SIANN does not copy, 9.3) and **replaced by a SIANN addition** (`siann-addition`, naming the row of the table above that takes the key). A second list, `DIFFERENCES`, names each preset chord that Cubase gives to another command (`Shift+1` / `Shift+2` and `Ctrl+1` / `Ctrl+2`, the locators on Cubase's markers 1 and 2; `F3`, the lower zone's MixConsole until the window exists; `F6`, zone focus on Cubase's Automation panel; `Ctrl+P`, the Media tab that replaced the Pool; `Return`, the focus key that also opens the editor). The audit test fails on a row whose chord the preset binds to another command without a reason, on a `no-backend` reason that names no ticket or milestone, and on a preset chord that matches a row of another command and is not in `DIFFERENCES`; a guard test parses section 7 of the research file and fails when the keys it writes per subsection differ from the transcription's.
- **The Key Commands list** (`m5b-ui-keymap`; acceptance 6; tour state 39). Help > Key Commands opens a modal dialog on the shell's dialog rules (`shell.css`, existing tokens only): a search field, then every command of `COMMAND_IDS` once, grouped by category (Transport, Markers, Tools, Edit, Track, Zoom, Navigate, Zones and windows, File, Plans), each row the command's name from the catalogs (`command.<id>`) and its keys from the preset formatted for the platform, in scope order; a command without a key shows an empty key cell. The search matches a command's name or a key, in the current language and in the key's written form. The list is read-only: no row takes focus to rebind, and rebinding stays the key-command editor of phase 3. `Escape` closes it.
- **"Logic" preset, later.** A second table, not a hybrid, because the two sets collide. The conflicts found in `research/logic.md` section 9.1:
  1. Tools: one active tool on number keys (Cubase) against two concurrent tools chosen from a pop-up on `T` (Logic).
  2. Bare number keys: tools (Cubase) against screensets (Logic).
  3. Single letters: Cubase spends them on edit commands (`S` solo, `M` mute, `G`/`H` zoom, `X` crossfade); Logic on window toggles (`X` mixer, `E` editor, `I` inspector, `B` browser).
  4. Split and repeat: `Alt+X`, `Ctrl+D`, `Ctrl+K` against `Cmd-T`, `Cmd-R`, `Cmd-J`; Logic's `K` is the metronome.
  5. Return to zero and cycle: numpad `.` and `/` against `Return` and `C`; Cubase's `C` is the metronome.
  6. The lower pane: tabs (Cubase) against one shared slot (Logic).
  7. Inspector: a stack of sections against two channel strips that follow the signal.
  8. Folders: folder track plus group channel plus VCA against folder stack and summing stack.
  9. Comping: lanes and a Comp tool against take folders with Quick Swipe.
  10. Playlists: Track Versions against track alternatives.
  11. Automation: flat modes against modes plus Trim and Relative modifiers.
  12. Fader ceiling: +6 dB in both; no conflict.
  13. Snap: Shuffle is a snap type in Cubase and a drag mode in Logic; Logic's Smart snap follows zoom.
  14. Right-click: context menu with an optional toolbox against a shortcut menu or a third tool.

  Items 1 to 5 are pure key bindings and are what the preset changes. Items 6 to 11 are behaviour; SIANN follows Cubase there and a preset does not change them.
- A key-command editor (rebind, search, export) is phase 3; the table makes it a view, not a rewrite.
- **Focus keys** (2.1) are rows of the same table in the window scope: `Tab` / `Shift+Tab` (`focus.next` / `focus.prev`), `F6` / `Shift+F6` (`focus.nextZone` / `focus.prevZone`), `Enter` (`focus.enterZone`, on a zone only; in the project zone with a clip selected the key is `editor.open` instead, 2.1) and `Escape` (`focus.zoneRoot`, from a control only). They run before any element's own key handler, and where they do not apply (`Tab` in the top bar, `Enter` on a button) the key keeps its default. They are the only keys that act while a text field has focus, as the platform's own `Tab` and `F6` do; `Enter` is not one of them. Keys on a focused divider (arrows, `Home`, `End`, `Enter`) belong to the divider and do not reach the preset, so the track `Home` / `End` above are unaffected. `F6` is Cubase's Automation panel key (3.5): SIANN keeps `F6` for zone focus, and the Automation panel takes another chord when M6a adds it.

**Borrowed from Logic, in later phases** (`research/logic.md` 9.2):

| Idea | Where |
|---|---|
| Zoom history (back, forward) and one key that toggles between fitting the selection and fitting everything | Phase 3 |
| Cycle follows the selection (Logic's Auto Set Locators; also a Cubase preference) | Phase 3 |
| An optional hold-modifier second tool over the number-key tools | Phase 3, off by default |
| Click zones on the arrow tool (Cubase's own Combine Selection Tools is the same idea) | Phase 3 |
| One key that infers fade-in, fade-out or crossfade from the range | With E-9 |
| A gain change on a range that splits at its edges and applies clip gain | Phase 3 |
| Quick Swipe comping, and saved, named comps | After M6b, no milestone yet (decided by the maintainer, 2026-12-20: M6b offers choosing a whole take only). A comp is a small plan: hashable, reviewable, auditioned on a branch, so an agent can propose one |
| Track alternatives sharing one strip, with inline audition | After M6b |
| Folder against summing stack as an explicit choice when grouping | M6c |
| A second inspector strip that follows the signal to the output or send target | M6c |
| Relative automation as a separate offset curve | Considered in M6a |

### 3.7 Audit against the Cubase must-haves

Every row of `research/cubase.md` section 9.1.

| # | Must-have | Where it lands |
|---|---|---|
| 1 | Play / stop on `Space`, visible project cursor | P1-2 |
| 2 | Timeline with a ruler split into locator half and cursor half | P1-3 (cursor half, drag-zoom), P1-7 (locator half) |
| 3 | Object Selection: select, move, resize from the lower corners | P1-3, P1-8. Sizing modes "moves contents" and "time stretch": phase 3 and not planned |
| 4 | Undo / redo with a visible history list | Keys and buttons P1-2; the list needs E-16 |
| 5 | Snap toggle and snap type menu | P1-8 (Grid); Grid Relative, Events and Magnetic Cursor M5b (`m5b-ui-edit-more`); Shuffle phase 3 |
| 6 | Grid type tied to the time format, with Adapt to Zoom | P1-8 |
| 7 | Split at cursor and split tool | P1-8 |
| 8 | `Alt`-drag copy, duplicate, repeat | P1-8; repeat M5b (`m5b-ui-edit-more`) |
| 9 | Horizontal and vertical zoom on keys and wheel | P1-3 |
| 10 | Zoom Full, Zoom to Selection | P1-3, P1-8 |
| 11 | Left and right locators with cycle | P1-7 on E-1 |
| 12 | Header with M, S, record enable, monitor, name | P1-3; record enable and monitor M6b |
| 13 | MixConsole in the lower zone and as a window | P1-4; window phase 5 |
| 14 | Strip: pan, M, S, e, fader, meter, peak value, name, colour | P1-4; `e` M5b (`m5b-ui-editor-channel`: it opens the Channel zone, 3.4) |
| 15 | Fader with +6 dB top, `Ctrl`-click reset, `Shift` fine | P1-4 |
| 16 | Peak-hold meters, clickable peak readout, clip indication | P1-4 |
| 17 | Info line that shows and edits the selection | Shows P1-3; edits M5b (`m5b-ui-edit-more`) |
| 18 | Inspector for the selected track | Basic P1-4; sections phase 3 |
| 19 | Zones that show and hide, with buttons and keys | P1-1 |
| 20 | Editor in the lower zone on double-click | Phase 3 |
| 21 | Fade handles and clip gain on the clip | Gain P1-8; fades M5b (`m5b-engine-clip-fades`, `m5b-ui-fades`: the fade half of E-9) |
| 22 | Crossfade on overlapping clips | E-9 |
| 23 | Range Selection tool with range operations | M6a (`m6a-ui-tools`): Split Range, Crop, Delete Time, Cut Time and Insert Silence, each one `command.execute` composed of existing clip commands (3.2); Paste Time phase 3 |
| 24 | Time display with switchable formats | P1-2 (Bars+Beats, Seconds); Samples phase 3; Timecode not planned |
| 25 | Record with punch and pre-roll | M6b |
| 26 | Metronome with count-in | P1-7 on E-1; count-in M6b |
| 27 | Tempo and time signature | Display P1-2; edit phase 3; signature E-10; tempo track later |
| 28 | Markers and cycle markers | M5b (`m5b-engine-markers`, `m5b-ui-markers`) on E-8 |
| 29 | Automation R / W with lanes | M6a |
| 30 | Automation curve editing | M6a |
| 31 | Automation write modes | M6a |
| 32 | Inserts, EQ and sends as sections | Inserts phase 3; sends M6c; no built-in EQ is planned (an EQ is a plugin) |
| 33 | Folder tracks and group channels | M6c |
| 34 | Track height per track and globally | P1-3 |
| 35 | Track colours inherited by clips and channels | P1-3; user-chosen with E-2 |
| 36 | Track visibility and filtering, synced with the mixer | Phase 4 |
| 37 | Auto-scroll, suspended while editing | P1-2; stationary cursor phase 3 |
| 38 | Exclusive solo and Solo Defeat | Phase 3; defeat E-17 |
| 39 | Nudge on a separate nudge grid | Phase 3 |
| 40 | Rebindable key commands and tool modifiers | The layer and the Cubase preset P1-1; the editor phase 3 |

## 4. The AI-native parts

### 4.1 Principle

A plan is a set of changes to things the user can already see. So it is shown on those things. The right zone is for reading the plan as a whole and for deciding; the event display and the MixConsole are for judging each change in place.

### 4.2 Ghosts

Everything proposed is violet, dashed and hatched, and carries its step number.

| Change | In the event display | In the MixConsole and Inspector |
|---|---|---|
| Add track | Hatched lane and dashed header at its position | Dashed strip labelled "new" |
| Place clip | Ghost clip with waveform (the media already has peaks) | — |
| Move / trim clip | Original dims to 38 %, as the mockup's `draw()` (10.8, 5), ghost at the new place, arrow between them | — |
| Remove clip or track | Original dims, cross-hatched in violet | Strip dims |
| Gain | Readout in the header shows `-9.0 → -6.0` | Ghost cap at the new position, joined to the real cap; the value shows both |
| Pan | — | Violet tick on the knob at the new angle |
| Mute / solo | Dashed ring on the button | Same |
| Rename | Header shows `FX → FX Riser` | Name shows both |
| Locators (with E-1) | Ghost band in the upper ruler | — |
| Fade (with UR-6; `m5b-ui-fades` adds the kind) | Ghost curve on the clip: the proposed fade in / fade out drawn dashed in the agent violet over the clip with its step number; a fade set to 0 shows the current curve cross-hatched | — |
| Marker add / move / rename / remove (with E-8; `m5b-ui-markers` adds the kinds) | Ghost flag or ghost range in the marker track, numbered by step; a moved or removed marker dims. A marker step has its step text in the Plans tab ("Add marker Verse at 5.1.1.0", "Move marker 3 Chorus to 9.1.1.0") and counts under the card's "edit" chip | — |
| Bus or send (with UR-10) | — | Bus add / remove; send add / remove (`m5b-ui-sends-buses` adds the kinds `bus-add`, `bus-remove`, `send-add`, `send-remove`): a dashed strip labelled "new" after the bus strips, in step order (ids `strip-bus-ghost`, then `-2`, ...); a removed bus's strip dims with its step badge, and so do the send slots its removal cascades; a dashed slot numbered by step in the track's sends rack and in the Inspector's Sends section; a removed send's slot dims. |
| Master gain (with E-11; `m5b-ui-inserts-master` adds the kind) | — | Ghost cap on the master fader joined to the real cap; the value shows both |
| Insert add / remove / bypass (`m5b-ui-inserts-master` adds the kinds) | — | Dashed slot numbered by step in the rack and in the Inspector; a removed slot dims; a dashed ring on the bypass button |

Data: `plan.preview` already returns `{ref, before, after}` per entity against the current head. Ghosts are a pure function of the plan's steps, that result, the snapshot and the ticked steps, so **no protocol change is needed for ghosts**. The function lives beside `plans/describe.ts` and is unit-tested. `plan.preview` answers for the whole plan, not per step, so (10.11):

- a ghost's values come from the preview's `before` with the ticked steps applied in order, as `plans/step-rows.ts` already does, never from `after` wholesale;
- the step number is the 1-based index in the full plan;
- a cascade (the clips of a removed track) belongs to the step `plans/entity-homes.ts` homes it to when that step is ticked and on the same track, and otherwise to the `track.remove`. `entity-homes.ts` homes an entity no step names to the first step whose ids its change carries, and a removed clip carries its media id, so it can be homed to an earlier step that only shares that media (a `clip.place` of the same media on another track); the clip goes because its track goes, and its ghost carries the `track.remove`'s number. The Plans card's disclosure keeps `entity-homes.ts`'s home (no entity of the preview is dropped, 10.10), so in that case the disclosure lists the clip under the earlier step while its ghost names the `track.remove`;
- a ghost whose track exists neither in the snapshot nor through a ticked `track.add` is not produced;
- the locator ghost takes its new values from the `session.set_locators` step itself and its before from the preview's `locators:locators` entity, which `plans/entity-homes.ts` homes to no step;
- each proposed track has ids of its own: the first `track.add` of a plan keeps the mockup's (`track-ghost*`, `lane-ghost`, `strip-ghost*`), a later one takes `ghost-2`, `ghost-3` and so on in step order. The ghost strip's insert row stays an empty box: a proposed track has no slots.
- the master-gain ghost takes its new value from the `master.set_gain` step and its old one from the preview's `master:master` entity, or 0 dB when the entity is absent (the master is absent at 0 dB); an insert ghost (`insert-add`, `insert-remove`, `insert-bypass`) needs its track in the snapshot: an insert on a track a ticked `track.add` proposes is not drawn, and the ghost strip's row stays empty.
- the fade ghost (`fade`, `m5b-ui-fades`) is drawn on the clip's box as the ticked steps before it leave it: on the ghost clip of a ticked `clip.place`, `clip.move` or `clip.trim`, else on the clip itself; its old fades are the preview's `before` with the ticked steps applied, a ticked `clip.trim` shortening them by the engine's rule (fade in first); a fade ghost whose clip neither the snapshot nor a ticked `clip.place` holds is not produced (10.11, 23).
- the bus and send ghosts (`m5b-ui-sends-buses`; 10.11, 25): the first `bus.add` of a plan keeps the id `strip-bus-ghost`, a later one takes `-2`, `-3` in step order; a `bus.remove` dims the bus's strip and the send slots that go with it (the bus's sends in the snapshot, on the tracks that hold them). A send ghost needs its track in the snapshot and its bus in the snapshot or in a ticked `bus.add`. The other bus and send steps (`bus.set_*`, `bus.rename`, `send.set_*`, `track.set_output`) get no ghost in M5b and are read on the plan card, whose rows `plans/describe.ts` words in the three catalogs; ghosts for them are in docs/harness/follow-ups.md.

Where they are drawn: in the event display, on the content layer (5.2), because a placed ghost clip has a waveform and a dimmed original changes pixels that layer owns; the overlay carries only the outline of the hovered step's ghosts. The track header carries its own (the gain readout with both values, the dashed ring on M or S as the mockup's `th()` draws `.msr.ghost`, both names on a rename). The header's gain readout writes both values without their unit, as the table does, and its cell grows to hold them; where the name cell left of M and S is narrower than both names, the old name gives way first and the name's title holds both whole. A removed track's header dims as its strip does and carries its step badge, and its lane is cross-hatched under its clips. The mockup has no markup for some ghosts this table asks for: a ghost in the Inspector's Volume and Pan rows, both names on a rename, the dimmed strip of a removed track, the cross-hatched removed clip, the locator ghost band, the header's gain readout. Each is an element or a drawing the app adds, styled in `shell.css` on the existing `--ai*` tokens, and the port test expects no mockup markup for them. In the Inspector's rows the ghost is, as on the strip, a ghost thumb on the Volume slider at each ticked step's new position (the strip's `.cap.ghost` look), joined to the thumb before it by a violet line, and a violet tick on the Pan slider (the knob's ghost needle and its dot), both hidden from assistive technology, with the pending value written after the current one.

Linking: hovering a step outlines its ghosts and scrolls the event display and the MixConsole by the least amount that shows them. A ghost that lives only on a track header (gain, pan, mute, solo, rename) has nothing on the canvas to outline: the event display scrolls vertically, never sideways, to that track's row, and the track list, which follows its vertical scroll, shows the header. The target button on a step row is the keyboard path to the same: it also shows the lower zone's MixConsole when the ghost is on a strip and it is hidden, and it pins the highlight until another step is located or the pointer enters another row. It sends no request. Clicking a ghost pins its step: the row is `.hot` with `aria-current`, the right zone opens on the Plans tab and the row scrolls into view. Unticking a step removes its ghosts, so the picture always shows exactly what "Approve N of M" would do. A pill in the toolbar names the overlaid plan and toggles ghosts (`Ctrl+Alt+G`); until E-7 gives plans a title, the pill and the Inspector's "Agent changes" section name a plan as 4.3 does, by its first step in user wording and "N steps" (through one helper, which `m5b-ui-ghosts` extracts from the audition banner and the banner then uses), so the fidelity report shows their text differing from the mockup's until `m5b-ui-plan-metadata`. The pill is not in the DOM while no reviewable plan is selected (3.0).

The mockup has no markup for the slot ghosts either (`m5b-ui-inserts-master`): the dashed slot of a proposed insert with its step number (in the rack and in the Inspector), the dimmed slot of a removal and the dashed ring on a slot's bypass button. They are app-only rules in `shell.css` on the existing `--ai*` tokens, on the mockup's `.slot` and `.islot`, and the port test expects no mockup markup for them. The master's ghost is the mockup's own: `.gline` and `.cap.ghost` in its `.ftrack`, with both values in its readout, as `strip()` draws a track's. The slot's bypass, `e` and Remove are elements added to the mockup's `.slot` (in a strip's narrow slot the name comes first, and they show while the slot is hovered or holds the focus, a pressed one always); in the Inspector the mockup's `.islot` already holds `<em>e</em>`, which stays the `e` control's place, and only bypass and Remove are added.

### 4.3 Audition

- The hearing switch (Main | Proposal) is at the top of the right zone and repeated in the status bar. `Shift+A` flips sides while a plan is auditioned. It always reflects `audition.changed`, never a guess.
- While the proposal is heard, the window gets a 2 px violet frame and a banner under the top bar: "Hearing proposal: Lift the chorus — main is unchanged. [Hear main] [Merge] [Discard]". Ghosts turn solid (they are what is playing) and the values they replace show as faint outlines. Solid means no hatch and no dash: in the event display a ghost clip, the proposed lane, a removed lane, a removed clip and the locator band; a proposed track's header and strip; the ghost cap, gain line, pan pointer and the ring on M and S; and, since `m5b-ui-inserts-master` landed beside this feature, a proposed insert's slot, the ring on a slot's bypass and the master's ghost cap and gain line (the master's gain is the branch's where the snapshot holds `master:master`); and, since `m5b-ui-fades`, the fade ghost's curve (a solid violet line, no dash and no hatch; main's fade stays drawn by the clip itself, so no faint outline is redrawn). A faint outline (`--ai-a300`) redraws main's value where the ghost would otherwise hide or move it: the fader's cap and the Inspector's Volume thumb at main's gain, and a moved or trimmed clip's original at main's place (instead of the clip at 38 %); a removed clip keeps its original at 38 % under the solid body. Pan, mute, solo and a rename need no redrawn outline: main's value is the control itself (the knob's own pointer, the M or S button's state, the old name before the arrow), next to the solid ghost. While the snapshot is held, every gain, pan, mute or solo value of a track the snapshot holds that differs from main is drawn as a solid ghost with main's value as the faint outline, whether or not a step names it (a gesture made while the proposal is heard); it carries a step number only when a step of the plan sets that field.
- Until E-7 gives plans a title, the banner names the plan by its first step in user wording and "N steps" ("Hearing proposal: Set Keys volume to -3.0 dB, 3 steps"). When the heard branch belongs to no plan the store holds, the banner reads "Hearing a proposal" without a name. P1-5 ships the banner and the hearing switch; the violet frame, solid ghosts, `Shift+A` and the branch chip stay in P2-3, which `m5b-ui-audition` landed.
- The branch chip in the top bar changes from `main r39` to the proposal's name. The chip names the plan as the banner does, through one shared helper (the title once `m5b-ui-plan-metadata` shows it, the first step and the step count before, the generic word when no held plan owns the branch), ellipsised, and returns to `main r<head>` when main is heard. While the engine is disconnected it keeps the last `main r<head>` the read model holds (the side heard is then unknown, and no branch is shown).
- Branch state comes from `proposal.changed` and `session.fetch {refs, revision}` at the branch revision; both exist today. A renderer that connects, reloads or resyncs while a proposal is open cannot learn the branch's head revision (`session.inspect` returns branch ids only and `proposal.changed` is not replayed), so after a reconnect or a sync the snapshot is dropped and is held again only from the next `proposal.changed` of that branch; until then the frame, banner, chip and switches still follow `heard`, and the ghosts stay the dashed ghosts of `plan.preview`, never solid. Branch heads in `session.inspect` would be an engine ticket outside phase 2.

### 4.4 Agent activity

- An agent row at the top of the Plans tab: name, transport (MCP), connected or not, and what it last did (E-7 and E-14, both in M5b's `m5b-engine-plan-metadata`; the row is `m5b-ui-plan-metadata`). The row reads "connected" or "disconnected", then "idle" while the agent's `lastAction` is null and otherwise the last tool in user wording (a catalog entry per MCP tool, with a generic fallback), the time (`lastActionAt`) in the tooltip. With several agents it shows the connected one with the newest `lastActionAt` (an agent that has not acted yet counts as the oldest); when none is connected, the listed one with the newest `lastActionAt`, reading "disconnected"; and "No agent connected" only when `engine.status` lists no agent at all (the engine keeps a disconnected agent listed, `limits.agentsRetained`). The row follows `engine.status` `agents` once connected and every `agent.changed` after, and is cleared when the engine goes away. The "ask the agent" box addresses the agent the row shows, through the same function.
- The Inspector has an "Agent changes" section for the selected track: which applied plans touched it, and what is pending on it.
- A new plan raises a toast and the count on the Plans button. Nothing steals focus or opens by itself during playback.
- The "Ask the agent" box is in M5b (decided by the maintainer, 2026-11-15). SIANN still has no agent runtime of its own: the box hands a request to an agent that is already connected over MCP (`m5b-engine-agent-requests`), and the agent reads it with an MCP tool and answers with a plan, with a message, or by declining it (with a message or without one). A request never changes the session; the plan it leads to is reviewed and approved like any other. With no agent connected the box is disabled and says why. The protocol shape is settled by the human gate `agent-request-shape` (architecture spec, siann-protocol item 32): the box sends `agent.request` with the text and the selected track and clip ids, the agent waits for it with the MCP tool `next_request` (a long poll answered within 25 s), a text holds 1 to 4,000 characters, and at most 16 requests per agent are open, a 17th being refused `agent_busy`, which the box shows. The text is counted in code points against `limits.agentRequestTextChars`, so a 4,000-character Chinese text sends; an empty or whitespace-only text does not send, and a refused text (`agent_busy`, `agent_not_connected`, `invalid_request_text`, or one over the limit) stays in the box with its reason. Enter sends, Shift+Enter breaks the line, and an Enter that confirms an input-method composition does not send; while the box has the focus no command runs but the focus keys of 2.1 (Tab, Shift+Tab, F6, Shift+F6, Escape), and a key that belongs to an input-method composition moves no focus.
- Every open request is listed above the box, oldest first (the order of `agent.requests`), each with its state and a cancel control; under them the most recently closed one, until the next send or until it is dismissed. The states read sent (the protocol's `pending`), taken, answered, declined, cancelled and expired. An answered request selects the plan it led to, or shows the agent's message when it was answered with one; a declined one shows the agent's message when it has one. The list is app-only (the mockup does not draw it): `shell.css` rules naming existing tokens, bounded to three rows and scrolling beyond that, so the box stays at the foot of the tab.
- The box rests at the mockup's one-line height and grows with its text to at most four lines, then scrolls; the growth is a `shell.css` rule computed from existing tokens (no new token), and the empty box on an engine without the feature is the one-line height by the same calc (3.0).

### 4.5 Answers to review section C

| | Question | Answer |
|---|---|---|
| C1 | Approval granularity; split against reject; dropped steps | Default approves the whole plan: the primary button reads "Approve N of M", N the ticked steps ("Approve 6 of 6" with every step ticked), and unticking steps lowers N ("Approve 4 of 6"). The parent is shown as "Split, 4 of 6 approved", from the `parentPlan` sub-plans already carry. Dropped steps and a reason should go back to the agent (E-7) |
| C2 | Where plan review lives; notifications | Right zone, Plans tab (`Ctrl+Alt+P`), with the badge and toast of 4.4; a drawer under 1280 px |
| C3 | Proposal shown inline; branch state while auditioning | Yes to both (4.2, 4.3); no protocol change needed |
| C4 | Apply against Audition then Merge | Decided: one primary button at a time. Not auditioning: the primary button reads "Approve N of M", N being the ticked steps, and runs `plan.approve` then `plan.apply`; with every step ticked it reads "Approve 6 of 6", as the mockup draws it (decided by the maintainer, 2026-11-15; 10.7, 3. Since P1-13, `m5-ui-port-plans`, the label "Approve and apply" is gone; the action is the same: `plan.approve`, then `plan.apply`, and with a proper subset `plan.approve {steps}`, then `plan.apply` of the sub-plan). Auditioning: "Merge". Phase 1 chains today's methods, and the Audition button runs approve, propose, hear with the card reading "approved for audition". Auditioning without approval is E-6 |
| C5 | Editing while auditioning | Edits go to the side that is heard, as the engine already does for fader gestures; the frame and banner say so. Structural edits are disabled while a proposal is heard until `command.execute` can target the branch. The guard is one predicate in the renderer (`model/edit-guard.ts`, from `m5b-ui-audition`); every later feature that adds a structural command, `media.import` or `transport.record` disables its control through it. Track mute, solo, rename and pan sent as `track.*` commands count as structural, and so do an insert, its removal and its bypass (`plugin.instantiate`, `plugin.remove`, `plugin.set_bypass`: the empty slot, the picker's choice and the two buttons of a slot are disabled with the reason; a plugin's editor window stays), and so do the media's import, rename and removal (`media.import`, `media.rename`, `media.remove`, from `m5b-ui-media`: they commit onto main as `track.rename` does; the event display takes no drop and a drop there raises a toast with the reason and sends nothing, and the Media tab's Import, a row's drag to the event display, the double-click rename and Remove are disabled with the reason, while the search and the list stay; an import that began with main heard places no clip once a proposal is heard, and says so with the reason), and so does recording (`m5b-ui-recording`; 10.11, 22): starting a recording (`transport.record`: the Record button, `Num *` and `Ctrl+Shift+R`), the input (`track.set_input`: the Inspector's In selector), the monitor (`track.set_monitor`, a `track.*` command that commits onto main as `track.set_mute` does: the Inspector's monitor button) and Keep of a pending take (`record.recover_take {accept: true}`, which commits the take onto main) are disabled with the reason and send nothing, while stopping a recording already running, record enable (`record.arm`, engine state that no revision holds) and Discard (its files go to the bundle's trash, no revision) stay; and so do a track's notes (`track.set_notes`, from `m5b-ui-notepad`; 10.11, 24): while a proposal is heard the Notepad's text area is read-only with `guard.structural` as its tooltip and sends nothing, and a draft in progress is kept and can be committed once main is heard; and so do the buses, sends and routing (`m5b-ui-sends-buses`; 10.11, 25): every `bus.*` and `send.*` command and `track.set_output` sent through `command.execute` is structural (the selectors, M, S, pan, rename, on, pre/post, Add, Remove and both menu commands are disabled with the reason); the bus fader and the send level are gestures and stay. `session.set_locators`, the tempo and undo / redo stay enabled |
| C6 | Concurrent plans; stale approved plans | Any number may wait; one is auditioned at a time. After a merge, plans whose entities changed show "Stale" with the reason in user units and Approve disabled. An approved plan that goes stale keeps its Approved badge beside the Stale badge; Apply and Audition are disabled with the reason and Reject stays; it becomes valid again if an undo restores the recorded entities (the engine never changes a plan's state on staleness, and `plan.approve` on an approved plan is `invalid_state`) |
| C7 | Fader range; dB everywhere | Decided: -inf to +6 dB, 0 dB at 75 % of travel. The taper (`mixer/taper.ts`) is piecewise linear in dB between these breakpoints of travel: 100 % = +6 dB, 75 % = 0 dB, 50 % = -12 dB, 30 % = -24 dB, 15 % = -40 dB, 5 % = -60 dB; below 5 % it is linear in amplitude from -60 dB down to silence, and 0 % is minus infinity (`INT32_MIN`, `Gain::kMinusInfinity`). So the travel is finer near 0 dB (4.2 % of travel per dB above 0 dB, 2.1 % per dB between -12 and 0 dB, 0.9 % per dB between -40 and -24 dB). Cubase's Volume Max defaults to +6 dB (`research/cubase.md` 5.4); Logic's maximum boost is +6 dB [M4]. A stored value above +6 dB pins the cap at the top and shows the true value in the warning colour. A +12 dB project setting, which Cubase also has, can follow. The mockup's script places its caps and scale labels with the same breakpoints (corrected on 2026-11-15, 10.7, 2: it had -12 dB at 45 % and -6 dB at 60 %) |
| C8 | Restart semantics | The shell reopens the same bundle; a toast gives the recovered revision; selection is cleared. Plans live in engine memory, so a restart loses them and the panel says so (E-12 persists them) |
| C9 | Reject note to the agent | The field is labelled "Reason (sent to agent)". E-7 carries the note in plan status so the agent and every client see it |
| C10 | Seconds or bars and beats; snap | Bars+Beats primary, Seconds secondary, `.` swaps them; snap on (`J`), type Grid, grid Adapt to Zoom; `Ctrl` while resizing disables snap |

## 5. Rendering and performance architecture

### 5.1 What draws what

| Surface | Technology | Why |
|---|---|---|
| Top bar, tool row, track headers, mixer strip controls, inspector, plan panel, menus, dialogs, toasts | DOM with React 19, plain CSS files, tokens as custom properties | Text, focus, accessibility and layout are what the DOM is good at. ADR-0019 already says so |
| Event display: ruler, grid, clips, waveforms, ghosts, automation later | One imperative surface made of two stacked canvases | See 5.2 |
| Playhead, loop brace, selection, drag previews, snap guides | The overlay canvas of that surface (Canvas2D) | Moves every frame; must never re-rasterise waveforms |
| All meters in the mixer | One Canvas2D behind the strips, one draw call per frame for all channels | 64 strips with one canvas each means 64 backing stores and 64 compositor layers |
| Mini meters in the track headers | One canvas over the header column (pointer events off) that paints, inside each header's `.hmeter` well, a horizontal bar with the mockup's `.hmeter i` gradient (`--meter-0`, `--play` at 62 %, `--meter-mid` at 82 %, `--err` at 100 %, over `--header-meter-scale-w`); the well is DOM, drawn by `ui/project-zone.css`, and holds no `<i>` (2026-11-18, m5-ui-port-track-list) | Same reason |
| Fader caps and knobs | DOM elements written by the gesture code in the pointer handler, before React hears of the move, not from React state: the fader's `.cap` by its `style.bottom` (a percentage of its track), the knob's needle by its SVG path's `d` (2026-11-18, m5-ui-port-mixer-strip). The value arc, the readout and the Inspector follow the gesture's overlay when React renders the track | The mockup positions `.cap` with `bottom` and draws knob() as SVG paths, which a `transform` cannot bend into an arc, so the port writes those two properties; each is one element's style or attribute, the move shows in the same frame without a React commit, and the cap and the needle never wait for a React render |
| Clip editor waveform (lower zone) | Same renderer class as the arrange surface | One implementation to make fast |

### 5.2 The event display surface

**One surface for the whole event display, not a canvas per clip or per track.** A canvas per clip multiplies backing stores, makes cross-track drags and range selection awkward, and prevents batching. The surface is sized to the viewport, never to the session; scrolling changes a transform in the renderer, not a DOM scroll offset of a huge element.

**The sample editor is a second instance of the same two-layer surface** (`m5b-ui-editor-channel`; 3.2, "The sample editor"). The lower zone's Editor tab gets a surface of its own, the same class (`timeline/LayeredSurface.ts`: two stacked canvases sized to their container in device pixels, each layer on its own animation frame, no frame pending while idle) and not a canvas inside the event display's. Its content layer holds the ruler, the whole source's waveform from the peak pyramid, the dimmed outside of the range, the range's ends and the volume control, redrawn only when the snapshot, the clip, the zoom, the size or the peaks change; its overlay holds the hover over an end, a held drag's preview with its snap guide and the gain a held volume drag would set. Its view is its own: the event display's zoom and scroll do not move it, nor it theirs.

Layers:

1. **Content layer**: grid, clips, waveforms, ghosts. Redrawn only when the snapshot, zoom, scroll, size, the selection, or the selected plan, its preview, its ticked steps or the ghosts toggle changes (a selected clip is drawn in its selected palette, with its outline and corner handles, as the mockup's `draw()` draws it; m5-ui-port-arrange-canvas).
2. **Overlay layer**: playhead, loop brace, selection, drag preview, snap guides, the outline of the hovered step's ghosts. Redrawn every frame only while playing or during a gesture; otherwise the `requestAnimationFrame` loop is stopped and an idle window does no work.

**Phase 1 keeps Canvas2D for both layers.** It is the code that exists, and it is fast enough for the M5 scenario: at most one min/max column per device pixel, taken from the pyramid level whose bins are the widest that still fit a pixel (the rule the spec already states).

**Phase 4 moves the content layer to WebGL2, hand-written, with no library.**

- Clips are instanced quads: one draw call for all clip bodies, one for all title strips.
- Each media file's peak pyramid is uploaded once as an `R16I`/`RG16I` texture, one row per level. The fragment shader reads min and max for the pixel's column and fills between them, so zooming and scrolling upload nothing and cost one draw call for all visible waveforms.
- Text (clip names, ruler numbers) stays on the Canvas2D overlay. A glyph atlas is what VS Code's terminal did for a 5 to 45 times gain [R1], but a DAW shows a few hundred labels, not a screen of text; it is not worth the code yet.
- The Canvas2D content renderer is kept behind the same interface as the fallback when WebGL2 is unavailable or the context is lost. Figma's WebGPU renderer needed exactly this kind of mid-session fallback path [R2].

**Why not WebGPU.** The workload is a few thousand instanced quads and texture lookups; WebGL2 is not the limit. WebGL2 reaches 97 % of browsers [G1]. WebGPU is around 87 %, on Linux it depends on hardware and Chromium version, and Firefox has it on some platforms only [G2][G3]. The same frontend must serve a browser pointed at a Raspberry Pi class board (M7). Electron 44 ships Chromium 152 [E1], so WebGPU would work on the desktop, but a second renderer for no visible gain is not a good trade for a very small team. Revisit when a compute shader is needed (spectrograms).

**Why not a worker with OffscreenCanvas.** `transferControlToOffscreen` is broadly available [G4], but a worker-rendered canvas is not presented in step with DOM layout: track headers (DOM) and lanes (worker canvas) would drift by a frame during vertical scroll and resize [G5]. Hit-testing and gesture state would also have to cross a message boundary. The main thread is kept light instead: React does nothing per frame, and the heavy non-visual work goes to a worker (5.4). Revisit only if the budget in 5.6 fails on the reference machine after phase 4.

**`desynchronized: true`** is used on the overlay canvas only (low-latency hint for the playhead and drag previews), where tearing against the DOM does not matter. Chrome requires that a canvas with alpha has nothing above it, so toasts and menus must not overlap it or the hint is silently dropped [G6].

### 5.3 Meters at display rate without React

`SMTR` frame → `RealtimeClient` → `MeterStore`, a plain object holding `Float32Array`s for peak, RMS, hold and clip per legend index. No event is emitted to React. The mixer's meter canvas and the header meter canvas (one canvas over the header column, painting a horizontal bar in each header's `.hmeter` well, measured when a header is added or removed and when the list is resized; 5.1) each run one `requestAnimationFrame` callback that reads the arrays, applies ballistics (`peak-hold.ts`) with the frame's time delta, and draws rectangles. A strip meter draws two channels as the mockup does, so the store keeps the level and hold of each channel too (a mono entity shows the same value in both), while the peak value and the clip stay per entity, the louder channel. The same store gives the playhead position to the arrange overlay and to the transport display, which writes its digits with `textContent` on a ref. React hears about transport only when `playing` flips. While the transport is stopped the store reads a frame as silence (the engine repeats its last readings), but the input meters (`input:<trackId>`) and the track meters of the tracks that monitor (monitor `input`, or `auto` and armed; `m5b-ui-recording`), whose graph the engine runs while stopped.

The engine sends one frame per tick and drops frames for a congested socket; the display interpolates nothing and simply draws the newest values. When the window is hidden the loops stop.

Loudness (`m5b-ui-meter`; UR-14): the `SLUD` frame that follows each `SMTR` frame on the same socket ([Protocol events v1](../../schemas/protocol-events-v1.md), "Loudness frame") → `RealtimeClient`, which tells the two apart by the magic → `LoudnessStore`, a plain object holding the master's momentary, short-term and integrated loudness (minus infinity for silence, and after a disconnect). No event reaches React. The MixConsole's meter surface writes the master strip's LUFS-S value with `textContent` from its animation frame, and the Meter tab has a meter surface of its own (the same `MixerMeters` class over the same `MeterStore`, one canvas in the tab) that draws the master's two channels with peak hold and clip, writes its peak value and the three loudness values, and stops when nothing changes or the window is hidden. The values are written as the peak value is (`formatPeakDb`'s rounding: ASCII minus, one decimal, `-inf`). The DSP load is `engine.status`'s `load`, which changes every poll: the `EngineStatusStore` keeps it out of the snapshot React reads, on a channel of its own (`getLoad`, `subscribeLoad`), and the top bar writes the bar's width, the percentage and the tooltip (the peak) through refs, so a poll still causes no React commit (5.6).

### 5.4 Worker use

One worker, plain `postMessage` with transferables, no library:

- fetches and parses peak files (`GET /v0/peaks/<hash>`), handles the `peaks_pending` retry, and hands back `Int16Array`s per level;
- holds the LRU of parsed pyramids;
- later computes ghost waveforms and anything else that would block input.

The realtime socket stays on the main thread: its frames are a few hundred bytes and must reach the draw loop without a hop.

### 5.5 React discipline

- The read model stays the only store (`useSyncExternalStore` with selectors [X1]). A selector returns the same object when its entity did not change, so a fader commit re-renders one strip and one header.
- Lists of headers and strips are keyed by track id and wrapped in `memo`. With `@tanstack/react-virtual` (phase 4) only visible ones are mounted.
- `content-visibility: auto` on plan history rows and off-screen panels [C2].
- No React Compiler for now: it is stable [X2] but ships as a Babel plugin, and the build is esbuild plus `tsc` with no Babel step.

### 5.6 Budgets

| What | Budget | How it is measured |
|---|---|---|
| Frame time while playing, 64 tracks, 2,000 clips, meters running | 60 fps; main-thread work per frame under 4 ms at the median and under 8 ms at the 99th percentile | Playwright perf scenario reading `performance.measure` marks through the test hook |
| Scroll or zoom the event display | no frame over 16.7 ms on the reference machine (phase 4 target; phase 1 target is 32 tracks) | same |
| Fader: pointer move to cap movement | same frame | by construction (transform in the pointer handler) |
| Fader: pointer move to `gesture.update` on the wire | under 20 ms; at most one update per animation frame, latest value wins | unit test on the gesture controller's coalescing |
| Meter: frame received to drawn | under two display frames | timestamp in the test hook |
| React commits while playing with no edits | zero | React Profiler count in the perf scenario. The count is taken on a second bundle built with `react-dom/profiling` (an esbuild alias of `react-dom/client`; the production `react-dom/client` never calls `onRender`), served in place of `renderer.js` only under `SIANN_SHELL_TEST=1` with `SIANN_SHELL_PROFILING=1`; the e2e first proves the counter moves on a commit (a mute click) before asserting zero while playing |
| Idle window (stopped, no pointer) | no `requestAnimationFrame` callbacks | test hook counter |
| Memory | parsed peaks LRU capped at 256 MB; GPU textures at 128 MB; JS heap under 300 MB on the 64-track session | `performance.memory` in the scenario |
| Cold start to first painted session | under 1.5 s after the engine is ready | e2e timing |

### 5.7 Electron settings

- Keep hardware acceleration on (default). At start, read `app.getGPUFeatureStatus()` after `gpu-info-update` and show it in About; if WebGL2 is unavailable, the renderer takes the Canvas2D path and the status bar says "software rendering" [E2].
- `webPreferences.backgroundThrottling: false` for the main window [E4], so meters and the transport display keep running when the DAW is behind a plugin editor window, which is the normal state while mixing. The draw loops still stop on `document.hidden` (minimised).
- `powerSaveBlocker.start('prevent-app-suspension')` while recording or rendering [E3].
- No undocumented Chromium switches. `ignore-gpu-blocklist`, `enable-zero-copy` and similar are not in Electron's documented list [E5] and trade crashes on bad drivers for speed on good ones. `--force_high_performance_gpu` is documented, but it costs laptop battery for a 2D workload; leave the OS choice alone.
- CSP stays as it is. Fonts are local files; add `font-src 'self'` and `worker-src 'self'` explicitly.

### 5.8 Remote browsers

Phase 1 guarantee: the renderer uses web-platform APIs only. Its single contact with Electron is the existing endpoint bridge (`window.siann.engine.current/onChange`, used in `index.tsx` to learn the engine's port and token). Phase 1 adds no other use of the preload, no IPC, and nothing from `electron`. Since `m5b-ui-project` the bridge also carries `window.siann.project` (the current bundle, the recent list, the shell's folder dialogs and the report of a bundle opened) and `window.siann.menu` (the application menu's model and its clicks); both are still read only in `index.tsx`, which hands the rest of the renderer a port object (`ShellPort`), absent in a plain tab. A unit test fails if any renderer file other than `index.tsx` mentions `window.siann`, and an e2e loads the built bundle in a plain Chromium tab (Playwright's browser, not Electron) and checks that the shell renders its disconnected state without an exception.

What phase 1 does not deliver is a tab talking to a real engine. The engine accepts only the Origin `siann://app` today (`allowedOrigins` in `protocol_server.hpp`; I found no command-line option for it), and nothing serves the bundle over HTTP. Both belong to `m7-lan-mode` and are listed as E-15 in section 7. The shell-only settings of 5.7 (`backgroundThrottling`, `powerSaveBlocker`) are main-process code and have no browser counterpart to break.

Same bundle. Differences are capabilities, not forks: WebGL2 or the Canvas2D fallback; no native plugin editors (generic parameter view instead); pointer events cover touch; container queries give a tablet layout where the lower zone becomes full-screen tabs. Safari is the practical floor for iPads: WebGL2 since 15, OffscreenCanvas since 17 [G1][G4]. The CSS used here (container queries, `color-mix()`, `oklch()`, `@property`, Popover) is at or above 94 % support; CSS anchor positioning is still partial and is avoided [C1][C3].

### 5.9 Libraries

| Need | Choice | Licence | Note |
|---|---|---|---|
| Resizable zones | none; SIANN's own dividers on the mockup's CSS grid (`app/renderer/ui/layout.css`), sized from the layout store | — | ADR-0019 point 5 allows a panel library only when hand-rolling would be more code. P1-1 used `react-resizable-panels` 4.x (MIT [L1]); `m5-ui-alignment-chrome` replaced it, because the mockup's `.app` grid places each region as a direct child and the library's wrapper elements cannot sit between them, so the regions could not land on the mockup's boxes (10.1). The dividers keep every behaviour of 2.3: drag, collapse below the minimum, keys, double-click and `siann.layout.v1` (`shell-layout.spec`) |
| Virtual lists | `@tanstack/react-virtual` 3.x, phase 4 only | MIT, 1 dependency (its own core) [L1] | Named in ADR-0019 |
| Docking | none | — | Zones with draggable boundaries (2.2, 2.3) |
| GPU drawing | none; hand-written WebGL2 | — | The renderer needs two shader programs. `regl` (38 kB gz) or `twgl.js` (23 kB gz) would save little; PixiJS (282 kB gz, 10 dependencies) and three.js are scene graphs this does not need [L2] |
| Waveforms | none; the engine's peak pyramid is the format | — | `peaks.js` and `waveform-data` are LGPL-3.0 and bring their own data format; `wavesurfer.js` (BSD-3) is a player widget, not a timeline [L3] |
| Menus, popovers, dialogs, tooltips | none; native `<dialog>`, the Popover API and a small positioning helper | — | If context menus with submenus grow past about 400 lines, adopt Base UI (`@base-ui/react`, MIT) and record it in the ADR [L4] |
| State | none; the read model | — | ADR-0019 |
| Internationalisation | none; typed catalogs and the platform's `Intl` | — | Three locales and a few hundred strings do not need i18next or FormatJS; `tsc` checks completeness (section 6) |
| Icons | Lucide SVG files copied in | ISC [F4] | No package |
| Fonts | Inter, JetBrains Mono `.woff2`; system fonts for Chinese | OFL-1.1 [F1][F2] | Licence files shipped beside them; Noto Sans TC/SC not bundled (6.4) |

All of these are compatible with GPL-2.0-or-later and with AGPLv3 distribution. No code is taken from openDAW or GridSound; both are AGPL-3.0 [L5], which would be compatible with the distributed build but would bind SIANN's own GPL-2.0-or-later frontend code to AGPL terms, and the spec already rules it out.

## 6. Internationalisation

Maintainer decision: three languages from phase 1.

### 6.1 Locales

| Locale | Tag | Chosen when the system language is |
|---|---|---|
| English | `en` | anything else |
| Traditional Chinese | `zh-Hant` (shown as 繁體中文) | `zh-TW`, `zh-HK`, `zh-MO`, `zh-Hant-*` |
| Simplified Chinese | `zh-Hans` (shown as 简体中文) | `zh-CN`, `zh-SG`, `zh-Hans-*`, bare `zh` |

- The locale follows the OS: the renderer reads `navigator.languages`, which Electron fills from the system and a browser from its own settings, so the same code serves both.
- A manual switch in the status bar (and in Settings once a Settings dialog exists) overrides it; the choice is stored per user (`siann.locale`), beside the layout. Switching is live, with no restart.
- `<html lang>` is set to `zh-TW` or `zh-CN` for the Chinese locales. This is not cosmetic: Han characters share code points, and without the language tag the system picks one regional glyph set for all of them. A Cubase 15 forum thread reports exactly that defect, Japanese UI drawn with Chinese glyph shapes [I3].

### 6.2 How strings work

- **No library.** `renderer/i18n/` holds one catalog per locale as a typed object; `en.ts` defines the type, so `tsc` refuses a catalog with a missing or extra key. Messages are strings with named placeholders, or functions where grammar needs one. Plurals use `Intl.PluralRules` (English needs them, Chinese does not), relative times `Intl.RelativeTimeFormat`.
- `t(key, params)` reads a small locale store through `useSyncExternalStore`; the canvas surfaces take the same function and redraw on a locale change.
- **Formatters are locale-aware where language is involved and fixed where it is not.** dB values, pan as `L35` / `C` / `R40`, positions (bar.beat.tick in the top bar; in the info line bar.beat.sixteenth.tick, lengths bars.beats.sixteenths.ticks, the volume with two decimals and the fade lengths as `<n> ms`, 3.2), sample rates and the letters M, S, R, W, e are the same in all three locales, as they are on hardware and in Cubase. Words around them (units spelled out, "muted", "bar") come from the catalog.
- **Plan step descriptions** are built by `plans/describe.ts` from catalog entries, so "Vox BG gain −9.0 dB → −6.0 dB" and "Vox BG 音量 −9.0 dB → −6.0 dB" come from the same code path. Text an agent wrote (a plan's intent, a clip name) is shown as written and never translated. P1-0 keeps today's English wording ("Set gain of Vox BG to -9.00 dB"); the wording shown here arrives with P1-5. Since P1-13 the plan card's step rows are built by `plans/step-rows.ts` (10.10, P1-13 notes), which writes a negative level with U+2212 as the mockup does; `plans/describe.ts` serves the history titles, the banner and the ops `step-rows.ts` has no row for.
- **Engine errors** are shown from their stable `code`, as a refusal line `<code>: <text>` that keeps the code in front in every locale (it is a protocol token, like `track.set_gain` in a step, and what a bug report quotes). In the Chinese locales the text of a known code comes from the catalog. In English it is the engine's own message, which is already English and names the specifics (the stale entities, the missing media); the English catalog entry is used only when the engine sent no message. This keeps today's English wording, as P1-0 does for steps (acceptance of P1-0: no English wording change in the tour). An unknown code shows the engine's message in every locale. The Chinese text does not carry the engine's specifics: the refusal sits beside the surface that shows them (a stale diff row, the clip).
- **Session content is not chrome.** Track, clip, plugin and marker names are the user's.

### 6.3 Tests

- **No literals:** a unit test walks the renderer's `.ts` and `.tsx` sources with the TypeScript compiler API (already a dev dependency) and fails on JSX text, on string literals and on the literal text of template literals in `title`, `aria-label`, `placeholder` and `alt` and in the first argument of `fillText`. An allow-list covers the fixed symbols of 6.2.
- **Catalog completeness:** `tsc` enforces the key set; a unit test adds what types cannot see: every placeholder of the English message appears in the other two, no value is empty, no Chinese catalog value is identical to the English one unless allow-listed, and `zh-Hant` contains no Simplified-only characters and the reverse (a small table of common pairs such as 轨/軌, 声/聲, 发/發, 独/獨, 静/靜, 环/環, 设/設, 档/檔).
- **Fit:** an e2e runs the shell in each locale, and in a pseudo-locale that pads every English string by 40 %, at 1440x900 and 1024x700 and asserts that no labelled control has `scrollWidth > clientWidth` and no text is clipped. Layouts are sized for the longest of the three; controls that hold words grow with their content, and only numeric fields have fixed widths.
- **The tour runs per locale:** `SIANN_UX_LOCALE=en|zh-Hant|zh-Hans` writes the states into a folder per locale. Every ticket attaches its changed states in all three.

### 6.4 Fonts for Chinese: system fonts, not bundled

Recommendation: **use the system's Chinese UI fonts; do not bundle Noto Sans TC and SC.**

```css
:root            { --font-ui: "Inter", "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif; }
:root:lang(zh-TW){ --font-ui: "Inter", "PingFang TC", "Microsoft JhengHei UI", "Noto Sans TC", "Noto Sans CJK TC", sans-serif; }
:root:lang(zh-CN){ --font-ui: "Inter", "PingFang SC", "Microsoft YaHei UI", "Noto Sans SC", "Noto Sans CJK SC", sans-serif; }
```

- Inter stays first, so Latin letters and above all digits are the same in every locale and stay tabular. Han glyphs fall through to the platform font: PingFang on macOS, Microsoft JhengHei UI / YaHei UI on Windows, Noto Sans CJK on Linux.
- Why not bundle: each Noto Sans CJK family is several megabytes per weight even as `woff2`, and the UI uses three weights in two scripts. Install size does not matter here, but a remote browser on a LAN would download it before first paint, and subsetting to keep it small breaks on the first track name outside the subset. The system fonts are hinted for small sizes on their own platform, which matters at 11–12 px.
- Cost of this choice: text metrics differ per OS, so the tour is reviewed per OS for the Chinese locales, and a Linux machine without CJK fonts shows boxes. The About panel checks `document.fonts.check` for a Chinese sample and says which package to install; the M7 board image must include `fonts-noto-cjk`. Bundling one subsetted family is the fallback if that proves fragile.
- Chinese text is never set below 11 px and never letter-spaced or upper-cased; the 10 px upper-case micro labels of the English UI become 11 px plain labels. Line height is 1.4 for Chinese. JhengHei and YaHei have Regular and Bold only, so weight 500 renders as Regular and 600 as Bold; hierarchy must not depend on the difference between 500 and 600.

### 6.5 Glossary

**Status of the Cubase terms.** I could not read Cubase's Chinese interface. Retail listings say Cubase 15 ships a "Chinese" UI without saying which script [I2]. Steinberg's help site publishes no Chinese Cubase manual: its public document list has none, although the site carries a few `zh-CN` and `zh-TW` pages of other kinds [I1]. So the terms below are the ones in common professional use in each region, written to agree with Cubase's vocabulary where I know it, and **every row is to be confirmed by the maintainer against a Cubase running in Chinese** (a human gate in `features.json`). The catalogs make any correction a one-line change.

| English | 繁體中文 (zh-Hant) | 简体中文 (zh-Hans) | Note |
|---|---|---|---|
| Track | 音軌 | 音轨 | |
| Clip (Cubase: event) | 片段 | 片段 | Cubase's Chinese UI is expected to say 事件; SIANN's protocol says clip |
| Project zone / left / lower / right zone | 專案區 / 左側區 / 下方區 / 右側區 | 工程区 / 左区 / 下区 / 右区 | |
| Inspector | 檢視器 | 检查器 | |
| MixConsole (mixer) | 混音台 | 调音台 | |
| Channel | 通道 | 通道 | |
| Fader | 推桿 | 推子 | |
| Volume / level | 音量 / 電平 | 音量 / 电平 | |
| Pan | 聲相 | 声像 | |
| Mute | 靜音 | 静音 | Button stays **M** |
| Solo | 獨奏 | 独奏 | Button stays **S** |
| Record / record enable | 錄音 / 啟用錄音 | 录音 / 录音启用 | |
| Monitor | 監聽 | 监听 | |
| Insert | 插入效果 | 插入效果 | |
| Send | 傳送 | 发送 | |
| Bus | 匯流排 | 总线 | |
| Routing | 路由 | 路由 | |
| Meter / peak / clipping | 電平表 / 峰值 / 削波 | 电平表 / 峰值 / 削波 | |
| Transport | 走帶控制 | 走带控制 | |
| Project cursor | 播放游標 | 播放光标 | |
| Cycle | 循環 | 循环 | |
| Left / right locator | 左 / 右定位點 | 左 / 右定位器 | |
| Metronome / click | 節拍器 | 节拍器 | |
| Tempo / time signature | 速度 / 拍號 | 速度 / 拍号 | |
| Bar / beat | 小節 / 拍 | 小节 / 拍 | |
| Snap / grid | 貼齊 / 格線 | 吸附 / 网格 | |
| Marker | 標記 | 标记 | |
| Tools: select / range / split / glue / erase / zoom / mute / draw / play | 選取 / 範圍 / 分割 / 黏合 / 擦除 / 縮放 / 靜音 / 繪製 / 播放 | 选择 / 范围 / 拆分 / 粘合 / 擦除 / 缩放 / 静音 / 绘制 / 播放 | |
| Fade in / fade out / crossfade | 淡入 / 淡出 / 交叉淡化 | 淡入 / 淡出 / 交叉淡化 | |
| Duplicate / repeat | 再製 / 重複 | 复制 / 重复 | |
| Glue / erase (the tools) | 黏合 / 擦除 | 粘合 / 擦除 | |
| Range operations: split range / crop / delete time / cut time / insert silence | 分割範圍 / 裁切 / 刪除時間 / 剪下時間 / 插入靜音 | 拆分范围 / 裁剪 / 删除时间 / 剪切时间 / 插入静音 | `m6a-ui-tools`; cut keeps 剪下 / 剪切 |
| Mute / unmute / toggle mute (clips) | 靜音 / 取消靜音 / 切換靜音 | 静音 / 取消静音 / 切换静音 | `m6a-ui-tools`; the glossary's mute word |
| Repeat (`Ctrl+K`, its dialog) | 重複 | 重复 | |
| Cut / copy / paste | 剪下 / 拷貝 / 貼上 | 剪切 / 拷贝 / 粘贴 | Copy is 拷貝 / 拷贝 so it differs from Duplicate (再製 / 复制) |
| Select none | 全部不選 | 全不选 | |
| Snap type: Grid / Grid Relative / Events / Magnetic Cursor | 格線 / 相對格線 / 事件 / 磁性游標 | 网格 / 相对网格 / 事件 / 磁性光标 | Events keeps Cubase's word (事件) for the type's name |
| Undo / redo | 復原 / 重做 | 撤销 / 重做 | |
| Automation; read / write | 自動化；讀取 / 寫入 | 自动化；读 / 写 | Buttons stay **R** / **W** |
| Write mode: Write / Touch / Latch | 寫入 / 觸控 / 鎖存 | 写入 / 触控 / 锁存 | `m6a-ui-automation`, the Inspector's Automation section |
| Trim (on Touch or Latch) | 微調 | 微调 | `m6a-ui-automation` |
| Draw (tool) | 繪製 | 绘制 | `m6a-ui-automation` |
| Volume / Pan (a lane's name) | 音量 / 聲相 | 音量 / 声像 | The Inspector's and the knob's words |
| Sample-accurate / block-accurate | 取樣精確 / 區塊精確 | 采样精确 / 块精确 | `m6a-ui-automation`, a lane header's tooltip |
| Session (Cubase: project) | 專案 | 工程 | |
| Revision | 修訂 | 修订 | |
| Plan | 計畫 | 计划 | |
| Proposal | 提案 | 提案 | |
| Step | 步驟 | 步骤 | |
| Approve / reject | 核准 / 拒絕 | 批准 / 拒绝 | |
| Audition | 試聽 | 试听 | |
| Merge / discard | 合併 / 捨棄 | 合并 / 放弃 | |
| Needs review / applied / rejected / stale | 待審核 / 已套用 / 已拒絕 / 已過期 | 待审核 / 已应用 / 已拒绝 / 已过期 | |
| Agent | 代理 | 智能体 | |
| Main (the branch) | 主線 | 主线 | |
| Hearing | 監聽中 | 监听中 | |
| Engine connected / disconnected | 引擎已連線 / 引擎已中斷 | 引擎已连接 / 引擎已断开 | |
| Audio device / sample rate / buffer | 音訊裝置 / 取樣率 / 緩衝區 | 音频设备 / 采样率 / 缓冲区 | |
| Source (code) / licence | 原始碼 / 授權 | 源代码 / 许可证 | |
| Notepad (the Inspector's section) | 記事本 | 记事本 | The mockup's zh-TW term (`m5b-ui-notepad`) |

## 7. Implementation plan

Conventions for every ticket: unit tests run under `node --test` in `app/test/unit`; e2e are Playwright Electron specs in `app/test/e2e`. Existing `data-testid`s keep working or the spec that uses them changes in the same PR. Every string a ticket adds goes into the three catalogs.

**The screenshot tour is the visual gate.** `app/test/e2e/ux-tour.spec.ts` (run with `SIANN_UX_TOUR=1`) stays a scripted tour that writes one PNG per state plus `index.json`, now once per locale. Every phase 1 ticket names the tour states it changes (numbers as in the `index.json` that `ux-tour.spec.ts` writes), and its PR attaches before and after PNGs of each in all three locales. A state the ticket did not name must come out unchanged; an unnamed state that changed blocks the PR. The comparison is by eye, by the reviewer and at the end by the maintainer. Pixel assertions are not added, because font rasterisation differs between Windows, macOS and the Linux runners. New states are appended, never renumbered (one exception, the Pool's state: "Tour states" under the usable release, and 10.11, 8).

**Protocol.** P1-0 to P1-6 and P1-8 need no protocol or engine change; the "Protocol used" line lists what each one calls, all served by the engine today. P1-7 waits on E-1 and nothing else in phase 1 waits on it.

The harness entries for these tickets are in `.claude/milestones/M5.json`.

### Phase 1 — a Cubase-shaped shell for M5 exit

**P1-0 Internationalisation** (`m5-ui-i18n`)

- Scope: `renderer/i18n/` with typed catalogs for `en`, `zh-Hant`, `zh-Hans`; locale store, detection from `navigator.languages`, manual switch, `<html lang>`; `t()` for React and for the canvas surfaces; every existing renderer string moved into the catalogs; creates `plans/describe.ts` (step wording moved out of `plans/diff.ts`) and `format.ts`; adds catalog-backed message builders for toasts, engine error codes and relative times with unit tests per locale (P1-5 adds the toast surface, `shell/toast-store.ts` and `shell/Toasts.tsx`, and the plan-card times; P1-6 uses the toast surface); the switch is added to the existing `StatusPanel` (P1-1 moves it into the status bar); the `:lang(zh-TW)` and `:lang(zh-CN)` font stacks of 6.4 (the `:root` English stack and the tokens come with P1-1); the tour's per-locale run and the pseudo-locale.
- Acceptance: the no-literal test and the completeness test of 6.3 pass; switching the language changes every visible string without a reload and survives a restart; with the OS in `zh-TW` the first launch is in Traditional Chinese; numbers, dB values, pan values and M/S letters are identical in all three locales.
- Tests: unit (no literals; completeness; locale mapping for a table of system tags; step descriptions per locale; plural and relative-time helpers); e2e (switch language; fit check in three locales and the pseudo-locale).
- Tour states changed: in English, 01–22 gain only the language switch in the status panel (no English wording, order or other layout changes); adds the `zh-Hant` and `zh-Hans` sets of 01–22. The English set moves to `<SIANN_UX_OUT>/en/`.
- Protocol used: none.
- Risks: the glossary is unconfirmed (human gate `zh-glossary`); doing this first costs a few days but every later ticket would otherwise have to be retrofitted.

**P1-1 Tokens, fonts, zones and the key-command layer** (`m5-ui-shell`)

- Scope: `tokens.css`; local Inter and JetBrains Mono with licence files; the zone shell of section 2 (project zone never hidden; left, lower and right zones; the three zone boundaries of 2.3 (left zone / project zone, project zone / lower zone, project zone / right zone) draggable and collapsible with `react-resizable-panels`, replaced by SIANN's own dividers in `m5-ui-alignment-chrome` (5.9); `siann.layout.v1`); the zone buttons for the left, lower and right zones (the Channel button arrives with the Channel tab in phase 3, by the rule of 3.0) and `Ctrl+Alt+L` / `Alt+I`, `Ctrl+Alt+E` / `Ctrl+Alt+B` / `Alt+F3` / `F3`, `Ctrl+Alt+R`, `Ctrl+Alt+P`; zone focus with `Tab` / `Shift+Tab` and `F6` / `Shift+F6`, the in-zone `Tab` order with `Enter` and `Escape` (2.1) and the focus frame; the command registry, the "Cubase" preset table and the dispatcher of 3.6; the capability rule of 3.0 as one selector; the status bar of 2.1 (device, latency and xruns polled from `engine.status`, the side heard, the diagnostics moved to About) and About from `engine.about`; `backgroundThrottling: false`.
- Acceptance: at 1440x900 and 1024x700 nothing scrolls the page and every zone scrolls internally; the three zone boundaries of 2.3 (left zone / project zone, project zone / lower zone, project zone / right zone) each drag within their stated range, collapse below their minimum and restore, and work from the keyboard (2.1 and 2.3: reached by `Tab` from its zone, arrows 8 px, `Shift` 32 px, `Home` / `End`, `Enter` restores the default); double-click restores the default; sizes, collapsed states and tabs survive a restart and are the same for a different session; nothing about layout is sent to the engine; the project zone cannot be hidden; each zone key toggles its zone (`Alt+F3` and `F3` show the lower zone on the MixConsole tab, and hide it when it is already showing that tab), `Ctrl+Alt+P` shows the right zone on the Plans tab, and `Tab` (from a zone) and `F6` move the focus frame while `Tab` inside a zone walks its controls and stays there; a key bound in the preset reaches the focused zone first and never fires while typing in a field; the licence line shows exactly what the engine reports; only `index.tsx` references `window.siann` and the bundle renders its disconnected state in a plain Chromium tab.
- Tests: unit (layout reducer; key dispatcher with zone focus; the focus keys' moves; preset table has no duplicate binding per zone; licence line for both licence values and no licence literal in the source; `window.siann` reference check); e2e (resize, collapse, restart persistence, zone keys, focus cycle, every divider and a zone's controls reached by real key presses from the zone, plain-tab load).
- Tour states changed: all of 01–22 (every screenshot gets the new shell); the ticket's own review looks at 01, 02, 03, 05.
- Protocol used: `engine.about`, `engine.capabilities`, the auth reply.
- Risks: existing e2e selectors move; the new dependency needs the two-week-old pin rule.

**P1-2 Transport and project cursor** (`m5-ui-transport`)

- Scope: start/stop, stop, go to start in the top bar; `Space`, numpad `Enter`, `Num 0`, `Num .` and `,`; position display in Bars+Beats and Seconds, `.` to exchange, `Shift+P` to type; the project cursor (drawn by P1-3) follows at display rate with zero React commits; click in the lower half of the ruler or `Shift+Alt`-click in the event display to locate; auto-scroll in page mode on `F`, suspended during a drag; undo and redo with `Ctrl+Z` / `Ctrl+Shift+Z`.
- Acceptance: `Space` toggles playback; the cursor and the display run at display rate with zero React commits; locating while stopped moves the cursor, from the ruler or by `Shift+Alt`-click in the event display; at 120 BPM the display reads 3.1.000 at 4 s; with auto-scroll on, the view pages when the cursor leaves it and does not move during a clip drag; with no audio device the transport is disabled and its tooltip says why.
- Tests: unit (frames to bars.beats.ticks across a tempo change; auto-scroll paging decision); e2e (play, locate, stop on the fake device; typed position).
- Tour states changed: 04; the top bar in every state.
- Protocol used: `transport.play/stop/locate`, the realtime playhead and playing flag, `session.undo/redo`, `root.tempo`.

**P1-3 Track list and event display** (`m5-ui-arrange`)

- Scope: fixed track list (colour, number, name with rename, M, S, gain and pan readout, mini meter; the `T` key, the `+` button above the list or a double-click on the list's empty space below the last track adds a track (`track.add` with a client-chosen id `trk_<16 hex>` as clip ids are chosen, `channels` 2, and the catalog's default track name with the next free number); height by dragging the lower border, `Ctrl` for all); canvas sized to its container; content and overlay layers; the overlay layer draws the project cursor from the realtime playhead (`RealtimeClient` `latest().playheadSamples`); Bars+Beats ruler in two halves with drag-zoom in the lower half; read-only info line (its user units: start and end are Bars+Beats positions, bar.beat.ticks, 1-based, 4/4 until E-10; length and offset are Bars+Beats durations counted from zero; gain is dB with one decimal and an explicit sign; P1-11 changes these to the mockup's formats, 3.2 and 10.8, 2); clip title strips; three-tone clips from the track colour; selection outline; drag tooltip; `H` / `G`, `Shift+H` / `Shift+G`, `Shift+F`, `Ctrl`+wheel, `Ctrl+Shift`+wheel, `Shift`+wheel, zoom slider; dimming of muted and implicitly muted tracks (since `m5-ui-port-arrange-canvas`: the header at 45 % and the clips at 50 %, the lane undimmed, 1.2); empty-session guidance.
- Acceptance: track names are never covered by clips; each zoom and scroll gesture changes the view as section 3.2 says and never scrolls the page; zoom keeps the position under the pointer fixed (`H` and `G` zoom about the project cursor when it is in view and about the view's centre otherwise); a frame in which only the cursor moved does not redraw the content layer; clip move, trim, place and delete still commit one revision each; the track list / event display boundary drags within 140–420 px, never collapses, moves with the arrow keys and restores 216 px on double-click, and its size is stored in `siann.layout.v1`; review items A2, A14, A15, B12, B13, B14 are closed.
- Tests: unit (geometry, zoom about a point, ruler subdivision, colour assignment, info-line values); e2e (each zoom gesture, scroll, drag with tooltip, rename, track height).
- Tour states changed: 01-22 (every state shows the project zone since m5-ui-shell); the review reads 01, 02, 06, 07, 10, 11, 12.
- Protocol used: `command.execute` with `clip.move/trim/place/remove`, `track.rename`, `track.add`, `track.set_mute/solo`; `GET /v0/peaks/<hash>`.
- Risks: the largest ticket; may land as two PRs (track list and layers, then ruler and zoom).

**P1-4 MixConsole and Inspector basics** (`m5-ui-mixer`)

- Scope: lower-zone strips in track order with Cubase's layout (pan, M S, fader with meter, level and peak values, name on the colour); fader on a new `mixer/taper.ts` (breakpoints in 4.5 C7) that replaces m5-mixer's linear -60..+12 dB range input; `Ctrl`-click reset, `Shift` fine, double-click to type, value tooltip, for every value control (the wheel waits for its preference, phase 3); one meter canvas with peak hold, clip indication, and a peak value that resets on click; meter-only master strip; the Inspector's Track tab with name, colour, M, S, volume and pan built from the same controls.
- Acceptance: one revision per fader gesture, as today, and a held fader keeps its lease; values are dB with one decimal and L/C/R; `Ctrl`-click sets 0.0 dB or C in one revision; a stored gain above +6 dB pins the cap at the top and shows the true value; meters draw at display rate with zero React commits; the Inspector and the strip of the selected track always agree; review items A3, A4, A5, A16, A17, B11, B17 are closed.
- Notes: values use one one-decimal formatter (`formatDb`: `+1.5 dB`, `-6.0 dB`, `0.0 dB`, `-inf dB`), rounded half away from zero so a gain and its negation read as mirror images (`-650` mdB reads `-0.7 dB`, like `+650` reads `+0.7 dB`), shared by the track header and info line (P1-3) and the MixConsole and Inspector (P1-4); `formatMilliDb` keeps two decimals for the plan wording of `plans/describe.ts` (P1-5's area). The Inspector shows the app's selected track (a track id), the selection model of P1-3's track list: a selected clip selects its track, a header click selects a track, a reconnect clears it. Track colour is the renderer's stable hash of the track id (3.0) in P1-3's `timeline/track-colour.ts` and its `--track-<n>` tokens; the Inspector shows it and cannot change it (no command until E-2). P1-4 therefore depends on P1-3 and lands after it. The zero-commit count uses the profiling bundle of 5.6.
- Tests: unit (taper with the +6 dB top, format, peak hold, knob mapping); e2e (drag, `Shift`-drag, `Ctrl`-click, typed value).
- Tour states changed: 01-22 (every state shows the lower zone's MixConsole and the left zone's Inspector since m5-ui-shell); the review reads 04, 07, 08, 09.
- Protocol used: `gesture.*`, `command.execute` with `track.set_gain/pan/mute/solo`, realtime meter frames, `meters.legend` including `master`.

**P1-5 Plans tab** (`m5-ui-plan-panel`)

- Scope: plan cards with first step, step count, relative time, state badge and short hash; steps in user wording, numbered from 1, with select all and none; only the actions valid in the current state, one filled primary; "Approve and apply" and "Audition" as chains of today's methods; reason field on reject; hearing switch and a persistent banner while a proposal is heard; stale badge with the reason and Approve disabled; "split" label from `parentPlan`; raw JSON behind a disclosure; toast and badge on a new plan.
- Actions per state (architecture spec, Frontend, plan review): validated: "Approve and apply" (primary; "Approve N of M" with a proper subset ticked: `plan.approve {steps}`, then `plan.apply` of the sub-plan the answer names), "Audition" (approve, propose, hear), Reject; approved: Apply (primary), Audition (propose, hear), Reject; proposed: Merge (primary), Hear main or Hear proposal, Discard. A chain stops at the first refusal and retries nothing. Steps are numbered from 1 and all ticked by default; protocol indexes stay 0-based.
- Card time: no protocol field carries a plan's submission time, so the card shows when this renderer first learnt of the plan through `plan.changed`; for a plan first seen in `plan.list` (after a connect or reload) it shows `rejectedAt` or `approvedAt` when the plan has one and no time otherwise. A submission time from the engine belongs to E-7.
- Naming without ids: in the Plans tab a clip is named by its track and position, a track added by an earlier step by that step's name, a removed or unknown entity by its kind only; every op of the engine's command set gets catalog wording and an unknown op a generic line, with the raw step behind the row's disclosure. Positions in plan wording are seconds (`format.ts`) until m5-ui-transport lands the bars and beats formatter, then follow the primary display format.
- Rejection and split: a rejected plan that another plan names as `parentPlan` shows "Split, N of M approved" instead of the engine's own note ("partially approved as sha256:..."); any other rejected plan shows its `rejectionNote`. Because `plan.changed` carries neither the note nor `approvedAt` (E-7), the renderer re-reads `plan.status` when a held plan becomes rejected or approved. (Note, 2026-11-15: E-7 landed with `m5b-engine-plan-metadata`, and `plan.changed` now carries `rejectionNote`, `title`, `intent` and `actor`, but still not `approvedAt`. Since `m5b-ui-plan-metadata` the store merges the event's state, `proposalBranch`, `title`, `intent`, `actor` and `rejectionNote` into the held plan, and the re-read on rejected ends there: a rejected plan's note comes from `plan.changed` without a request, and only an event without a note, from an engine older than E-7, still re-reads `plan.status`. The re-read on approved stays, for `approvedAt`.)
- Acceptance: no milli-dB, pan units or entity ids are visible without opening a disclosure; "Approve and apply" sends `plan.approve` then `plan.apply`, and a refusal of the second leaves the plan approved and is shown; "Audition" sends approve, propose, hear and the card reads "approved for audition"; the banner is visible from the event display and the MixConsole whenever `audition.changed` reports a branch; review items A6 (banner), A7–A9, A12, A13, B4–B10 are closed.
- Tests: unit (diff, wording per locale, action set per state, chained actions with a refusal at each position, toasts); e2e (MCP submit, partial approve, reject with reason, stale).
- Tour states changed: 13–20.
- Changed by P1-13 (decided by the maintainer, 2026-11-15; 10.7, 3): the card's summary line is the count chips instead of the first step and the step count, the primary button reads "Approve N of M" also when every step is ticked, and the step rows take the mockup's wording, a title and a second line with the old value struck and the new one emphasised. The action sets and their chains are unchanged. P1-13 also changes, as its notes in 10.10 say: one card plus history rows instead of a card per plan, with a default selection; the reason field opens on the first press of Reject; the diff table goes, each preview entity behind its step's disclosure or the "Other changes" row; the split, rejection and part-of wording moves to a history row's detail line or the card's head; step positions are bar.beat. The rest of this section is P1-5 as it landed.
- Protocol used: `plan.list/preview/status/approve/reject/apply/propose`, `audition.hear`, `proposal.merge/discard`; events `plan.changed`, `audition.changed`.

**P1-6 Connection states** (`m5-ui-connection`)

- Scope: full-width banner and inert, dimmed zones while disconnected; toast on reconnect with the recovered revision; selection cleared.
- The start: while the window waits for its first connection to the shell's engine it shows no banner, so a normal launch does not flash one. That wait is bounded: a failed launch the shell reports (its endpoint bridge announces no endpoint after an exit, a protocol error or giving up), a first connection that fails after its socket opened, or 10 s without a connection end it, and from then on the window is disconnected as above. The first connection after a failed start is no reconnect (no toast). A plain tab has no shell and is disconnected from the start.
- Acceptance: no control sends a request while disconnected; review items A10, A11 are closed.
- Tests: e2e on the existing crash scenario, and on a first launch that fails.
- Tour states changed: 21, 22.
- Protocol used: the connection state of `SessionClient`.

**E-1 Engine and protocol: locators, cycle and metronome** (`m5-ui-engine-loop-click`; engine work, its own PR series)

- Scope, for the engine's design review:
  - **Locators are session data** (maintainer decision). A document entity holds the left and right locator as audio-domain frames. A command `session.set_locators {left, right}` changes them through `command.execute`, so the change is one revision, journaled, undoable, reachable from plans and MCP, announced by `session.changed`, and restored when the session opens. Shape (gate locators-entity-shape, resolved 2026-11-13): a singleton entity `locators` with ID `locators`, `{left, right}` as decimal strings, so `changedIds` names `locators:locators`. The document format becomes `siann.session_document.v2`; a v1 bundle opens through a migration that adds nothing (no locators until first set, every recorded hash kept) and is written as v2 at its next checkpoint. `0 <= left < right <= 2^42` is enforced (`invalid_locators`).
  - **Cycle on/off is transport state**: `transport.set_cycle {enabled}`. Playback wraps from the right locator to the left sample-accurately while enabled. Not a revision, so toggling does not fill the undo history. The flag is written into the checkpoint (`transport: {cycle}`, absent means false) with every checkpoint write (`session.save` and the automatic checkpoint every 50 revisions), not when it is toggled, so a reopened session has the cycle state of its last checkpoint (open question 11's default). The engine host keeps it across device changes and takes it from the session on `session.open`.
  - **Metronome**: `transport.set_click {enabled, gainMilliDb?}`. The click is generated by the graph driver from the tempo map at the session rate, added after the graph's output (so after the master meter) and before device-side SRC, only while playing, and never reaches renders or bounces (the offline driver has no click path). Beat n starts at `TempoMap::toAudio(n * 1920)`; until E-10 the accent falls every fourth beat from tick 0. The sound is a 10 ms decaying sine, 1760 Hz accented and 880 Hz otherwise. `gainMilliDb` is an integer in [-60000, 0], default -12000; omitted keeps the current value. The click state is not stored in the bundle.
  - Cycle and click states are reported in the results of the `transport.*` methods and in `engine.status`, and a `transport.changed` event is published when either changes, whoever asked. `engine.capabilities` lists the methods and `features.locators`, `features.cycle`, `features.click`. MCP tools wrap the two transport methods in the propose scope.
  - The renderer's read model and its fixture generator learn the `locators` entity in this ticket (no visible UI; tour states unchanged), so the existing shell keeps working once any client sets locators. The same applies to the Node plan hasher's `ENTITY_TYPES` in `src/hash/plan-hash.js`.
- Acceptance: setting the locators commits one revision whose undo restores the previous pair; a session saved with locators and reopened reports the same pair; a plan step may set them and `plan.preview` shows the entity; a 4-bar cycle plays 100 passes with no gap or drift at the wrap (null test against the same audio laid end to end); the click lands on the beat within one sample across a tempo change; a render started with the click on contains no click; a second client sees `session.changed` for the locators and `transport.changed` for cycle and click.
- Tests: command tests (validation, undo, journal replay); session round trip, a literal v1 bundle, and the cycle flag across a checkpoint; engine integration on the fake device (no click in renders, cycle and click across `engine.select_device`, the cycle flag of a bundle `session.open` opens); protocol tests for the methods, error codes and events; MCP wrapper tests; the renderer read model with a `locators` ref.
- Risks: the wrap interacts with disk-stream read-ahead; `m6b-punch-loop` must reuse these locators for punch, not define another range.

**P1-7 Locators, cycle and metronome in the UI** (`m5-ui-loop-click`; depends on E-1)

- Scope: the upper half of the ruler as section 3.2 describes (draw, move, adjust, `Ctrl`-click and `Alt`-click, click to toggle cycle); the tint over the tracks; cycle button and `Num /` and `/`; `P` locators to selection and `Alt+P` loop selection; `Num 1` / `Num 2` and `Shift+1` / `Shift+2`; `Ctrl+Num 1` / `Ctrl+Num 2`; the locator display; metronome button and `C`, with a level control on right-click. All of it renders only when the engine lists the methods. The locator display is rendered only while the locators entity exists (3.0, document fields); until then its cell is empty and keeps the width of `--display-locators-empty-w` (3.0; 10.7, 5).
- Acceptance: the band and both buttons always show the engine's state, including changes by another client, an undo, or an agent's plan; drawing the range sends one `session.set_locators` on release, dragging an end adjusts it, `Ctrl+Num 1` and `Ctrl+Num 2` set the left and right locator to the cursor, and `Ctrl+Z` restores the previous range; the rules of 3.2 for setting one locator hold; the locator display shows the range in bars and beats; reopening the session shows the same range; against an engine without E-1 none of the controls is rendered, their space stays empty (3.0) and no request is sent.
- Tests: unit (band geometry, snapping, capability gate); e2e (draw, move, toggle, undo, reopen; toggle the click; the same spec against capabilities without the methods).
- Tour states changed: the top bar in every state (01–22 and 25: the cycle button and the metronome button join the transport, because the tour runs on an engine that has listed the E-1 methods since E-1 landed); nothing else in them changes; appends 23 "locators set, cycle on" and 24 "metronome on". (Until 2026-11-15 this line said "none of 01–22", which the rule that an unnamed state must not change made impossible.)
- Without an audio device: the cycle and metronome buttons are disabled with the reason, as the transport buttons are (3.0), and their keys do nothing, because the engine answers `no_device` to `transport.set_cycle` and `transport.set_click`. The locator band stays editable: `session.set_locators` needs no device. `Alt+P` and a click on the range do nothing without a device (3.2).
- Protocol used: `command.execute` with `session.set_locators`, `transport.set_cycle`, `transport.set_click`, `transport.changed`, `engine.status`.

**P1-8 Editing by Cubase's gestures** (`m5-ui-edit-basics`)

- Scope: tools `1` and `3`; `Alt`-drag copy; `Ctrl`-drag constrain; `Alt`-click and `Alt+X` split; `Ctrl+D` duplicate; resize from the lower corners with `Ctrl` to disable snap; the clip volume control; snap on `J` with type Grid and grid types Bar, Beat and Adapt to Zoom; `Shift`-click and `Ctrl+A` selection; `L`, `N`, `B`; `Alt+S` and `Shift+E`; `M` and `S` on the selected track; track selection; `Shift+Delete` with confirmation.
- Acceptance: each operation commits exactly one revision and one undo restores the previous state; a split at bar 3 of a clip with a non-zero source offset yields two clips whose audio is continuous (the right piece's `sourceStart` is the left piece's plus its length); a duplicate of several clips lands as one unit directly after the selection; with snap on and grid Bar, a dragged clip lands on bar lines and `Ctrl` while resizing ignores the grid; Adapt to Zoom changes the grid step when zooming.
- Tests: unit (a command builder per operation, following `clip-commands.test.ts`; snap maths per grid type); e2e (each operation, asserting one revision and a correct undo).
- Tour states changed: 01–22 (every project-zone state shows the edit toolbar: Object Selection and Split, Snap, grid type); 10, 11, 12 also show the corner handles and the snapped drop, and 13–22 keep the snapped clip position; the review reads 01, 10, 11, 12; appends 25 "clip split and duplicated".
- Protocol used: `command.execute` with `clip.place/trim/move/remove/set_gain`, `track.set_mute/solo`, `track.remove`.
- Risks: the largest gesture surface in phase 1; the tool-modifier table (the second small table of 3.6, `keys/tool-modifiers.ts`, created by this ticket: P1-1 created only the key table) keeps it in one place.
- Notes:
  - Key rows (scope project, Cubase preset): `1` select tool, `3` split tool, `Alt+X` split at cursor, `Ctrl+D` duplicate, `J` snap on / off, `Ctrl+A` select all, `L` locate selection start, `N` / `B` next / previous clip, `Alt+S` zoom to selection, `Shift+E` zoom to the selected clip (Zoom to Event), `M` / `S` mute / solo the selected tracks, `Shift+Delete` remove the selected tracks. Tool modifiers: copy `Alt`, split-click `Alt`, constrain `Ctrl` (`Cmd` on macOS), ignore snap while resizing `Ctrl` (`Cmd`), fine `Shift`. A pointer that moves less than the drag threshold (3 px) is a click, so `Alt`-click splits and `Alt`-drag copies; the constrained axis is the dominant one once the pointer is 4 px away.
  - Snap type Grid is absolute: a moved or copied selection moves by the delta that puts the dragged clip's start on the nearest grid line, a resized edge lands on a grid line, a split by click and a placement land on a grid line; `Alt+X` splits at the cursor as it is. Grid Bar is 7680 ticks, Beat 1920 (4/4 until E-10), through `root.tempo`. Adapt to Zoom takes the finest step of 1/64 note, 1/32, 1/16, 1/8, a beat and a bar (120, 240, 480, 960, 1920, 7680 ticks) whose lines are at least 10 px apart at the current zoom, and Bar when none is; so it never goes below 1/64 or above a bar.
  - The snap state (on / off and the grid type) is a view setting kept in `siann.layout.v1` with the zone layout, per user and not per session, and never sent to the engine; a stored layout without it reads as snap on, grid Adapt to Zoom (4.5 C10).
  - `M` and `S` with several tracks selected set every selected track to the opposite of the primary (last clicked) track's state, in one `command.execute`. The track selection is a primary track plus a set (click selects one, `Ctrl`-click toggles, `Shift`-click selects the range from the primary in track order); the Inspector shows the primary.
  - Tour state 25 is numbered explicitly: the tour writes it after 22 and leaves 23 and 24 to P1-7.

Phase 1 ends with the maintainer's review of the tour in three locales (human gate `ui-redesign-review`) and the confirmation of the glossary (`zh-glossary`).

### Phase 2 — plan review in place (no protocol change)

Harness: P2-1 and P2-2 are `m5b-ui-ghosts`, P2-3 is `m5b-ui-audition` (M5b, section "Usable release" below).

- **P2-1 Ghost model.** Pure function from the plan's steps, its `plan.preview` entities and the snapshot to ghost descriptors, filtered by ticked steps (the rules are in 4.2). Tests: unit per change kind. Later features add kinds to the model, each with its unit test: `m5b-ui-fades` the kind `fade`, `m5b-ui-markers` the marker kinds, `m5b-ui-sends-buses` the bus and send kinds; each names `m5b-ui-ghosts` in its `dependsOn`.
- **P2-2 Ghosts in the event display, MixConsole and Inspector.** Drawing of 4.2; step-to-ghost hover and locate; the toolbar pill. Acceptance: unticking a step removes exactly its ghosts.
- **P2-3 Audition presentation.** Violet frame, `Shift+A`, ghosts solid while the proposal is heard, structural edits disabled then; branch snapshot from `proposal.changed` and `session.fetch`. Risk: the branch snapshot must be dropped on `proposal.closed` and on reconnect.

### Phase 3 — the rest of Cubase's editing

Harness: the part of this phase the usable release needs is in M5b (`m5b-ui-edit-more`, `m5b-ui-fades`, `m5b-ui-inserts-master`, `m5b-ui-media`, `m5b-ui-keymap`, and since 2026-11-15 `m5b-ui-editor-channel` and `m5b-ui-notepad`); section "Usable release" below lists what stays here.

Range Selection tool and its operations; Glue, Erase, Zoom and Play tools; snap types Events, Grid Relative, Shuffle and Cursor; repeat, cut/copy/paste and their variants; nudge; slip content; rubber-band selection; exclusive solo; info-line editing; Inspector sections and insert slots with `e`; the Channel tab; the editor in the lower zone; Media tab; stationary cursor; zoom history; context menus and the toolbox on right-click; the key-command editor. Tests: a unit per command builder and an e2e per operation asserting one revision and a correct undo.

### Phase 4 — GPU and scale (with M6c's 64-track criterion)

Peak worker and LRU; WebGL2 content layer with instanced clips and peak textures, Canvas2D kept as fallback, context-loss recovery; virtualised track list and strips with visibility and filtering; the performance scenario (a generated 64-track, 2,000-clip session, with the budgets of 5.6 as assertions on the reference machine; the scenario itself lands in M5b as a nightly report, `m5b-nightly-quality`, and this phase turns its budgets into assertions). Risk: runners without a GPU need SwiftShader or the comparison runs on the Windows and macOS machines only.

### Phase 5 — later milestones and windows

Automation (M6a); recording, takes and comping (M6b); sends, groups, folders and VCA (M6c); generic plugin parameters; the MixConsole window on `F3`; workspaces; the "Logic" key preset; tablet layout for remote control (M7). The agent composer moved to M5b on 2026-11-15 (4.4).

### Engine tickets

E-1 is in scope. The others are separate tickets on the engine side; each control stays hidden (3.0) until its ticket lands. In the order they unblock UI:

| # | Ticket | Unblocks |
|---|---|---|
| E-1 | Locators as a document entity, cycle, metronome | P1-7 (in scope) |
| E-2 | `track.set_color` | User-chosen colours, shared with other clients and agents |
| E-3 | `track.move {id, index}` | Reordering tracks and channels |
| E-4 | `clip.rename`; original file name on the media entity | Clip names, `F2` |
| E-5 | `media.import` | Dropping files, the Media tab |
| E-6 | `plan.propose` on a validated plan | Audition without approval |
| E-7 | Plan metadata: title or intent, actor, rejection note in `plan.status` and `plan.changed` (M5b: `m5b-engine-plan-metadata`) | Plan titles, the agent row, the reject loop |
| E-8 | Marker and cycle-marker entities with their commands (M5b: `m5b-engine-markers`) | Marker track, `Shift+3..9` |
| E-9 | `clip.set_fade` (M5b: `m5b-engine-clip-fades`), crossfades, `clip.set_mute` (M6a: `m6a-engine-clip-mute`) | Fade handles, `X`, the Mute tool |
| E-10 | Time signature map, `session.set_signature` | Editing the signature, correct bars, click accents (the read-only 4/4 display is M5b's `m5b-ui-signature` and needs no engine work) |
| E-11 | Master gain in the document, with a command and a gesture target | Master fader |
| E-12 | Plans persisted in the bundle | Plans that survive a restart |
| E-13 | DSP load in `engine.status`; loudness meter (M5b: `m5b-engine-load-loudness`) | Top-bar load, LUFS on the master, Meter tab |
| E-14 | Connected MCP clients in `engine.status` (M5b, with E-7 in `m5b-engine-plan-metadata`) | Agent presence, the agent row, the "ask the agent" box |
| E-15 | Extra allowed Origins and HTTP serving of the bundle (`m7-lan-mode`) | A browser tab on a real engine |
| E-16 | `session.history` (revision envelopes, paged) and undo to a chosen revision | The edit history list |
| E-17 | Solo Defeat on the track entity | `Alt`-click S |

Not needed, after checking the code: `clip.split` and a slip command (compositions of `clip.trim` and `clip.place`), a master meter (published as `master`), branch read access (`session.fetch` with a branch revision plus `proposal.changed`), exclusive solo (several `track.set_solo` in one `command.execute`).

### Usable release — criteria A to I (M5b)

Goal, set by the maintainer on 2026-11-14 (GitHub #83 is the main line): a version that opens, can be used, and is operated as Cubase is. This section maps the goal's nine criteria to harness features. Phase 1 stays in M5 (`m5-ui-*`). Everything else the goal needs is the milestone **M5b "Usable release"** (`.claude/milestones/M5b.json`), which runs after M5 and before M6a.

| | Criterion | Features | Proof |
|---|---|---|---|
| A | One command or an installer opens the app on Windows; no manual preparation of the engine or the environment. The Mac is checked through `siann-macos` | `m5b-package-windows` | `app/test/e2e/packaged.spec.ts` > "the packaged app starts its own engine, connects, reports AGPL and the commit, plays, and leaves no engine behind"; `test/package/imports.test.js`; `test/package/licences.test.js` (the `package` CI job: build, silent install, smoke run, uninstall); gates `installer-hands-on` and `macos-run` |
| B | New or open a project, import audio by drop or from the Media tab, add tracks, save, reopen: everything is still there | `m5b-engine-project-media`, `m5b-ui-project`, `m5b-ui-media`; tracks from `m5-ui-arrange` | `app/test/e2e/cubase-walkthrough.spec.ts` > "B: project, import, save and reopen" (same document hash after the reopen) |
| C | Bars and beats ruler, grid and snap, zoom and scroll, clip move, copy, split, glue, trim, fades, clip volume, `Ctrl+D`, undo and redo, markers, a cycle range saved in the project | `m5-ui-arrange`, `m5-ui-edit-basics`, `m5-ui-transport` (undo), `m5-ui-engine-loop-click`, `m5-ui-loop-click`; `m5b-ui-edit-more` (glue and the rest), `m5b-engine-clip-fades`, `m5b-ui-fades`, `m5b-engine-markers`, `m5b-ui-markers` | `app/test/e2e/cubase-walkthrough.spec.ts` > "C: ruler, snap, zoom, edits, undo and redo, markers and cycle" |
| D | Play, stop, record, cycle, metronome, count-in, playhead and position display, numeric keypad and laptop keys | `m5-ui-transport`, `m5-ui-loop-click`; `m5b-engine-punch-count-in`, `m5b-ui-recording`, `m5b-ui-keymap` (every keypad command has a second key) | `app/test/e2e/cubase-walkthrough.spec.ts` > "D: transport keys, cycle, metronome, count-in and record" |
| E | MixConsole: vertical faders to +6 dB on a dB scale, pan, M, S, meters with peak hold and clip indication, inserts, sends, bus and master faders | `m5-ui-mixer`; `m5b-engine-master`, `m5b-ui-inserts-master`, `m5b-engine-buses-sends`, `m5b-ui-sends-buses` | `app/test/e2e/cubase-walkthrough.spec.ts` > "E: faders, pan, mute, solo, meters, insert, send, bus and master" |
| F | Recording: choose the input, record enable, monitor, record into a clip | `m5b-engine-record`, `m5b-engine-monitoring`, `m5b-ui-project` (Studio Setup), `m5b-ui-recording` | `app/test/e2e/cubase-walkthrough.spec.ts` > "F: input, arm, monitor and record into a clip" (the fake device's loopback); gate `audio-hardware` |
| G | Agent plans shown as ghosts in the event display and on the MixConsole; audition A/B, approve, partial approve, reject, merge | `m5-ui-plan-panel`; `m5b-ui-ghosts`, `m5b-ui-audition` | `app/test/e2e/cubase-walkthrough.spec.ts` > "G: plan ghosts, audition, partial approval, merge and reject" |
| H | Cubase key commands by default; English, Traditional Chinese, Simplified Chinese | `m5-ui-shell`, `m5-ui-i18n`; `m5b-ui-keymap`; every M5b UI feature adds its strings to the three catalogs | `app/test/unit/key-audit.test.ts` > "every reference row is bound to its chord with the same command, or carries a reason"; `app/test/e2e/keymap.spec.ts`; `app/test/e2e/i18n.spec.ts` > "the system language decides the first launch, the switch is live, the choice survives a restart"; `app/test/e2e/i18n-fit.spec.ts` > "no labelled control overflows or wraps its label in any locale at either window size" |
| I | A Cubase user's walkthrough passes end to end (Playwright, B to G), and the screenshot tour is complete in three languages | `m5b-cubase-walkthrough` | `app/test/e2e/cubase-walkthrough.spec.ts` in the app CI job and against the installed build in the package job; `app/test/e2e/ux-tour.spec.ts` > "UX screenshot tour" and > "Cubase walkthrough tour"; `test/tour-output.test.js`; gate `final-tour-review` |

The Proof column names tests in one form: a backticked repository path (`app/...`, `test/...`), optionally followed by `>` and the title of a test or test step in that file in double quotes; a backticked word without a slash is a gate or a CI job. `test/usable-release-criteria.test.js` (in `npm test`, on every OS) reads this table and fails when a row of A to I is missing, a named file does not exist or a named title is no longer a test or a test step of its file (`m5b-cubase-walkthrough`).

**Order.** Engine and protocol work lands before the UI that uses it, and the manifest's waves say so:

| Wave | Engine, protocol, packaging | UI |
|---|---|---|
| 1 | `m5b-package-windows`, `m5b-engine-project-media`, `m5b-engine-record`, `m5b-engine-plan-metadata` | `m5b-ui-ghosts`, `m5b-ui-signature` |
| 2 | `m5b-engine-clip-fades`, `m5b-engine-master`, `m5b-engine-monitoring`, `m5b-engine-load-loudness`, `m5b-engine-agent-requests` | `m5b-ui-audition`, `m5b-ui-project`, `m5b-ui-plan-metadata` |
| 3 | `m5b-engine-markers`, `m5b-engine-buses-sends`, `m5b-engine-punch-count-in`, `m5b-engine-track-notes` | `m5b-ui-media`, `m5b-ui-edit-more`, `m5b-ui-meter`, `m5b-ui-composer` |
| 4 | | `m5b-ui-fades`, `m5b-ui-inserts-master`, `m5b-ui-recording`, `m5b-ui-notepad` |
| 5 | | `m5b-ui-markers`, `m5b-ui-sends-buses`, `m5b-ui-editor-channel` (after `m5b-ui-fades`: 10.11, 10) |
| 6 | | `m5b-ui-keymap` |
| 7 | | `m5b-cubase-walkthrough` |

**What moved between milestones (2026-11-14).**

- From M6b to M5b: monitoring modes (`m6b-monitoring` is now `m5b-engine-monitoring`), and the punch, pre-roll and count-in half of `m6b-punch-loop` (now `m5b-engine-punch-count-in`). What stays in M6b is `m6b-loop-takes` (loop record with a take per pass and playlists), `m6b-rf64`, `m6b-midi-record` and the one-hour criterion.
- From M6c to M5b: `m6c-buses-sends` is now `m5b-engine-buses-sends`. M6c keeps groups and VCAs, sidechain, bounce and the 64-track criterion.
- New in M5b, owned by no milestone before: recording through the protocol in the engine process (`m5b-engine-record`; until now only `siann-cli record` could record), and the engine tickets E-5, E-8, E-11 and parts of E-4 and E-9.
- Not moved: automation (M6a). Nothing in A to I needs it. Its parts of the mockup are owned by M6a's `m6a-ui-automation` (10.5) and their space stays empty until then.

Where sections 3.0 to 3.7 and "Phase 5" above say M6b for record, record enable, monitor, punch, pre-roll and count-in, or M6c for sends, read M5b. Takes in lanes and comping stay M6b; routing to groups, folders and VCAs stay M6c.

**Tickets.** Acceptance is in the manifest; this is the scope each one settles. Conventions are those of phase 1 (tests, tour, strings in three catalogs, the capability rule of 3.0).

- **UR-1 Launch and installer** (`m5b-package-windows`). Two paths. From a checkout, `npm run app` at the repository root does everything: app dependencies, renderer build, engine build when missing, launch. For a user, an NSIS installer built by electron-builder (MIT; one of the two packagers the architecture spec's Libraries table names; chosen because NSIS is built in, where Electron Forge needs a maker per target) holds the app and the desktop engine. The installer is **unsigned**: no certificate is created, bought or stored, and Windows SmartScreen will warn; signing is a later decision for the maintainer. The package as a whole is AGPL-3.0-or-later because the desktop engine links JUCE (ADR-0017), and it carries the licence texts and the source offer the status bar already shows. macOS keeps `npm run app`; the signed bundle is `m0-macos-bundle` behind its gate.
- **UR-2 Create, import, names** (`m5b-engine-project-media`; E-5 and the media half of E-4). `session.create`; `media.import` as a job with offline conversion to the session rate and peaks; an optional `name` on the media entity so the UI can show file names. Formats are WAV and FLAC, as the decoder has today. Both methods touch paths on the user's disk, so the MCP propose scope does not get them.
- **UR-3 Recording through the protocol** (`m5b-engine-record`). The engine process opens device inputs; a track has an input (document) and an armed flag (engine state, like cycle); `transport.record` captures and commits one revision per stop; pending takes after a crash are offered through the protocol. Recording with cycle on runs straight through until `m6b-loop-takes`.
- **UR-4 Projects and Studio Setup** (`m5b-ui-project`). New, Open, recent, Save, a start view, and the device dialog (output, input, rate, buffer, latency). The dialogs are the shell's; the renderer's only contact with Electron stays `index.tsx`. Save is `session.save`; because every revision is journaled, closing never loses work and there is no "save changes?" prompt. With no bundle to start on (none recorded, or the last one gone) the shell launches the engine on a scratch bundle in user data, never listed as recent, and the renderer shows the start view over the zones until New or Open succeeds. The saved mark (a `•` after the session's name in the top bar and the window title) is the renderer's: its baseline is the head revision at the window's first sync, at each `session.opened` and the revision `session.save` answers, so a session reopened with journaled, unsaved revisions starts unmarked (`docs/harness/follow-ups.md`). The status bar's "Saved · rN" names that baseline, so it never names an unsaved head while the mark shows; the head revision is one of the About panel's diagnostics.
- **UR-5 Import in the UI** (`m5b-ui-media`). Drop from the OS onto the event display, and the Media tab (list, search, import, drag to the event display, rename, remove of unused media). Clip titles become the media name. The Media tab replaces the Pool window of P1-16, and `Ctrl+P` opens it (10.8, 1).
- **UR-6 Fades** (`m5b-engine-clip-fades`, `m5b-ui-fades`). The fade half of E-9: fade in and fade out with a linear or equal-power curve. Crossfades stay in E-9; clip mute is M6a's `m6a-engine-clip-mute` (10.11).
- **UR-7 More editing** (`m5b-ui-edit-more`). The part of phase 3 that criterion C names or that a Cubase user reaches for in the same breath: Glue and Erase tools, cut, copy and paste, repeat, nudge, rubber band, snap types Grid Relative, Events and Magnetic Cursor, an editable info line. The rest of phase 3 is not in the usable release: Range Selection, Zoom and Play tools, Shuffle, slip, zoom history, stationary cursor, context menus and the key-command editor. Of the mockup's nine tools this ticket therefore lands two, Glue and Erase; the boxes of the other five stay empty through M5b, and each has an owner (decided by Fable, delegated by the maintainer, 2026-11-18; 10.11): Range Selection, Zoom, Mute and Play are M6a's `m6a-ui-tools`, Draw is `m6a-ui-automation`. (The lower-zone editor and the Channel tab were on this list until 2026-11-15; they are UR-18 now.)
- **UR-8 Recording in the UI** (`m5b-engine-monitoring`, `m5b-engine-punch-count-in`, `m5b-ui-recording`). Record enable on header, strip and Inspector; monitor and input in the Inspector (10.11, 16); Record on the transport bar, punch, pre-roll and count-in in its record options panel (10.11, 17); the growing red clip; recovery of pending takes.
- **UR-9 Markers** (`m5b-engine-markers`, `m5b-ui-markers`; E-8). Position and cycle markers on one marker track. `Shift+1` and `Shift+2` stay the locators (3.6); markers 3 to 9 take `Shift+3..9` and `Num 3..9`. The engine numbers markers from 1 per kind, so the digit keys address position markers only, and position markers 1 and 2 are reached with `Shift+N` / `Shift+B`.
- **UR-10 Master, inserts, sends, buses** (`m5b-engine-master`, `m5b-ui-inserts-master`, `m5b-engine-buses-sends`, `m5b-ui-sends-buses`; E-11). The master fader; insert racks on the existing plugin methods; buses with their own strips; sends pre or post fader; output routing to a bus. Of the master, M5b lands the fader; its mute, insert rack and `e` are M6c's (`m6c-engine-master-channel`, `m6c-ui-master-channel`; 3.4, 10.11).
- **UR-11 Key commands** (`m5b-ui-keymap`). The Cubase preset audited row by row against `research/cubase.md` section 7 (the reference table, its reasons and the list of differences: 3.6); a second key for every keypad command (the fallbacks of 3.6); the remaining transport keys: wind, nudge cursor and the tempo field (3.1); the application menu's seven menus and every tooltip read the same table, and no key is written anywhere else; a read-only, searchable Key Commands list in the three languages (Help > Key Commands, tour state 39). The decisions are 10.11, 26.
- **UR-12 Walkthrough and tour** (`m5b-cubase-walkthrough`). One Playwright scenario over B to G by real keys and pointer gestures, in three locales, in CI and against the installed build; the tour extended over every new state. Where the window offers no key or pointer path (the application menu's Add Bus, the native file dialogs of New Project and Import, a drop from the OS, the list of a native `<select>`, quit and relaunch), the scenario uses the app's own entry point as the existing specs do, and its input is the fake device's loopback (10.11, 27).

**Added on 2026-11-15: the parts of the mockup that had no owner** (decided by the maintainer; section 10.5). These tickets are not needed by criteria A to I. They are in M5b because the finished window must match the mockup (section 10), and each one's engine work lands first.

- **UR-13 Plan metadata and agent presence** (`m5b-engine-plan-metadata`, `m5b-ui-plan-metadata`; E-7 and E-14). A plan carries an optional title and intent, outside its hash, and the actor the server recorded for it; `engine.status` lists the connected agents. The card leads with the title and intent, and an agent row heads the Plans tab. Tour states: the row and the titled card show in 13 to 22, the Plans states of the M5 tour (in 21 and 22 the engine is lost and restarted, the tour's agent is gone with it, and the row reads "No agent connected"); 26 is the Pool's state and shows no Plans tab change of its own, and 27 and 28 do not exist until `m5b-ui-ghosts` and `m5b-ui-audition` land, which shoot them with the titled plan; 41 is a titled plan with its intent and the agent row connected.
- **UR-14 Load and loudness** (`m5b-engine-load-loudness`, `m5b-ui-meter`; E-13). DSP load in `engine.status`; a BS.1770 loudness meter on the master. DSP load in the top bar, LUFS-S on the master strip, and the Meter tab. The mockup draws the tab's label only; its content is built from the shared rules and tokens (`.z-head`, `.meter`, `.ch`, `.readout`, `.btn`), laid out by `shell.css` with existing tokens. Tour states: the top bar in every state (the DSP load) and the master strip in every state that shows the MixConsole; 40 is the Meter tab while playing.
- **UR-15 Time signature display** (`m5b-ui-signature`). Display only: a read-only 4/4, taken from the constant the bar maths uses. The maintainer left the choice between this and the signature engine work to the author; E-10 stays out of M5b because a signature map changes the tempo map, the grid, snap, the click and every bar the UI prints, which is a milestone's worth of risk for one cell of the display. `Shift+C` stays unbound until E-10.
- **UR-16 Ask the agent** (`m5b-engine-agent-requests`, `m5b-ui-composer`). A request from the user to an agent connected over MCP, as 4.4 describes; no agent runtime is added. Human gate `agent-request-shape`, resolved 2026-11-15: `agent.request` from the UI, `next_request` and `answer_request` for the agent, 4,000 characters and 16 open requests per agent (`agent_busy`).
- **UR-17 Notepad** (`m5b-engine-track-notes`, `m5b-ui-notepad`). A notes field on the track with its command (one revision, undoable, reachable from plans; plain text of at most 16,384 UTF-8 bytes, with tab, LF and CR the only control characters and no display-unsafe character, as a plan's intent, architecture spec "siann-model"), and the Inspector's Notepad section.
- **UR-18 Editor tab and Channel zone** (`m5b-ui-editor-channel`). The lower zone's Editor tab (the selected clip in a sample editor, with the event display's commands) and the Channel zone of 2.1 and 2.3 (one full strip beside the Inspector, `Ctrl+Alt+C`), which the `e` of a strip and of the Inspector opens (3.4). With several clips selected the Editor tab shows the primary one; with no track selected the Channel zone is empty; the mockup draws the content of neither, which is built from the shared rules and existing tokens, as UR-14 says of the Meter tab. The left zone's Editor tab is not part of this ticket (3.0; 10.11, 11). Renderer work only.

**Tour states.** Numbers are reserved here so features that run in the same wave do not collide: 26, 27 `m5b-ui-ghosts`; 28 `m5b-ui-audition`; 29, 30 `m5b-ui-project`; 31 `m5b-ui-media` (until it lands, 31 is the Pool's state of `m5-ui-port-toolbar`, which took 26 on 2026-11-18 against this reservation: `m5b-ui-ghosts` renumbers it once, from 26 to 31, the one exception to "never renumbered", and `m5b-ui-media` turns it into the Media tab's state; 10.11, 8); 32 `m5b-ui-edit-more`; 33 `m5b-ui-fades`; 34 `m5b-ui-inserts-master`; 35, 36 `m5b-ui-recording`; 37 `m5b-ui-markers`; 38 `m5b-ui-sends-buses`; 39 `m5b-ui-keymap`; 40 `m5b-ui-meter`; 41 `m5b-ui-plan-metadata`; 42 `m5b-ui-composer`; 43 `m5b-ui-notepad`; 44, 45 `m5b-ui-editor-channel`; 46 onward `m5b-cubase-walkthrough` (40 onward until 2026-11-15; no walkthrough state existed yet). `m5b-ui-signature` adds no state: it changes the top bar in every one. `m5b-ui-fades` changes every state shot with a clip selected: its info line ends with Fade In and Fade Out, and the selected clip carries the two fade handles at its upper corners (10.11, 23).

**Human gates** (in the manifest): `installer-hands-on` (a clean Windows machine), `macos-run` (through `siann-macos`), `audio-hardware` (a real interface for input, monitoring and take placement), `phase2-tour-review` and `phase3-tour-review` (the maintainer reads the screenshots of each phase in three locales, as `ui-redesign-review` does for phase 1), `zh-glossary-m5b` (the Chinese terms this milestone adds), `final-tour-review`, and `agent-request-shape` (the protocol shape of a request to an agent, before `m5b-engine-agent-requests` is built).

**Left out on purpose,** each still where it was: editing the time signature (E-10; bars stay 4/4 and the display is read-only), track colour and reorder (E-2, E-3), clip rename (the clip half of E-4), audition without approval (E-6), persisted plans (E-12), the edit history list (E-16), Solo Defeat (E-17), automation (M6a), takes and comping (M6b), groups, folders and VCAs (M6c), phase 4.

## 8. Decisions and what is still open

Decided by the maintainer (2026-11-13):

| # | Question | Decision | Where it lands |
|---|---|---|---|
| 1 | The look, with violet reserved for agents | Approved | Section 1; P1-1 |
| 2 | Zones | No fixed sizes: every boundary drags, zones collapse, sizes are remembered per user | 2.3; P1-1 |
| 3 | Approve and audition | As recommended: phase 1 chains today's methods; auditioning a validated plan is E-6 | 4.5 C4; P1-5 |
| 4 | Fader top | +6 dB, Cubase's default | 4.5 C7; P1-4 |
| 5 | Loop and metronome | In scope; the protocol work is its own ticket | E-1, P1-7 |
| 6 | Is the loop range saved with the session? | Yes: a document entity, revisioned, undoable, restored on open | E-1 |
| 7 | Reference DAW | Cubase for behaviour and default keys; Logic as a later preset and a source of ideas | Sections 2, 3 |
| 8 | Languages | English, Traditional Chinese, Simplified Chinese from phase 1; OS locale with a manual switch | Section 6; P1-0 |

Still open, with the default taken meanwhile:

| # | Question | Default while undecided | Cost of reversing |
|---|---|---|---|
| 9 | Chinese terminology | The glossary of 6.5; the maintainer confirms it against Cubase's Chinese UI | One line per term |
| 10 | Chinese fonts | System fonts, not bundled (6.4) | A font file and one line of CSS |
| 11 | Is cycle on/off also restored on open? | Yes, kept beside the document but not as a revision | Engine-side only |
| 12 | Locators as a singleton entity or a field on `root` | Singleton entity | Engine design review decides |
| 13 | Track colours until E-2 | Assigned in the renderer from a hash of the track id | None |
| 14 | `backgroundThrottling: false` for the main window | Set it, in P1-1 | One line in `main.ts` |
| 15 | Dependencies and fonts | Inter and JetBrains Mono bundled; `@tanstack/react-virtual` waits for phase 4. The zones were built on `react-resizable-panels` in P1-1 (pinned to a release at least two weeks old); `m5-ui-alignment-chrome` replaced it with SIANN's own dividers on the mockup's grid (5.9), which the maintainer's fidelity rule of 2026-11-14 (10.1) needs. This changes the default of an open row, not a decision: the maintainer acknowledges it when reviewing that feature's pull request, and until then the row stays open | Small: the library can return if the regions can stay children of the grid |
| 16 | Things Cubase does that SIANN does not copy | One transport surface; `F2` only renames; one undo history for edits and mixer; no built-in channel EQ | Each is a later feature if wanted |

## 9. Sources

Research was done on 2026-11-13. Ableton now lists Live 13 and Apple's guide lists Logic Pro 13; the conventions cited are from the pages as they stood on that date. Items I could not confirm in a primary source are left out; The first research pass could not open most Cubase pages; the second (`research/cubase.md`) read the 15.0.30 manual through the help site's content API, and section 3 now rests on it.

DAW conventions

- [D1] Ableton Live keyboard shortcuts — https://www.ableton.com/en/manual/live-keyboard-shortcuts/ ; Live 12 release notes (mixer in Arrangement view, themes, keyboard navigation) — https://www.ableton.com/en/release-notes/live-12/
- [D2] Bitwig Studio user guide, the Arrange view and tracks (tools 1–5, track headers) — https://www.bitwig.com/userguide/latest/the_arrange_view_and_tracks ; window anatomy — https://www.bitwig.com/userguide/latest/anatomy_of_the_bitwig_studio_window/
- [D3] Logic Pro global key commands — https://support.apple.com/guide/logicpro/global-commands-lgcp02bf31b6/mac ; main window commands — https://support.apple.com/guide/logicpro/lgcpe8314fe2/mac
- [D4] Cubase Pro 14 default key commands (Space, Num *, Num /) — https://www.steinberg.help/r/cubase-pro/14.0/en/cubase_nuendo/topics/key_commands/key_commands_default_c.html ; MixConsole in the lower zone (topic title only) — https://steinberg.help/nuendo/v12/en/cubase_nuendo/topics/project_window/project_window_lower_zone_mixconsole_opening_t.html
- [D5] Studio One Pro 7 key command sheet (F2–F5, Space, Num 0, Num /) — https://pae-web.presonusmusic.com/downloads/products/pdf/Studio_One_Pro_7_Key_Command_Sheet.pdf
- [D6] Reaper shortcut sheet (wheel conventions; a 2008 community sheet) — https://user.cockos.com/~glazfolk/ReaperKeyboardShortcuts.pdf
- [D7] FL Studio playlist manual — https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/playlist.htm
- [D8] Pro Tools shortcuts guide 2025.10 (edit modes, Smart Tool, Tab to Transient) — https://resources.avid.com/SupportFiles/PT/Pro_Tools_Shortcuts_2025.10.pdf

Faders and meters

- [M1] Peak programme meter, IEC 60268-10 and -18 return times — https://en.wikipedia.org/wiki/Peak_programme_meter
- [M2] Sound On Sound, "Are all faders created equal?" (unity near 75 % of travel, logarithmic law) — https://www.soundonsound.com/sound-advice/q-are-all-faders-created-equal
- [M3] EBU Tech 3341, loudness metering — https://tech.ebu.ch/docs/tech/tech3341.pdf
- [M4] Fader maximum. Cubase: "By default, this is set to +6 dB" (Project Setup > Volume Max, Cubase Pro 15 help, via `research/cubase.md` 5.4). Logic: "maximum boost is +6 dB" in the Logic Pro 9 manual; not restated in the 13.0 guide — https://www.manualsdir.com/manuals/547962/apple-logic-pro-9.html?page=767

Rendering

- [G1] WebGL2 support — https://caniuse.com/webgl2
- [G2] WebGPU implementation status — https://github.com/gpuweb/gpuweb/wiki/Implementation-Status
- [G3] WebGPU support — https://caniuse.com/webgpu
- [G4] OffscreenCanvas — https://caniuse.com/offscreencanvas ; https://web.dev/articles/offscreen-canvas
- [G5] Worker canvas and DOM frame synchronisation (seen as search summaries only) — https://lists.w3.org/Archives/Public/public-css-archive/2019Jun/0385.html ; https://wiki.whatwg.org/wiki/WorkerCanvas2
- [G6] Low-latency canvas, `desynchronized` — https://developer.chrome.com/blog/desynchronized
- [R1] VS Code terminal renderer — https://code.visualstudio.com/blogs/2017/10/03/terminal-renderer
- [R2] Figma rendering powered by WebGPU — https://www.figma.com/blog/figma-rendering-powered-by-webgpu/

Electron and React

- [E1] Electron releases (Electron 44 on Chromium 152) — https://releases.electronjs.org/
- [E2] `app.getGPUFeatureStatus` — https://www.electronjs.org/docs/latest/api/app
- [E3] `powerSaveBlocker` — https://www.electronjs.org/docs/latest/api/power-save-blocker
- [E4] `backgroundThrottling` — https://www.electronjs.org/docs/latest/api/browser-window
- [E5] Electron command-line switches — https://www.electronjs.org/docs/latest/api/command-line-switches
- [X1] `useSyncExternalStore` — https://react.dev/reference/react/useSyncExternalStore
- [X2] React Compiler 1.0 — https://react.dev/blog/2025/10/07/react-compiler-1

CSS

- [C1] Container queries — https://caniuse.com/css-container-queries
- [C2] `content-visibility` — https://caniuse.com/css-content-visibility
- [C3] Anchor positioning — https://caniuse.com/css-anchor-positioning ; Popover — https://caniuse.com/mdn-api_htmlelement_popover ; `color-mix()` — https://caniuse.com/mdn-css_types_color_color-mix ; `oklch()` — https://caniuse.com/mdn-css_types_color_oklch

Libraries, fonts, icons (licences and sizes from the npm registry, the repositories and bundlephobia)

- [L1] react-resizable-panels — https://github.com/bvaughn/react-resizable-panels ; dockview — https://github.com/dockview/dockview ; TanStack Virtual — https://www.npmjs.com/package/@tanstack/react-virtual
- [L2] regl — https://www.npmjs.com/package/regl ; twgl.js — https://www.npmjs.com/package/twgl.js ; PixiJS — https://www.npmjs.com/package/pixi.js ; three — https://www.npmjs.com/package/three
- [L3] peaks.js — https://www.npmjs.com/package/peaks.js ; waveform-data.js — https://github.com/bbc/waveform-data.js ; wavesurfer.js — https://www.npmjs.com/package/wavesurfer.js
- [L4] Base UI — https://github.com/mui/base-ui
- [L5] openDAW — https://github.com/andremichelle/openDAW ; GridSound — https://github.com/gridsound/daw
- [F1] Inter — https://rsms.me/inter/
- [F2] OFL FAQ — https://openfontlicense.org/ofl-faq/
- [F3] FSF licence list, SIL OFL 1.1 — https://www.gnu.org/licenses/license-list.html#SILOFL
- [F4] Lucide — https://github.com/lucide-icons/lucide ; JetBrains Mono — https://github.com/JetBrains/JetBrainsMono
Research files and internationalisation

- [R3] `research/cubase.md` — Cubase Pro 15.0.30, from Steinberg's online help at `https://www.steinberg.help/r/cubase-pro/15.0/en/cubase_nuendo/topics/...`; the default key-command tables were checked against 14.0.30. It marks what it could not verify with **[U]**; of the conventions used here, plain wheel = vertical scroll, `Shift`+wheel = horizontal scroll and `Shift`-click to add to a selection carry that mark.
- [R4] `research/logic.md` — Logic Pro 13.0, from Apple's user guide.
- [I1] Steinberg help, content locales and document list (public API, read 2026-11-13): `https://www.steinberg.help/api/khub/locales` lists `zh-CN` (29 items) and `zh-TW` (12 items); `https://www.steinberg.help/api/khub/maps` lists no Chinese Cubase manual.
- [I2] Retail listings giving Cubase Pro 15's languages as "English, German, French, Spanish, Italian, Portuguese, Japanese, Chinese", without naming the script — https://www.sonovente.com/en-gb/steinberg-download-cubase-pro-15-licence-p115094.html ; https://www.thomannmusic.com/steinberg_cubase_pro_15_upgrade_le.htm
- [I3] Steinberg forum: Japanese UI shows Chinese-style glyph shapes in Cubase 15.0.10 on macOS — https://forums.steinberg.net/t/japanese-ui-shows-chinese-style-glyph-shapes-in-cubase-15-0-10-cubase-12-is-correct-on-macos/1025662

## 10. Mockup fidelity

Decided by the maintainer, 2026-11-17 (10.9): the app is built from the mockup's source, component by component, and it does not have to match the mockup pixel by pixel. The comparison this section describes is a visual aid that reports and never blocks; the token rules of layer 1 block, and the maintainer reviews the look by eye from side-by-side screenshots. This supersedes the decision of 2026-11-14 that opened this section ("the finished UI looks exactly like the mockup, and that is checked, not judged by eye") and the pixel-identity parts of 10.2 to 10.8, which are kept below as the record of how the comparison works and of what else was decided. The rule for contributors is in `docs/harness/agent-rules.md`, "UI fidelity"; this section is the design.

### 10.1 The mockup is the reference implementation

The mockup is hand-written HTML and CSS, and the app's renderer is web technology too. So the app does not re-derive the look from screenshots: it reuses the mockup's source.

- **One stylesheet for both.** The mockup's rules live in `app/renderer`: the tokens (colours, type scale, weights, radii, fixed sizes, font stacks, the bundled fonts) in `tokens.css`, the component rules in `ui/base.css`, `ui/layout.css`, `ui/top-bar.css`, `ui/left-zone.css`, `ui/project-zone.css`, `ui/lower-zone.css`, `ui/right-zone.css` and `ui/status-bar.css`. `mockup.html` has no stylesheet of its own; it links exactly those files. The app links the same files, zone by zone as the chrome (10.6) and the component port features (10.10) land; a component that is not ported yet still uses `shell.css`.
- **Markup is ported, not reinvented.** Each React component takes its DOM structure and class names from the corresponding mockup markup: top bar, transport, toolbar, info line, track headers, Inspector, MixConsole strip, plan card, status bar. A component that needs an element the mockup does not have (an input for typing a value, a focus ring, an ARIA wrapper) adds it without changing the boxes the mockup draws.
- **Canvas surfaces copy the mockup's drawing parameters**: the ruler's two halves (18 px and 22 px), the 20 px marker track, 53 px lanes, the lane and clip colours, the 13 px clip title strip, the selection outline and handles, the project cursor and its head. They read them from `app/src/renderer/tokens.ts`, the generated mirror of `tokens.css` (`node scripts/gen-ui-tokens.js`).
- **Changing the reference needs the maintainer.** `tokens.css`, `app/renderer/ui`, `mockup.html`, the PNGs, and the gate's manifest rules and thresholds are changed only when the maintainer asks. Asked for on 2026-11-15 (10.5): the token conversion of `m5-ui-tokens-spacing` with the mockup edits it needs, the four token values of the ledger, the Medium face, the hold tokens of 3.0, and the owners of the parts that had none. Asked for in the second round of 2026-11-15 (10.7): the two corrections of the mockup's MixConsole and its PNGs retaken, the ids of the ghost adornments and of the step titles that name a clip, the masks of the Plans tab, the app-only tokens of the closing ticket (`m5-ui-port-cleanup` since 10.9), and the empty-width token of the locator display.
- The mockup is rendered with the fonts the app bundles: Inter variable, JetBrains Mono Regular and JetBrains Mono Medium (500), which its rules ask for in the display values and key hints. Medium is bundled by `m5-ui-alignment-chrome` (decided by the maintainer, 2026-11-15); until it lands both sides draw Regular there. No rule asks for 600, and it is not bundled.

### 10.2 The gate: three layers

Literal pixel identity of the whole window is not attainable (real waveforms against drawn ones, live meters and times, per-OS font rasterisation), so the comparison has three layers. **Only layer 1 blocks** (decided by the maintainer, 2026-11-17; 10.9). Layers 2 and 3 are measured and reported as a visual aid: their limits are what the report measures against, not pass marks.

| Layer | What must hold | Where |
|---|---|---|
| 1. Tokens | One token source. The mockup links the shared stylesheets and nothing else; the shared rules name tokens for every colour, font size and radius; every colour, font size and weight of the mockup's canvas code is a token's value; every fixed size of the layout equals its token; renderer CSS and TypeScript hold no colour or size literal (the conditions of media and container queries are not counted: CSS cannot name a custom property there; 10.7, 4); `tokens.ts` is the generated mirror | `test/ui-tokens.test.js`, in `npm test` |
| 2. Geometry and styles | For every `data-region` / `data-part` id of the mockup: the app carries the same id, its bounding box is within 1 px on x, y, width and height, and the computed styles listed in the manifest (colours, font, borders, radii, padding, shadow, opacity) are identical | `app/test/e2e/mockup-fidelity.spec.ts` |
| 3. Pixels | Per region, at most 0.5 % of the unmasked pixels differ (a pixel differs when a channel is more than 16 apart). Chrome only: waveform interiors, dynamic content (times, meter levels, counts, hashes) and skipped parts are masked entirely | the same spec |

Layer 1 is the gate. Layer 2 says where a ported component's boxes and styles differ from the mockup's, and layer 3 shows what layer 2 cannot see: icons, gradients, canvas drawing, a stacking mistake. Both go into `report.md` and the region images, which the side-by-side review uses.

The gate compares absolute boxes against the full mockup, and that stays (decided by the maintainer, 2026-11-15). It works because an absent part keeps its space empty (3.0): a part that sits after one is where the mockup draws it. The alternatives were a mockup with the skipped parts removed, which would need a second layout in the shared rules, and moving every displaced part to a later gate, which would leave most of the window unenforced in M5. Since 2026-11-17 nothing is enforced; the comparison stays absolute because the report and the side-by-side screenshots read best when both windows have one layout.

How layers 2 and 3 run: the spec opens `mockup.html` in Chromium and the app in Electron, both at 1440x900 and device scale factor 1 (forced, whatever the display's scaling), in English and in Traditional Chinese (`mockup.html?lang=zh-TW`). The app runs on the real engine with a session that reproduces the mockup's: "Night Drive", the same 7 tracks with their colours, levels, pans and mute, 17 clips on the same bars at the same zoom, the same track and clip selected, a reading volume lane with one point at the channel's level on every track and the master, so R is lit as the mockup draws it (`m6a-ui-automation`), and the same pending 6-step plan submitted over MCP. Waveform content is not compared. The session also carries what the mockup shows around the plan and the transport (10.7): every clip has a media of the mockup's clip name; the locators are set to bars 9.1 and 13.1 with cycle on; one undoable command has run, so undo is lit and redo is dim; and three earlier plans were submitted before the pending one, one applied (4 steps), one rejected with the mockup's note and one made stale, none of which changes what the window draws. The submission order is stale, rejected, applied, pending, so the history rows read Applied, Rejected, Stale from the top; the stale plan is approved before the applied plan changes its entity (an approved stale plan is not counted by the Plans button, which counts validated plans), and the applied plan's four steps bring seeded values to the mockup's, so the window shows the mockup's session; the pending plan is the card by the default selection (10.10, P1-13 notes). The pointer rests on step 3 of the plan, which the mockup draws as the hovered step; everywhere else nothing is hovered.

**Device and build data are not part of the session** (decided by the maintainer, 2026-11-15). The gate runs the engine on the fake device, and CI builds an engine without JUCE, so neither the device nor the build can be the mockup's. For the fidelity run alone, the shell answers `engine.status`'s `device` and `engine.about`'s name, version, licence and commit with the mockup's values: `ASIO/Scarlett 4i4` at 48 kHz with 128 frames of buffer and 128 frames of latency each way, and `siann-engine 0.1.0`, commit `308d846`, `AGPL-3.0-or-later`. The values are test data (`environment` in `app/test/fidelity/manifest.json`), handed over in `SIANN_FIDELITY_ENVIRONMENT`, which the shell reads only under `SIANN_SHELL_TEST=1`; a unit test proves the switch is inert otherwise. Outside that run the licence line is built only from `engine.about`, as 2.1 requires, and no licence is named in the renderer's source.

A masked part is masked with the shadow it casts beside its box (the glow of a ghost fader cap). It writes `report.md`, `report.json` and, per region, the mockup's, the app's and the diff image.

### 10.3 Ids

Every region and key component has a stable id, the same in the mockup and in the app: `data-region` on the six regions (`top-bar`, `left-zone`, `project-zone`, `lower-zone`, `right-zone`, `status-bar`), `data-part` on components. A repeated component is numbered in document order: `track-3`, `track-3-mute`, `strip-3-cap`, `plan-step-2`; in the app the item carries `data-part-item="strip"` and its children `data-part-of="mute"`, and the gate numbers them (`data-part-key` names an unnumbered one, as `strip-master`). Parts drawn on a canvas (`ruler-upper`, `ruler-lower`, `marker-track`, `lane-N`, `clip-N`, `cursor`, `locator-band`) are reported by the surface: the mockup's script records them, the app's timeline test hooks give them.

### 10.4 The manifest: who owns each part

`app/test/fidelity/manifest.json` owns every id through ordered rules (the first match wins). Each rule names the feature that builds the part and the gate: the feature that ports the part from the mockup's markup and attaches its side-by-side screenshot. A gate is `pending` (its parts are skipped: the feature has not landed) or `report` (measured and reported, never failing). There was a third mode, `enforce` (a mismatch fails); it is gone since 2026-11-17 (10.9), and `test/mockup-fidelity.test.js` fails on a gate that carries it. A mockup id that no rule owns is listed in the report, and every rule names a feature: no part is unowned (10.5). The parts M5 built answer to the feature that ports them (10.6, 10.10); every other part answers to the feature that builds it.

| Gate | Mode today | Parts |
|---|---|---|
| `m5-ui-alignment-chrome` | report | Top bar and status bar: session name, undo and redo, transport and displays (position, time, locators, tempo), cycle and metronome, the left, lower and right zone buttons, Plans button, every status bar item |
| `m5-ui-port-arrange-canvas` | report | The event display: ruler, lanes, clips, locator band, cursor, the scroll-zoom bar; the project zone's frame |
| `m5-ui-port-track-list` | report | Track list: its head, the add button, the count, the headers |
| `m5-ui-port-toolbar` | report | Toolbar and info line: tools 1 and 3, snap, grid type, auto-scroll, the info fields |
| `m5-ui-port-mixer-strip` | report | Lower zone: its tab row, MixConsole strips and the master meter |
| `m5-ui-port-inspector` | report | Left zone: Inspector basics |
| `m5-ui-port-plans` | report | Right zone: the Plans tab and its card |
| `m5b-ui-ghosts` | report | Every ghost (track, clip, cap, strip, lane), what a pending plan adds to a strip (step badges, the ghost needle and value of pan, the line to the ghost cap), the proposal pill, the Inspector's "Agent changes" |
| `m5b-ui-recording` | report | Record buttons, the monitor button |
| `m5b-ui-inserts-master` | report | Insert slots of the track strips and of the Inspector, the master fader, the rack switches |
| `m5b-ui-sends-buses` | report | Routing and Sends sections |
| `m5b-ui-markers` | report | Marker track and its head |
| `m5b-ui-fades` | report | Fade fields of the info line |
| `m5b-ui-media` | report | Media tab; the titles of the plan steps that name a clip (`plan-step-N-title`) |
| `m5b-ui-edit-more` | pending | Tools 4 and 5 |
| `m5b-ui-audition` | report | Branch chip |
| `m5b-ui-signature` | report | Time signature display |
| `m5b-ui-meter` | report | DSP load, LUFS on the master, the Meter tab |
| `m5b-ui-plan-metadata` | report | Agent row, plan title and intent |
| `m5b-ui-composer` | report | "Ask the agent" box |
| `m5b-ui-notepad` | report | Notepad section |
| `m5b-ui-editor-channel` | report | Editor tab, Channel zone button, the `e` of a track strip and of the Inspector |
| `m6a-ui-automation` | report | R and W automation buttons and their row on a strip, the Automation section; tool 8 (Draw) |
| `m6a-ui-tools` | report | Tools 2, 6, 7 and 9 |
| `m6c-ui-master-channel` | pending | The master's M, insert rack, `e` and the row of its buttons |

A feature sets its own gate from `pending` to `report` in the pull request that lands it; the gates of M5's parts are `report` already. No gate is ever `enforce`, and the run never fails CI (decided by the maintainer, 2026-11-17; 10.9).

Layer 3 masks beyond the pending parts are the manifest's `pixels.dynamic` list. Two entries were there because M5 cannot show the mockup's text, and each names the feature that removes it (10.7, 3): the history rows `plan-history-1` to `plan-history-3` (removed by `m5b-ui-plan-metadata`, which shows the titles and the agent's name) and the step titles `plan-step-*-title` (`m5b-ui-media` unmasks `plan-step-6-title`; `plan-step-2-title` stays masked until clip names exist: 10.7, 3). The history rows stay parts of the Plans tab's feature (`m5-ui-port-plans`), so layer 2 reports their boxes and styles in M5.

### 10.5 Decisions of 2026-11-15

The plan phase of the alignment stopped on a contradiction, and on three decisions this section had left open. Each of the four below is **decided by the maintainer, 2026-11-15**.

**1. An absent part keeps its space empty.** The contradiction: 3.0 said an absent part leaves "no reserved space", while the gate compares each part's box with the full mockup, and many parts M5 built sit after an absent one. The mockup's canvas has a 20 px marker track above the first lane, so every track, lane and clip is 20 px lower in the mockup than in a window without markers; the insert row of a strip does the same to pan, the buttons and the fader. Decided: the part's box stays, empty (no control, no label, no placeholder), so every other part lands where the mockup draws it. 3.0 says how. The gate is unchanged (10.2).

**2. Every literal becomes a token; there is no allowlist.** All 423 size and spacing literals of `app/renderer/ui/*.css`, and the 19 size and 74 colour literals of the mockup's script, become named tokens of `tokens.css`, mirrored to TypeScript by `scripts/gen-ui-tokens.js`. The maintainer authorises the token additions and the mockup edits this needs, on one condition: nothing the mockup draws changes, and that is proven by the gate's own measurement of the mockup before and after (equal boxes, equal styles, equal region images). The four token values the ledger names take the mockup's value, because the mockup wins: `--ruler-h` 40 px, `--zone-tabs` 26 px, `--meter-w` 6 px, `--focus` 20 %. `app/test/fidelity/debt.json` ends empty, as `test/ui-tokens.test.js` requires once the closing ticket is done (`m5-ui-mockup-alignment` then, `m5-ui-port-cleanup` since 10.9). The work is `m5-ui-tokens-spacing` (10.6), ahead of the alignment so that the ported components and the canvas code have token names to use.

**3. JetBrains Mono Medium (500) is bundled.** The font file (OFL, the same release as the Regular file), its `@font-face`, and font tests, in `m5-ui-alignment-chrome`; the CSP already allows a local font. The mockup and the app both draw 500 where the mockup's rules ask for it. The mockup's PNGs are retaken once in that pull request.

**4. No part is unowned.**

| Parts | Owner | Engine work, landing first |
|---|---|---|
| R and W automation buttons, their row on a strip, the Automation section (`*-read`, `*-write`, `strip-*-automation`, `inspector-automation`) | M6a: `m6a-ui-automation` | M6a's `m6a-lanes` and `m6a-write-passes` |
| DSP load, LUFS on the master, the Meter tab (`dsp-load`, `strip-master-loudness`, `tab-meter`) | `m5b-ui-meter` | `m5b-engine-load-loudness` (E-13) |
| Time signature display (`display-signature`) | `m5b-ui-signature` | None: a read-only 4/4 (below) |
| Agent row, plan title and intent (`agent-row`, `plan-title`, `plan-intent`) | `m5b-ui-plan-metadata` | `m5b-engine-plan-metadata` (E-7, E-14) |
| "Ask the agent" box (`composer`) | `m5b-ui-composer` | `m5b-engine-agent-requests` |
| Notepad section (`inspector-notepad`) | `m5b-ui-notepad` | `m5b-engine-track-notes` |
| Editor tab, Channel zone button (`tab-editor`, `zone-button-channel`) | `m5b-ui-editor-channel` | None |

Until its owner lands, each of these parts is absent and its space stays empty (decision 1); the automation parts stay that way through M5b. The manifest has no unowned rule, and `test/mockup-fidelity.test.js` fails on one.

Three things the maintainer left to the author (decided by Fable, 2026-11-15):

- **The time signature is display only in M5b.** The cell shows the 4/4 the bar maths uses and is not a control. E-10 stays out of M5b (UR-15 gives the reason).
- **The alignment is split by region** (10.6), because it is a port of the whole renderer: at the baseline none of the 282 compared parts matched. Each region's feature enforces its own gate when it lands, so a later region cannot undo an earlier one unnoticed; `m5-ui-mockup-alignment` closes the series. Superseded on 2026-11-17 (10.9): the work is split by component, and no gate is enforced.
- **DSP load and the master's loudness value are dynamic content.** They joined the manifest's layer 3 masks with the other meter levels when they got an owner; layers 1 and 2 still hold them to the mockup.

### 10.6 The alignment tickets (P1-9 and P1-10)

The harness entries are in `.claude/milestones/M5.json`; acceptance is there. Order: the token conversion first, then the chrome. This section listed six tickets until 2026-11-17; P1-11 to P1-14 were replaced by the component port tickets of 10.10 (10.9).

| Ticket | Feature | Wave | After | What it settles |
|---|---|---|---|---|
| P1-9 | `m5-ui-tokens-spacing` | 8 | `m5-ui-transport`, `m5-ui-edit-basics` | Decision 2: every literal of the shared rules and of the mockup's script is a token, the four token values change, and the mockup is proven unchanged. The app changes by those four values only |
| P1-10 | `m5-ui-alignment-chrome` | 9 | P1-9, `m5-ui-loop-click`, `m5-ui-transport` | The app links `tokens.css`, `base.css`, `layout.css`, `top-bar.css` and `status-bar.css`; the zone frames, the top bar and the status bar are ported; JetBrains Mono Medium (decision 3). The mockup's text formats of 10.7, 1 (time, tempo, the device and about segments) and the fidelity run's environment data. Its gate stays `report` (10.9): it enforced the first gate while in review, and that was taken back |

Rules for both:

- The chrome's ticket links its stylesheets, ports its components from the mockup's markup, removes the rules of `shell.css` it replaces, and leaves the zones not ported yet looking as they did.
- An absent part keeps its space empty (3.0). The ticket's acceptance lists the absent parts of the top bar.
- The pull request attaches the fidelity report for `en` and `zh-TW` and the side-by-side screenshot of 10.9, 4; no gate is set to `enforce`.
- Tour states: each names the states it changes.

### 10.7 Decisions of 2026-11-15, second round

The plan phase stopped a second time, on four questions of the alignment features and one of `m5-ui-loop-click`. Decisions 1 to 4 are **decided by the maintainer, 2026-11-15**; decision 5 was taken the same day under two of the maintainer's rulings and is marked so.

**1. Chrome text: the mockup's format wins.** The boxes of the time and tempo displays and of the status bar's device and about segments are as wide as their text, and the transport is centred, so one text of another width moves every part beside it by more than the gate's pixel. Decided:

- The time display reads `hh:mm:ss.mmm` and the tempo has two decimals (3.1). This changes the formatting `m5-ui-transport` shipped (`m:ss.mmm`, three decimals); `m5-ui-alignment-chrome` changes the formatters and their tests.
- The status bar's device segment reads `type · name · kHz / buffer · latency ms` with one latency, the round trip, and the about segment shows a 7-character commit (2.1).
- For the fidelity run only, the shell reports the mockup's device and build (10.2): a real run cannot have an ASIO interface or, on CI, an AGPL build. Nothing outside that run changes: the licence line is still built from `engine.about` alone.

**2. MixConsole: the mockup was wrong in two places and is corrected.**

- The taper. The mockup's script placed fader caps and scale labels with -12 dB at 45 % of travel and -6 dB at 60 %; 4.5 C7 and `mixer/taper.ts` put -12 dB at 50 %. The script's table now equals C7's. The app's fader law does not change.
- The FX strip. The step badge of the plan's unmute sat in the button row before M and replaced the `e` button, which moved M and S by 20.5 px on that strip alone. The badge is now out of the flow, as the gain badge of strip 6 is, M and S sit where they do on every strip, and the `e` button stays.
- `mockup.png` and `mockup-zh-TW.png` were retaken. The gate's measurement of the mockup before and after, in both locales: no part changed its styles; the only parts that moved are the caps of strips 2, 3, 4, 6 and 7 and the ghost cap of strip 6 (1.0 to 5.2 px up) and M and S of strip 7 (20.5 px left); the pixels that changed (8,787 of 1,296,000) all lie in the fader areas of the strips and in the button row of strip 7.

**3. Plans tab: M5 shows the mockup's text where it can derive it, and the rest is masked.** With text of its own the right zone would differ in about 3 % of its pixels against a limit of 0.5 %. Decided:

- Derived in M5: the summary line is the count chips, from the plan's steps ("+1 track", "+1 clip", "1 move", "3 mix"); the primary button reads "Approve N of M" also with every step ticked (4.5 C4); the step rows take the mockup's wording, a title and a second line with the old value struck and the new one emphasised; "Earlier" and its count.
  - Chips, in this order, a kind with no step omitted: "+N track" (`track.add`), "−N track" (`track.remove`), "+N clip" (`clip.place`), "−N clip" (`clip.remove`), "N move" (`clip.move`), "N mix" (`track.set_gain`, `set_pan`, `set_mute`, `set_solo`, `clip.set_gain`, `plugin.set_bypass`), "N edit" (every other op: trim, rename, input, explode, plugin insert and remove, media, tempo, session). zh-Hant: 音軌, 片段, 移動, 混音, 編輯; zh-Hans: 音轨, 片段, 移动, 混音, 编辑. The word for "edit" falls under the zh glossary gate like the rest of the catalog.
  - A step that names a clip draws its title in M5's wording, the clip named by its track ("Place a clip on Pad", "Move a clip on FX"), directly in `.t`, without the `plan-step-N-title` wrapper or id.
  - The detail lines M5 derives: `track.add` "<mono or stereo> · after <last track>"; `clip.place` "bar A → B · <the media's name>" (the name left out when the media has none: no id is shown); gain and pan "<s>old</s> → <em>new</em>" (one decimal dB, L/R/C as the strip shows them); mute and solo "<s>muted</s> → <em>on</em>" (zh-Hant 靜音 → 開啟); `clip.move` "<s>bar A</s> → <em>bar B</em> · ends on C". Old values come from `plan.preview`'s `before` with the plan's earlier steps applied; with no preview (an applied, rolled-back or refused plan) the line gives the new value only.
- Masked in layer 3, each until the feature that can show the text removes the mask: the history rows (`plan-history-1` to `plan-history-3`), whose titles and agent name need E-7 and E-14, by `m5b-ui-plan-metadata`; the titles of the two steps that name a clip (`plan-step-2-title`, `plan-step-6-title`), by `m5b-ui-media`. A clip has no name of its own before the clip half of E-4, which M5b leaves out, so in M5b a step names a clip by its media's name and `m5b-ui-media`, the feature that shows media names, owns those titles. `m5b-ui-media` unmasks `plan-step-6-title` ("Move Riser on FX": the media is named Riser) and narrows the mask to `plan-step-2-title`, whose mockup text names the clip "Pad swell" while its media is `pad_swell.wav`: the mockup's own detail line reads `pad_swell.wav`, so one media name cannot give both texts. That title stays masked until the clip half of E-4 has an owner; it stays `m5b-ui-media`'s part, carries its id and reads the media's name, so layer 2 reports its box (10.11). For the history rows, `m5b-ui-plan-metadata` removes `plan-history-1` to `plan-history-3` from the masks: titles and the agent's name then match, and what still differs (the time, the revision, "Roll back", the stale row's detail) is reported, not masked. The app never translates an agent's text, so the fidelity session submits, per locale, the words the mockup draws in it (`app/test/e2e/support/fidelity-text.ts`, from the mockup's ZH table for `zh-TW`): the plans' titles, the pending plan's intent and the rejection note, and the zh-TW rows read 收緊低頻, 疊加主唱 and 修剪鼓組的空白 as the mockup's do. Nothing else was added to the masks; the history head is derived and compared.
- The mockup marks a step's title as a part of its own (`plan-step-N-title`) only where it names a clip. Those two parts are pending, so M5 does not carry their ids; the history rows remain parts of `m5-ui-alignment-plans`, and their boxes and styles are held in M5 (one title line and one detail line each).

**4. Token debt of the closing ticket: both changes are authorised**, for `m5-ui-mockup-alignment`.

- (a) App-only tokens. `tokens.css` gains tokens for the values of the rules `shell.css` keeps for things the mockup does not draw: the toast's maximum width, slide and shadow, the dialog's width and margin, the 2 px focus ring, the drawer's shadow and the 45 % scrim behind a dialog. No existing token changes its value, and the mockup is not touched. Left to that feature. The 2 px focus ring was applied early in `m5-ui-tokens-spacing` by the main session under the maintainer's 2026-11-15 authorisation 4a: with `--focus` at 20 % (the mockup wins), the 2 px keyboard ring of controls and dividers takes the app-only token `--focus-ring` at 55 %, so every stop keeps a visible focus ring (2.1).
- (b) The literal scanner of `test/ui-tokens.test.js` no longer counts the condition of a container query, as it never counted a media query's: CSS cannot name a custom property there, and 2.3 and 2.4 are built on container queries. Done with this decision; the ledger's entry for `shell.css` fell from 94 to 92 sizes.

**5. A landed part that can be absent at runtime keeps its width through a permanent token.** Taken on 2026-11-15 under the maintainer's rulings "an absent part keeps its space empty" (10.5, 1) and "app-only tokens are allowed" (4a above). The locator display is content-sized and empty in every new session, its gate (`m5-ui-alignment-chrome`) is not pending, and `m5-ui-loop-click` is the feature that lands it, so a hold token, which names a pending part and is deleted by the feature that lands it, cannot serve. Its empty cell takes its width from `--display-locators-empty-w`, the mockup's measured width per locale (3.0). Authorised the same way on 2026-11-18 (10.11), for `m5b-ui-meter`: the DSP load and the Meter tab are content-sized and absent on an engine without `features.load` or `features.loudness`, so `--dsp-load-empty-w` and `--tab-meter-empty-w` replace their hold tokens with the same values (`tab-meter` per locale). And in the second round of that day (10.11, 9), for `m5b-ui-media`: the Media tab is content-sized, absent on an engine without `media.import`, and followed in its row by the Meter tab, so `--tab-media-empty-w` replaces `--hold-tab-media-w` with the same values per locale.

Settled by the author with these (Fable, 2026-11-15), none of them a change of the reference's look:

- **Clip titles show the media's name from P1-11.** The mockup names every clip in its title strip and in the info line, neither of which is masked, and a media id cannot hold such a name. The engine has had `media.name` and `media.rename` since `m5b-engine-project-media`, so `m5-ui-alignment-arrange` shows the name (the media id when there is none) and the fidelity session names each clip's media as the mockup names the clip. `m5b-ui-media` keeps import and rename.
- **What a pending plan adds to a strip belongs to the ghosts.** The step badges, the ghost needle and value of the pan control and the line to the ghost cap had no ids, so the gate counted them against the lower zone: 0.69 % of its unmasked pixels in a window that matched the mockup everywhere else. They now carry ids with "ghost" in them, which the rule of `m5b-ui-ghosts` owns, and a masked part is masked with its shadow. What is left of a ghost in an enforced region (the dashed ring on M of the FX strip and of its track header) is under 0.06 %.
- **The hovered step.** The mockup draws step 3 of the plan as hovered (class `hot`). The Plans tab marks the row under the pointer so, without any ghost, and the fidelity session rests the pointer there (10.2). Highlighting the step's ghosts stays with `m5b-ui-ghosts`.
- **Hold boxes of the chrome.** A hold token is for any box that is not a row or column the layout fixes, so the Record button has one too (its size comes from a class the empty element does not carry). The one rule that applies hold tokens lives in `shell.css`, not in `app/renderer/ui`.
- **Fonts.** "No weight that is not bundled" is a statement about JetBrains Mono (400 and 500 only); Inter is a variable font and the mockup's rules use 600 and 700 of it. Regular and Medium have the same advance width, so the font test reads the face Chromium actually used, not a text width.
- **`shell.css` at the end.** It may keep rules for elements the mockup does not draw and for states of drawn elements the mockup does not show (a narrow track header, offline zones, hidden and collapsed zones, the small-window drawers, divider hover and focus), each naming tokens.

### 10.8 Decisions of 2026-11-15, third round

Since 2026-11-17 the work this section gives to `m5-ui-alignment-arrange` is in `m5-ui-port-toolbar` (items 1 to 3), `m5-ui-port-track-list` (item 4) and `m5-ui-port-arrange-canvas` (item 5), and where it argues from what layer 3 could pass, the decisions stand without that argument (10.9).

The plan of `m5-ui-alignment-arrange` stopped on one question (where the media pool goes) and four spec issues. All five are **decided under the maintainer's rulings of 2026-11-15**, "the mockup's format wins" (10.7, 1) and "Cubase is the reference for behaviour". None is the maintainer's own decision.

**1. The media pool is Cubase's Pool, a window of its own.** The toolbar held one button per media, which was M5's only UI path to place a clip. The mockup's toolbar has no such buttons, and the fidelity session holds 12 named media, so a pool in the toolbar could not pass layer 3. Decided:

- The Pool is an app-only window, a popover over the project zone like the dialogs and menus. The mockup does not show it, so neither the resting window nor the mockup changes.
- It opens with `Ctrl+P` (`Cmd+P` on macOS). That is Cubase's default Open Pool key (`research/cubase.md` 7.8), and the Cubase preset (`keys/preset-cubase.ts`) does not bind it yet. It also opens from the event display's context menu.
- It lists the session's media by name (the media id when there is none). A click arms placing, as the toolbar's buttons did. The test ids `media-pool` and `pool-<media id>` move into it.
- The toolbar's media buttons are removed.
- The Media tab of `m5b-ui-media` replaces the Pool later, and `Ctrl+P` then opens that tab.
- The architecture spec's Frontend section names the Pool as the place where a clip's media is chosen.

**2. Info line: the mockup's formats.** The mockup reads `Start 9.1.1.0`, `End 12.4.1.0`, `Length 3.3.0.0`, `Offset 1.0.2.0` and `Volume 0.00 dB`. The app printed `9.1.000` and `0.0 dB`. The fields are as wide as their text and `.num` is not a monospace face, so each field was about 4 px off and the error added up along the row. Decided (3.2, 6.2):

- Positions read bar.beat.sixteenth.tick. Bar, beat and sixteenth are 1-based, and the tick within the sixteenth runs from 0 to 479 at 1920 ticks per quarter.
- Lengths and the offset read bars.beats.sixteenths.ticks, counted from zero.
- The volume is dB with two decimals. The rounding and `-inf dB` rules of `formatDb` stay. The track header, the MixConsole and the Inspector keep one decimal.
- The top bar's position display stays bar.beat.tick, as decided for the chrome.
- The fade fields, which `m5b-ui-fades` lands, read whole milliseconds, `<n> ms`, as the mockup's `Fade In 12 ms` and `Fade Out 180 ms` do; they are the exception to "lengths read bars.beats.sixteenths.ticks" (3.2; 10.11).
- This changes the formatting `m5-ui-arrange` shipped. `m5-ui-alignment-arrange` changes it, with unit tests on `timeline/info-line.ts` and `timeline/musical-time.ts`, and updates every spec that reads these texts. Every value now has four numbers and three periods, so the fidelity session needs no particular offset.

**3. The toolbar's other app-only controls.**

- The "Delete clip" button is removed. `Delete` and `Backspace` stay (3.2), and the specs that clicked `delete-clip` press the key instead.
- `timeline-error` stays as an app-only element. It is empty and draws nothing unless a refusal is shown, which is a state the mockup does not show.

**4. The track list head gains its count.** The mockup's head reads "7 tracks · 17 clips" (`track-count`). The app had no such element. The id `track-count` was the test id of a row in the About panel's diagnostics, so two elements would have answered to it. Decided:

- The count is added, from new catalog strings in `en`, `zh-Hant` and `zh-Hans`. English uses plurals ("1 track · 1 clip"). Chinese has none ("7 條音軌 · 17 個片段", "7 条音轨 · 17 个片段").
- The head's count carries the mockup's id, as `data-part` and as `data-testid`.
- The diagnostics row's test id is renamed `about-track-count`. The specs that read the track count through it change in the same pull request.

**5. Known item, no change: the Riser's opacity.** The mockup draws `clip-16` (Riser, moved by the pending plan) at 38 % opacity, a ghost effect M5 does not have. The app draws it as a clip of a muted track, at 50 %. About 520 px of its title strip are unmasked, roughly 0.2 % of the project zone's unmasked pixels. Together with the FX mute ring that stays inside the 0.5 % limit. If the measured total exceeds the limit, the remedy is a mask in the manifest for the ghost that `m5b-ui-ghosts` owns, and the maintainer decides it. The feature does not dim the clip to pass.

### 10.9 Decision of 2026-11-17: components are ported, and the gate is a visual aid

**Decided by the maintainer, 2026-11-17.** It supersedes the pixel-identity parts of the decisions of 2026-11-14 (the opening of this section, 10.2) and of 2026-11-15 (10.4 to 10.8): wherever those say that a part must be within 1 px of the mockup, that a region may differ in at most 0.5 % of its pixels, that a feature sets its gate to `enforce`, or that a mismatch fails CI, this section replaces them. Everything else in them stands.

In the maintainer's words: the app does not have to match the mockup pixel by pixel; take the HTML that produced the screenshot and use it, build each component with frontend technology, and split the work into frontend tasks.

What led to it: `m5-ui-alignment-chrome` enforced the first gate, and CI on Linux failed on parts that look the same as the mockup's. Fonts lay text out a pixel or two apart between Windows and Linux, and boxes sized by their text move with it. Holding every part to one pixel on two operating systems cost more than the look it protected.

**1. Components are ported from the mockup's source.** The mockup's panels are real DOM, built by its script: the `app.innerHTML` template for the top bar, the Inspector, the toolbar, the info line, the Plans tab and the status bar, and the functions `th()` (a track header), `strip()` and `knob()` (a MixConsole strip and its pan control), `step()` (a plan step), `tool()` (a toolbar tool) and `sec()` (an Inspector section). A port turns one function or one block of that template into a React component that returns the same elements with the same class names, is styled by the shared rules of `app/renderer/ui` and by nothing else, reads its values from the read model and the protocol where the mockup has constants, and keeps the mockup's `data-part` ids (10.3). Only the arrange area is painted: `draw()` fills the `#tl` canvas, with waveforms from a noise function. The app follows `draw()`'s parameters (10.1) and draws real waveforms from the media's peak pyramids.

**2. The fidelity run is a visual aid.** Layers 2 and 3 of 10.2 are measured and reported, and they never block. Every gate that is measured is `report`, for good. There is no `enforce` mode: no feature sets one, and `test/mockup-fidelity.test.js` fails on a gate that is. A feature that lands sets its gate from `pending` to `report`. check-all runs the fidelity run after the app's tests and notes a run that did not pass without failing; CI's step is `continue-on-error` and uploads the report and its images as `fidelity-<os>`. The thresholds of the manifest (1 px, 0.5 %) stay as what the report measures against; they are not pass marks.

**3. Layer 1 still blocks.** No colour or size literal outside `app/renderer/tokens.css`: `test/ui-tokens.test.js` fails otherwise, in `npm test` on every OS. `app/test/fidelity/debt.json` is the ledger of what does not hold yet, and debt.json only shrinks; `m5-ui-port-cleanup` ends with it empty.

**4. The maintainer reviews by eye.** Every UI pull request attaches, for each state it changes, a side-by-side screenshot of the app and the mockup: the same region at 1440x900 and device scale factor 1, in `en` and `zh-TW`. The fidelity run writes both images per region and locale (`<locale>/<region>.app.png` and `<region>.mockup.png`, and `app.png` and `mockup.png` for the whole window), so one run gives them. The mockup shows one state; a state it does not show is attached from the app alone. `report.md` goes with them: it says what differs and by how much.

**5. What does not change.**

- An absent part keeps its space empty (3.0; 10.5, 1). The window keeps one layout from M5 to the finished product, and the app's screenshot lines up with the mockup's.
- Every part has an owner, and a part whose feature has not landed is `pending` (10.4, 10.5).
- Changing the reference (`tokens.css`, `app/renderer/ui`, `mockup.html`, its PNGs, the manifest's rules, thresholds and masks) needs the maintainer (10.1), and so does adding to `debt.json`.
- The decisions of 2026-11-15 on what the window shows: the text formats of the chrome and of the info line, the fader taper of 4.5 C7 and the corrected mockup, the Plans tab's derived text and its masks in the report, the Pool on `Ctrl+P`, the track list's count, clip titles from the media's name, the app-only tokens and the empty-width token (10.7, 10.8).
- A component's behaviour: gestures, keys, modifiers and one revision per gesture are what the earlier tickets shipped.

**6. The remaining alignment features are replaced by component port features** (10.10). `m5-ui-alignment-chrome` was in review when this was decided and stays; its gate goes back to `report`. Where 10.5 to 10.8 name one of the replaced features, read the port feature that took its work over:

| Replaced | Its work is now in |
|---|---|
| `m5-ui-alignment-arrange` (P1-11) | `m5-ui-port-arrange-canvas` (the canvas, clip titles), `m5-ui-port-track-list` (the list and its count), `m5-ui-port-toolbar` (toolbar, info line and its formats, the Pool) |
| `m5-ui-alignment-mixer-inspector` (P1-12) | `m5-ui-port-mixer-strip`, `m5-ui-port-inspector` |
| `m5-ui-alignment-plans` (P1-13) | `m5-ui-port-plans` |
| `m5-ui-mockup-alignment` (P1-14) | `m5-ui-port-cleanup` (the ledger, the app-only tokens of 10.7, 4, the retaken tour) |

Decided by the author, as the maintainer left the split open (Fable, 2026-11-17): the seven features, their waves and their dependencies in 10.10; that the first feature of the project zone is the canvas, because it sets the row geometry and the clip title the track list and the toolbar use; and that `pending` stays a mode, so that a part that is not built is skipped in the report instead of being listed as missing.

### 10.10 The component port tickets (P1-11 to P1-17)

The harness entries are in `.claude/milestones/M5.json`; acceptance is there. Each ticket ports one function or one block of the mockup's script (10.9, 1). The first component of each zone runs in wave 10, side by side, except the MixConsole and the Inspector, which run in wave 11 after the canvas: their M and S take `.msr`, whose rules are in `project-zone.css`, which the canvas links (linking that file earlier would restyle the unported arrange area, and a second copy of the rule in `shell.css` is not allowed); the track list and the toolbar follow the canvas, which links the project zone's stylesheet and sets the rows; the closing ticket is last.

| Ticket | Feature | Wave | After | Ports | On real data |
|---|---|---|---|---|---|
| P1-11 | `m5-ui-port-arrange-canvas` | 10 | P1-10, `m5-ui-edit-basics`, `m5-ui-loop-click` | `draw()`: the ruler's two halves, the marker row (empty), lanes, clips with title strips and handles, the locator band, the cursor. Links `project-zone.css` | Real waveforms from the peak pyramids, in the mockup's two tones; clip titles from the media's name |
| P1-12 | `m5-ui-port-mixer-strip` | 11 | P1-10, P1-11 | `strip()`, `knob()`, the master strip and the lower zone's tab row. Links `lower-zone.css` (`.msr` comes with P1-11's `project-zone.css`) | Gain, pan, mute and solo from the read model; meters from the meter frames, outside React; the taper of 4.5 C7 |
| P1-13 | `m5-ui-port-plans` | 10 | P1-10 | The Plans tab: tab row, hearing switch, the card, `step()`, the actions, the history rows. Links `right-zone.css` | The plan store; the text M5 can derive (10.7, 3) |
| P1-14 | `m5-ui-port-inspector` | 11 | P1-10, P1-11 | The left zone: head, track block, volume and pan rows, the empty rows of `sec()`, the foot. Links `left-zone.css` | The selected track; the same commands as the strip |
| P1-15 | `m5-ui-port-track-list` | 11 | P1-11 | The list head and `th()` | Tracks in document order; the count of tracks and clips (10.8, 4) |
| P1-16 | `m5-ui-port-toolbar` | 11 | P1-11, `m5-ui-edit-basics` | `tool()`, the snap, grid type and auto-scroll fields, the info line | The tool, snap and follow state; the selected clip in the mockup's formats (10.8, 2); the Pool on `Ctrl+P` (10.8, 1) |
| P1-17 | `m5-ui-port-cleanup` | 12 | P1-10 to P1-16 | Nothing new: the old components, class names and `shell.css` rules the port left over are removed, and the app's stylesheet links equal the mockup's | `debt.json` empty; the app-only tokens of 10.7, 4; the tour retaken for the `ui-redesign-review` gate |

Status: P1-17 (`m5-ui-port-cleanup`) landed, closing the port for M5's parts: the app links the mockup's nine stylesheets and then `shell.css`, which holds only rules for what the mockup does not draw, each naming tokens (the app-only tokens of 10.7, 4); no leftover component, class name or catalog string; `debt.json` is empty. The zone frames are the mockup's region elements (`aside.leftzone`, `section.arrange`, `section.lower`, `aside.plans`), laid out by their shared rules: the project zone's content is `section.arrange`'s direct children and its focus frame is `.arrange::after`, shown while the zone has the focus. The left, lower and right zones keep one app element inside the region, `div.zone-body`, the scroll container for content longer than the zone (a state the mockup does not show); `shell.css` gives it overflow and the region's column or row, and restates none of the region's rules.

Rules for all of them:

- The component's DOM structure and class names are the mockup's, and the rules of `shell.css` it replaces are removed. A component not ported yet looks as it did.
- An absent part keeps its space empty (3.0). Each ticket's acceptance lists the absent parts of its component and the feature that owns each.
- Tests: unit tests hold the rendered structure, classes and ids to the mockup's markup and cover the values and formats; an e2e covers each user path against the real engine and finds the component's ids and no id of a pending part; the existing e2e of the component's behaviour passes.
- Review: the side-by-side screenshot and the report of 10.9, 4. The feature's gate is `report` and stays `report`.
- Layer 1 blocks as before, and the ledger only shrinks: P1-11 clears the entry of `TimelineCanvas.ts`, P1-12 that of `MixerMeters.ts`, and P1-17 what is left of `shell.css`.
- Tour states: each names the states it changes; P1-17 retakes the whole tour once, in the three locales.

P1-13 notes (settled by the author, 2026-11-17, from the spec check of `m5-ui-port-plans`; the same kind of decision as the Pool of 10.8, 1: nothing the mockup draws changes):

- **Which plan is the card.** The card is the panel's selected plan. With none selected (first load, after a reconnect) it is the newest plan that awaits a decision (validated or approved, a non-stale one first), else the newest plan. Every other plan is a history row, newest first; clicking a row or pressing Enter on it selects it (the row keeps `data-testid` `plan-<hash8>`). With no plan the tab shows "No plans yet" and no card or history head. Besides the label, the summary and the step wording, the selection gesture and the place of the split, rejection and part-of wording change (below); the action sets and chains do not. A history row shows one badge: Stale wins over Approved in a row; the card keeps both (4.5 C6).
- **App-only elements** are added without changing the mockup's structure: (a) the stale reasons and the refusal line are rows between `.steps` and `.acts`, drawn only when there is something to say; (b) the reason field is a row above `.acts` that opens when Reject is first pressed (the focus goes into the field; Enter or Reject again sends `plan.reject` with the note, Escape closes it), so a resting card has the mockup's height; (c) each step row's raw step and the preview entities it touches (ref, before, after, the stale mark) are behind that row's disclosure, opened by a click on the row's text (`.t` is a button with `aria-expanded`) and drawn as a row under the step; the diff table as a separate block goes and its test ids (`diff-*`) move to those rows. No entity of the preview is dropped (the review shows the whole diff, architecture spec "Frontend"): an entity is under each step that names its ref; one no step names is under the first step whose ids its change carries, which is how a cascade lands under its cause (`track.remove`'s clips, plugin slots and sends carry the track's id; `plugin.remove`'s track lists the slot in the inserts it changes); the rest (a stale ref the preview does not list, an entity nothing names) are in an "Other changes (N)" row between `.steps` and `.acts`, a disclosure of its own, drawn only when there is such an entity (`plans/entity-homes.ts`); (d) the split label, the rejection note and "part of" are the detail line (`small`) of a history row, and for the plan on the card a row under `.top` in `.card-h`; "applied at <revision>" is the badge text ("Applied · r31", as the mockup has it); (e) `.acts` keeps the mockup's three columns in every state: the secondary action, the primary, and the icon-only danger button (Reject or Discard, its label and tooltip from the catalog); a state with fewer actions leaves its cell empty, and the ids `plan-audition`, `plan-approve` and `plan-reject` are on those three actions only; (f) `shell.css` may set `overflow-y: auto` on `.plans .p-scroll` for a list longer than the zone, a state the mockup does not show (10.7).
- **The steps head** reads "Steps · N of M selected" and has one link: "Select none" while every step is ticked, "Select all" otherwise (test ids `steps-none` and `steps-all` on the link as it reads). A plan that cannot be approved (not validated, or no `plan.approve`) has no link, and its `.cb` column draws nothing (no box, no outline: 3.0, an empty box draws no border of its own); the column stays. The zh-Hant words are the mockup's: 全部取消, 核准 {count} / {total}, 步驟 · 已選 {count} / {total}, 先前, {count} 個計畫.
- **Controls without a backend (3.0).** `span.go` is rendered empty (no icon, no role) until `m5b-ui-ghosts` lands the locate action, and the primary button's `kbd` is not rendered until `m5b-ui-audition` binds `Ctrl+Return` (3.6); since it landed, the primary shows it.
- **Holds.** The absent parts of the tab took their boxes from `--hold-agent-row-h`, `--hold-plan-title-h`, `--hold-plan-intent-h`, `--hold-composer-h`, `--hold-tab-media-w` and `--hold-tab-meter-w`, each the box the fidelity run measures in the mockup including the margins the shared rules give the part; only the two tabs differ per locale and are set again under `:root:lang(zh-TW)` and `:lang(zh-CN)`, as the font stacks are (the intent's two lines are the same height in every locale, and its hold was never set again). `shell.css` applies them. Since `m5b-ui-plan-metadata` the first three are gone: the agent row, the title and the intent are landed parts that can be absent at runtime, and `shell.css` sizes their empty boxes by a `calc()` of existing tokens (3.0). Since `m5b-ui-meter` `--hold-tab-meter-w` is gone too: the Meter tab is a landed part that can be absent at runtime, and its empty box takes the same values, per locale, from the permanent `--tab-meter-empty-w` (3.0; 10.7, 5; 10.11). Since `m5b-ui-composer` `--hold-composer-h` is gone too: the "ask the agent" box is a landed part that can be absent at runtime, and `.composer-empty` takes its box from the same kind of `calc()`.
- **The tab row.** The hearing switch moves from the panel's header into the right zone's tab row (`.p-head`), which `Shell` owns. The row keeps the tab semantics (`role="tablist"` on `.p-head`, `role="tab"` and `aria-selected` on the tab), as the lower zone's `.tabs` does. The port lands after P1-11 and P1-12, which link `project-zone.css` and `lower-zone.css`: the Plans tab's `.tab`, `.seg` and `.stepn` are drawn by those shared rules, with `right-zone.css` over them in the mockup's order, and `shell.css` holds no rule of its own for them. The right zone is ported, so `shell.css`'s rule that pins the old text styles of the zones not ported yet excludes it (`.zone:where(:not(.zone-lower)):where(:not(.plans))`): the Plans tab inherits `base.css`'s page, as the mockup's does.

The UI features of M5b, M6a and M6c that own parts of the mockup follow the same rule: their acceptance says "ported from the mockup's markup", their gate goes from `pending` to `report` when they land, and they attach the side-by-side screenshot.

### 10.11 Decisions of 2026-11-18: the plan phase of M5b

The plan phase of M5b stopped on two questions and on six features whose acceptance contradicted the spec. Everything in this section is **decided by Fable, delegated by the maintainer, 2026-11-18**. None of it is the maintainer's own decision, none reverses an ADR, and the maintainer may overrule any of it on the eye review. The rule that guided each: 3.0 stands, so no control is rendered that does nothing, and the usable release stays what criteria A to I ask for.

**1. The toolbar in M5b has four tools; the other five have owners.** The manifest gave all of tools 2 and 4 to 9 to `m5b-ui-edit-more`, but UR-7 leaves the Range Selection, Zoom and Play tools out of the usable release, the Mute tool needs `clip.set_mute`, which no milestone owned, and the Draw tool is automation. Rendering them without behaviour would break 3.0. Decided:

| Tools | Owner | Engine work, landing first |
|---|---|---|
| 4 Glue, 5 Erase (`tool-4`, `tool-5`) | `m5b-ui-edit-more` | None |
| 8 Draw (`tool-8`) | M6a: `m6a-ui-automation` | M6a's `m6a-lanes` and `m6a-write-passes` |
| 2 Range Selection, 6 Zoom, 7 Mute, 9 Play (`tool-2`, `tool-6`, `tool-7`, `tool-9`) | M6a: `m6a-ui-tools`, a new feature | `m6a-engine-clip-mute`, a new feature (the mute half of E-9), for the Mute tool only |

Until its owner lands, each of the five is absent and its box stays empty under its hold token. They are in M6a, not M5b, because UR-7's scope is the maintainer's and stands, and in M6a rather than a later milestone because M6a already lands the Draw tool: the toolbox is complete after one milestone. Widening `m5b-ui-edit-more` to the Zoom and Play tools was the alternative; it would still leave three boxes empty and it adds work criterion C does not ask for.

**2. The master in M5b has a fader; its mute, insert rack and `e` are M6c's.** The master has gain only, and a plugin slot belongs to a track or a bus, so `strip-master-mute`, `strip-master-inserts`, `strip-master-edit` and `strip-master-buttons` cannot be wired to real data in M5b. They stay absent with their boxes empty and belong to `m6c-ui-master-channel`, after `m6c-engine-master-channel` (both new, in M6c "Mixing structure", where the master becoming a full channel belongs). Adding that engine work to M5b first was the alternative; criterion E asks for the master fader, not for a master insert rack. `test/mockup-fidelity.test.js` now reads M6c's manifest among the owners.

**3. `e` opens the Channel zone.** The strip's and the Inspector's `e` had no defined behaviour, and the plan's proposal was to open the editor of the track's first insert. Decided instead: `e` is Cubase's Edit Channel Settings, which in SIANN is the Channel zone (3.4), as the 3.4 table already paired them. It needs no engine method, so the button is on every track strip and is never a dead control, and it gives the Channel zone, off by default, a visible way in. `strip-N-edit` and `inspector-edit` therefore move from `m5b-ui-inserts-master` to `m5b-ui-editor-channel`. A plugin's editor opens from its slot.

**4. The rack switches** land with Inserts alone (`m5b-ui-inserts-master`), gain Routing and Sends with `m5b-ui-sends-buses`, and show one rack at a time (3.4). "Narrow" and the menu are not rendered.

**5. Permanent empty-width tokens for the DSP load and the Meter tab** (`m5b-ui-meter`), on the precedent of 10.7, 5; the alternative without a token moves parts between 1301 and 1439 px. Three other features keep their empty boxes by a `calc()` of existing tokens and add none (3.0).

**6. Corrections to the acceptance of six features,** each applied in the manifest and in the section named:

- `m5b-ui-ghosts`: ghosts are drawn on the content layer, not the overlay (5.1, 5.2); the original of a moved clip dims to 38 %, the mockup's value (4.2); the model takes the plan's steps (4.2); linking is specified (4.2); the canvas ghosts do not fade (1.6); tour states 13 to 18 change, not 13 to 16; the pill needs no box when absent (3.0).
- `m5b-ui-media`: `plan-step-2-title` cannot be drawn as the mockup has it and cannot have a pending rule of its own, so the mask narrows to it and the part stays the feature's (10.7, 3; 10.4); the Media tab replaces the Pool; the placements of a drop follow all its imports.
- `m5b-ui-edit-more`: decision 1; Glue keeps the pieces' fades and is the unbound command `edit.glue`, whose menu item is `m5b-ui-keymap`'s, because the app has no Edit menu of commands before that feature (3.2, 3.6); the four edge-nudge keys are spelled out.
- `m5b-ui-meter`: decision 5; silence reads `-inf`.
- `m5b-ui-fades`: the fade fields read milliseconds (3.2, 6.2, 10.8, 2); the handles' gestures and the drawing of a fade are specified (3.2); a fade ghost row (4.2); it depends on `m5b-ui-ghosts`; the fields need no box when absent (3.0).
- `m5b-ui-editor-channel`: `Return` on a selected clip opens the editor instead of entering the project zone (2.1, 3.6); the Channel zone is a zone of its own with a place in the focus order and in the give-way order (2.1, 2.3, 2.4); decision 3.
- `m5b-ui-markers`: the digit keys are `Shift+3..9`, everywhere (3.1, the E-8 row); the marker track's gestures and drawing are specified (3.2); Events snaps to markers (3.2); a marker ghost row (4.2); it depends on `m5b-ui-ghosts`.

**7. From the plans that were ready,** the corrections that change what a feature must build were applied the same way: the `Ctrl+Return` row (3.6), the branch chip's name, the snapshot after a reconnect and the edit guard (4.3, 4.5 C5) for `m5b-ui-audition`; the agent row's wording (4.4) and the empty intent box (3.0) for `m5b-ui-plan-metadata`; the request states for `m5b-ui-composer`; the saved mark, the shell-only commands and the way into Studio Setup for `m5b-ui-project`; the rack row, the bus pan, the unbound bus commands and the In row for `m5b-ui-sends-buses` (3.4, 3.6), which now depends on `m5b-ui-recording` and `m5b-ui-ghosts`. Text that only becomes true when a feature lands (a gate going to `report`, a hold token named in 2.4 or 10.10) is that feature's own `docs:` commit, as before, and so are the architecture spec's additions for the engine features.

Not decided here, because each needs the maintainer: nothing. No question of the plan phase needed a secret, a repository setting, money or hardware; the human gates of the manifest are unchanged.

**Second round, 2026-11-18.** The plan phase ran again on the corrected manifest and stopped on four features: `m5b-ui-ghosts`, `m5b-ui-editor-channel` and `m5b-ui-inserts-master` on text that contradicted the spec or the code that had landed, and `m5b-ui-media` on a question. Decisions 8 to 13 are, like the rest of this section, **decided by Fable, delegated by the maintainer, 2026-11-18**; none reverses an ADR and the maintainer may overrule any of them on the eye review.

**8. The Pool's tour state moves from 26 to 31, once.** "Tour states" reserved 26 and 27 for `m5b-ui-ghosts` on 2026-11-14; `m5-ui-port-toolbar`, landed on 2026-11-18, wrote the Pool's state as 26. `m5b-ui-ghosts` renumbers that one state to 31 in its pull request (`ux-tour.spec.ts` and the `m5-ui-port-toolbar` row of the test matrix) and appends its own 26 and 27; 31 is the number of `m5b-ui-media`, which replaces the Pool with the Media tab, so the state is replaced where it stands. This is the one exception to "appended, never renumbered" (7). The alternative kept the rule and moved every reservation of M5b up by one: sixteen tour items, the walkthrough's first state and both tour gates, for a state that goes away two waves later. The gates `phase2-tour-review` (13 to 20, 26 to 28) and `phase3-tour-review` (29 to 45) keep their text.

**9. A permanent `--tab-media-empty-w` for the Media tab** (`m5b-ui-media`), per locale, carrying the values of `--hold-tab-media-w`. This was the feature's question: on an engine without `media.import` nothing of the feature is in the DOM, the tab is as wide as its label, so no `calc()` gives its box, and the Meter tab follows it in the row. It is the case of `--tab-meter-empty-w` (decision 5; 10.7, 5) and is decided the same way. The alternative, a Media tab that is always rendered with only Import and the drop gated, changes what an absent method means in 3.0 for one tab and was not taken.

**10. `m5b-ui-editor-channel` follows `m5b-ui-fades`: wave 5.** Both add the first double-click to the event display, and the editor's acceptance refers to the fade handle, which does not exist on a branch cut before `m5b-ui-fades` lands. The feature now depends on it; `m5b-ui-keymap` (wave 6) is unaffected. The double-click is also made unambiguous (3.2): on a fade handle or inside a fade's shaded area it switches the curve, on the rest of the body it opens the editor, and the volume control, the corner handles, the 4 px edges and the repeat handle do neither.

**11. The rest of `m5b-ui-editor-channel`'s gaps.** The left zone's Editor tab (the second span of `inspector-tabs`; Cubase's editor Inspector) is not in the usable release: no criterion of A to I asks for it and nothing defines its content, so its box stays empty through M5b, it is recorded in `docs/harness/follow-ups.md` without an owner, and the left zone has one tab (2.1, 3.0). A lit `e` is `.on` with `aria-pressed`, drawn by an app-only rule on existing tokens; a bus strip gets no `e` (3.4). With several clips selected the Editor tab shows the primary one; with no track selected the Channel zone is empty and its strip is not counted among the MixConsole's (3.4, UR-18). The content of both is built from the shared rules, as the Meter tab's is.

**12. Corrections to `m5b-ui-inserts-master`.** The rack row of a strip holds two slots, as the mockup draws it, and scrolls inside its row when a track has more; the Inspector lists them all (3.4). Master gain and insert add, remove and bypass get ghost rows (4.2), as fades, markers and sends did in decision 6, and the feature depends on `m5b-ui-ghosts`. On an engine without plugins the Inspector's Inserts section keeps its box by a `calc()` and the rack switches need none (3.0). The insert, bypass and remove e2e run on the core engine, gated on `SIANN_TEST_PLUGIN_CLAP` alone, and `check-all` and CI build the test plugin in the core build so the block runs on the three OSes; only the editor block needs the desktop engine. An approval the engine refuses is shown with its code, and choosing among the plugins of one library is a follow-up. "Each strip" reads "each track strip": the master's rack is M6c's (decision 2). The capabilities fixture takes the engine's real `features.plugins`.

**13. Wording taken with them.** The pill and the Agent changes section name a plan through one helper, which `m5b-ui-ghosts` extracts from the audition banner (4.2); the locator ghost reads its step, and several proposed tracks get distinct ids (4.2). The Media tab removes unused media (UR-5); a file whose content the session already holds imports without a revision and is placed with the returned id. What stays each feature's own `docs:` commit is unchanged (decision 7): the architecture spec's Frontend text on the Pool, the gates going to `report`, and the test-matrix rows of the features.

**14. `m5b-ui-audition`'s tour states.** Its acceptance named 17 to 20 and 28, but the branch chip lands in the top bar of every state at 1301 px and wider (all but 05, where 2.4 takes it away) and the mockup's `kbd` lands on the primary button of every card that has one (13 to 15, 17, 18, 20, 21, 26 and 27), while 18 to 20 hear main. The manifest item now names those states, 17 and the appended 28, the same class of correction as decision 6 for `m5b-ui-ghosts`; the gate `phase2-tour-review` keeps its text. Decided by Fable, delegated by the maintainer, 2026-11-18.

**15. The branch chip before the first snapshot is exempt from the empty box** (`m5b-ui-audition`). The review of the feature found that the chip renders nothing while the read model has no snapshot, so undo and redo stand further left until one arrives. Read by its letter, 3.0 asked for the chip's box there, and no `calc()` of existing tokens gives a box sized by the word `main` and a revision, so the choice was a permanent `--branch-chip-empty-w` per locale or an exemption. The exemption is taken, for three reasons. The permanent tokens of 10.7, 5 and of decisions 5 and 9 hold a box in a state a user works in for a whole session (no locators yet, an engine without a method); this state is the window before it has a document and ends with the first `session.sync`. The session name beside the chip is empty in the same state and was never held, so a box for the chip alone would not keep undo and redo still: the name arrives with the same snapshot and moves them by its own length. And the mockup's width is that of `main r39`, while the chip's follows the digits of the session's revision, so the held box would not be the chip's either. The rule is in 3.0: the state before the first snapshot is exempt for both parts, the chip has no box and no token there, and the exemption reaches no part that can be absent while a session is open. At 1301 px and wider the transport is centred by the top bar's columns and does not move when the snapshot arrives; under 1300 px the chip is not shown (2.4). A unit test holds that without a snapshot the name is empty and the chip absent with nothing in its place and that a snapshot brings both, and `test/mockup-fidelity.test.js` holds this text and the absence of the token. Decided by Fable, delegated by the maintainer, 2026-11-19.

Not decided in the second round, because each needs the maintainer: nothing. No secret, repository setting, money or hardware was involved, and the human gates of the manifest are unchanged.

**Third round, 2026-11-19: `m5b-ui-recording`.** The spec check of the feature's plan found its acceptance asking for parts the mockup does not draw and behaviour nothing defined. Decisions 16 to 21 were taken in that check, under the delegation of this section, and the feature's `docs:` commit applies them; none reverses an ADR, none changes a token, a shared rule or the mockup, and the maintainer may overrule any of them on the eye review.

**16. Monitor is in the Inspector only.** The acceptance put monitor on the header, the strip and the Inspector, but `mockup.html` draws a monitor button in the Inspector alone (`inspector-monitor`): `th()` has five `.msr` (M, S, record, read, write) and `strip()`'s `.btns` three (R, W, record), and a fourth `.msr` does not fit a strip (4 x `--ms-w` + 3 x `--space-3q` is 89 px in an 88 px `--strip-w`). Widening the strip needs `tokens.css` and `lower-zone.css`, which are the maintainer's. Record enable stays on all three (`track-N-record`, `strip-N-record`, `inspector-record`). The monitor button's behaviour (one `track.set_monitor`: `off` to `input`, `input` or `auto` to `off`; lit while not `off`; the mode in its tooltip) and its lit look (an app-only `.i-btns > .mon.on` in `shell.css` on existing tokens; `shell.css` names no `.msr` selector) are in 3.5; choosing `auto` in the UI is a follow-up.

**17. Punch, pre-roll and count-in are in a record options panel.** The mockup's transport holds start, cycle, stop, play, record, the display and the metronome, and the top bar only just fits 1440 px (2.4): four more `.tbtn` are 136 px before the bar counts, and no section gives their markup, icons or place. On the precedent of the metronome's level (its right-click panel, `ClickLevel`), they are an app-only panel opened from the Record button (its context menu, and the menu key with the button focused), styled in `shell.css` on existing tokens, with `I` and `O` for the punch and the Record button's tooltip naming the options that are on (3.1). Four toggles in the bar would need a mockup and a token change, which is the maintainer's.

**18. Where each transport control reads its state.** `transport.changed` carries cycle, click, punch, pre-roll and count-in only (Protocol events v1). Record shows `recording` from `record.changed`, and the armed set comes from it too; all of them are read from `engine.status` at connect and after a reconnect, and from each transport method's result.

**19. Record disabled.** With no device or no input open (`engine.status` `device.input` null) Record is `aria-disabled` with the reason and the Studio Setup hint, and a click opens Studio Setup (3.0, as the other transport buttons since `m5b-ui-project`); with no armed track it is `aria-disabled` with that reason only. On an engine without `features.recording` its box is the existing `.transport-hold-tbtn`, so deleting `--hold-transport-record-w` and `-h` needs no new token (2.4).

**20. The recording e2e uses the fake device's loopback.** `siann-engine`'s fake device is paced and loops its outputs back to its inputs; it has no generated input reachable from the command line, and a stop clicked on a paced device cannot land on an exact frame. So the e2e records the loopback of a seeded clip playing on another track: after a one-bar count-in the take starts exactly at the record position; a stop once the playhead has passed four bars gives one clip that starts at the record position and is at least four bars long; punch in and out at the locators gives a clip of exactly `[left, right)`; with monitor on the monitored track's meter shows the input while the seeded clip plays, and nothing with monitor off (its fader lowered, so the loop through its own output decays). Stopped, the loopback carries nothing to monitor, so the stopped case is unit-tested: while the transport is stopped and a track monitors (monitor `input`, or `auto` on an armed track) the engine runs the graph and meters the track's input through its strip (protocol-engine-v0, "Monitoring"), so the `MeterStore` keeps that track's `track:<trackId>` reading live while every other track's stopped reading stays silent, and the header well reads the same reading (`mixer-meters`, `header-meters`); an armed track reads `input:<trackId>`, which the engine measures whether the transport plays or not. A `--fake-input` flag would be engine work outside the feature.

**21. Pending takes are tested end to end.** The engine is killed while recording (as `crash.spec` and `connection.spec` kill it); the restarted engine opens the bundle and its auth reply and `session.sync` list the take in `pendingTakes`; the window lists it with Keep (`record.recover_take {accept: true}`, one revision) and Discard (`accept: false`). The list's model has a unit test.

**22. Recording under the edit guard.** The review of `m5b-ui-recording` found that Record, the input selector, the monitor and Keep stayed enabled while a proposal is heard, though each commits onto main while the branch is what sounds (4.5 C5). They go through the guard as the other structural controls do: `RecordController` takes the guard's predicate (`blocked`, as `MediaImporter` does) and sends nothing while it holds, so the keys decline too, and each control is disabled with `guard.structural` as its tooltip (`useEditGuard`). `track.set_monitor` joins the guard's table: it is a `track.*` command that commits onto main as `track.set_mute` does, and the monitoring mode is in the document. Three stay enabled, because none of them commits onto main: stopping a recording that runs (the take a recording started on main ends; holding the stop would leave the device recording with no way to end it from the transport but Stop), record enable (`record.arm` is engine state, outside the document and every revision) and Discard of a pending take (its files move to the bundle's `trash/`). Unit tests (`record-store`, `recording-port`, `edit-guard`) and an e2e in `recording.spec` hold this.

**Fourth round, 2026-11-24: `m5b-ui-fades`.** The spec check of the feature's plan found one factual error in its acceptance and gaps that left its tests without an outside expectation. Decision 23 was taken in that check, under the delegation of this section, and the feature's `docs:` commit applies it; it reverses no ADR, changes no token, shared rule or the mockup, and the maintainer may overrule it on the eye review.

**23. Corrections to `m5b-ui-fades`.**

- Tour states. The acceptance said the feature changes none of the earlier states, but the tour selects the Keys clip in state 10 and keeps it selected (the info line names it at 10, 12 and again from 25; the engine restart of 21 clears it). Every state shot with a clip selected therefore gains the two fade fields (`Fade In 0 ms`, `Fade Out 0 ms`) and the selected clip's fade handles; the feature appends 33 (a clip with a fade in and a fade out, its handles shown). The manifest's item names those states ("Tour states", 7).
- A new fade's curve. A side of length 0 is omitted from the clip, so its curve is not stored: a side that has no fade takes `linear` when a drag or a typed value gives it a length; a side that has one keeps its curve. A double-click on the handle of a side without a fade sends nothing (3.2).
- Hit-test precedence. A zero-length fade's triangle sits on the clip's upper corner, inside the 4 px edge target that runs the whole height, so the fade handle is hit first: its box (the triangle with the 4 px margin of the other handles) before the edge and the body; the lower corners, the volume control and the repeat handle do not overlap it; where the two fades meet the nearer handle is taken; only the Object Selection tool hits it, and a drag changes the dragged clip alone (3.2).
- The fade fields follow the info line's rule for typed values: relative with `Enter`, absolute with `Ctrl+Enter`, per-clip clamping, one `command.execute`, milliseconds to frames as `round(ms * sampleRate / 1000)` (3.2), as the shared tooltip `info.editHint` already promises for every editable field.
- The fade ghost's place and old lengths when the same plan places, moves or trims the clip (4.2), and its solid form while the proposal is heard (4.3).
- The wording of a `clip.set_fade` step: no feature owned it, so `plans/describe.ts` fell to `step.unknown`; the feature describes it in the three catalogs by its clip and its lengths in milliseconds (fade in, fade out, removed at 0), as `m5b-engine-track-notes` owned its step's wording.

**Fifth round, 2026-11-24: `m5b-ui-notepad`.** The spec check of the feature's plan found its behaviour only in the manifest. Decision 24 was taken in that check, under the delegation of this section, and the feature's `docs:` commit applies it; it reverses no ADR, changes no token, shared rule or the mockup, and the maintainer may overrule it on the eye review.

**24. The Notepad, corrected in its plan phase.** The spec check of `m5b-ui-notepad` found five gaps, settled by the precedent of the features before it and applied to 3.0, 3.4, 4.5 C5 and the manifest: (1) 3.4 said nothing about the Notepad, whose behaviour existed only in the manifest's acceptance; it now has a row and a paragraph. (2) The acceptance said no command key reaches the dispatcher while the text area has the focus, though 2.1 and `keys/dispatcher.ts` let the focus keys run from a text field and the acceptance itself relies on Escape: no command key other than the focus keys of 2.1 runs; Tab, Shift+Tab, F6 and Shift+F6 leave the area and so commit, Escape discards and returns to the zone, and the keys of an input-method composition belong to the input method. (3) The commit key was written as Ctrl+Enter without the platform mapping: it is Mod+Enter (Ctrl+Enter; Cmd+Return on macOS), handled by the text area and not by a preset binding, so it does not collide with `plans.primary` (3.6). (4) 4.5 C5 and `model/edit-guard.ts` did not name `track.set_notes`, a command that commits onto main as `track.rename` does (the gap 22 found for recording): it joins the guard's table, and while a proposal is heard the text area is read-only with `guard.structural` as its tooltip, sends nothing and keeps its draft. (5) The acceptance said the part's `--hold-*` tokens are deleted, but `inspector-notepad` never had one: its box is the `shell.css` rule `.inspector-hold.notepad` (`--section-head-h` + `--hairline`), which stays as the empty box of an engine without the command (3.0). The gate `m5b-ui-notepad` goes to `report` (10.4). Unit tests (`notepad`, `notepad-port`, `layout`, `edit-guard`, `key-dispatcher`) and `notepad.spec` hold this.

**Sixth round, 2026-11-24: `m5b-ui-sends-buses`.** The spec check of the feature's plan found its acceptance asking for UI behaviour the spec never states: how a bus is selected and renamed, the markup of the Sends section and of a send slot (the mockup draws `sec('Sends','','0')` shut and no send slot), what the Routing rack holds and how three rack switches behave, which bus and send steps get a ghost, and whether the Routing section is rendered when only one of its rows can be. Decision 25 was taken in that check, under the delegation of this section, and the feature's `docs:` commit applies it; it reverses no ADR, changes no token, shared rule or the mockup (the one hold token of the feature, `--hold-inspector-routing-h`, is deleted as every landed part's is), and the maintainer may overrule it on the eye review.

**25. Corrections to `m5b-ui-sends-buses`.**

- Bus selection and rename (3.4, acceptance 1). A press on a bus strip outside its controls selects the bus: app state beside the track selection, which it does not change (the Inspector keeps showing the selected track); the selected bus strip carries `.sel` and `aria-selected`, and selecting a track, or Escape with the lower zone focused, clears it. `mixer.bus.remove` acts on the selected bus and is disabled in the application menu while none is selected. A bus is renamed by a double-click on its strip's name tag (Enter commits one `bus.rename`, Escape cancels, an empty or unchanged name sends nothing), the rules of the track header's rename. `mixer.bus.add` sends one `bus.add` named "Bus N" (the catalog's word, N the lowest free number). A bus strip's colour is the palette entry of its id, as a track's (timeline/track-colour.ts); its R, W, record and `e` boxes stay empty (R and W until `m6a-ui-automation`, 3.4), and its Sends rack is an empty box (a send goes from a track).
- The Sends section and the send slot (3.4, acceptance 2 and 8). The Sends section is `sec('Sends', body, count)` with a body whenever `features.sends` and `send.add` are listed: one `.islot` per send of the selected track in `sends` order, then one `.islot.empty` "+ Add send", the count at the right of the head; it is therefore open where the mockup draws it shut, a difference the fidelity report shows and the side-by-side screenshot notes (the gate is `report`). A send slot, in the rack (`.slot`) and in the Inspector (`.islot`), is the insert slot's markup with app-only elements on the `shell.css` rules the insert slot already has (`.slot-btn` / `.islot-btn`, `.slot-name` / `.islot-name`; no shared rule or token changes): an on button (`send.set_enabled`, `aria-pressed`), the target bus's name, which is the level control (a horizontal drag is one gesture on `{ref: send:<id>, param: level}` and one revision, Shift fine, Ctrl-click 0 dB, a double-click types a value, arrow keys step, the value in its tooltip and `aria-valuetext`), a pre/post switch (`send.set_pre`, reading PRE or POST), and Remove (`send.remove`). The empty slot opens a list of the buses in `busOrder` (the plugin picker's popup without the search field) and sends one `send.add` post-fader at 0 dB; with no bus it is `aria-disabled` with the reason. The strip's sends rack follows the insert rack's two-slot rule (3.4). In a strip's 80 px slot the four controls do not fit beside a usable level, so the level keeps the room: hover or focus shows on and Remove beside the bus name, and PRE / POST shows there only while it holds the keyboard focus (it stays in the tab order; the Inspector's slot always shows it); a pre-fader send's name is set in italics and the slot's tooltip names PRE or POST (`shell.css`, `.send-slot`; the review of the feature's first round found the level squeezed to nothing while the slot was hovered).
- The Routing rack and the switches (3.4, acceptance 1; 3.6). The Routing rack holds one `.slot`, the output selector, showing the name of the bus the track or bus outputs to, or the master's name; a press opens the list (the master, then the buses in `busOrder`; on a bus strip the other buses, every one of them offered: the engine refuses a loop with `routing_cycle`, shown as a refusal line at that selector and as the error's catalog text, and the selector keeps its value). The second position of the row is an empty box. The Inspector's Out row (`.irow` with `.pick`) is the same selector for the selected track. Pressing a lit switch turns it off and the rack row is then the empty box; pressing another lights it alone. `siann.layout.v1` keeps `racks.shown: "routing" | "inserts" | "sends" | null`; a stored `racks.inserts` true or false reads as `"inserts"` or `null`. A switch is rendered only where its rack can be (Routing: `features.buses` and `track.set_output`; Sends: `features.sends` and `send.add`; Inserts as today). Add Bus and Remove Bus are in the application menu's Studio menu until `m5b-ui-keymap` completes the menus.
- The ghost kinds (4.2, acceptance 5). Bus add / remove; send add / remove (`m5b-ui-sends-buses` adds the kinds `bus-add`, `bus-remove`, `send-add`, `send-remove`): a dashed strip labelled "new" after the bus strips, in step order (ids `strip-bus-ghost`, then `-2`, ...); a removed bus's strip dims with its step badge, and so do the send slots its removal cascades; a dashed slot numbered by step in the track's sends rack and in the Inspector's Sends section; a removed send's slot dims. A send ghost needs its track in the snapshot and its bus in the snapshot or in a ticked `bus.add`. The other bus and send steps (`bus.set_*`, `bus.rename`, `send.set_*`, `track.set_output`) get no ghost in M5b and are read on the plan card, whose rows `plans/describe.ts` words in the three catalogs; ghosts for them are in docs/harness/follow-ups.md.
- The capability rule (3.0, acceptance 6 and 8). The Routing section (`inspector-routing`: head, In row, Out row) is rendered when either row can be: the In row with `features.recording` and `track.set_input`, the Out row with `features.buses` and `track.set_output`; a row that cannot be is an empty `.irow` box. With neither, the section is not in the DOM and its box is kept by a `shell.css` `calc()` of existing tokens (the 91 px `--hold-inspector-routing-h` carried, which is deleted). Without `features.sends` or `send.add` the Sends section is the shut empty box it is today. Without `features.buses` no bus strip, Routing or Sends switch, output selector, Out row, bus menu item or `mixer.bus.*` command is in the DOM or the menu; the In row stays.
- The edit guard (4.5 C5). Every `bus.*` and `send.*` command and `track.set_output` sent through `command.execute` is structural (the selectors, M, S, pan, rename, on, pre/post, Add, Remove and both menu commands are disabled with the reason); the bus fader and the send level are gestures and stay. A disabled control keeps its place: the bus pan knob stays in the strip, `aria-disabled` with the reason as its tooltip (the empty box of 3.0 is for a part the engine cannot show), and Add Bus and Remove Bus stay in the Studio menu, disabled, the reason in their label, since a native menu item has no tooltip on Windows or Linux; the renderer rebuilds the menu when the side heard changes. Escape with the lower zone focused is that zone's `edit.cancel` (a press on a bus strip leaves the focus on the zone's frame), which clears the bus selection.

**26. The key commands, the menus and the Key Commands list (`m5b-ui-keymap`).** The spec check of `m5b-ui-keymap` found that its acceptance does not contradict the spec: 3.1 marked wind, nudge cursor and tempo editing "phase 3", but the phase-3 note puts `m5b-ui-keymap`'s part of that phase in M5b and UR-7's list of what stays in phase 3 does not name them; `session.set_tempo` and `transport.locate` exist, so no engine work is needed. What the spec lacked is the detail the acceptance asks this feature to write into 3.6. Settled in the plan phase of `m5b-ui-keymap`, within its acceptance; the maintainer may overrule any of it on the eye review:

- The fallbacks (3.6): `Shift+Enter` start, `Shift+0` stop, `Ctrl+1` / `Ctrl+2` set the locators, `-` / `=` rewind and forward, `Ctrl+-` / `Ctrl+=` nudge the cursor. Shift and a digit mirror the numpad digit, as `Shift+1` / `Shift+2` already did; every key but `Ctrl+1` / `Ctrl+2` is free in research section 7, and those two are Cubase's Set Marker 1 and 2, which set the locators there, listed as differences in the audit.
- Wind and nudge (3.1): one bar per key event for rewind and forward, one snap-grid step for nudge cursor, through `transport.locate`, clamped at 0, while playing too, no document revision.
- The tempo field (3.1): the point in force at the cursor is replaced in the whole map, one `session.set_tempo`, one revision; two decimals, 1.00 to 999.99 BPM; enabled while a proposal is heard, as 4.5 C5 keeps the tempo.
- The menus (3.6): seven, with the items listed there; Add Bus and Remove Bus move from Studio to Project. The Edit menu's text items act on a focused text field through the web contents, since the menu no longer carries Electron's edit roles.
- The audit's vocabulary (3.6): `no-backend` with its ticket or milestone, `not-planned`, `siann-addition`; and the list of differences.
- The Key Commands list (3.6): a modal dialog on the shell's dialog rules and existing tokens (no new token), searchable, read-only, grouped in ten categories. The mockup draws neither the list nor the menus, so their pull request attaches the app's screenshots alone.

**Seventh round, 2026-12-01: `m5b-cubase-walkthrough`.** The spec check of the feature's plan found its acceptance written before decision 20 and asking for paths the window does not have. Decision 27 was taken in that check, under the delegation of this section, and the feature's `docs:` commit applies it to the manifest, UR-12 and the criteria table; it reverses no ADR, changes no token, shared rule or the mockup, and the maintainer may overrule it on the eye review.

**27. The walkthrough's input, its five non-pointer entry points and its order.**

- Input. The acceptance asked for "the fake device with a generated input", but `siann-engine`'s fake device has no generated input reachable from the command line (decision 20; `native/apps/engine/src/engine.cpp` takes `--device`, `--fake-callback-nanos` and `--fake-open-failures` only), and a `--fake-input` flag would be engine work outside the feature. The walkthrough runs on the paced fake device, whose outputs loop back to its inputs: the input of D and F is the loopback of the session's own clips playing. Because a stop pressed on a paced device cannot land on an exact frame, F records from the left locator and stops once the playhead has passed four bars, and asserts one clip that starts at the record position and is at least four bars long.
- Five entry points that are not a key or a pointer gesture in the window. The test hooks read state and never send a protocol request. Where the window offers no key or pointer path, the scenario uses the app's own entry point as the existing specs do: an application menu item is clicked in the main process through Electron's `Menu` (Project > Add Bus: `mixer.bus.add` has no key in the Cubase preset and no control in the window, and a native menu is the operating system's, which no Playwright event reaches; as `sends-buses.spec.ts`, `keymap.spec.ts` and `studio-setup.spec.ts`), a native file dialog is answered in the main process (New Project and the Media tab's Import, as `project.spec.ts` and `media.spec.ts`), a drop from the OS is the window's drag events through CDP (`Input.dispatchDragEvent` with file paths, as `media.spec.ts`), a native `<select>` (Studio Setup's output and input, the Inspector's input) is set with Playwright's `selectOption`, and quit and relaunch are the driver's close and launch. The list a `<select>` opens is not the page's: an operating system menu on macOS and a popup widget of its own on Windows and Linux, which no Playwright pointer event reaches, and the keys on a closed `<select>` differ by platform (the arrows open the list on macOS) or match the options' text, which changes with the locale; `selectOption` chooses the option as the list does and fires its `input` and `change`, as `studio-setup.spec.ts` and the recording specs do. Everything else is a key press or a pointer gesture in the window: the focus moves with F6 and clicks, never a programmatic `focus()`, text is typed, and a Media tab row is dragged to a lane with the mouse, so the row's own `dragstart` runs (fix round 1 of the feature's review; `test/walkthrough-guard.test.js` fails on a synthetic DOM event, a programmatic focus, a value filled without typing or a `<select>` this list does not name). The plans of G come from an MCP client over `POST /v0/mcp`, which is the agent, not a hook. Giving Add Bus a key or an in-window control instead would change 3.6, the key audit and the MixConsole ported from the mockup, and no criterion needs it.
- Order and reading. One session per locale, the criteria in the order B, C, D, E, F, G, one test per criterion, so a failed criterion names itself and the rest of that locale is skipped. After every step the document is asserted through a second engine client that may only read (`session.sync`, `session.fetch`, `session.inspect`, `engine.status`, `plugin.registry`, `plan.status`) and through the read-only hooks of `SIANN_SHELL_TEST=1` (`__siannTimeline`, `__siannClient`, `__siannMeters`, `__siannTransport`, `__siannGhosts`). A transport setting is asserted by what the engine does with it, not only by its button: cycle and the metronome by `engine.status` (`cycle`, `click.enabled`), the playhead wrapping from the right locator to the left one with cycle on, and the click heard on the armed track's input meter (the loopback) past the last clip with the metronome on; the count-in by its clicks on that meter while the playhead holds at the record position and no take has started, before the take of D and of F. Controls are found by test id, role and data attributes, never by text, so the scenario runs unchanged in en, zh-Hant and zh-Hans. The tour shoots the scenario's states from 46 on, each with the criterion it belongs to, and states 01 to 45 do not change.

## 11. UX review: the approved redesign (M5c)

The maintainer found choosing an audio interface and its inputs and outputs unintuitive and asked for every module to be compared with Cubase and Logic. The comparison, the proposals and their mockups are in `2026-12-20-siann-ux-review/` (`audio-setup/`, `arrange/`, `mix-ai/`, each with `report.md`, `mockup.html` and `shots/`). **Decided by the maintainer, 2026-12-20: every recommendation is accepted.**

### 11.1 Decisions of 2026-12-20

| Module | Accepted design | Mockup section |
|---|---|---|
| Studio Setup | 1A: device, inputs and outputs, rate and buffer on one page; a choice takes effect at once | `audio-setup-a`, `setup-*` |
| Input and output names | One layer: a name on the hardware channel, kept on this computer; a stereo pair has one name | `audio-setup-a` |
| Track input and output | Menu with names and live levels; an input slot in the MixConsole's routing rack | `track-io` |
| Status bar, first start | The device segment is a button that says what is wrong in plain words; the last device is remembered | `status-bar`, `first-run` |
| From plugged in to recording | A blocked Record or arm button says why and offers the next step | `record-path` |
| Start view | 1A: new project form and recent projects | `start-a` |
| Transport | 2A: recording options in the bar; below about 1360 px they collapse into one button (2B) | `transport-a` |
| Toolbar | 3A: the nine tools stay; grid values, visible zoom | `toolbar-a` |
| Ruler and markers | One direction | `ruler-markers` |
| Adding a track | 5A: a small panel; T, then Enter, repeats the last choice | `add-track-a` |
| Inspector | 6A: stays at the left, sections collapse to a summary line | `inspector-a` |
| Event display | 7A: info line and context menu | `event-display-a` |
| Automation lanes | 8A: separate lanes below the track | `automation-a` |
| Application menu, export | One direction | `menu-export` |
| Take lanes | 11A: choosing a whole take (M6b, `m6b-ui-take-lanes`); 11B, swipe comping, is not planned yet | `takes-a` |
| Small dialogs | One direction | `dialogs` in both |
| MixConsole strips | 1A: two racks at once, the master pinned | `mixconsole-a` |
| Inserts and plugin picker | 2A: a search list at the slot | `inserts-a`, `inserts-states` |
| Sends and buses | 3A: a menu at the slot, which can add the bus | `sends-a` |
| Channel zone | 4A: docked, 148 px, every rack | `channel-a` |
| Meter tab, DSP, Media tab, window | One direction each | `meter`, `media`, `window` |
| AI plans | 7A: the plan card at the right | `plans-a` |
| Messages | 8A: at the project zone's lower edge, with a message history | `feedback-a` |

Words: "AI 助手" for the agent's side, "匯流排" for a bus. The default loudness target is -14 LUFS.

Decided by the main session within those recommendations, 2026-12-20; the maintainer may overrule any of it:

- The window keeps its name, Studio Setup ("工作室設定"), as its mockup draws it, and every button that opens it uses that name.
- On macOS the input opens at the first record enable or monitor, not at launch, so the system's microphone question comes when the user wants to record, as `first-run` says. Windows opens the default input at the first start.
- An ASIO driver found at the first start is offered, never switched to.
- The source link stays visible in the status bar, because ADR-0017, point 4, has the UI show it. The engine's version and the licence move into About.
- Names kept on this computer are not seen by the agent. The document stores channel numbers, as today.
) and its folder is the bundle's `renders`. The renderer gives the shell the name only; the shell makes the path.

### 11.2 Rules for building it

- For the modules above, the mockups of the UX review replace `2026-11-13-siann-ui-redesign/mockup.html` as the reference. The old mockup stays the reference for everything else, and it is not edited. The fidelity run reports the differences; it does not block (10.9).
- The maintainer's acceptance authorises the tokens and shared rules that the three reports list, and nothing beyond them. Every value is still a named token.
- In a module above, a part whose engine feature is missing is left out and takes no space (accepted with 6A). This replaces "keeps its space empty" of 3.0 for these modules only.
- Violet marks the agent's proposals only. `mix-ai/mockup.html` draws "匯入" and "允許並插入" in violet: they are ordinary primary buttons.
- Small text that carries meaning has a contrast of at least 4.5 to 1, and Chinese text is at least 11 px. This includes "延遲低" and "較穩定" in Studio Setup, which the mockup draws too dark.
- What works today keeps working: key commands, one revision per gesture, the edit guard, the three locales. Each report lists what not to touch.
- A mockup's demo data and its "需要引擎" labels are not part of the design.

### 11.3 Engine additions

| Addition | For | Feature |
|---|---|---|
| Default input, rates, buffer sizes, channel names, control panel flag, device list changes (E1, E2, E8) | Studio Setup | `m5c-engine-device-info` |
| `engine.select_device` with rate and buffer; opening the driver's control panel (E3, E4) | Studio Setup | `m5c-engine-device-config` |
| Input levels without arming, a test tone, the main output's channel pair (E5, E6, E7) | Inputs and outputs | `m5c-engine-io` |
| Auditioning ticked steps without approving or splitting the plan | AI plans | `m5c-engine-audition-ticked` |

Not in M5c, and so not drawn: time signature, reordering and colouring tracks, clip names, listing plugin parameters, Save As, export formats other than WAV, previewing a media file, moving an insert, plugin categories, naming the plugin that crashed, true peak, direct monitoring, a low-latency mode.
