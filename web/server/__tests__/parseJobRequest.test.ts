import { describe, expect, test } from "bun:test";
import { parseJobRequest } from "../parseJobRequest.ts";
import { factory_jobRequest } from "./fixtures";

describe("parseJobRequest", () => {
  test("accepts a complete download request", () => {
    const request = factory_jobRequest("download", {
      query: "Artist - Track",
      sources: ["youtube", "soundcloud", "bandcamp"],
      skipVerify: true,
      skipMetadata: true,
      noCache: true,
      minBandwidthKhz: 21.5,
      confirmFingerprint: false,
      jsRuntime: "bun",
      verbose: true,
      debug: true,
      candidateUrl: "https://example.invalid/candidate",
    });
    expect(parseJobRequest(request)).toEqual({ isValid: true, request });
  });

  test("treats an empty candidateUrl as absent", () => {
    const request = factory_jobRequest("download", { candidateUrl: "" });
    expect(parseJobRequest(request)).toEqual({
      isValid: true,
      request: factory_jobRequest("download"),
    });
  });

  test("accepts candidate listing requests", () => {
    const request = factory_jobRequest("candidates");
    expect(parseJobRequest(request)).toEqual({ isValid: true, request });
  });

  test("rejects missing and malformed fields", () => {
    expect(parseJobRequest({})).toEqual({
      isValid: false,
      message: "query: Invalid input: expected string, received undefined",
    });
    expect(parseJobRequest({ ...factory_jobRequest(), extra: true })).toEqual({
      isValid: false,
      message: 'Unrecognized key: "extra"',
    });
    expect(parseJobRequest({ ...factory_jobRequest(), query: "   " })).toEqual({
      isValid: false,
      message: "query: query must not be empty",
    });
    expect(parseJobRequest({ ...factory_jobRequest(), action: "verify" })).toEqual({
      isValid: false,
      message: 'action: Invalid option: expected one of "download"|"candidates"',
    });
    expect(parseJobRequest({ ...factory_jobRequest(), sources: [] })).toEqual({
      isValid: false,
      message: "sources: sources must not be empty",
    });
    expect(parseJobRequest({ ...factory_jobRequest(), sources: ["spotify"] })).toEqual({
      isValid: false,
      message: 'sources.0: Invalid option: expected one of "youtube"|"soundcloud"|"bandcamp"',
    });
    expect(parseJobRequest({ ...factory_jobRequest(), skipVerify: "yes" })).toEqual({
      isValid: false,
      message: "skipVerify: Invalid input: expected boolean, received string",
    });
    expect(parseJobRequest({ ...factory_jobRequest(), minBandwidthKhz: -1 })).toEqual({
      isValid: false,
      message: "minBandwidthKhz: minBandwidthKhz must be non-negative",
    });
    expect(parseJobRequest({ ...factory_jobRequest(), jsRuntime: "v8" })).toEqual({
      isValid: false,
      message: 'jsRuntime: Invalid option: expected one of "auto"|"deno"|"node"|"bun"|"quickjs"|"none"',
    });
  });

  test("rejects candidateUrl for candidate listing and non-http URLs", () => {
    expect(
      parseJobRequest({
        ...factory_jobRequest("download"),
        action: "candidates",
        candidateUrl: "https://example.invalid/a",
      }),
    ).toEqual({
      isValid: false,
      message: "candidateUrl: candidateUrl is only allowed when action is download",
    });
    expect(parseJobRequest({ ...factory_jobRequest(), candidateUrl: "ftp://example.invalid/a" })).toEqual({
      isValid: false,
      message: "candidateUrl: candidateUrl must be an http or https URL",
    });
  });
});
