import { z } from "zod";
import { MAX_CANDIDATE_URL_LENGTH, MAX_QUERY_LENGTH } from "./constants.ts";
import type { IJobRequest, JobRequestParseResult } from "./types.ts";

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

const candidateUrlSchema = z
  .string()
  .trim()
  .max(MAX_CANDIDATE_URL_LENGTH, "candidateUrl is too long")
  .optional()
  .transform((value) => (value === undefined || value.length === 0 ? undefined : value))
  .refine((value) => value === undefined || isHttpUrl(value), "candidateUrl must be an http or https URL");

const jobRequestSchema = z
  .strictObject({
    query: z.string().trim().min(1, "query must not be empty").max(MAX_QUERY_LENGTH, "query is too long"),
    action: z.enum(["download", "candidates"]),
    sources: z
      .array(z.enum(["youtube", "soundcloud", "bandcamp"]))
      .min(1, "sources must not be empty")
      .max(3),
    skipVerify: z.boolean(),
    skipMetadata: z.boolean(),
    noCache: z.boolean(),
    minBandwidthKhz: z
      .number()
      .refine(Number.isFinite, "minBandwidthKhz must be a finite number")
      .refine((value) => value >= 0, "minBandwidthKhz must be non-negative"),
    confirmFingerprint: z.boolean(),
    jsRuntime: z.enum(["auto", "deno", "node", "bun", "quickjs", "none"]),
    verbose: z.boolean(),
    debug: z.boolean(),
    candidateUrl: candidateUrlSchema,
  })
  .superRefine((value, context) => {
    if (value.action === "candidates" && value.candidateUrl !== undefined) {
      context.addIssue({
        code: "custom",
        path: ["candidateUrl"],
        message: "candidateUrl is only allowed when action is download",
      });
    }
  });

export function parseJobRequest(body: unknown): JobRequestParseResult {
  const parsed = jobRequestSchema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue === undefined ? "" : issue.path.map(String).join(".");
    const message = issue === undefined ? "Invalid request body" : issue.message;
    return { isValid: false, message: path.length > 0 ? `${path}: ${message}` : message };
  }
  const data = parsed.data;
  const request: IJobRequest = {
    query: data.query,
    action: data.action,
    sources: data.sources,
    skipVerify: data.skipVerify,
    skipMetadata: data.skipMetadata,
    noCache: data.noCache,
    minBandwidthKhz: data.minBandwidthKhz,
    confirmFingerprint: data.confirmFingerprint,
    jsRuntime: data.jsRuntime,
    verbose: data.verbose,
    debug: data.debug,
  };
  if (data.candidateUrl !== undefined) request.candidateUrl = data.candidateUrl;
  return { isValid: true, request };
}
