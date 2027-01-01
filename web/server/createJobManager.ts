import { DEFAULT_JOB_TIMEOUT_MS, DEFAULT_KILL_GRACE_MS, MAX_HISTORY_JOBS, MAX_QUEUED_JOBS } from "./constants.ts";
import { runFetchTrackJob } from "./runFetchTrackJob.ts";
import type { EnqueueJobResult, IJobManager, IJobManagerOptions, IJobRequest, IJobState, JobStatus } from "./types.ts";

interface IJobEntry {
  id: string;
  request: IJobRequest;
  status: JobStatus;
  percent: number;
  message: string;
  result: unknown;
  hasResult: boolean;
}

function clampPercent(value: number): number {
  return Math.min(100, Math.max(0, value));
}

function snapshotJob(entry: IJobEntry): IJobState {
  const state: IJobState = {
    id: entry.id,
    query: entry.request.query,
    action: entry.request.action,
    status: entry.status,
    percent: entry.percent,
    message: entry.message,
  };
  if (entry.hasResult) state.result = entry.result;
  return state;
}

export function createJobManager(options: IJobManagerOptions): IJobManager {
  const jobTimeoutMs = options.jobTimeoutMs ?? DEFAULT_JOB_TIMEOUT_MS;
  const killGraceMs = options.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
  const jobs = new Map<string, IJobEntry>();
  const queue: string[] = [];
  let isRunning = false;
  let isShuttingDown = false;
  let currentAbort: AbortController | undefined;
  let workerPromise: Promise<void> | undefined;

  function pruneHistory(): void {
    const terminalIds: string[] = [];
    for (const entry of jobs.values()) {
      if (entry.status === "completed" || entry.status === "failed") terminalIds.push(entry.id);
    }
    let excess = terminalIds.length - MAX_HISTORY_JOBS;
    for (const id of terminalIds) {
      if (excess <= 0) return;
      jobs.delete(id);
      excess -= 1;
    }
  }

  async function runWorker(): Promise<void> {
    isRunning = true;
    try {
      while (!isShuttingDown && queue.length > 0) {
        const jobId = queue.shift();
        if (jobId === undefined) break;
        const entry = jobs.get(jobId);
        if (entry === undefined) continue;
        entry.status = "running";
        entry.percent = 0;
        entry.message = "Starting fetch-track";
        const abortController = new AbortController();
        currentAbort = abortController;
        const outcome = await runFetchTrackJob({
          fetchTrackBin: options.fetchTrackBin,
          outputDirectory: options.outputDirectory,
          request: entry.request,
          jobId: entry.id,
          timeoutMs: jobTimeoutMs,
          killGraceMs,
          signal: abortController.signal,
          onProgress: (update) => {
            if (entry.status !== "running") return;
            if (update.percent !== undefined) entry.percent = Math.max(entry.percent, clampPercent(update.percent));
            if (update.message !== undefined) entry.message = update.message;
          },
        });
        currentAbort = undefined;
        if (outcome.isSuccess) {
          entry.status = "completed";
          entry.percent = 100;
          entry.result = outcome.result;
          entry.hasResult = true;
          entry.message = entry.request.action === "candidates" ? "Candidates ready" : "Download complete";
        } else {
          entry.status = "failed";
          entry.message = outcome.message;
        }
        pruneHistory();
      }
    } finally {
      isRunning = false;
      currentAbort = undefined;
      workerPromise = undefined;
    }
  }

  function ensureWorker(): void {
    if (isRunning) return;
    workerPromise = runWorker();
  }

  return {
    enqueue(request: IJobRequest): EnqueueJobResult {
      if (isShuttingDown) return { isAccepted: false, message: "Server is shutting down" };
      if (queue.length >= MAX_QUEUED_JOBS) {
        return { isAccepted: false, message: "Job queue is full; wait for a running job to finish" };
      }
      pruneHistory();
      const id = crypto.randomUUID();
      const entry: IJobEntry = {
        id,
        request,
        status: "queued",
        percent: 0,
        message: "Queued",
        result: undefined,
        hasResult: false,
      };
      jobs.set(id, entry);
      queue.push(id);
      ensureWorker();
      return { isAccepted: true, id };
    },
    getJob(id: string): IJobState | null {
      const entry = jobs.get(id);
      return entry === undefined ? null : snapshotJob(entry);
    },
    async shutdown(): Promise<void> {
      isShuttingDown = true;
      queue.length = 0;
      for (const entry of jobs.values()) {
        if (entry.status === "queued") {
          entry.status = "failed";
          entry.message = "Server shutting down";
        }
      }
      currentAbort?.abort();
      const pendingWorker = workerPromise;
      if (pendingWorker !== undefined) await pendingWorker;
    },
  };
}
