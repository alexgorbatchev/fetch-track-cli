---
created_on: 2026-10-14 08:25
last_modified: 2026-12-31
status: current
---

# fetch-track development

This Git repository contains the `fetch-track` command-line tool, implemented in Blood 0.0.28. The package definition lives at the repository root `package.blood`, with the executable entrypoint `fetch_track_cli.main` built to `bin/fetch-track`. Shared dependencies outside this repository are pinned GitHub revisions in `package.lock`.

## Development

- Prepare development dependencies: `just setup`. Tests also need FFmpeg, ffprobe, yt-dlp, jq, Python 3, and curl on `PATH`.
- Build the distributable executable: `just build` (outputs `bin/fetch-track`).
- Run locally: `just run <args>` or `just run-ai <args>`.
- Type-check: `just typecheck` (`blood --frozen check`).
- Lint: `just lint` (`blood --frozen lint`, zero findings).
- Run behavioral tests: `just test`.
- Run the full check: `just check` (type-check, lint, and tests).
- CI (`.github/workflows/ci.yml`) runs `just check` on macOS arm64 and Linux x86_64 for pull requests and pushes to `main`.
- Keep disposable scratch under `.tmp/` and files that must outlive a session under `.state/`; use real local HTTP servers, FFmpeg-generated audio, and isolated subprocess fixtures.

## Architecture

- `main.blood` dispatches commands and owns typed exit classification; `interface.blood` builds the command tree with `cli_command_kit`.
- `acquire.blood` and its helpers run the candidate workflow: search, selection, yt-dlp processes, download, verification, and metadata.
- `ranking.blood` ranks candidates; `sources.blood` runs concurrent searches; `search_cache.blood` owns the content-aware search cache.
- `quality.blood` measures spectral quality; `progress.blood` owns the domain event schemas; the `cli_event_stream` package owns descriptor and socket transport.
- `dependencies.blood` manages yt-dlp, FFmpeg, and ffprobe; `report.blood` prints human, agent, and JSON results; `spinner.blood` draws the terminal spinner.

## Contracts

- Keep root query acquisition supported. Group maintenance and verification under their subjects.
- Preserve raw version output and exact offline `skill` pointer bytes.
- Update `skills/fetch-track/` in the same change as command, flag, environment, output or side-effect changes. The documentation test compares it against the live command tree.
- Print returned runtime errors exactly once from `main`; use typed exit classification. Fold home paths in text output and diagnostics only; JSON results and progress events carry paths other programs can open.
- Preserve encoded audio packets. Select native containers from the actual codec and use FFmpeg stream copy when remuxing; never hide a transcoding step.
- Use the output directory exactly as specified, including `.`. Preserve downloaded masters if optional metadata or verification fails, and number a taken name instead of overwriting it.
- Retain complete progress results even when verification and metadata are skipped; emit candidate selection only after selection. engine-cli and fetch-mix parse `--json` results and progress events: keep field names, statuses, and the 0-100 overall `percent` stable.
- Keep cache keys content-aware for recognition, check cancellation before cache hits, and avoid storing credentials.
- Verify spectral changes using synthetic signals at their actual sample rate; do not infer bandwidth from aliased subsamples.
- Treat mix structure as heuristics. Silence measures 0 Hz.
- Signal cancellation, timeouts, output-limit failures and dropped runs must end the entire child process group, including extractor descendants: SIGTERM first, SIGKILL only after the bounded grace period, with output pipes kept open and drained until the group is gone. A one-file PyInstaller tool killed outright leaks its temporary unpack directory. Test termination with real subprocesses that trap signals.
- Release archives are named `fetch-track_<version>_<os>_<arch>` and `fetch-track_<os>_<arch>` with Go platform names, plus `checksums.txt`; self-update and engine-cli download them by these names.
- Self-update tests may replace only a copied fixture executable.
- Dependency installation tests must use configured local release fixtures; never invoke system package managers from tests.
