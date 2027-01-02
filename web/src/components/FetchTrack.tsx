import {
  Badge,
  Button,
  Checkbox,
  CopyButton,
  DashboardLayout,
  Input,
  Label,
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
  Progress,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
  ThemeToggle,
} from "@alexgorbatchev/shadcn";
import { Activity, AudioWaveform, ChevronDown, Download, FolderOpen, ListMusic, Search } from "lucide-react";
import { useEffect, useState, type ReactElement } from "react";
import { loadJob, loadOutputDirectory, submitJob, type IJobRequest, type IOptions, type Job } from "../api";

const SOURCES = [
  { key: "youtube", label: "YouTube" },
  { key: "soundcloud", label: "SoundCloud" },
  { key: "bandcamp", label: "Bandcamp" },
];
const RUNTIMES = [
  { value: "auto", label: "Automatic" },
  { value: "deno", label: "Deno" },
  { value: "node", label: "Node.js" },
  { value: "bun", label: "Bun" },
  { value: "quickjs", label: "QuickJS" },
  { value: "none", label: "Disabled" },
];
const DEFAULT_OPTIONS: IOptions = {
  sources: ["youtube", "soundcloud"],
  skipVerify: false,
  skipMetadata: false,
  noCache: false,
  minBandwidthKhz: 19,
  confirmFingerprint: true,
  jsRuntime: "auto",
  verbose: false,
  debug: false,
};
const TOGGLES = [
  { key: "skipVerify", label: "Verify audio", detail: "Inspect codec and bandwidth.", invert: true },
  { key: "skipMetadata", label: "Tag metadata", detail: "Add track information and artwork.", invert: true },
  {
    key: "confirmFingerprint",
    label: "Confirm recording",
    detail: "Reject fingerprint mismatches on searches.",
    invert: false,
  },
  { key: "noCache", label: "Use cache", detail: "Reuse recent searches and metadata.", invert: true },
  { key: "verbose", label: "Verbose logs", detail: "Write detailed diagnostics to server logs.", invert: false },
  { key: "debug", label: "Debug timing", detail: "Include elapsed times in server logs.", invert: false },
] satisfies IToggleOption[];

type ToggleKey = "skipVerify" | "skipMetadata" | "confirmFingerprint" | "noCache" | "verbose" | "debug";

interface IToggleOption {
  key: ToggleKey;
  label: string;
  detail: string;
  invert: boolean;
}

interface IActivityEntry {
  request: IJobRequest;
  job: Job;
}

interface ITrackActivityProps {
  entries: IActivityEntry[];
  isSubmitting: boolean;
  onChoose: (request: IJobRequest, candidateUrl: string) => void;
}

interface ITrackOptionsProps {
  options: IOptions;
  bandwidth: string;
  onChange: (options: IOptions) => void;
  onBandwidthChange: (value: string) => void;
}

