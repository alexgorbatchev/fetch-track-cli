# Structured progress

`--progress-target` overrides `--progress-socket`, which overrides `FETCH_TRACK_PROGRESS_TARGET`. A target is `unix://<path>`, `tcp://<host:port>`, `fd://<nonnegative descriptor>`, `stdout`, or `stderr` (`stdout://` and `stderr://` also work). Absolute paths, `./`, `../`, and `.sock` paths select Unix sockets; `host:port` selects TCP. The caller must be listening before fetch-track starts; connection times out after ten seconds, and TCP has no authentication or TLS. A failed write fails the operation. `--job-id` sets `job_id`, otherwise one is generated per run.

Each event is one UTF-8 JSON line with `job_id`, `sequence` (from 1), UTC `timestamp`, `type`, and nondecreasing `percent`. Optional fields, omitted when empty: `phase`, `subphase`, `step`, `total_steps`, `message`, `candidate`, `metadata`, `result`, `error`.

| Type | Contract |
| :--- | :--- |
| `phase_start` | `phase` search/download/verify/metadata as steps 2/3/4/5 of 5; skipped phases are absent. |
| `candidate_found` | One per ranked candidate: ID, title, source, duration_seconds, score, url. |
| `candidate_selected` | The chosen candidate; a query download can still fall back to another. |
| `progress` | yt-dlp download progress, mapped to 40–60 `percent`. |
| `metadata_found` | Subphase identify; `metadata` has title, artist, and when available album, genre, release_date, release_year, cover_art_url, source. |
| `artwork_downloaded` | Subphase artwork. |
| `tagged` | Subphase complete, percent 99; `result` describes the tagged file. |
| `complete` | Percent 100; `result.path` is always set, even when optional phases were skipped. |
| `error` | Acquisition failure or cancellation; `phase` is the failed phase or `dependencies`. |

`result` has `path`, `duration_seconds`, `bandwidth_hz`, `suggested_gain_db`, and when available `source` (the metadata provider), `title`, `artist`, `album`, `release_year`, `bandwidth_rating`, `status`, `codec`, `bitrate_bps`, `meets_minimum` (absent if verification did not run), and `low_quality_reasons` (absent when the minimum is met). Paths are not home-folded and are relative when the output directory is. A complete event proves the saved path, not that recognition was correct.

On Unix, an inherited descriptor or stdout/stderr pipe or socket is switched to nonblocking until the reporter ends, so other holders of the same open file description see that flag meanwhile; reserve the descriptor for progress. A cancelled write can leave an incomplete last line; process only newline-terminated records.
