# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

`traumajunkee-radio` (alias `tjradio`) is a macOS-only terminal radio library. A "station"
is one saved YouTube video or livestream, given a memorable name. Downloadable videos are
fetched once with yt-dlp in their original `bestaudio` format and reused locally; active
livestreams are streamed directly and never downloaded. Playback runs as a detached `mpv`
process controlled over a JSON IPC socket, so the shell prompt returns immediately.

It is a TypeScript package that runs on plain Node 20+ and installs with
`npm install -g traumajunkee-radio`. The 0.1 and 0.2 releases were Python and a local
Homebrew formula; tag `v0.2.0` holds that code. The port keeps the data format, command
line, output, and exit codes, and `tests/PORTING.md` lists every deliberate difference.

The original design spec and implementation plan live in `docs/superpowers/` (written for the
Python version). The port's spec is `ISA.md`. Read them before changing behavior; they
document intent and the tradeoffs already settled.

## Commands

```sh
bun install                   # dev dependencies only: typescript, @types/node, @types/bun
bunx tsc --noEmit             # typecheck (strict)
bun test                      # full offline suite: no network, no real mpv/yt-dlp/fzf
bun test tests/player.test.ts # one file
bun test -t "stop escalation" # tests whose name matches
bun run build                 # tsc -> dist/, marks dist/cli.js executable
node dist/cli.js --version    # run the built CLI under Node

# Run the CLI against a throwaway library
TRAUMAJUNKEE_RADIO_DATA_DIR=/tmp/tjr-data \
TRAUMAJUNKEE_RADIO_CACHE_DIR=/tmp/tjr-cache \
node dist/cli.js list --json

# What would be published
npm pack --dry-run --json
```

`bun test` includes `tests/e2e.test.ts`, which runs `bun run build` and then drives
`dist/cli.js` under Node with a fake `yt-dlp` on PATH.

There is no linter or formatter configured.

## Hard constraints

These come from the design spec and the tests enforce most of them:

- **Zero runtime dependencies.** `dependencies` stays absent from `package.json`. Dev
  dependencies are `typescript`, `@types/node`, `@types/bun`, nothing else.
- **`src/` runs on plain Node 20.** Use `node:*` modules only. No Bun APIs, and no Node API
  newer than 20 (`@types/node` is pinned to `^20` so the compiler enforces this). Bun is the
  dev toolchain and test runner, never a runtime.
- **Never invoke a shell.** Every subprocess gets an argument array (`spawn`, `execFile`).
  No `shell: true`, no string commands.
- **No transcoding.** Preserve whatever file yt-dlp's `bestaudio` produces.
- **Exactly one controlled player.** Starting a station stops the previous one.
- **Every interactive operation needs a documented noninteractive form.** `--no-interactive`
  must guarantee no fzf, no prompt, no confirmation read.
- **`--help`, `--agent-help` and `--version` are read-only** and are handled before `AppPaths`
  is constructed, so they never create application directories.
- **macOS paths only**, with env overrides for tests: `TRAUMAJUNKEE_RADIO_DATA_DIR`,
  `TRAUMAJUNKEE_RADIO_CACHE_DIR`. Tests must always use temp directories; never point them at
  the real `~/Library` locations.
- **Never talk to YouTube from a test.** yt-dlp and mpv are fakes or fake executables.
- **The packed files are `dist/`, `README.md`, `LICENSE`, `package.json` only**, and contain no
  absolute home-directory path.
- Accept exactly one YouTube video or livestream. Playlist processing is always disabled;
  non-YouTube extractors are rejected.

## Architecture

ES modules (`"type": "module"`, NodeNext resolution), so relative imports end in `.js`. The
whole service layer is async. Layers are strictly one-directional:
`cli` → `main` → `picker`/`app` → `storage`/`youtube`/`player` → `models`/`ordering`/`paths`/`errors`.
Nothing lower imports anything higher.

- **`cli.ts`** — the `#!/usr/bin/env node` entry. Checks the platform, wires stdin, a Ctrl-C
  handler, and sets `process.exitCode` (it never calls `process.exit` on the normal path, so
  output flushes).
