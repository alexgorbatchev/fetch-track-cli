# Structured progress

`--progress-target` overrides `--progress-socket`, which overrides `FETCH_TRACK_PROGRESS_TARGET`. A target is `unix://<path>`, `tcp://<host:port>`, `fd://<nonnegative descriptor>`, `stdout`, or `stderr`. `stdout://` and `stderr://` are accepted. Absolute paths, `./`, `../`, and `.sock` paths select Unix sockets; `host:port` selects TCP. Connection timeout is ten seconds. `--job-id` sets `job_id` on every event (otherwise generated automatically per run).

The caller listens before starting fetch-track. Socket connections are clients; TCP does not add authentication or TLS. Descriptor targets duplicate the inherited descriptor and preserve caller ownership. Each event is one serialized UTF-8 JSON line. Concurrent emitters serialize complete lines; write failures fail the operation. Acquisition stdout contains only NDJSON when stdout is selected.

Every event contains `job_id`, monotonic `sequence` (starting at 1), UTC `timestamp`, `type`, and monotonic `percent`. Optional fields are `phase`, `subphase`, `step`, `total_steps`, `message`, `candidate`, `metadata`, `result`, and `error`. Empty optional strings and absent values are omitted.

| Type | Contract |
| :--- | :--- |
| `phase_start` | `phase`: search/download/verify/metadata; steps 2/3/4/5 with total_steps 5. Skipped phases are absent. |
| `candidate_found` | One per ranked candidate: ID, title, source, duration_seconds, score, url. |
| `candidate_selected` | The chosen candidate. A query download can still fall back to another one. |
| `progress` | Download progress when yt-dlp reports it, mapped to the download's 40-60 share of `percent`. |
| `metadata_found` | phase metadata, subphase identify; `metadata` holds title, artist and available album, genre, release_date, release_year, cover_art_url, source. |
| `artwork_downloaded` | phase metadata, subphase artwork. |
| `tagged` | phase metadata, subphase complete, percent 99; `result` describes the tagged file. |
| `complete` | result always contains path, including skipped optional phases; percent is 100. |
| `error` | Error text on acquisition failure or cancellation. `phase` is the phase that failed, or `dependencies`. |

The result contains `path`, `duration_seconds`, `bandwidth_hz`, `suggested_gain_db`, and available `source`, `title`, `artist`, `album`, `release_year`, `bandwidth_rating`, `status`, `codec`, `bitrate_bps`, `meets_minimum`, and `low_quality_reasons`. `meets_minimum` is omitted when verification did not run, and `low_quality_reasons` is omitted when the audio meets the minimum. `source` is the metadata provider. Paths are not home-folded; relative output directories give paths relative to the working directory.

Warnings about optional phases remain on stderr. A completed acquisition can retain an untagged master with unknown analysis. A complete event establishes the actual saved path rather than provider recognition accuracy.

For inherited descriptors and stdout/stderr progress on Unix, pipes and sockets use native nonblocking readiness. Their original flags are restored when the last reporter is dropped, including cancellation and write errors. Reserve the designated descriptor for progress for that lifetime; shared open-file descriptions observe its temporary nonblocking flag. Regular files use native asynchronous file output. A cancelled write may end with an incomplete final line; consumers process only newline-terminated records.
