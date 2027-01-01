import { Socket } from "node:net";
import { buildFetchTrackArgs } from "./buildFetchTrackArgs.ts";
import { PROGRESS_FLUSH_GRACE_MS } from "./constants.ts";
import type {
  IJobProgressUpdate,
  IRunFetchTrackJobFailure,
  IRunFetchTrackJobOptions,
  IRunFetchTrackJobSuccess,
  JobProgressListener,
  RunFetchTrackJobResult,
} from "./types.ts";

type CloseHandler = () => void;

interface IJsonObject {
  [key: string]: unknown;
}

interface IProgressChannel {
  waitForClose(): Promise<void>;
  destroy(): void;
}

function isJsonObject(value: unknown): value is IJsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readNonEmptyString(record: IJsonObject, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function readCandidateTitle(record: IJsonObject): string | undefined {
  const candidate = record.candidate;
  if (!isJsonObject(candidate)) return undefined;
  return readNonEmptyString(candidate, "title");
}

function messageForProgressEvent(event: IJsonObject): string | undefined {
  const kind = readNonEmptyString(event, "type");
  if (kind === "phase_start") {
    return readNonEmptyString(event, "message") ?? readNonEmptyString(event, "phase");
  }
  if (kind === "candidate_found") {
    const title = readCandidateTitle(event);
    return title === undefined ? "Candidate found" : `Candidate found: ${title}`;
  }
  if (kind === "candidate_selected") {
    const title = readCandidateTitle(event);
    return title === undefined ? "Candidate selected" : `Candidate selected: ${title}`;
  }
  if (kind === "progress") return readNonEmptyString(event, "message") ?? "Downloading";
  if (kind === "metadata_found") return "Metadata found";
  if (kind === "artwork_downloaded") return "Artwork downloaded";
  if (kind === "tagged") return "Tagging complete";
  if (kind === "complete") return readNonEmptyString(event, "message") ?? "Complete";
  if (kind === "error") return readNonEmptyString(event, "error") ?? "Failed";
  return readNonEmptyString(event, "message") ?? readNonEmptyString(event, "phase");
}

function extractProgressUpdate(line: string, jobId: string): IJobProgressUpdate | null {
  const trimmed = line.trim();
  if (trimmed.length === 0) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!isJsonObject(parsed)) return null;
  const eventJobId = readNonEmptyString(parsed, "job_id");
  if (eventJobId !== undefined && eventJobId !== jobId) return null;
  const update: IJobProgressUpdate = {};
  const percent = parsed.percent;
  if (typeof percent === "number" && Number.isFinite(percent)) update.percent = percent;
  const message = messageForProgressEvent(parsed);
  if (message !== undefined) update.message = message;
  return update;
}

function attachProgressChannel(fd: number, jobId: string, onProgress: JobProgressListener): IProgressChannel | null {
  let socket: Socket;
  try {
    socket = new Socket({ fd, readable: true, writable: false });
  } catch {
    return null;
  }
  const decoder = new TextDecoder();
  let buffer = "";
  let resolveClose: CloseHandler | undefined;
  const closePromise = new Promise<void>((resolve) => {
    resolveClose = resolve;
  });
  const finish = (): void => {
    if (resolveClose !== undefined) {
      const resolve = resolveClose;
      resolveClose = undefined;
      resolve();
    }
  };
  socket.on("data", (chunk: Uint8Array) => {
    buffer += decoder.decode(chunk, { stream: true });
    let newlineIndex = buffer.indexOf("\n");
    while (newlineIndex >= 0) {
      const line = buffer.slice(0, newlineIndex);
      buffer = buffer.slice(newlineIndex + 1);
      const update = extractProgressUpdate(line, jobId);
      if (update !== null) onProgress(update);
      newlineIndex = buffer.indexOf("\n");
    }
  });
  socket.on("error", finish);
  socket.on("end", finish);
  socket.on("close", finish);
  return {
    waitForClose(): Promise<void> {
      return closePromise;
    },
    destroy(): void {
      socket.destroy();
    },
  };
}

async function waitForProgressFlush(channel: IProgressChannel | null): Promise<void> {
  if (channel === null) return;
  await Promise.race([channel.waitForClose(), Bun.sleep(PROGRESS_FLUSH_GRACE_MS)]);
  channel.destroy();
}

function truncateDiagnostic(value: string): string {
  const trimmed = value.trim();
  return trimmed.length > 1000 ? `${trimmed.slice(0, 1000)}...` : trimmed;
}

function extractJsonError(stdoutText: string): string | undefined {
  const trimmed = stdoutText.trim();
  if (trimmed.length === 0) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return undefined;
  }
  if (!isJsonObject(parsed)) return undefined;
  return readNonEmptyString(parsed, "error");
}

