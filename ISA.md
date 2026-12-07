---
task: "Port traumajunkee-radio from Python to TypeScript for npm, macOS only"
slug: 20261207-traumajunkee-radio-ts-port
project: traumajunkee-radio
phase: complete
progress: 51/51
started: 2026-12-07T18:00:00Z
updated: 2026-12-07T18:00:00Z
absence_review: skipped — port of a working 0.2.0 with a fixed contract; anti-criteria come from Out of Scope
---

## Ideal State

### L3 · One sentence

`npm install -g traumajunkee-radio` on a Mac gives Adam the same `traumajunkee-radio` and `tjradio` commands he already uses, reading the same stations, with the three known defects gone and nothing from his machine inside the package.

### L2 · Summary

A TypeScript port that runs on plain Node, is a drop-in replacement for the Python 0.2.0 release, and is ready to publish when Adam says so.

- Every command, flag, output line, JSON document and exit status matches the Python 0.2.0 contract, so scripts and agents notice no change.
- It reads and writes the existing registry, audio, mpv state and runtime files in place, so Adam's library carries over untouched.
- Station names in any script match, downloads never block other commands, and `stop` always ends the player.
- The package installs from npm with zero runtime dependencies, refuses non-macOS hosts, and contains only built code and docs.

Confirmed by Adam 2026-12-07: "yes, port it to TypeScript, macOS only".

### L1 · Full articulation

traumajunkee-radio is Adam's terminal radio: named YouTube videos and livestreams played in the background through mpv, picked through fzf or by name. Version 0.2.0 is Python, installed through a local Homebrew tap, and works. The port moves it to TypeScript so it can ship on npm, following the LifeOS rule that new code is TypeScript. The port changes the language and the distribution, not the product: a person or script using 0.2.0 today should not be able to tell the difference except that three defects are fixed. mpv, yt-dlp and fzf stay system tools that the CLI checks for and names when missing. Publishing to npm is a separate decision Adam has not made yet; this work ends with a package that is ready to publish and has not been published.

## Out of Scope