function TrackOptions({ options, bandwidth, onChange, onBandwidthChange }: ITrackOptionsProps): ReactElement {
  return (
    <section className="border-t border-border py-5" aria-labelledby="options-heading">
      <h2 id="options-heading" className="text-base font-semibold">
        Download options
      </h2>
      <div className="mt-3 grid sm:grid-cols-2">
        {TOGGLES.map(({ key, label, detail, invert }) => (
          <div
            key={key}
            className="flex min-w-0 items-start justify-between gap-3 border-b border-solid border-border py-3 sm:odd:pe-2 sm:even:ps-2"
          >
            <div className="flex-1">
              <Label htmlFor={key}>
                <span className="block w-full cursor-pointer">
                  {label}
                  <span id={`${key}-detail`} className="mt-1 block text-xs font-normal text-muted-foreground">
                    {detail}
                  </span>
                </span>
              </Label>
            </div>
            <Switch
              id={key}
              density="touch"
              aria-label={label}
              aria-describedby={`${key}-detail`}
              checked={invert ? !options[key] : options[key]}
              onCheckedChange={(checked) => onChange({ ...options, [key]: invert ? !checked : checked })}
            />
          </div>
        ))}
      </div>
      <div className="mt-5 grid gap-4 sm:grid-cols-2">
        <div className="grid gap-2">
          <Label htmlFor="bandwidth">Minimum bandwidth (kHz)</Label>
          <Input
            id="bandwidth"
            type="number"
            min={0}
            step="any"
            value={bandwidth}
            disabled={options.skipVerify}
            onChange={(event) => onBandwidthChange(event.currentTarget.value)}
            required
          />
        </div>
        <div className="grid gap-2">
          <Label id="runtime-label">JavaScript runtime</Label>
          <Select
            items={RUNTIMES}
            value={options.jsRuntime}
            onValueChange={(jsRuntime) => {
              if (jsRuntime !== null) onChange({ ...options, jsRuntime });
            }}
          >
            <SelectTrigger aria-labelledby="runtime-label">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {RUNTIMES.map(({ label, value }) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
    </section>
  );
}

function formatDuration(seconds: number): string {
  const total = Math.round(seconds);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

function TrackActivity({ entries, isSubmitting, onChoose }: ITrackActivityProps): ReactElement {
  return (
    <section className="track-panel" aria-labelledby="activity-heading">
      <div className="flex items-center gap-2 border-b border-border py-4">
        <span className="grid size-6 shrink-0 place-items-center">
          <Activity size={18} aria-hidden="true" />
        </span>
        <h2 id="activity-heading" tabIndex={-1} className="text-base font-semibold">
          Activity
        </h2>
      </div>
      {entries.length === 0 && (
        <div className="py-9 text-center">
          <div className="flex justify-center text-muted-foreground">
            <ListMusic size={26} aria-hidden="true" />
          </div>
          <p className="mt-3 text-sm font-medium">No jobs yet</p>
          <p className="mt-1 text-sm text-muted-foreground">Downloads and search results appear here.</p>
        </div>
      )}
      <ul className="divide-y divide-border">
        {entries.map(({ request, job }) => (
          <li key={job.id} className="space-y-3 py-5">
            <div className="flex items-start justify-between gap-3">
              <p className="min-w-0 break-words text-sm font-semibold">{request.query}</p>
              {job.status !== "completed" && (
                <Badge variant={job.status === "failed" ? "destructive" : "outline"}>{job.status}</Badge>
              )}
            </div>
            <p className="break-words text-xs text-muted-foreground" role="status">
              {job.message}
            </p>
            {job.status === "running" && <Progress value={job.percent} aria-label="Job progress" />}
            {job.result?.output_file && (
              <div className="space-y-1 rounded-sm bg-muted p-3 text-xs">
                {job.result.metadata && (
                  <p>
                    {job.result.metadata.artist} — {job.result.metadata.title}
                  </p>
                )}
                <p className="break-all font-mono">{job.result.output_file.split("/").at(-1)}</p>
                {job.result.verification && (
                  <p className="text-muted-foreground">
                    {job.result.verification.codec.toUpperCase()} ·{" "}
                    {(job.result.verification.bandwidth_hz / 1000).toFixed(1)} kHz ·{" "}
                    {job.result.verification.bandwidth_rating}
                  </p>
                )}
              </div>
            )}
            {request.action === "candidates" && job.status === "completed" && !job.result?.candidates?.length && (
              <p className="text-sm text-muted-foreground">No matching versions found.</p>
            )}
            {request.action === "candidates" &&
              job.status === "completed" &&
              Boolean(job.result?.candidates?.length) && (
                <ul className="divide-y divide-border border-y border-border">
                  {job.result?.candidates?.map((candidate) => (
                    <li key={candidate.webpage_url} className="flex items-center justify-between gap-3 py-3">
                      <div className="min-w-0">
                        <p className="break-words text-sm font-medium">{candidate.title}</p>
                        <p className="mt-1 break-words text-xs text-muted-foreground">
                          {[
                            candidate.source,
                            candidate.uploader || candidate.channel,
                            candidate.duration && formatDuration(candidate.duration),
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </p>
                        {candidate.score_reason && (
                          <p className="mt-1 text-xs text-muted-foreground">{candidate.score_reason}</p>
                        )}
                      </div>
                      <Button
                        variant="outline"
                        disabled={isSubmitting}
                        onClick={() => onChoose(request, candidate.webpage_url)}
                        aria-label={`Download ${candidate.title}`}
                      >
                        <Download aria-hidden="true" data-icon="inline-start" />
                        Get
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function FetchTrack(): ReactElement {
  const [options, setOptions] = useState(DEFAULT_OPTIONS);
  const [bandwidth, setBandwidth] = useState(String(DEFAULT_OPTIONS.minBandwidthKhz));
  const [query, setQuery] = useState("");
  const [outputDirectory, setOutputDirectory] = useState("");
  const [configError, setConfigError] = useState("");
  const [activity, setActivity] = useState<IActivityEntry[]>([]);
  const [errorMessage, setErrorMessage] = useState("");
  const [hasPollError, setHasPollError] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const pendingIds = activity
    .filter(({ job }) => job.status === "queued" || job.status === "running")
    .map(({ job }) => job.id)
    .join(",");

  useEffect(() => {
    const controller = new AbortController();
    void loadOutputDirectory(controller.signal)
      .then(setOutputDirectory)
      .catch(() => {
        if (!controller.signal.aborted) setConfigError("The download destination could not be loaded.");
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!pendingIds) return;

    const controller = new AbortController();
    let nextPoll: ReturnType<typeof setTimeout> | undefined;
    const ids = pendingIds.split(",");

    async function poll(): Promise<void> {
      const statuses = await Promise.allSettled(ids.map((id) => loadJob(id, controller.signal)));
      if (controller.signal.aborted) return;
      const updates = new Map(
        statuses.flatMap((result) => (result.status === "fulfilled" ? [[result.value.id, result.value]] : [])),
      );
      setActivity((current) =>
        current.map((entry) => {
          const job = updates.get(entry.job.id);
          return job ? { ...entry, job } : entry;
        }),
      );
      setHasPollError(updates.size !== ids.length);
      nextPoll = setTimeout(() => {
        void poll();
      }, 750);
    }

    void poll();
    return () => {
      controller.abort();
      clearTimeout(nextPoll);
    };
  }, [pendingIds]);

  async function start(request: IJobRequest): Promise<void> {
    setIsSubmitting(true);
    setErrorMessage("");
    try {
      const id = await submitJob(request);
      const job: Job = { id, status: "queued", percent: 0, message: "Waiting to start." };
      setActivity((current) =>
        [{ request, job }, ...current].filter(
          ({ job: entry }, index) => index < 20 || entry.status === "queued" || entry.status === "running",
        ),
      );
      if (window.matchMedia("(max-width: 1023px)").matches) {
        document.getElementById("activity-heading")?.focus();
      }
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Could not start the job.");
    } finally {
      setIsSubmitting(false);
    }
  }

  const minBandwidthKhz = options.skipVerify ? options.minBandwidthKhz : Number(bandwidth);
  const canSubmit = Boolean(
    query.trim() &&
    options.sources.length &&
    !isSubmitting &&
    (options.skipVerify || (bandwidth.trim() && Number.isFinite(minBandwidthKhz) && minBandwidthKhz >= 0)),
  );

  function submit(action: IJobRequest["action"]): void {
    if (canSubmit) void start({ ...options, query: query.trim(), action, minBandwidthKhz });
  }

  return (
    <div className="min-h-dvh" data-testid="FetchTrack">
      <header className="border-b border-border">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-4 sm:px-8">
          <div className="flex items-center gap-3">
            <span className="track-mark">
              <AudioWaveform size={21} aria-hidden="true" />
            </span>
            <span className="font-mono text-sm font-bold tracking-tight">Fetch Track</span>
          </div>
          <ThemeToggle />
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 pb-12 pt-9 sm:px-8 sm:pt-12">
        <DashboardLayout
          variant="split"
          header={
            <div>
              <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">Download a track</h1>
              <p className="mt-2 text-sm text-muted-foreground">
                Search by artist and title or paste a direct track link.
              </p>
            </div>
          }
          sidebar={
            <aside className="grid grid-cols-1 content-start gap-5" aria-label="Destination and activity">
              <section className="track-panel flex gap-2 border-b-0 py-5" aria-labelledby="destination-heading">
                <span className="grid size-6 shrink-0 place-items-center text-primary">
                  <FolderOpen size={18} aria-hidden="true" />
                </span>
                <div className="min-w-0 flex-1">
                  <h2 id="destination-heading" className="text-base font-semibold">
                    Download destination
                  </h2>
                  {outputDirectory ? (
                    <Popover>
                      <PopoverTrigger
                        render={<Button variant="plain" size="inline" align="start" fullWidth />}
                        aria-label={`Show full download path ${outputDirectory}`}
                      >
                        <span dir="rtl" className="min-w-0 truncate text-left font-mono text-xs text-muted-foreground">
                          <bdi dir="ltr">{outputDirectory}</bdi>
                        </span>
                        <ChevronDown aria-hidden="true" data-icon="inline-end" />
                      </PopoverTrigger>
                      <PopoverContent align="start">
                        <PopoverTitle>Download path</PopoverTitle>
                        <PopoverDescription>
                          <code className="select-all [overflow-wrap:anywhere]">{outputDirectory}</code>
                        </PopoverDescription>
                        <CopyButton label="Copy path" value={outputDirectory} variant="outline" />
                      </PopoverContent>
                    </Popover>
                  ) : (
                    <p className="mt-1 text-xs text-muted-foreground">{configError || "Loading…"}</p>
                  )}
                </div>
              </section>
              {hasPollError && (
                <p role="status" className="text-sm text-muted-foreground">
                  Could not refresh job status. Retrying…
                </p>
              )}
              <TrackActivity
                entries={activity}
                isSubmitting={isSubmitting}
                onChoose={(request, candidateUrl) => {
                  void start({ ...request, action: "download", candidateUrl });
                }}
              />
            </aside>
          }
        >
          <form
            className="track-panel border-b-0 lg:border-b"
            onSubmit={(event) => {
              event.preventDefault();
              submit("download");
            }}
          >
            <div className="space-y-5 py-6">
              <div className="space-y-2">
                <Label htmlFor="query">Track or URL</Label>
                <Input
                  id="query"
                  value={query}
                  onChange={(event) => setQuery(event.currentTarget.value)}
                  placeholder="Artist – Track or https://…"
                  maxLength={2048}
                  density="touch"
                  required
                />
                <p className="text-xs text-muted-foreground">
                  Video links download one item. Playlist-only links aren’t supported.
                </p>
              </div>
              <fieldset className="space-y-2">
                <legend className="text-sm font-medium">Search sources</legend>
                <div className="flex flex-wrap gap-x-5 gap-y-2">
                  {SOURCES.map(({ key, label }) => (
                    <Label key={key} htmlFor={key}>
                      <span className="flex items-center gap-2">
                        <Checkbox
                          id={key}
                          checked={options.sources.includes(key)}
                          onCheckedChange={(checked) =>
                            setOptions({
                              ...options,
                              sources:
                                checked === true
                                  ? [...options.sources, key]
                                  : options.sources.filter((source) => source !== key),
                            })
                          }
                        />
                        {label}
                      </span>
                    </Label>
                  ))}
                </div>
                {options.sources.length === 0 && (
                  <p className="text-xs text-destructive">Select at least one search source.</p>
                )}
              </fieldset>
            </div>
            <div className="flex flex-wrap gap-2 border-t border-border py-4">
              <Button type="submit" density="touch" disabled={!canSubmit}>
                <Download aria-hidden="true" data-icon="inline-start" />
                Download track
              </Button>
              <Button
                type="button"
                density="touch"
                variant="outline"
                disabled={!canSubmit}
                onClick={() => submit("candidates")}
              >
                <Search aria-hidden="true" data-icon="inline-start" />
                Find versions
              </Button>
            </div>
            <TrackOptions
              options={options}
              bandwidth={bandwidth}
              onChange={setOptions}
              onBandwidthChange={setBandwidth}
            />
            {errorMessage && (
              <p role="alert" className="border-t border-border py-3 text-sm text-destructive">
                {errorMessage}
              </p>
            )}
          </form>
        </DashboardLayout>
      </main>
    </div>
  );
}
