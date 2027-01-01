export type JobAction = "download" | "candidates";

export type JobStatus = "queued" | "running" | "completed" | "failed";

export type SearchSource = "youtube" | "soundcloud" | "bandcamp";

export type JsRuntime = "auto" | "deno" | "node" | "bun" | "quickjs" | "none";

export interface IWebConfig {
  outputDirectory: string;
  fetchTrackBin: string;
  port: number;
  password: string | undefined;
}

export interface IJobRequest {
  query: string;
  action: JobAction;
  sources: SearchSource[];
  skipVerify: boolean;
  skipMetadata: boolean;
  noCache: boolean;
  minBandwidthKhz: number;
  confirmFingerprint: boolean;
  jsRuntime: JsRuntime;
  verbose: boolean;
  debug: boolean;
  candidateUrl?: string;
}

export interface IJobRequestParseSuccess {
  isValid: true;
  request: IJobRequest;
}

export interface IJobRequestParseFailure {
  isValid: false;
  message: string;
}

export type JobRequestParseResult = IJobRequestParseSuccess | IJobRequestParseFailure;

export interface IJobState {
  id: string;
  query: string;
  action: JobAction;
  status: JobStatus;
  percent: number;
  message: string;
  result?: unknown;
}

export interface IEnqueueAccepted {
  isAccepted: true;
  id: string;
}

export interface IEnqueueRejected {
  isAccepted: false;
  message: string;
}

export type EnqueueJobResult = IEnqueueAccepted | IEnqueueRejected;

export interface IJobManagerOptions {
  outputDirectory: string;
  fetchTrackBin: string;
  jobTimeoutMs?: number;
  killGraceMs?: number;
}

export interface IJobManager {
  enqueue(request: IJobRequest): EnqueueJobResult;
  getJob(id: string): IJobState | null;
  shutdown(): Promise<void>;
}

export interface IJobProgressUpdate {
  percent?: number;
  message?: string;
}

export type JobProgressListener = (update: IJobProgressUpdate) => void;

export interface IRunFetchTrackJobOptions {
  fetchTrackBin: string;
  outputDirectory: string;
  request: IJobRequest;
  jobId: string;
  timeoutMs: number;
  killGraceMs: number;
  signal?: AbortSignal;
  onProgress: JobProgressListener;
}

export interface IRunFetchTrackJobSuccess {
  isSuccess: true;
  result: unknown;
}

export interface IRunFetchTrackJobFailure {
  isSuccess: false;
  message: string;
}

export type RunFetchTrackJobResult = IRunFetchTrackJobSuccess | IRunFetchTrackJobFailure;

export interface IBuildFetchTrackArgsOptions {
  fetchTrackBin: string;
  outputDirectory: string;
  jobId: string;
  request: IJobRequest;
  shouldUseProgressFd: boolean;
}

export interface ICreateServerOptions {
  config: IWebConfig;
  jobs: IJobManager;
  distDirectory: string;
  hostname?: string;
  port?: number;
  onError?: (message: string, error: unknown) => void;
}

export interface IRequestGuard {
  rejectMutation(request: Request): Response | null;
}

export interface IAuthenticator {
  rejectUnauthorized(request: Request): Response | null;
}

export type StaticFileHandler = (request: Request) => Promise<Response | null>;