function extractStderrMessage(stderrText: string): string | undefined {
  const lines = stderrText.split(/\r?\n/);
  let fallback: string | undefined;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const rawLine = lines[index];
    if (rawLine === undefined) continue;
    const line = rawLine.trim();
    if (line.length === 0) continue;
    if (line.startsWith("ERR:")) return line.slice(4).trim();
    if (fallback === undefined) fallback = line;
  }
  return fallback;
}

function formatTimeout(timeoutMs: number): string {
  if (timeoutMs < 1000) return `${timeoutMs}ms`;
  return `${Math.round(timeoutMs / 1000)}s`;
}

function formatUnknownError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return truncateDiagnostic(message);
}

function success(result: unknown): IRunFetchTrackJobSuccess {
  return { isSuccess: true, result };
}

function failure(message: string): IRunFetchTrackJobFailure {
  return { isSuccess: false, message: truncateDiagnostic(message) };
}

function parseSuccessResult(stdoutText: string, action: string): RunFetchTrackJobResult {
  const trimmed = stdoutText.trim();
  if (trimmed.length === 0) return failure("fetch-track returned no result");
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return failure("fetch-track returned invalid JSON");
  }
  if (!isJsonObject(parsed)) return failure("fetch-track returned an unexpected result");
  const status = readNonEmptyString(parsed, "status");
  if (status === "error") {
    return failure(`fetch-track failed: ${readNonEmptyString(parsed, "error") ?? "unknown error"}`);
  }
  if (action === "candidates") {
    if (status !== "candidates") return failure("fetch-track returned an unexpected candidate result");
  } else {
    const outputFile = parsed.output_file;
    if (status !== "success" || typeof outputFile !== "string" || outputFile.length === 0) {
      return failure("fetch-track returned an unexpected acquisition result");
    }
  }
  return success(parsed);
}

export async function runFetchTrackJob(options: IRunFetchTrackJobOptions): Promise<RunFetchTrackJobResult> {
  if (options.signal?.aborted === true) return failure("fetch-track was cancelled");
  const shouldUseProgressFd = process.platform !== "win32";
  const args = buildFetchTrackArgs({
    fetchTrackBin: options.fetchTrackBin,
    outputDirectory: options.outputDirectory,
    jobId: options.jobId,
    request: options.request,
    shouldUseProgressFd,
  });
  const env: Record<string, string | undefined> = { ...process.env, AGENT: "1" };
  delete env.FETCH_TRACK_WEB_PASSWORD;
  try {
    const child = shouldUseProgressFd
      ? Bun.spawn({
          cmd: args,
          cwd: options.outputDirectory,
          env,
          stdio: ["ignore", "pipe", "pipe", "socket-fd"],
        })
      : Bun.spawn({
          cmd: args,
          cwd: options.outputDirectory,
          env,
          stdio: ["ignore", "pipe", "pipe"],
        });
    const extraFd = child.stdio[3];
    const progressChannel =
      shouldUseProgressFd && typeof extraFd === "number"
        ? attachProgressChannel(extraFd, options.jobId, options.onProgress)
        : null;
    const stdoutPromise = new Response(child.stdout).text();
    const stderrPromise = new Response(child.stderr).text();
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    let killHandle: ReturnType<typeof setTimeout> | undefined;
    let isTimedOut = false;
    let isAborted = false;
    let isTerminating = false;
    const terminate = (): void => {
      if (child.exitCode !== null || isTerminating) return;
      isTerminating = true;
      child.kill("SIGTERM");
      killHandle = setTimeout(() => {
        if (child.exitCode === null) child.kill("SIGKILL");
      }, options.killGraceMs);
    };
    const handleAbort = (): void => {
      isAborted = true;
      terminate();
    };
    if (options.signal !== undefined) {
      if (options.signal.aborted) handleAbort();
      else options.signal.addEventListener("abort", handleAbort, { once: true });
    }
    timeoutHandle = setTimeout(() => {
      isTimedOut = true;
      terminate();
    }, options.timeoutMs);
    try {
      const [exitCode, stdoutText, stderrText] = await Promise.all([child.exited, stdoutPromise, stderrPromise]);
      if (isTimedOut) return failure(`fetch-track timed out after ${formatTimeout(options.timeoutMs)}`);
      if (isAborted) return failure("fetch-track was cancelled");
      if ((options.request.verbose || options.request.debug) && stderrText.trim()) {
        console.error(`[${options.jobId}] ${stderrText.trim().slice(-8192)}`);
      }
      if (exitCode !== 0) {
        const message =
          extractJsonError(stdoutText) ??
          extractStderrMessage(stderrText) ??
          `fetch-track exited with status ${exitCode}`;
        return failure(`fetch-track failed: ${message}`);
      }
      return parseSuccessResult(stdoutText, options.request.action);
    } finally {
      if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
      if (killHandle !== undefined) clearTimeout(killHandle);
      options.signal?.removeEventListener("abort", handleAbort);
      await waitForProgressFlush(progressChannel);
    }
  } catch (error) {
    return failure(`could not run fetch-track: ${formatUnknownError(error)}`);
  }
}