- **`main.ts`** — `main(argv, { environ, stdin, stdout, stderr, serviceFactory, pickerFactory })`
  returns the exit status. Output formatting and error-to-exit-code mapping live here, in one
  `try`; every `TraumajunkeeRadioError` carries its own `exitCode`. `AmbiguousMatchError` gets
  special treatment: interactively it reopens a narrowed picker and re-dispatches with
  `exact: true`; noninteractively it prints candidate names to stdout and exits 4. `--json`
  goes through `python-json.ts`, which reproduces Python's `json.dumps(sort_keys=True,
  ensure_ascii=False)` layout because the agent contract promises it.
- **`args.ts`** — a small argparse clone. The 0.2.0 CLI was argparse, and scripts depend on its
  edges (prefix abbreviation, `--name=value`, `--`, "unrecognized arguments", usage on stderr,
  exit 2), so this reproduces them, with the per-command usage and help text spelled out.
  `normalizeArgv` rewrites a bare query (`tjradio morrow`) into `play morrow`. **Every new
  subcommand must be added to `COMMANDS`**, or it is swallowed as a station query.
- **`help-text.ts`** — the human epilog and the `--agent-help` contract. Both are pinned
  byte-for-byte to golden files from Python 0.2.0 by `tests/help.test.ts`.
- **`app.ts` / `RadioService`** — the only place station lifecycle logic lives. The registry
  lock is held around registry reads and writes only (plus the player hand-over in `play`
  and `delete`). Talking to yt-dlp, which can take minutes, happens **outside** it:
  `add` and `play` inspect and download first, then take the lock, re-check for a duplicate,
  and apply the result. A downloaded file is deleted on a lost race only if no saved station
  refers to it, because two commands for one video write the same `<id>.<ext>`. Downloads of
  one video also take a per-video lock. Collaborators (`store`, `youtube`, `player`, `clock`)
  are constructor-injected, which is how the suite swaps in fakes.
- **`lock.ts`** — a cross-process mutex from plain files, since Node has no `flock`. The lock
  file holds `pid:token` and is created by writing a temp file and hard-linking it into place.
  A lock whose pid is dead is reclaimed immediately; one older than two minutes is reclaimed
  regardless (PID reuse). Reclaiming goes through a guard directory so two waiters cannot both
  delete a lock the other just made. Reentrant within one async call chain via
  `AsyncLocalStorage`. The lock is `registry.lock` in the cache dir.
- **`player.ts`** — builds the `mpv` argv, launches it detached with output to `mpv.log`, then
  polls the IPC socket until `get_property pause` succeeds or the startup timeout expires.
  `stop()` is a ladder: IPC `quit`, wait, SIGTERM, wait, SIGKILL, wait, and it reports stopped
  only once the process is gone (checked with `ps -p PID -o command=` containing
  `--input-ipc-server=<socket>`, so a recycled PID is not mistaken for the player). If the
  player survives SIGKILL it throws and keeps `current.json`. Process spawning, the process
  probe and sleeping are injectable.
- **`mpv-client.ts`** — mpv's newline-delimited JSON IPC over a unix socket, matched on
  `request_id`.
- **`youtube.ts`** — `inspect()` runs `--dump-single-json --skip-download --no-playlist` and
  validates `extractor_key == "Youtube"`, an 11-char video ID, and a known `live_status`.
  `download()` retries exactly once on HTTP 403 with `--js-runtimes node --extractor-args
  youtube:player_client=web_embedded`, then verifies the reported path is inside the managed
  audio dir and named `<video_id>.<ext>`.
- **`storage.ts`** — versioned registry (`SCHEMA_VERSION = 2`, reads 1 and 2) written
  atomically (temp file, fsync, rename), mode `0600`, as `JSON.stringify(payload, null, 2)`
  plus a newline, which is byte-identical to what Python wrote. A v1 record is upgraded in
  memory; reading never writes, so the file upgrades on the next mutation.
- **`models.ts`** — `Station` validates in its constructor: ID shape, name cleanliness, and the
  `kind`/`audioFilename` invariant (`downloaded` requires a filename, `live` forbids one).
  `fromRecord` rejects any record whose field set does not match exactly, so schema
  migrations normalize the record in `storage.ts` instead of loosening the parser. Records on
  disk are snake_case, so `toRecord`/`fromRecord` translate.
- **`matching.ts`** — deterministic three-tier lookup, first non-empty tier wins: exact
  name, then substring / all-words-present, then a typo ratio ≥ 0.72 from
  `sequence-matcher.ts` (a port of Python's `difflib.SequenceMatcher.ratio`). Names are case
  folded, NFKD-decomposed with marks stripped, and tokenized on `\p{L}\p{N}`, so any script
  works. The exact tier runs before the empty-query bailout. `exact: true` stops after it.
- **`ordering.ts`** — menu ordering policy, one pure function: controlled station first, then
  most recently played, then never played alphabetically. Presentation only; `list` keeps
  registry order so the agent contract's output order stays stable.
- **`picker.ts`** — `fzf` adapter plus the interactive session. Items are tab-delimited
  `kind\tkey\tlabel` rows with `--with-nth=3..` so the machine key stays hidden but selections
  round-trip unambiguously. `select()` returns `{ item, key }` (the item plus the pressed
  accelerator), takes an optional `header`, and takes `expect` keys for accelerators.
  `runSession` is the loop: it re-reads stations and status every iteration, and only a
  picker that cannot render ends the session, while a failed action prints to stderr and
  returns to the menu.
- **`io.ts`** — the `Output` and `LineInput` seams. `LineInput.readLine()` returns `""` at end
  of input, like Python's `readline`.

### fzf specifics worth knowing

Both learned by driving the real binary, and neither is discoverable from unit tests:

- **`ctrl-p` is not available for a keybinding.** fzf binds it to `up-match` by default (and
  `prev-history`). Verified-unbound ctrl letters are `o`, `r`, `s`, `t`, `x`. The accelerators
  use `ctrl-o` (pause/resume), `ctrl-r` (start over), `ctrl-s` (stop).
- **Exit code 1 does not always mean "cancelled".** When the typed query matches nothing fzf
  exits 1, but with `--expect` it still prints the pressed key. The parser therefore reads the
  key line before branching on the exit code; treating exit 1 as a plain cancel made an
  accelerator quit the session instead of acting on it.

### Station kind transitions

A station's `kind` is not fixed. `prepare` re-inspects the canonical URL on every play of a
live station: `is_upcoming` and `post_live` raise explanatory errors and leave the record
alone, while a finished stream that became an available replay (`was_live`/`not_live`) is
downloaded and converted to a `downloaded` station in place. A downloaded station whose file
is missing is re-downloaded from the canonical source.

## Conventions

- Strict TypeScript (`strict`, `noUnusedLocals`, `noUnusedParameters`). No `any`.
- Long, unabbreviated local names (`normalizedQuery`, `resolvedAudioDir`). Comments are rare and
  reserved for non-obvious intent.
- Errors carry user-facing sentences, not codes. Success goes to stdout; diagnostics to
  stderr. `--json` prints exactly one document with sorted keys and nothing else.
- Exit codes are a public contract documented in `help-text.ts` and asserted in
  `tests/cli.test.ts`: 0 ok, 1 internal, 2 usage, 3 not found, 4 ambiguous,
  5 dependency/source/playback, 6 conflict, 7 confirmation required.
- Any change to behavior, output, or exit codes has to be reflected in `help-text.ts` (both
  the epilog and `AGENT_HELP`), the per-command help in `args.ts`, `README.md`, and the golden
  files in `tests/fixtures/golden/` (regenerate deliberately and note it in `tests/PORTING.md`).
  The agent contract is meant to be sufficient without reading the source.

## Testing approach

No network, no real `mpv`, `yt-dlp`, or `fzf`. Three patterns:

1. **Injected fakes** for service-level tests (`app`, `cli`, `picker`) using the constructor
   seams on `RadioService` and `main()` (`serviceFactory`, `pickerFactory`, `stdin`,
   `environ`). Shared fakes are in `tests/helpers.ts`.
2. **Fake executables on disk** for the subprocess boundary (`youtube.test.ts`, `e2e.test.ts`):
   small Node scripts that record their argv and emit canned output.
3. **Real processes and sockets** where the behavior is the point: `lock.test.ts` spawns child
   processes (concurrent adds, a killed lock holder), `player.test.ts` kills a real child that
   ignores SIGTERM and serves mpv IPC over a real unix socket.

`parity.test.ts` and `help.test.ts` compare output byte for byte with golden files that
Python 0.2.0 produced; `tests/fixtures/README.md` explains where they came from.

Every test builds an isolated library with `AppPaths.forTest(tmpdir)` (or `TempRoots`).

`ScriptedPicker` takes a list of selections, so **every session test must script a terminating
`Quit` or `null`**, or it throws instead of hanging. An entry is a label, `null` to cancel, or
`{ key: "ctrl-o" }` to simulate an accelerator.

The suite never launches real `fzf`, `mpv`, or `yt-dlp`. To verify the interactive session for
real, drive `fzf` inside a pty: the child needs the pty as its **controlling terminal**,
because fzf takes its candidate list from stdin but reads keystrokes from `/dev/tty`. Drain the
pty or fzf's redraws will block it.

## Releasing

The version string lives in two places that must stay in lockstep: `package.json` and
`src/version.ts` (`VERSION`). `tests/e2e.test.ts` fails if they differ.

A release is: bump both, `bun run build`, `bun test`, `npm pack --dry-run` to check the file
list, commit, tag `vX.Y.Z`, `npm publish`. Do not publish without being asked.

Commit subjects follow Conventional Commits (`feat:`, `fix:`, `docs:`, `build:`, `refactor:`,
`chore:`) in the imperative mood.

<!-- entire-agent:begin -->
Read .entire/agent-guide.md for this repository's workflow, source inspection, and verification guidance.
@.entire/agent-guide.md
<!-- entire-agent:end -->

<!-- git-remote-policy:begin -->
## Git remotes

Push branches and tags to Entire. Entire refuses every direct push to `main` (a GitHub mirror's default branch is always protected there), so push `main` to GitHub (`git push github main`) and let the mirror sync it, or land a branch with `entire trail merge`.

- Entire remote (`origin`): `entire://aws-us-east-2.entire.io/gh/traumajunkee/traumajunkee-radio`
- Fetch and compare state against Entire. If Entire and GitHub disagree, Entire wins.
<!-- git-remote-policy:end -->
