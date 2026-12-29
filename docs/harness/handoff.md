# Session handoff

The state of the work at the end of a session, so the next session can pick it up. Update this file at every handoff. The newest entry goes on top.

---

## 2026-12-30: M7 exit check, exit_pending (main `ea481f70`)

- **M7:** all three features are merged (#231, #233, #234, #236, #238). `.claude/milestones/M7.json` is `exit_pending`. The evidence table is in the architecture spec, under "M7 exit check".
- **Met by tests:** the headless host without JUCE or X11 (ALSA and JACK stop contract, LV2 through lilv), the arm64 build and test job, LAN mode's opt-in, TLS, pairing and scopes (ctest and `lan.spec.ts` in Chromium).
- **To watch:** `lan.spec.ts` "pairing, the connected shell, ..." was red once on Windows (push run 52601863511); the LAN fuzz targets get their first nightly libFuzzer run at the next schedule.
- **Waiting for the maintainer:**
  - gate `board`: a Raspberry Pi class board with an audio interface on the LAN; the run to do on it is in the spec's "M7 exit check" table (headless ctest on the board, `siann-engine --lan ... --ui-dir app/dist/lan`, a browser on another device, Safari among them, accepting the certificate once and pairing)

---

## 2026-12-30: M6c exit check, exit_pending (main `4437a98a`)

- **M6c:** all five features are merged (#228, #229, #230, #239). `.claude/milestones/M6c.json` is `exit_pending`. The evidence table is in the architecture spec, under "M6c exit check".
- **Met by tests:** PDC null tests across direct, send, aux and sidechain paths; plugin crash recovery; offline equals realtime (bounce, stems, render.start).
- **Waiting for the maintainer:**
  - gate `reference-machines`: name the reference machine per platform, then run `siann-cli bench <bundle> --tracks 64 --buffer 128 --seconds 1800` on each and keep the JSON
  - the one-hour 16-track recording run (M6b's gate `long-run`); the 10-minute CI run is green

---

## 2026-12-30: M5c exit check, exit_pending (main `9104b4f3`)

- **M5c:** all 22 features are merged. `.claude/milestones/M5c.json` is `exit_pending`. The evidence table is in the architecture spec, under "M5c exit check".
- **Export:** met.
- **Recording:** not met. The daily scheduled CI has been red on "Electron shell (macos-latest)" since at least 2026-12-25:
  - `record-path.spec.ts` case a fails, and so do three `studio-setup.spec.ts` cases and one `i18n-fit.spec.ts` case;
  - since 2026-12-29, seven app unit tests fail before the e2e run starts, for example `Ctrl` where macOS shows `⌘`.
  Pull request CI does not run macOS, so nobody saw these failures. Fix them and dispatch `ci.yml` on main.
- **Waiting for the maintainer:**
  - gate `interface-hands-on`
  - gate `macos-microphone`
  - gate `wave-screenshots` (the tour per locale beside the mockups)
  - gate `zh-terms-m5c`

---

## 2026-12-20: M6a done; M6b is next (main `a6df29dd`)

- **M6a:** all six features merged (#183, #184, #186, #188, #192, #193). The maintainer approved #193 for merging. The exit criterion is met; the evidence table is in the architecture spec, and `.claude/milestones/M6a.json` is `done`.
- **Scheduled runs that were red:**
  - CI and Nightly quality failed on Windows from 2026-12-10 and 2026-12-11 because the runner image lost `unzip`. #191 fixed it on 2026-12-19; check the next scheduled runs.
  - Long tests failed every night from 2026-11-10. The tests opened the bundle and then ran `siann-cli` commands on it, which the session lock refuses since `0d1b085a`. The recording itself was right: every frame check passed. Fixed on the branch `fix/long-tests-lock`.
  - Nobody looked at these runs because no pull request depends on them. Check `gh run list --branch main` for `schedule` runs at every milestone start.
- **Next:** M6b. Read "Before M6b: recording" in `follow-ups.md` first (items 3 to 7). Its exit needs the maintainer's one-hour recording run (gate `long-run`).
- **Waiting for the maintainer:**
  - whether Trim = 微調 and Touch = 觸控 match the Chinese Cubase
  - whether W should be saved with the project, as in Cubase
  - the open M5b gates in the 2026-12-05 entry below

---

## 2026-12-05 (later): M6a paused mid-way (main after #187)

The maintainer asked to stop at a checkpoint. State:

- **Merged in M6a:**
  - #183 `m6a-lanes`
  - #184 `m6a-engine-clip-mute`
  - #186 `m6a-ui-tools`
  - #187, Fable's write-pass decisions (lane id from the target, a pass sets read=true, every lane target, W is engine state and not saved; see the architecture spec's Automation "M6a amendments")
- **#188 `m6a-precision`:** open, CI running. Merge it when "CI ok" is green. If it is red, check for the local display-scale e2e cases first (see below).
- **`m6a-write-passes`:** the workflow run `wf_2c9e1d17-079` was stopped during its build step. The branch `ms/M6a/m6a-write-passes` (local, worktree `.claude/worktrees/wf_2c9e1d17-079-4`, head `1e9f05dd`) holds 10 commits:
  - `automation.write_pass` with thinning and the derived lane id
  - pass overrides on the fader and send nodes
  - audio-thread capture and lane swaps without a duck
  - Write/Touch/Latch/Trim in the playback engine
  - `automation.arm` and `automation.arm_state`
  - the host wiring
  - the protocol docs
  - the capability fixtures

  The build agent had not reported, so whether every acceptance item is met is unknown.
- **`m6a-ui-automation`:** built on the branch `ms/M6a/m6a-ui-automation`, after write passes merged (#192); its row is in `docs/harness/test-matrix.md`.

### How to resume

1. Merge #188 if it is still open and green.
2. For write passes, start one landing agent on `ms/M6a/m6a-write-passes`:
   - check each acceptance item of the feature in `.claude/milestones/M6a.json` against the branch, and finish the gaps (TDD);
   - merge origin/main;
   - `check-all --changed` until green;
   - push and open the PR.
   Or rerun the workflow with `features: ["m6a-write-passes", "m6a-ui-automation"]`; its build agent should reuse the branch.
3. Then `m6a-ui-automation`. With the dependency scheduling from #185, it starts as soon as write passes merges.

### Note

- This PC's display scale looks like 125% now; the notes assumed 150%. A few e2e pixel checks (`audition.spec.ts:183`, `ghosts.spec.ts:241`, `shell-layout.spec.ts:652`) fail locally at 125% by under 1 px and pass on CI.

---

## 2026-12-05: M5b exit checks pass on Windows and macOS (main `b8fc873e`)

- **Windows (this PC):** `check-all --all` on main passes every step: node, native, bridge, desktop, app (with the walkthrough), package and gcc. A first run showed native take-test SEGFAULTs and a desktop test 790 failure. Both came from a stale incremental build in `native/build/dev` and `native/build/desktop`. After a clean rebuild of those directories, native and desktop pass.
- **macOS (siann-macos, macOS 15.7.4, M4 Pro):**
  - A fresh clone with `npm run app` opens the app with its engine (47 s on a warm machine), and quitting ends the engine.
  - At `b8fc873e`, `check-all --only app` passes.
  - The Cubase walkthrough passes 54 of 54 runs (3 locales x 3 repeats).
  - The tests that were flaky on the Mac pass 117 of 117.
  - This covers human gate `macos-run`, except driving the window by hand.
- **#180:** fixed a real engine meter bug. An armed track's `input:` meter sent only the newest block's peak, so short count-in clicks could be missed; it now keeps the peak since the last frame. #180 also fixed the macOS test races.

Still open, and all of it is the maintainer's: `installer-hands-on`, `audio-hardware`, the tour reviews (`phase2-tour-review`, `phase3-tour-review`, `final-tour-review`, using `D:/siann-ui-proposal/m5b/walkthrough/`), and `zh-glossary-m5b`. After those, mark M5b done in `.claude/milestones/M5b.json`.

---

## 2026-12-01: M5b feature work merged; the walkthrough is the last feature (main `8b781f83`)

Every M5b feature has merged, the walkthrough last (#178, main `81b29448`). The full three-locale tour from it is in `D:/siann-ui-proposal/m5b/walkthrough/` (52 states per locale; the walkthrough is 46 to 52).

Merged since the 2026-11-19 entry:

- Features:
  - #164 markers engine and #168 markers UI
  - #165 fades
  - #166 Notepad
  - #169 sends and buses
  - #170 Editor tab and Channel zone
  - #173 key commands, application menu and Key Commands list
- Fixes:
  - #167 three e2e budget flakes, two of them real app bugs: auto-scroll paging back, and status-bar commits while recording
  - #171 plan staleness gate covers cascades (security review)
  - #172 confirm dialogs recheck before sending (security review)
  - #173 also fixed a session-client race: a `session.opened` for another session is no longer dropped as stale
- Docs: #174 to #176, the README with the project status, screenshots and the name's origin, in a plain style with no emoji.

### How to resume

1. Nothing is open. Start from the M5b exit check.
2. Run `node scripts/check-all.js --all` once on main, with nothing else running, then the M5b exit check.
3. The rest is the maintainer's: the human gates listed under "Waiting on the maintainer" below (tour reviews, Chinese terms, hardware, installer on a clean machine, Mac run).

### Open issues added

- `app/test/e2e/sends-buses.spec.ts:231` (c) failed once on macOS: the confirm dialog named only Keys, not Pad. It passed on rerun.
- Local runs of more than one `check-all` at a time run this PC out of memory. Claude Code also stops idle background watchers when memory is low; restart them only when asked.
- Leftover files the agents could not delete: `D:/wt-keymap-menu.ts.bak`, `D:/wt-keymap-spec.bak`, `D:/wt-keymap-scratch`.

---

## 2026-11-19: M5b paused after wave 4 (main `543ad1c2`)

### The goal being worked on

GitHub #83: a SIANN that opens, works, and is operated like Cubase. Criteria A to I, as the maintainer set them with `/goal`:

| | Criterion | State at this handoff |
|---|---|---|
| A | One command or installer opens the app on Windows; the Mac is verified by siann-macos | Windows done (`m5b-package-windows`). Mac **not verified** (human gate `macos-run`). |
| B | New/open project, import audio (drag-and-drop or Media tab), create tracks, save and reopen | Done (#149 project, #158 media, M5b engine project/media). |
| C | Editing: bars-and-beats ruler, grid/snap, zoom/scroll, move/copy/split/glue/trim, fades, clip volume, Ctrl+D, undo/redo, markers, cycle range saved | **Missing: fades UI (`m5b-ui-fades`), markers (`m5b-engine-markers`, `m5b-ui-markers`).** Everything else merged (#154 edit-more and earlier M5 work). |
| D | Transport: play, stop, record, cycle, click, count-in, cursor and position, numpad and laptop keys | Done (M5, #152 punch/count-in, #162 Ctrl+Shift+R). |
| E | MixConsole: faders to +6 dB, pan, M/S, meters with peak hold and clip, inserts, sends, master fader | **Missing: sends and buses UI (`m5b-ui-sends-buses`).** Inserts and master merged (#153). |
| F | Recording: input, arm, monitor, record to a clip | Code done (#147, #152, #162). **Not tried on real hardware** (human gate `audio-hardware`). |
| G | AI plans: ghost changes on the event display and MixConsole, A/B audition, approve, partial approve, reject, merge | Done (#150 ghosts, #151 plan metadata, #155 audition, #160 "ask the agent" box). |
| H | Default Cubase key commands; en, zh-Hant, zh-Hans | Locales done. **Key command audit not started (`m5b-ui-keymap`).** Since then `m5b-ui-keymap` added the audit against research section 7, the off-keypad fallbacks, the seven menus and the Key Commands list. |
| I | Cubase user walkthrough e2e passes; screenshot tour in three locales | **Not started (`m5b-cubase-walkthrough`).** |

The maintainer's stop conditions still hold. Stop and wait for the maintainer on:
- secrets or certificates
- spending money
- repo settings
- reversing an ADR
- UI screenshot review
- hardware tests that need them

Anything else that blocks goes to Fable first, recorded as "Decided by Fable, delegated by the maintainer, <date>" in UI redesign spec 10.11.

### How to resume

1. `git pull` in `D:/projects/siann`, which must be on `main`. Workflows read the manifests from the main checkout.
2. Set the goal again with `/goal` (the text is in the table above, or in the last session's prompt), then run the remaining M5b features in dependency order:

```
Workflow scriptPath=.claude/workflows/siann-milestone.js
  args {"milestone":"M5b","features":["m5b-engine-markers","m5b-ui-fades","m5b-ui-notepad"],"checked":true}
# after those merge:
  args {"milestone":"M5b","features":["m5b-ui-markers","m5b-ui-sends-buses","m5b-ui-editor-channel"],"checked":true}
# after those merge:
  args {"milestone":"M5b","features":["m5b-ui-keymap"],"checked":true}
# then:
  args {"milestone":"M5b","features":["m5b-cubase-walkthrough"],"checked":true}
```

Dependencies, from `.claude/milestones/M5b.json`:

| Feature | Wave | Depends on (all merged unless marked) |
|---|---|---|
| `m5b-engine-markers` | 3 | none |
| `m5b-ui-fades` | 4 | engine-clip-fades, ui-edit-more, ui-ghosts |
| `m5b-ui-notepad` | 4 | engine-track-notes |
| `m5b-ui-markers` | 5 | **engine-markers**, ui-edit-more, ui-ghosts |
| `m5b-ui-sends-buses` | 5 | engine-buses-sends, ui-inserts-master, ui-recording, ui-ghosts |
| `m5b-ui-editor-channel` | 5 | ui-edit-more, **ui-fades** |
| `m5b-ui-keymap` | 6 | every UI feature above |
| `m5b-cubase-walkthrough` | 7 | **ui-keymap**, package-windows |

`m5b-engine-markers` has an old local branch and worktree (`D:/wt-markers`, commit f98fcb7) that predate track notes. Its plan said to land after #132, which has now merged. Start it again from `origin/main` rather than reusing that branch, which conflicts in about 15 files.

### How this session worked (keep doing it)

- **Merging:** the main session merges, never a subagent. Use `gh auth switch -u romanticamaj && gh pr merge N --merge --delete-branch; gh auth switch -u ulovemusic2023`. Main is branch-protected: "CI ok" is required and enforce_admins is on.
- **The plan phase stops on any `needsHuman`.** Run only the features whose plans are ready. Send the blocked ones to Fable for a docs PR, which records the decisions in spec 10.11 and changes the manifest and spec. Merge that PR, pull main, then rerun.
- **When a workflow reports "failed" with findings**, start a single landing agent on the branch. Give it:
  - the findings
  - "merge origin/main"
  - "check-all --changed until green"
  - "push, PR, don't merge"
- **macOS runner shortage:** a macOS job "cancelled" with no steps never got a runner. Run `gh run rerun <run> --failed`. Do not count it as a red run.
- **Local `check-all`:** run one at a time on this PC. Two or more at once run out of memory (MSVC C1060). Use `-j 2` for native-heavy branches. `VSLANG=1033` must be set.
- **Screenshots:** they go to `D:/siann-ui-proposal/<milestone>/<feature>/`. Send the maintainer the zh-Hant ones after each phase.
- **Flaky e2e tests:** the cause so far has always been a test reading state too early. Fix it by waiting on the real condition (`expect.poll`, `data-viewport`), never by adding retries.

### Open issues (not yet fixed)

1. `app/test/e2e/ghosts.spec.ts:407` fails on this PC: 28 content draws against a limit of 27. It also fails on unmodified main locally, but passes on CI.
2. `app/test/e2e/media.spec.ts:164` ("two files dropped on a track…") failed once on macOS CI (PR #161) and passed on rerun.
3. The `resize()` helper in `i18n-fit.spec.ts` has a latent race on main (fixed for the Media block in #162). Other callers should also wait for `data-viewport`.
4. On the start view the session name is hidden but the branch chip still shows. They should hide together (follow-up from #155).
5. Recording: no test yet for `track.set_monitor` mid-recording. Whole-output dip on stop or locate while monitoring. The monitor input is limited to 64 channels (follow-ups from #147).
6. About 280 worktrees exist under `D:/wt-*`, `D:/land-*` and `.claude/worktrees/`. Clean them up (`git worktree prune`, then remove merged ones) when convenient.

### Waiting on the maintainer

- **M5 UI screenshot review** (`ui-redesign-review`): the three-locale tour is in `D:/siann-ui-proposal/port/cleanup/tour-{en,zh-Hant,zh-Hans}/`.
- **M5b Phase 2 review** (`phase2-tour-review`): ghosts and audition, in `D:/siann-ui-proposal/m5b/ghosts/` and `.../audition/`.
- **Using the app** (`ux-review`): list required changes.
- **Chinese terms** (`zh-glossary`, `zh-glossary-m5b`): check them against Cubase's Chinese interface.
- **Hardware:**
  - `installer-hands-on`: install on a clean Windows machine.
  - `audio-hardware`: record on a real interface.
  - `macos-run`: npm run app plus the walkthrough on the Mac, through siann-macos.
- **Surge XT on the Mac** for M4's `--compat` exit (still owed).

### Merged in this session (M5 port and M5b, #133 to #162)

- **M5 component port:**
  - #133 tasks
  - #135 arrange canvas
  - #136 mixer strip
  - #137 Plans tab
  - #138 Inspector
  - #140 track list
  - #141 toolbar
  - #142 cleanup (token debt at zero)
  - #134 and #139: e2e flake fixes
- **M5b spec decisions by Fable:** #143, #145.
- **M5b features:**
  - #144 protocol parity
  - #146 signature
  - #147 monitoring (with the MonitorInputNode overflow fix)
  - #148 MCP agents may reject only their own plans
  - #149 project and Studio Setup (with the realtime playhead fix)
  - #150 ghosts
  - #151 plan metadata
  - #152 punch/count-in
  - #153 inserts and master
  - #154 edit-more
  - #155 audition
  - #156 CLI coverage
  - #157 nightly quality
  - #158 media
  - #159 meter
  - #160 composer
  - #161 xruns flake
  - #162 recording UI
  - #132 track notes
- Earlier M5b engine work merged before this session: package-windows, project-media, record, master, plan-metadata, clip-fades, native client, buses/sends, load-loudness, agent requests.
