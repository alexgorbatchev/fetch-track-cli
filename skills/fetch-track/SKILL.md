---
name: fetch-track
description: >-
  Find, download, verify, and tag audio using fetch-track. Use when
  fetching a track by artist/title or URL, inspecting audio quality, managing
  its external tools, or consuming its structured progress in batch workflows.
author: Alex Gorbatchev
metadata:
  created_on: 2026-10-14 08:25
  last_modified: 2026-12-16 05:38
  status: current
---

# fetch-track

Use `AGENT=1` for agent output, or `--json` for one JSON object. Read [commands](references/commands.md) for commands and flags, [progress](references/progress.md) for NDJSON events, and [setup](references/setup.md) before installing tools or updating the executable.

## Workflow

1. Check tools with `AGENT=1 fetch-track dependencies check`.
2. Acquire with `AGENT=1 fetch-track 'Artist - Title' --out-dir ./music` or a quoted direct URL.
3. Inspect a file or URL with `AGENT=1 fetch-track track verify ./music/file.flac`, or `fetch-track --json verify --min-bandwidth-khz 19 -- ./music/file.flac`.
4. In batch orchestration, pass `--progress-target` (and optionally `--job-id`) and read the complete event's `result.path` and `result.meets_minimum`.

Existing files are never overwritten; a taken name is numbered. If tagging fails the downloaded master remains; otherwise one tagged file is written. Audio keeps its original codec and may be remuxed into a native container. Recognition sends audio fingerprints to Shazam and AcoustID and queries to iTunes and MusicBrainz. Caches live in the platform cache directory under `fetch-track` (search 12 hours, URL metadata 24 hours, recording metadata seven days).

Verification analyzes up to the first 60 seconds, measures the high-frequency cutoff in 100 Hz steps, applies codec bitrate floors (Opus needs a 145 kbps measured average at minimums of 19 kHz and above), and reports `meets_minimum` and `low_quality_reasons`.

## Results and exits

Acquisition prints `key: value` lines in agent mode ending with `output: <path>`, or one JSON object with `--json` or `--list-candidates`. JSON `status` is `success`, `candidates`, or `error`; the quality verdict is `verification.meets_minimum`. A stdout progress target makes acquisition stdout pure NDJSON. Warnings, diagnostics, and errors go to stderr. Text output shows home paths as `~/`; JSON results and progress events carry openable paths.

Exit 0 success; 1 runtime failure, including JSON failures; 2 argument validation, or a title naming a radio edit in human-mode `track verify`; 130 cancelled. Failed optional verification or metadata during acquisition are warnings, and the output path is still reported. On Ctrl-C or SIGTERM, child tools get SIGTERM to their process group and SIGKILL five seconds later; let shutdown finish rather than killing fetch-track.

## Contributing fixes

When you verify a bug in this tool or a mismatch between this skill and the tool, fix it in
<https://github.com/alexgorbatchev/fetch-track-cli> with a regression test that fails without the fix, and open a
pull request. Use a minimal sanitized reproduction; keep raw logs, transcripts, credentials, private
endpoints and caller data out of the pull request.
