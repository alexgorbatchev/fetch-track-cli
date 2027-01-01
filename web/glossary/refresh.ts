#!/usr/bin/env bun
import { spawn } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { auditSite, buildSite } from "./build";
import { describeChange, writeSheet } from "./changes";
import { checkTools, difference, listMedia, moves, probe, stopCommands } from "./media";
import { type ICaptureJob, launch, photographScreen, record, renderScenes } from "./record";
import { auditSeen, auditSources, writeSeen } from "./sources";
import type {
  IBox,
  ICapture,
  IChangeOutcome,
  IGlossary,
  IGlossaryConfig,
  IPlaywrightBrowser,
  IResolvedConfig,
  IScreenConfig,
  IScreenRecord,
} from "./types";

const help = `Photograph the application again and replace the glossary media that changed.

Usage: bun refresh.ts [CODE...] [options]

  CODE         Entries to photograph, such as P01 M02. All of them by default.
  --check      Replace nothing. Report the media that no longer match the application.
  --offline    Only check that entries, captures, screens, source code, built site, and media files
               agree, and that no code changed since its picture. Needs neither the application nor
               a browser, and ffprobe only for clips.
  --accept     Take no pictures. Record that those of the given codes still match their changed code.
  --force      Replace media even when nothing visible changed.
  --reuse      Photograph the application that already runs at \`url\` instead of starting it.
  --jobs N     Captures to run at once (default 3). Live recordings always run one at a time.
  --dir PATH   Glossary directory (default: the one holding this script).

Whatever changed is shown before and after in changes/index.html, which Git ignores.
Settings and captures live in captures.ts, entries in entries.ts.
Exit codes: 0 up to date or refreshed, 1 out of date or a capture failed, 2 wrong usage or setup.`;

class SetupError extends Error {}

interface ILoadedProject {
  readonly directory: string;
  readonly config: IResolvedConfig;
  readonly glossary: IGlossary;
  shown: readonly IScreenRecord[];
  readonly media: string;
  readonly screens: string;
}

interface IRefreshOptions {
  readonly check?: boolean;
  readonly force?: boolean;
  readonly reuse?: boolean;
  readonly jobs: number;
  readonly all: boolean;
}

async function load(directory: string): Promise<ILoadedProject> {
  const read = (name: string) => import(pathToFileURL(join(directory, name)).href);
  const [{ default: settings }, glossary, { screens: shown }] = (await Promise.all([
    read("captures.ts"),
    read("entries.ts"),
    read("screens.ts"),
  ])) as [{ default: IGlossaryConfig }, IGlossary, { screens: readonly IScreenRecord[] }];
  const root = settings.root instanceof URL ? fileURLToPath(settings.root) : resolve(directory, settings.root);
  const config: IResolvedConfig = { scale: 2, fps: 20, screens: {}, ...settings, root };
  const [media, screens] = [join(directory, "site/media"), join(directory, "site/screens")];
  return { directory, config, glossary, shown, media, screens };
}

function slugOf(name: string): string {
  return name.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-");
}

function isBox(value: unknown): value is IBox {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.x === "number" &&
    Number.isFinite(candidate.x) &&
    typeof candidate.y === "number" &&
    Number.isFinite(candidate.y) &&
    typeof candidate.width === "number" &&
    candidate.width > 0 &&
    typeof candidate.height === "number" &&
    candidate.height > 0
  );
}

/** The codes of the parts to mark on a screen. A scene shows every part photographed from it, and those with a box. */
function codesOn({ scene, parts = {} }: IScreenConfig, { captures }: IResolvedConfig): string[] {
  if (!scene) return Array.isArray(parts) ? [...parts] : Object.keys(parts);
  const partMap = Array.isArray(parts) ? {} : parts;
  return Object.keys(captures).filter(
    (code) => (captures[code].scene === scene && Boolean(captures[code].target)) || Object.hasOwn(partMap, code),
  );
}