- Publishing to npm, creating a public repo, or any push (needs Adam's explicit go-ahead).
- Linux or Windows support.
- New features beyond the three fixes, the F4 menu work and F5 setup (each added on Adam's request).
- Installing Homebrew itself; setup only points at its install page.
- An npm preinstall, install or postinstall script.
- Replacing mpv, yt-dlp or fzf with JavaScript equivalents.

## Constraints

- TypeScript, strict mode; compiled output runs on Node >= 20 with no Bun-only API at runtime. Bun is the dev toolchain (`bun test`, `bun run build`).
- Zero runtime npm dependencies.
- Same data and cache paths, same env overrides (`TRAUMAJUNKEE_RADIO_DATA_DIR`, `TRAUMAJUNKEE_RADIO_CACHE_DIR`), same file formats.
- Subprocesses are spawned with argument arrays, never a shell string.

## Features

### F0 · Package and toolchain

- [x] ISC-1: `bunx tsc --noEmit` reports 0 errors under `strict: true`.
- [x] ISC-2: `bun test` passes with 0 failures.
- [x] ISC-3: The built CLI runs under Node: `node dist/cli.js --version` prints the package.json version (`traumajunkee-radio 0.3.1`).
- [x] ISC-4: `package.json` declares `os: ["darwin"]`, `engines.node >= 20`, `bin` entries `traumajunkee-radio`, `tjradio`, with no `dependencies` key.
- [x] ISC-5: `npm pack --dry-run` lists no path outside `dist/`, `README.md`, `LICENSE`, `package.json`.
- [x] ISC-6: Anti: no packed file contains `/Users/` or the string `adamwalton`.
- [x] ISC-7: Anti: the port branch tracks no `.py` file.
- [x] ISC-20: Anti: the port branch tracks no Homebrew formula.

### F1 · Contract parity with 0.2.0

- [x] ISC-8: `--agent-help` output is identical to the Python 0.2.0 text.
- [x] ISC-9: `--help` carries the same commands, accelerators, data paths, exit-status table as 0.2.0.
- [x] ISC-10: Every scenario the 127 Python tests cover has a ported TypeScript test asserting the same outcome, exit status included.
- [x] ISC-11: For one fixture registry, each of `list --json`, `search QUERY --json`, `status --json` prints JSON identical to Python 0.2.0's output.
- [x] ISC-12: A schema 1 registry is rewritten as schema 2 on the next change.
- [x] ISC-21: A schema 2 registry round-trips byte-identical through a no-op rename.
- [x] ISC-13: `current.json` written by the TS player has the same fields as 0.2.0's, so either version can stop a player the other started.
- [x] ISC-14: Two processes adding different stations at the same moment both land in `stations.json`.
- [x] ISC-22: A lock left by a killed process blocks the next command for at most 10 seconds.

### F2 · Defect fixes

- [x] ISC-15: Matching works in any script: `--exact 'ラジオ'` finds `ラジオ`, `東京` finds `東京 Lo-Fi`, `cafe` finds `Café Jazz`.
- [x] ISC-16: A `rename` issued while another process is downloading a station's audio completes without waiting for the download.
- [x] ISC-17: `stop` sends SIGKILL to a player still alive once the stop timeout after SIGTERM has passed.
- [x] ISC-23: `stop` reports stopped only once the player process is gone.

### F3 · Real use

- [x] ISC-18: On this Mac, the built CLI under Node runs add, play, status, pause, resume, restart, stop, delete on a real YouTube video, every step exiting 0.
- [x] ISC-19: The interactive menu opens in fzf with the current station listed first.
- [x] ISC-24: The interactive menu binds ctrl-o, ctrl-r, ctrl-s to pause, start over, stop as in 0.2.0.

### F4 · Menu info pane and mouse

Why: Adam asked for mouseover-style enhancements inside the TUI (2026-12-07: "go, wrap plus marquee on the title only", after approving the info pane and right-click ideas).

- [x] ISC-25: Highlighting a station row shows a preview pane with the source title, kind, last played time, a `youtu.be/<id>` link.
- [x] ISC-37: The pane for a downloaded station also shows its audio file size.
- [x] ISC-26: Highlighting a non-station row shows a one-line description of that action in the pane.
- [x] ISC-27: The pane is hidden when the terminal is narrower than 80 columns.
- [x] ISC-28: Pane lines longer than the pane wrap instead of being cut off.
- [x] ISC-29: A title longer than the pane width scrolls as a marquee.
- [x] ISC-30: A title that fits the pane stays still.
- [x] ISC-31: Between two marquee ticks, every pane line except the title is identical.
- [x] ISC-32: Closing the menu leaves no ticker process running.
- [x] ISC-33: Anti: fzf listens on a unix socket inside the 0700 cache dir, never a TCP port.
- [x] ISC-34: Right-clicking a station that is not playing starts it while the menu stays open.
- [x] ISC-35: Right-clicking the playing station toggles pause or resume while the menu stays open.
- [x] ISC-36: Anti: the hidden preview command is absent from `--help` output.
- [x] ISC-38: Within 1 second of a right-click, the list rows show the new playback state (the "Playback controls" row names the station now loaded).
- [x] ISC-39: After that refresh the cursor stays on the row that was right-clicked.
- [x] ISC-40: After that refresh any text typed in the search prompt is kept.

### F5 · Dependency setup

Adam, 2026-12-07: "Can we have those checked for via homebrew and installed if they're not there?"

- [x] ISC-41: `tjradio setup` reports every required tool (mpv, yt-dlp, fzf) as found or missing.
- [x] ISC-42: With every tool found, setup exits 0 without running brew.
- [x] ISC-43: With a tool missing, `tjradio setup --yes` runs one `brew install` naming exactly the missing formulae.
- [x] ISC-44: In a terminal without `--yes`, setup asks before installing.
- [x] ISC-45: Answering no at that prompt installs nothing.
- [x] ISC-46: Without a terminal or `--yes`, setup exits 5 printing the brew command for the missing tools, without installing.
- [x] ISC-47: With Homebrew absent, setup exits 5 printing the Homebrew install URL.
- [x] ISC-48: Bare `tjradio` in a terminal with a tool missing offers the setup prompt before the menu opens.
- [x] ISC-49: `--help` lists the setup command.
- [x] ISC-51: With Homebrew's bin folder off PATH, the CLI still finds Homebrew-installed tools for playback.
- [x] ISC-50: Anti: package.json has no preinstall, install or postinstall script.

## Test Strategy

| isc | type | check | threshold | tool | anchors_to | severity | tier |
|-----|------|-------|-----------|------|------------|----------|------|
| ISC-1 | bash | strict typecheck | exit 0 | `bunx tsc --noEmit` | literal |  |  |
| ISC-2 | bash | test suite | exit 0 | `bun test` | literal |  |  |
| ISC-3 | bash | node runs build | prints version | `bun run build && node dist/cli.js --version \| grep -qx 'traumajunkee-radio 0.3.1'` | literal |  |  |
| ISC-4 | bash | package manifest fields | all present | `bun -e 'const p=require("./package.json");process.exit(!p.dependencies&&p.os?.[0]==="darwin"&&p.bin?.tjradio&&p.bin?.["traumajunkee-radio"]&&/20/.test(p.engines?.node)?0:1)'` | literal |  |  |
| ISC-5 | bash | pack contents | only allowed paths | `npm pack --dry-run --json \| bun -e 'const f=JSON.parse(await Bun.stdin.text())[0].files.map(x=>x.path);process.exit(f.every(p=>/^(dist\/|README\.md$|LICENSE$|package\.json$)/.test(p))?0:1)'` | literal |  |  |
| ISC-6 | bash | no private paths packed | 0 hits | `! (rg -l '/Users/\|adamwalton' dist README.md LICENSE package.json)` | literal |  |  |
| ISC-7 | bash | no python left | 0 files | `test -z "$(git ls-files '*.py')"` | literal |  |  |
| ISC-20 | bash | no formula left | 0 files | `test -z "$(git ls-files 'Formula/*')"` | literal |  |  |
| ISC-8 | bun-test | agent help identical | byte equal | `bun test tests/help.test.ts` | literal |  |  |
| ISC-9 | bun-test | human help content | all sections | `bun test tests/help.test.ts` | literal |  |  |
| ISC-10 | manual | ported-scenario map reviewed | every python test mapped | tests/PORTING.md lists each Python test and its TS counterpart | derived: parity |  |  |
| ISC-11 | bun-test | JSON parity fixtures | identical | `bun test tests/parity.test.ts` | literal |  |  |
| ISC-12 | bun-test | schema migration | pass | `bun test tests/storage.test.ts` | literal |  |  |
| ISC-21 | bun-test | schema 2 round trip | pass | `bun test tests/storage.test.ts` | literal |  |  |
| ISC-13 | bun-test | runtime file shape | pass | `bun test tests/player.test.ts` | literal |  |  |
| ISC-14 | bun-test | multi-process lock | pass | `bun test tests/lock.test.ts` | literal |  |  |
| ISC-22 | bun-test | stale lock recovery | pass | `bun test tests/lock.test.ts` | literal |  |  |
| ISC-15 | bun-test | unicode matching | pass | `bun test tests/matching.test.ts` | literal |  |  |
| ISC-16 | bun-test | download outside lock | pass | `bun test tests/app.test.ts` | literal |  |  |
| ISC-17 | bun-test | SIGKILL escalation | pass | `bun test tests/player.test.ts` | literal |  |  |
| ISC-23 | bun-test | stop waits for exit | pass | `bun test tests/player.test.ts` | literal |  |  |
| ISC-18 | manual | real end-to-end run | every step exit 0 | builder runs the sequence against an isolated data dir, output captured under Verification | derived: real use |  |  |
| ISC-19 | manual | interactive menu order | current first | builder opens the menu in a real terminal, capture under Verification | derived: real use |  |  |
| ISC-24 | bun-test | fzf bindings | same as 0.2.0 | `bun test tests/picker.test.ts` | literal |  |  |
| ISC-25 | bun-test | station preview content | all fields | `bun test tests/preview.test.ts` | literal |  |  |
| ISC-37 | bun-test | file size shown | present | `bun test tests/preview.test.ts` | literal |  |  |
| ISC-26 | bun-test | action row preview | one line each | `bun test tests/preview.test.ts` | literal |  |  |
| ISC-27 | bun-test | narrow terminal hides pane | fzf arg present | `bun test tests/picker.test.ts` | literal |  |  |
| ISC-28 | bun-test | wrap flag | fzf arg present | `bun test tests/picker.test.ts` | literal |  |  |
| ISC-29 | bun-test | marquee shifts long title | frames differ | `bun test tests/marquee.test.ts` | literal |  |  |
| ISC-30 | bun-test | short title static | frames equal | `bun test tests/marquee.test.ts` | literal |  |  |
| ISC-31 | bun-test | only title line changes | other lines equal | `bun test tests/marquee.test.ts` | literal |  |  |
| ISC-32 | manual | no ticker after quit | 0 processes | builder quits the real menu in tmux and checks pgrep, capture under Verification | derived: real use |  |  |
| ISC-33 | bun-test | listen target is a socket path | no port | `bun test tests/picker.test.ts` | literal |  |  |
| ISC-34 | manual | right-click plays | status playing | builder right-clicks in tmux via mouse escape sequence, capture under Verification | derived: real use |  |  |
| ISC-35 | manual | right-click toggles | status paused then playing | same tmux run, capture under Verification | derived: real use |  |  |
| ISC-38 | manual | rows refresh after right-click | new station named within 1s | builder right-clicks in real tmux, capture under Verification | derived: real use |  |  |
| ISC-39 | manual | cursor kept | same row focused | same tmux run, capture under Verification | derived: real use |  |  |
| ISC-40 | manual | query kept | prompt text unchanged | same tmux run with a typed query | derived: real use |  |  |
| ISC-41 | bun-test | setup reports tools | found/missing per tool | `bun test tests/setup.test.ts` | literal |  |  |
| ISC-42 | bun-test | nothing missing | exit 0, brew not run | `bun test tests/setup.test.ts` | literal |  |  |
| ISC-43 | bun-test | --yes installs missing | one brew install, exact formulae | `bun test tests/setup.test.ts` | literal |  |  |
| ISC-44 | bun-test | prompts in a terminal | question shown before brew | `bun test tests/setup.test.ts` | literal |  |  |
| ISC-45 | bun-test | no means no | brew not run | `bun test tests/setup.test.ts` | literal |  |  |
| ISC-46 | bun-test | non-terminal report | exit 5, command shown, brew not run | `bun test tests/setup.test.ts` | literal |  |  |
| ISC-47 | bun-test | no Homebrew | URL shown, exit 5 | `bun test tests/setup.test.ts` | literal |  |  |
| ISC-48 | manual | menu offers setup | prompt before menu | builder runs bare tjradio in real tmux with a tool hidden from PATH, capture under Verification | derived: real use |  |  |
| ISC-49 | bun-test | help lists setup | present | `bun test tests/help.test.ts` | literal |  |  |
| ISC-50 | bash | no install scripts | 0 hits | `! (rg -q '"(pre\|post)?install"' package.json)` | literal |  |  |
| ISC-51 | bun-test | Homebrew folders on PATH for every lookup | appended at entry | `bun test tests/setup.test.ts` | literal |  |  |
| ISC-36 | bun-test | help has no preview command | absent | `bun test tests/help.test.ts` | literal |  |  |

## Harness

```yaml
surface: cli
launch: bun run build
ready: node dist/cli.js --version
drive: terminal
identity: none
seed: TRAUMAJUNKEE_RADIO_DATA_DIR and TRAUMAJUNKEE_RADIO_CACHE_DIR pointed at a temp dir
isolation: serial
evidence: ./.harness/evidence
teardown: node dist/cli.js stop
```

## Decisions

- 2026-12-07: Port in place on branch `ts-port`; Python 0.2.0 stays in git history (tag v0.2.0) and is the parity oracle until ISC-11 passes.
- 2026-12-07: Version 0.3.0, not 1.0.0: same product, new runtime.
- 2026-12-07: Node runtime target, not Bun, because npm users have Node.

- 2026-12-07: Marquee drives fzf through `--listen` on a unix socket plus `refresh-preview`, because fzf has no timer of its own; a TCP port would let any local process send fzf actions.
- 2026-12-07: Missing tools are installed by a `setup` command and a first-run offer from the menu, never an npm install script: bun skips lifecycle scripts on global installs, npm users can disable them, and installing system software unasked is hostile. `--agent-help` stays byte-identical to 0.2.0 (ISC-8); setup appears in `--help` only.
- 2026-12-07: 0.3.1 adds F5 setup. The entry point appends Homebrew's bin folders to PATH (ISC-51) so playback, and mpv's own yt-dlp lookup, agree with what setup reports.
- 2026-12-07: Duration is left out of the pane because the registry does not store it and adding it would change the schema 2 contract.

## Verification

## Status
- 2026-12-07: All 21 runnable Test Strategy rows rerun by the main session, exit 0 each; `bun test` 247 pass.
- ISC-10: tests/PORTING.md maps all 127 Python test methods to TS tests.
- ISC-18: real run under Node 26 against an isolated data dir: add `jNQXAC9IVRw` (downloaded `.webm` via real yt-dlp), list, play, status `playing`, pause, resume, restart, stop (no mpv left), delete (audio dir empty), every step exit 0.
- ISC-19/24: interactive menu driven in a real tmux pty with real fzf: header "Now playing: Zoo Test", current station first after Playback controls; ctrl-o paused then resumed (confirmed by `status`), ctrl-s stopped, Esc quit.
- acceptance: pass 2026-12-07 builder run of the real CLI commands (CLI tier, SKILL.md § Acceptance); evidence above.
- 2026-12-07 F4: all 31 runnable rows rerun by the main session, exit 0; `bun test` 361 pass.
- ISC-29/30/31: real fzf 0.75 in tmux at 110 cols, a real downloaded station with a long title; title line sampled every 0.5s shifted one grapheme each time across the `   •   ` gap while Kind, Last played, Link, Size lines stayed identical.
- ISC-34/35: real SGR right-click escape sequences sent to the pane: click on a non-playing station started it (status Playing, header "Now playing: Rick"); four further clicks alternated Paused, Playing, Paused, Playing, each held across 6 samples over 2.4s; right-click on "Add a station" changed nothing, menu stayed open.
- ISC-32: after Esc, no `fzf-*` dir in the cache and no ticker node process left.
- Learned: two mpv instances with `--input-media-keys=yes` at once make macOS pause one of them; this produced a false toggle failure while Adam's real player was running. Real use has one player; test runs must not overlap a live player.
- Known gap, now ISC-38..40 (Adam: "yeah fix the stale playback row too"): after a right-click the list rows (e.g. "Playback controls: <station>") keep the old station until the menu reopens; header and pane do refresh.
- acceptance: pass 2026-12-07 builder run of the real menu (CLI tier); evidence above.
- 2026-12-07 rows fix: 31 runnable rows rerun, exit 0; `bun test` 377 pass. Real fzf in tmux with a fake mpv (Adam's real mpv left alone):
  - ISC-38: menu opened stopped; 1.0s after right-clicking "Bravo Jazz" the list read "Playback controls: Bravo Jazz", "Bravo Jazz", then the rest; a second click moved it to the newly clicked station.
  - ISC-39: the pane (which follows the cursor) showed the clicked station after each reload.
  - ISC-40: with "ra" typed, a right-click on "Charlie Radio" left the prompt at "Radio> ra" and the filtered list gained "Playback controls: Charlie Radio".
  - ctrl-o in that menu (opened with nothing playing) paused the clicked station.
- 2026-12-07: Accelerators are now always armed on the main menu, because fzf cannot add `--expect` keys while running; pressing one with nothing playing reopens the menu with "Nothing is playing." (0.2.0 ignored the key).
- 2026-12-07 F5 setup (0.3.1): 41 runnable rows rerun, exit 0; `bun test` 420 pass. Real CLI with a fake brew that links the real tools, nothing on PATH, `TRAUMAJUNKEE_RADIO_HOMEBREW_DIRS=` (Adam's mpv untouched):
  - ISC-46: `setup </dev/null` listed all three missing, printed `brew install mpv yt-dlp fzf`, exit 5, brew log empty.
  - ISC-48: bare `tjradio` in tmux showed "Missing required tools: mpv, yt-dlp, fzf." and "Install mpv, yt-dlp, fzf with Homebrew? [Y/n]" before the menu; Enter ran one `install mpv yt-dlp fzf`, printed "Installed. Opening the radio.", then the real fzf menu opened; Esc exited 0.
  - ISC-42: setup run again reported all three found, "Everything is installed.", exit 0, no new brew call.
  - Found while verifying: the ISC-51 PATH change let an e2e test reach the real mpv in /opt/homebrew/bin; the e2e sandbox now sets `TRAUMAJUNKEE_RADIO_HOMEBREW_DIRS=` (empty) so no test can find a real tool.
