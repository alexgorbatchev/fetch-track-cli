import type { IJobRequest, JobAction } from "../types.ts";
import type { CliFixtureJson, CliFixtureScript } from "./helpers.ts";

export const fixture_candidatesResultJson: CliFixtureJson =
  '{"target":"Fixture Track","status":"candidates","candidate_count":2,"candidates":[{"id":"a","title":"Fixture Track","duration":180,"source":"youtube","webpage_url":"https://example.invalid/a","score":10},{"id":"b","title":"Fixture Remix","duration":200,"source":"soundcloud","webpage_url":"https://example.invalid/b"}]}';

export const fixture_downloadResultJson: CliFixtureJson =
  '{"target":"Fixture Track","status":"success","candidate_count":1,"selected_candidate":{"id":"a","title":"Fixture Track","duration":180,"source":"youtube","webpage_url":"https://example.invalid/a","score":10},"output_file":"/music/Fixture Track.m4a","verification":{"duration_seconds":180,"codec":"aac","bitrate_bps":256000,"bandwidth_hz":20000,"bandwidth_rating":"excellent","min_bandwidth_hz":19000,"meets_minimum":true,"low_quality_reasons":[],"peak_dbfs":-1,"rms_dbfs":-12,"gain_offset_db":0,"status":"ok"},"metadata":{"title":"Fixture Track","artist":"Fixture Artist"}}';

export const fixture_candidatesScript: CliFixtureScript = [
  "#!/bin/sh",
  'job_id=""',
  'previous=""',
  'for argument in "$@"; do',
  '  if [ "$previous" = "--job-id" ]; then job_id="$argument"; fi',
  '  previous="$argument"',
  "done",
  `printf '{"job_id":"%s","sequence":1,"type":"phase_start","phase":"search","step":2,"total_steps":5,"message":"searching sources","percent":20}\\n' "$job_id" >&3`,
  `printf '%s\\n' '${fixture_candidatesResultJson}'`,
  "exit 0",
].join("\n");

export const fixture_downloadScript: CliFixtureScript = [
  "#!/bin/sh",
  'job_id=""',
  'previous=""',
  'for argument in "$@"; do',
  '  if [ "$previous" = "--job-id" ]; then job_id="$argument"; fi',
  '  previous="$argument"',
  "done",
  `printf '{"job_id":"%s","sequence":1,"type":"phase_start","phase":"search","step":2,"total_steps":5,"message":"searching sources","percent":20}\\n' "$job_id" >&3`,
  `printf '{"job_id":"%s","sequence":2,"type":"candidate_selected","candidate":{"title":"Fixture Track"},"percent":30}\\n' "$job_id" >&3`,
  "sleep 0.05",
  `printf '{"job_id":"%s","sequence":3,"type":"progress","phase":"download","message":"downloading","percent":50}\\n' "$job_id" >&3`,
  `printf '{"job_id":"%s","sequence":4,"type":"complete","phase":"complete","message":"track acquisition complete","percent":100}\\n' "$job_id" >&3`,
  `printf '%s\\n' '${fixture_downloadResultJson}'`,
  "exit 0",
].join("\n");

export const fixture_failureScript: CliFixtureScript = [
  "#!/bin/sh",
  'job_id=""',
  'previous=""',
  'for argument in "$@"; do',
  '  if [ "$previous" = "--job-id" ]; then job_id="$argument"; fi',
  '  previous="$argument"',
  "done",
  `printf '{"job_id":"%s","sequence":1,"type":"phase_start","phase":"download","step":3,"total_steps":5,"message":"starting","percent":30}\\n' "$job_id" >&3`,
  `printf '%s\\n' '{"target":"Fixture Track","status":"error","error":"fixture failure"}'`,
  "printf 'ERR: fixture failure\\n' >&2",
  "exit 1",
].join("\n");

export const fixture_invalidJsonScript: CliFixtureScript = ["#!/bin/sh", "printf 'not-json\\n'", "exit 0"].join("\n");

export const fixture_hangingScript: CliFixtureScript = ["#!/bin/sh", "trap '' TERM", "while true; do :; done"].join(
  "\n",
);

export function factory_jobRequest(action: JobAction = "download", overrides: Partial<IJobRequest> = {}): IJobRequest {
  return {
    query: "Fixture Track",
    action,
    sources: ["youtube", "soundcloud"],
    skipVerify: false,
    skipMetadata: false,
    noCache: false,
    minBandwidthKhz: 19,
    confirmFingerprint: true,
    jsRuntime: "auto",
    verbose: false,
    debug: false,
    ...overrides,
  };
}