/** Problems that show without opening the application. */
function audit({ config, glossary }: ILoadedProject): string[] {
  const { entries, groups, retired = [], size } = glossary;
  const problems: string[] = [];
  const pixels = [size.width * config.scale, size.height * config.scale];
  if (pixels.some((value) => !Number.isInteger(value) || value % 4)) {
    problems.push(`size × scale must be multiples of 4, not ${pixels.join("×")}`);
  }
  const codes = new Set<string>();
  const names = new Set<string>();
  for (const { code, name = "", description, adjustments = [], clip } of entries) {
    const report = (message: string) => problems.push(`${code}: ${message}`);
    if (!/^[A-Z]\d{2}$/.test(code)) report("a code is a capital letter and two digits");
    else if (!groups[code[0]]) report(`no group is called ${code[0]}`);
    if (retired.includes(code)) report("this code is retired. Pick a new one");
    if (codes.has(code)) report("code used twice");
    if (name && names.has(name.toLowerCase())) report("name used twice");
    codes.add(code);
    names.add(name.toLowerCase());
    const validAdjustments =
      adjustments.length > 0 &&
      adjustments.every((row) => Array.isArray(row) && row.length === 2 && Boolean(row[0]) && Boolean(row[1]));
    if (!name || !description || !validAdjustments) {
      report("needs a name, a description and at least one adjustment");
    }
    const capture = config.captures[code];
    if (!capture) {
      report("no capture");
      continue;
    }
    if (Boolean(clip) !== Boolean(capture.seconds)) report("`clip` and `seconds` disagree");
    const { scene, produce } = capture;
    if (scene) {
      const [runner, sceneName] = scene.split("/");
      if (!config.scenes?.[runner] || !sceneName) {
        report(`scene ${scene} doesn't start with the name of a command in \`scenes\``);
      }
    } else if (!produce && !capture.target) {
      report("needs `target`, `scene` or `produce`");
    }
    if (capture.seconds && !produce && !scene && Boolean(capture.act) === Boolean(capture.frame)) {
      report("a clip needs either `act` or `frame`");
    }
  }
  for (const code of Object.keys(config.captures)) {
    if (!codes.has(code)) problems.push(`${code}: a capture without an entry`);
  }
  for (const [name, screen] of Object.entries(config.screens)) {
    const unknown = codesOn(screen, config).filter((code) => !config.captures[code]?.target && !screen.scene);
    if (unknown.length) problems.push(`${name}: ${unknown.join(" ")} can't be found on a page without a \`target\``);
    if (
      screen.scene &&
      screen.parts !== undefined &&
      (Array.isArray(screen.parts) || !Object.values(screen.parts).every(isBox))
    ) {
      problems.push(`${name}: on a scene, \`parts\` gives each code a box: { x, y, width, height }`);
    }
    const partKeys = screen.scene && screen.parts && !Array.isArray(screen.parts) ? Object.keys(screen.parts) : [];
    const strange = partKeys.filter((code) => !config.captures[code]);
    if (strange.length) problems.push(`${name}: ${strange.join(" ")} is no capture`);
    if (screen.scene && !config.scenes?.[screen.scene.split("/")[0]]) {
      problems.push(`${name}: scene ${screen.scene} doesn't start with the name of a command in \`scenes\``);
    }
  }
  problems.push(...auditSources(config));
  return problems;
}

