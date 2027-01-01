import type { IBuildFetchTrackArgsOptions } from "./types.ts";

export function buildFetchTrackArgs(options: IBuildFetchTrackArgsOptions): string[] {
  const request = options.request;
  const args: string[] = [
    options.fetchTrackBin,
    "--json",
    "--out-dir",
    options.outputDirectory,
    "--sources",
    request.sources.join(","),
  ];
  if (request.skipVerify) args.push("--skip-verify");
  if (request.skipMetadata) args.push("--skip-metadata");
  if (request.noCache) args.push("--no-cache");
  args.push("--min-bandwidth-khz", String(request.minBandwidthKhz));
  args.push(`--confirm-fingerprint=${request.confirmFingerprint ? "true" : "false"}`);
  args.push("--js-runtime", request.jsRuntime);
  if (request.verbose) args.push("--verbose");
  if (request.debug) args.push("--debug");
  if (request.action === "candidates") {
    args.push("--list-candidates");
  } else if (request.candidateUrl !== undefined && request.candidateUrl.length > 0) {
    args.push("--candidate-url", request.candidateUrl);
  }
  if (options.shouldUseProgressFd) args.push("--progress-target", "fd://3");
  args.push("--job-id", options.jobId);
  args.push("--", request.query);
  return args;
}
