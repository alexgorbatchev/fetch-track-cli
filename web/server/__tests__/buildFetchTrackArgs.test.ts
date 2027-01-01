import { describe, expect, test } from "bun:test";
import { buildFetchTrackArgs } from "../buildFetchTrackArgs.ts";
import { factory_jobRequest } from "./fixtures";

describe("buildFetchTrackArgs", () => {
  test("builds the download argv with fixed flags before the query terminator", () => {
    expect(
      buildFetchTrackArgs({
        fetchTrackBin: "/usr/local/bin/fetch-track",
        outputDirectory: "/music",
        jobId: "job-1",
        request: factory_jobRequest("download"),
        shouldUseProgressFd: true,
      }),
    ).toEqual([
      "/usr/local/bin/fetch-track",
      "--json",
      "--out-dir",
      "/music",
      "--sources",
      "youtube,soundcloud",
      "--min-bandwidth-khz",
      "19",
      "--confirm-fingerprint=true",
      "--js-runtime",
      "auto",
      "--progress-target",
      "fd://3",
      "--job-id",
      "job-1",
      "--",
      "Fixture Track",
    ]);
  });

  test("passes every validated acquisition option and the selected candidate", () => {
    expect(
      buildFetchTrackArgs({
        fetchTrackBin: "fetch-track",
        outputDirectory: "/music",
        jobId: "job-2",
        request: factory_jobRequest("download", {
          query: "--not-a-flag",
          sources: ["bandcamp"],
          skipVerify: true,
          skipMetadata: true,
          noCache: true,
          minBandwidthKhz: 21.5,
          confirmFingerprint: false,
          jsRuntime: "none",
          verbose: true,
          debug: true,
          candidateUrl: "https://example.invalid/candidate",
        }),
        shouldUseProgressFd: false,
      }),
    ).toEqual([
      "fetch-track",
      "--json",
      "--out-dir",
      "/music",
      "--sources",
      "bandcamp",
      "--skip-verify",
      "--skip-metadata",
      "--no-cache",
      "--min-bandwidth-khz",
      "21.5",
      "--confirm-fingerprint=false",
      "--js-runtime",
      "none",
      "--verbose",
      "--debug",
      "--candidate-url",
      "https://example.invalid/candidate",
      "--job-id",
      "job-2",
      "--",
      "--not-a-flag",
    ]);
  });

  test("lists candidates without a candidate filter", () => {
    expect(
      buildFetchTrackArgs({
        fetchTrackBin: "fetch-track",
        outputDirectory: "/music",
        jobId: "job-3",
        request: factory_jobRequest("candidates"),
        shouldUseProgressFd: true,
      }),
    ).toEqual([
      "fetch-track",
      "--json",
      "--out-dir",
      "/music",
      "--sources",
      "youtube,soundcloud",
      "--min-bandwidth-khz",
      "19",
      "--confirm-fingerprint=true",
      "--js-runtime",
      "auto",
      "--list-candidates",
      "--progress-target",
      "fd://3",
      "--job-id",
      "job-3",
      "--",
      "Fixture Track",
    ]);
  });
});