async function auditMedia({ config, glossary, media }: ILoadedProject): Promise<string[]> {
  const { entries, size } = glossary;
  const problems: string[] = [];
  const expected = new Set(entries.flatMap(({ code, clip }) => [`${code}.webp`, ...(clip ? [`${code}.webm`] : [])]));
  const files = (await listMedia(media)).map((path) => basename(path));
  for (const name of expected) if (!files.includes(name)) problems.push(`${name}: missing`);
  await Promise.all(
    files.map(async (name) => {
      if (!expected.has(name)) {
        problems.push(`${name}: belongs to no entry. Delete it`);
        return;
      }
      try {
        const { width, height, frames } = await probe(join(media, name));
        if (width !== size.width * config.scale || height !== size.height * config.scale) {
          problems.push(`${name}: is ${width}×${height}`);
        }
        const code = basename(name, extname(name));
        const { seconds } = config.captures[code] ?? {};
        if (name.endsWith("webm") && seconds && Math.abs(frames - seconds * config.fps) > 1) {
          problems.push(`${name}: is ${frames / config.fps} seconds long`);
        }
      } catch (error) {
        problems.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }),
  );
  return problems.sort();
}

async function auditScreens({ config, glossary, shown, screens }: ILoadedProject): Promise<string[]> {
  const problems: string[] = [];
  const again = "Photograph its entries again";
  for (const [name, screen] of Object.entries(config.screens)) {
    const drawn = shown.find((candidate) => candidate.name === name);
    if (!drawn || !existsSync(join(screens, drawn.file))) {
      problems.push(`${name}: this screen was never photographed`);
      continue;
    }
    const marked = drawn.parts.map(({ code }) => code);
    const missing = codesOn(screen, config).filter((code) => !marked.includes(code));
    if (missing.length) problems.push(`${name}: doesn't mark ${missing.join(" ")} yet. ${again}`);
    const gone = marked.filter((code) => !glossary.entries.some((entry) => entry.code === code));
    if (gone.length) problems.push(`${name}: still marks ${gone.join(" ")}. ${again}`);
  }
  for (const { name } of shown) if (!config.screens[name]) problems.push(`${name}: not in \`screens\` any more`);
  return problems;
}

/** Whether a clip is recorded as it happens. Whatever `produce` runs may do so too. */
function isLive({ act, produce, seconds }: ICapture): boolean {
  return Boolean(act || (produce && seconds));
}

/** What to undo at once when somebody interrupts the script. */
const atInterrupt = new Set<() => void>([stopCommands]);
for (const name of ["SIGINT", "SIGTERM"] as const) {
  process.once(name, () => {
    for (const undo of atInterrupt) undo();
    process.exit(130);
  });
}

function answers(url: string): Promise<boolean> {
  return fetch(url, { signal: AbortSignal.timeout(2000) }).then(
    () => true,
    () => false,
  );
}

/** Start the application, or use the one that runs. Returns a function that stops what it started. */
async function serve({ url, serve: command, root }: IResolvedConfig, reuse?: boolean): Promise<() => Promise<void>> {
  if (!url) throw new SetupError("Set `url` in captures.ts to photograph web pages");
  if (await answers(url)) {
    if (!command || reuse) return async () => {};
    const advice = "Stop it, or pass --reuse if it is the version of the application to photograph";
    throw new SetupError(`Something already answers at ${url}. ${advice}`);
  }
  if (!command?.length) {
    throw new SetupError(`Nothing answers at ${url}. Start the application, or set \`serve\` in captures.ts`);
  }
  // A process group of its own, so that stopping it also stops what it started.
  const child = spawn(command[0], command.slice(1), { cwd: root, detached: true, stdio: ["ignore", "ignore", "pipe"] });
  let log = "";
  let ended = false;
  child.stderr?.on("data", (data: Buffer) => (log = (log + data.toString()).slice(-2000)));
  child.on("error", (error) => {
    ended = true;
    log += error.message;
  });
  child.on("exit", () => (ended = true));
  const signal = (name: NodeJS.Signals | 0): boolean => {
    if (!child.pid) return false;
    try {
      return process.kill(-child.pid, name);
    } catch {
      return false; // The whole group has ended.
    }
  };
  const end = () => {
    signal("SIGTERM");
  };
  atInterrupt.add(end);
  const stop = async () => {
    atInterrupt.delete(end);
    if (!child.pid) return;
    signal("SIGTERM");
    for (let i = 0; i < 50 && signal(0); i++) await wait(100);
    signal("SIGKILL");
  };
  for (let i = 0; i < 240 && !ended; i++) {
    if (await answers(url)) return stop;
    await wait(250);
  }
  const reason = ended ? "exited before anything answered" : "ran for a minute, but nothing answered";
  await stop();
  throw new SetupError(`\`${command.join(" ")}\` ${reason} at ${url}\n${log}`);
}

async function pool<T>(items: readonly T[], jobs: number, work: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  const worker = async () => {
    while (queue.length) {
      const next = queue.shift();
      if (next !== undefined) await work(next);
    }
  };
  await Promise.all(Array.from({ length: jobs }, worker));
}

const differ = "Its recordings differ from each other. Try again on a quieter machine, or draw it with `frame`";

/** Compare new media with the current ones. The change is Infinity when there are none. */
async function compare(code: string, { config, media }: ILoadedProject, directory: string): Promise<IChangeOutcome> {
  const { seconds, tolerance = seconds ? 0.002 : 0.0001 } = config.captures[code];
  const live = isLive(config.captures[code]);
  const names = seconds ? [`${code}.webm`, `${code}.webp`] : [`${code}.webp`];
  if (seconds && !(await moves(join(directory, names[0])))) throw new Error("Nothing moves in this clip");
  const files = names.map((name) => ({ from: join(directory, name), to: join(media, name) }));
  if (!files.every(({ to }) => existsSync(to))) {
    return { files, live, tolerance, change: Infinity, frame: 0, isChanged: true };
  }
  const measured = await difference(files[0].to, files[0].from, { live });
  let change = measured.change;
  // The poster of a live recording shifts with its timing, so there the clip decides for both.
  if (seconds && !live && change <= tolerance) {
    change = (await difference(files[1].to, files[1].from)).change;
  }
  return { files, live, tolerance, frame: measured.frame, change, isChanged: change > tolerance };
}

/** Photograph an entry, and a live recording again until two of them agree on a change. */
async function take(code: string, project: ILoadedProject, job: ICaptureJob): Promise<IChangeOutcome> {
  const changed: IChangeOutcome[] = [];
  let outcome: IChangeOutcome = { error: new Error("Capture did not run") };
  for (let left = isLive(project.config.captures[code]) ? 3 : 1; left; left--) {
    try {
      const directory = await mkdtemp(join(job.directory, `${code}-`));
      await record(code, { ...job, directory });
      outcome = await compare(code, project, directory);
    } catch (error) {
      outcome = { error: error instanceof Error ? error : new Error(String(error)) };
      continue;
    }
    if (!outcome.live || !outcome.isChanged || outcome.change === Infinity) return outcome;
    // On a busy machine an interaction can start late or stutter. A change that comes from the
    // application shows the same way twice.
    for (const { files } of changed) {
      if (!files?.[0] || !outcome.files?.[0]) continue;
      const { change } = await difference(files[0].from, outcome.files[0].from, { live: true });
      if (change <= (outcome.tolerance ?? 0)) return outcome;
    }
    changed.push(outcome);
    outcome = { error: new Error(differ) };
  }
  return outcome;
}

/** Photograph a whole screen and mark its parts. */
async function takeScreen(
  name: string,
  { config, shown, screens }: ILoadedProject,
  job: ICaptureJob,
): Promise<IChangeOutcome> {
  const screen = config.screens[name];
  const slug = slugOf(name);
  const file = `${slug}.webp`;
  try {
    const drawn: IScreenRecord = {
      name,
      file,
      ...(await photographScreen(screen, slug, codesOn(screen, config), job)),
    };
    const files = [{ from: join(job.directory, file), to: join(screens, file) }];
    const old = shown.find((candidate) => candidate.name === name);
    if (!old || !existsSync(files[0].to)) return { screen: drawn, files, frame: 0, change: Infinity, isChanged: true };
    const { change } = await difference(files[0].to, files[0].from);
    const isMoved = JSON.stringify(old) !== JSON.stringify(drawn);
    return {
      screen: drawn,
      files,
      frame: 0,
      change,
      isMoved,
      isChanged: isMoved || change > (screen.tolerance ?? 0.0001),
    };
  } catch (error) {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }
}

async function capture(
  codes: readonly string[],
  project: ILoadedProject,
  { jobs, reuse, directory }: { readonly jobs: number; readonly reuse?: boolean; readonly directory: string },
): Promise<Map<string, IChangeOutcome>> {
  const { config, glossary } = project;
  const names = Object.keys(config.screens).filter((name) =>
    codesOn(config.screens[name], config).some((code) => codes.includes(code)),
  );
  const wanted: readonly { readonly produce?: unknown; readonly scene?: string }[] = [
    ...codes.map((code) => config.captures[code]),
    ...names.map((name) => config.screens[name]),
  ];
  const usesPage = wanted.some(({ produce, scene }) => !produce && !scene);
  const scenes = await renderScenes(wanted, { config, directory }).catch((error: unknown) => {
    throw new SetupError(error instanceof Error ? error.message : String(error));
  });
  const stop = usesPage ? await serve(config, reuse) : async () => {};
  const outcomes = new Map<string, IChangeOutcome>();
  let browser: IPlaywrightBrowser | undefined;
  const report = (name: string, outcome: IChangeOutcome) => {
    outcomes.set(name, outcome);
    console.log(`${name}  ${describeChange(outcome)}`);
  };
  try {
    if (usesPage) browser = await launch(config.launch);
    const job: ICaptureJob = { browser, scenes, config, size: glossary.size, directory };
    // Other work would make live recordings stutter.
    const live = codes.filter((code) => isLive(config.captures[code]));
    const others = codes.filter((code) => !live.includes(code));
    const work = async (code: string) => report(code, await take(code, project, job));
    await pool(others, jobs, work);
    await pool(names, jobs, async (name) => report(name, await takeScreen(name, project, job)));
    await pool(live, 1, work);
  } finally {
    await browser?.close();
    await stop();
  }
  return outcomes;
}

/** Put new files in place, and record what the pictures and screens now show. */
async function store(
  outcomes: ReadonlyMap<string, IChangeOutcome>,
  project: ILoadedProject,
  { force, all }: Pick<IRefreshOptions, "force" | "all">,
): Promise<void> {
  const { directory, config, glossary, shown, media, screens } = project;
  await Promise.all([mkdir(media, { recursive: true }), mkdir(screens, { recursive: true })]);
  const done = [...outcomes].filter(([, { error }]) => !error);
  for (const [, { files, isChanged }] of done) {
    if (isChanged || force) for (const { from, to } of files ?? []) await rename(from, to);
  }
  const drawn = new Map(shown.map((screen) => [screen.name, screen]));
  for (const [name, { screen }] of done) if (screen) drawn.set(name, screen);
  const list = Object.keys(config.screens).flatMap((name) => {
    const found = drawn.get(name);
    return found ? [found] : [];
  });
  if (JSON.stringify(list) !== JSON.stringify(shown)) {
    const header =
      '// Written by refresh.ts from `screens` in captures.ts.\nimport type { IScreenRecord } from "./types";\n\n';
    await writeFile(
      join(directory, "screens.ts"),
      `${header}export const screens: readonly IScreenRecord[] = ${JSON.stringify(list, null, 2)};\n`,
    );
  }
  project.shown = list;
  for (const file of await readdir(screens)) {
    if (!list.some((screen) => screen.file === file)) await rm(join(screens, file));
  }
  const codes = done.filter(([, { screen }]) => !screen).map(([code]) => code);
  await writeSeen(directory, codes, config, { ...glossary, all: all && done.length === outcomes.size });
  await buildSite(directory);
}

function command(...args: readonly string[]): string {
  return ["bun", relative(process.cwd(), process.argv[1]), ...args].join(" ");
}

function buildCommand(directory: string): string {
  return ["bun", relative(process.cwd(), join(directory, "build.ts"))].join(" ");
}

async function refresh(codes: readonly string[], project: ILoadedProject, options: IRefreshOptions): Promise<number> {
  const { directory: home, glossary } = project;
  // Moving a file into place needs the same disk, which the system's temporary directory may not be on.
  const directory = await mkdtemp(join(options.check ? tmpdir() : home, ".glossary-"));
  const clean = () => rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
  atInterrupt.add(clean);
  try {
    await checkTools().catch((error: unknown) => {
      throw new SetupError(error instanceof Error ? error.message : String(error));
    });
    const outcomes = await capture(codes, project, { ...options, directory });
    const sheet = await writeSheet(join(home, "changes"), outcomes, glossary);
    if (sheet) console.log(`Compare them in ${relative(process.cwd(), sheet)}`);
    const results = [...outcomes.values()];
    if (!options.check) await store(outcomes, project, options);
    const failed = codes.filter((code) => Boolean(outcomes.get(code)?.error));
    if (failed.length) process.stderr.write(`Not replaced. Try again with: ${command(...failed)}\n`);
    if (results.some(({ error }) => Boolean(error))) return 1;
    return options.check && results.some(({ isChanged }) => Boolean(isChanged)) ? 1 : 0;
  } finally {
    atInterrupt.delete(clean);
    clean();
  }
}

function parse(args: readonly string[]) {
  try {
    return parseArgs({
      args: [...args],
      allowPositionals: true,
      options: {
        check: { type: "boolean" },
        offline: { type: "boolean" },
        accept: { type: "boolean" },
        force: { type: "boolean" },
        reuse: { type: "boolean" },
        jobs: { type: "string", default: "3" },
        dir: { type: "string", default: dirname(fileURLToPath(import.meta.url)) },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch (error) {
    throw new SetupError(error instanceof Error ? error.message : String(error));
  }
}

async function checkOffline(project: ILoadedProject): Promise<number> {
  const { directory, config, glossary } = project;
  const [mediaProblems, screenProblems, seen, siteProblems] = await Promise.all([
    auditMedia(project),
    auditScreens(project),
    auditSeen(directory, config, glossary),
    auditSite(directory),
  ]);
  const problems = [...mediaProblems, ...screenProblems, ...seen.problems, ...siteProblems];
  if (!problems.length) {
    console.log("Entries, captures, code and media agree.");
    return 0;
  }
  process.stderr.write(`${problems.join("\n")}\n`);
  if (seen.refresh) process.stderr.write(`Photograph again with: ${command(...seen.stale)}\n`);
  if (siteProblems.length) process.stderr.write(`Rebuild the page with: ${buildCommand(directory)}\n`);
  return 1;
}

async function main(args: readonly string[]): Promise<number> {
  const { values, positionals } = parse(args);
  if (values.help) {
    console.log(help);
    return 0;
  }
  const jobs = Number(values.jobs);
  if (!Number.isInteger(jobs) || jobs < 1) throw new SetupError("--jobs takes a whole number from 1");
  const project = await load(resolve(values.dir));
  const problems = audit(project);
  if (problems.length) {
    process.stderr.write(`${problems.join("\n")}\n`);
    return values.offline ? 1 : 2;
  }
  if (values.offline) return checkOffline(project);
  const available = Object.keys(project.config.captures);
  const chosen = [...new Set(positionals.map((code) => code.toUpperCase()))];
  const unknown = chosen.filter((code) => !available.includes(code));
  if (unknown.length) throw new SetupError(`Unknown code: ${unknown.join(", ")}`);
  if (values.accept) {
    if (!chosen.length) throw new SetupError("--accept needs the codes whose pictures you looked at");
    await writeSeen(project.directory, chosen, project.config, project.glossary);
    await buildSite(project.directory);
    return 0;
  }
  const all = !chosen.length;
  const status = await refresh(all ? available : chosen, project, { ...values, jobs, all });
  if (chosen.length || status) return status;
  // A full run also finds the files of removed entries.
  const left = [...(await auditMedia(project)), ...(values.check ? [] : await auditScreens(project))];
  if (left.length) process.stderr.write(`${left.join("\n")}\n`);
  return left.length ? 1 : 0;
}

main(Bun.argv.slice(2)).then(
  (status) => {
    process.exitCode = status;
  },
  (error: unknown) => {
    const message =
      error instanceof SetupError
        ? error.message
        : error instanceof Error
          ? (error.stack ?? error.message)
          : String(error);
    process.stderr.write(`${message}\n`);
    process.exitCode = 2;
  },
);
