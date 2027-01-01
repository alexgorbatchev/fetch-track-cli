import { z } from "zod";

const resultSchema = z.object({
  candidates: z
    .array(
      z.object({
        title: z.string(),
        source: z.string(),
        duration: z.number().optional(),
        webpage_url: z.string(),
        uploader: z.string().optional(),
        channel: z.string().optional(),
        score_reason: z.string().optional(),
      }),
    )
    .optional(),
  output_file: z.string().optional(),
  verification: z
    .object({
      codec: z.string(),
      bandwidth_hz: z.number(),
      bandwidth_rating: z.string(),
      meets_minimum: z.boolean().optional(),
    })
    .optional(),
  metadata: z.object({ artist: z.string(), title: z.string() }).optional(),
});

const jobSchema = z.object({
  id: z.string(),
  status: z.enum(["queued", "running", "completed", "failed"]),
  percent: z.number(),
  message: z.string(),
  result: resultSchema.optional(),
});

export type Job = z.infer<typeof jobSchema>;

export interface IOptions {
  sources: string[];
  skipVerify: boolean;
  skipMetadata: boolean;
  noCache: boolean;
  minBandwidthKhz: number;
  confirmFingerprint: boolean;
  jsRuntime: string;
  verbose: boolean;
  debug: boolean;
}

export interface IJobRequest extends IOptions {
  query: string;
  action: "download" | "candidates";
  candidateUrl?: string;
}

async function request(path: string, init?: RequestInit, isMissingAllowed = false): Promise<unknown> {
  const response = await fetch(path, { cache: "no-store", ...init });
  if (isMissingAllowed && response.status === 404) return null;
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);
    const detail = z.object({ error: z.string() }).safeParse(body);
    throw new Error(detail.success ? detail.data.error : `Web service returned HTTP ${response.status}.`);
  }

  return response.json();
}

export async function loadOutputDirectory(signal: AbortSignal): Promise<string> {
  const config = z.object({ outputDirectory: z.string() }).parse(await request("/api/config", { signal }));
  return config.outputDirectory;
}

export async function submitJob(job: IJobRequest): Promise<string> {
  const body = await request("/api/jobs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(job),
  });
  return z.object({ id: z.string() }).parse(body).id;
}

export async function loadJob(id: string, signal: AbortSignal): Promise<Job> {
  const response = await request(`/api/jobs/${encodeURIComponent(id)}`, { signal }, true);
  if (response === null) return { id, status: "failed", percent: 0, message: "This job is no longer available." };
  return jobSchema.parse(response);
}
