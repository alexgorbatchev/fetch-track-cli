import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { run, writeClip, writePoster, writeStill } from "./media";
import type {
  IBox,
  ICapture,
  IPlaywrightBrowser,
  IPlaywrightLocator,
  IPlaywrightPage,
  IRenderedScene,
  IResolvedConfig,
  ISceneManifestItem,
  IScreenConfig,
  IScreenPart,
  ISize,
} from "./types";

interface IPlaywrightModule {
  readonly chromium?: { launch(options?: Record<string, unknown>): Promise<IPlaywrightBrowser> };
  readonly default?: {
    readonly chromium?: { launch(options?: Record<string, unknown>): Promise<IPlaywrightBrowser> };
  };
}

export interface ICaptureJob {
  readonly browser?: IPlaywrightBrowser;
  readonly scenes: ReadonlyMap<string, IRenderedScene>;
  readonly config: IResolvedConfig;
  readonly size: ISize;
  readonly directory: string;
}

interface IShot<T> {
  readonly at: number;
  readonly picture: T;
}

interface IEncodeInput {
  still?: string;
  source?: string;
  frames?: Iterable<Uint8Array> | AsyncIterable<Uint8Array>;
  crop?: IBox;
  spotlight?: IBox;
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;
}

/** Open Chromium with whichever Playwright package the project has installed. */
export async function launch(options: Record<string, unknown> = {}): Promise<IPlaywrightBrowser> {
  for (const name of ["playwright", "@playwright/test", "playwright-core"]) {
    let found: IPlaywrightModule;
    try {
      found = (await import(name)) as IPlaywrightModule;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (errorCode(error) === "ERR_MODULE_NOT_FOUND" && message.includes(name)) continue;
      throw error;
    }
    const chromium = found.chromium ?? found.default?.chromium;
    if (!chromium) continue;
    return chromium.launch(options);
  }
  throw new Error("Playwright is not installed. Add it to the project, then install its Chromium.");
}

/**
 * The part of a window to show: the usual frame centred on the target, or a larger one of the
 * same shape when the target doesn't fit. Never more than the window, which may be a phone's.
 */
export function region(box: IBox, size: ISize, viewport: ISize, padding = 16): IBox {
  if (box.width > viewport.width || box.height > viewport.height) {
    const needed = `${Math.ceil(box.width)}×${Math.ceil(box.height)}`;
    throw new Error(`The target is ${needed}, larger than its window. Raise \`viewport\` or pick a smaller target.`);
  }
  const aspect = size.width / size.height;
  const room = Math.min(size.width, viewport.width);
  const wanted = Math.max(room, box.width + 2 * padding, (box.height + 2 * padding) * aspect);
  const width = Math.min(wanted, viewport.width);
  const height = Math.min(Math.max(width / aspect, box.height + 2 * padding), viewport.height);
  const clamp = (value: number, limit: number) => Math.min(Math.max(value, 0), limit);
  return {
    x: clamp(box.x + box.width / 2 - width / 2, viewport.width - width),
    y: clamp(box.y + box.height / 2 - height / 2, viewport.height - height),
    width,
    height,
  };
}

/** A box with some air around it, so that an outline doesn't touch what it marks. */
function loosen({ x, y, width, height }: IBox, windowSize: ISize, gap = 8): IBox {
  const [left, top] = [Math.max(x - gap, 0), Math.max(y - gap, 0)];
  const [right, bottom] = [Math.min(x + width + gap, windowSize.width), Math.min(y + height + gap, windowSize.height)];
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** A box of the window in pixels of a picture that starts at `origin`. */
function place(box: IBox, origin: { readonly x: number; readonly y: number }, scale: number): IBox {
  const [x, y] = [Math.round((box.x - origin.x) * scale), Math.round((box.y - origin.y) * scale)];
  return { x, y, width: Math.round(box.width * scale), height: Math.round(box.height * scale) };
}

// Wait for fonts, images and entrance animations by comparing pictures.
async function settled(page: IPlaywrightPage, options: Record<string, unknown>): Promise<Buffer> {
  let previous: Buffer | undefined;
  for (let i = 0; i < 25; i++) {
    const picture = await page.screenshot(options);
    if (previous?.equals(picture)) return picture;
    previous = picture;
    await wait(100);
  }
  throw new Error("The picture never stopped changing. Freeze what moves in `prepare`, or record a clip.");
}

/** Turn pictures taken at uneven times into evenly spaced frames. */
export function resample<T>(shots: readonly IShot<T>[], seconds: number, fps: number): T[] {
  let index = 0;
  return Array.from({ length: Math.round(seconds * fps) }, (_, i) => {
    while (index + 1 < shots.length && shots[index + 1].at <= i / fps) index++;
    return shots[index].picture;
  });
}

// Take pictures as fast as the browser allows while the interaction runs.
async function perform(
  page: IPlaywrightPage,
  target: IPlaywrightLocator,
  capture: ICapture,
  options: Record<string, unknown>,
): Promise<IShot<Buffer>[]> {
  const { act, seconds = 0 } = capture;
  if (!act) throw new Error("A live capture requires `act`");
  const shots: IShot<Buffer>[] = [{ at: 0, picture: await page.screenshot(options) }];
  const start = performance.now();
  let failure: unknown;
  let finished = false;
  const acting = act(page, target).then(
    () => {
      finished = true;
    },
    (error: unknown) => {
      failure = error;
    },
  );
  for (let at = 0; at < seconds && !failure; at = (performance.now() - start) / 1000) {
    shots.push({ at, picture: await page.screenshot(options) });
  }
  if (!failure && !finished) {
    throw new Error(`\`act\` was still running after ${seconds} seconds. Raise \`seconds\` or shorten it.`);
  }
  await acting;
  if (failure) throw failure;
  return shots;
}

async function* draw(
  page: IPlaywrightPage,
  target: IPlaywrightLocator,
  capture: ICapture,
  fps: number,
  options: Record<string, unknown>,
): AsyncGenerator<Buffer> {
  const { frame, seconds = 0 } = capture;
  if (!frame) throw new Error("A stepped capture requires `frame`");
  const total = Math.round(seconds * fps);
  for (let i = 0; i < total; i++) {
    await frame(page, i / total, target);
    yield await page.screenshot(options);
  }
}

async function encode(
  { still, crop, spotlight, ...clip }: IEncodeInput,
  code: string,
  job: ICaptureJob,
): Promise<void> {
  const { config, size, directory } = job;
  const { fps, scale, captures } = config;
  const { background, seconds, poster: at = 0.75, quality = config.quality } = captures[code];
  const pixels = { width: size.width * scale, height: size.height * scale };
  const picture = { pixels, crop, spotlight, background, quality };
  const poster = join(directory, `${code}.webp`);
  if (!seconds) {
    if (!still) throw new Error(`Capture ${code} produced no still image`);
    return writeStill(still, poster, picture);
  }
  const movie = join(directory, `${code}.webm`);
  await writeClip(clip, movie, { ...picture, seconds, fps });
  await writePoster(movie, poster, { pixels, quality, at, seconds, fps });
}

interface IPageTarget {
  readonly path?: string;
  readonly viewport?: ISize;
  readonly context?: Record<string, unknown>;
  readonly seconds?: number;
  readonly prepare?: (page: IPlaywrightPage) => Promise<void> | void;
}

/** Open the page a capture describes, do the work there, and close it. */
async function visit<T>(
  capture: IPageTarget,
  { browser, config }: ICaptureJob,
  work: (page: IPlaywrightPage, viewport: ISize) => Promise<T>,
): Promise<T> {
  if (!browser) throw new Error("Browser was not launched for page capture");
  const viewport = capture.viewport ?? config.viewport ?? { width: 1280, height: 800 };
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: config.scale,
    colorScheme: "light",
    locale: "en-US",
    timezoneId: "UTC",
    reducedMotion: capture.seconds ? "no-preference" : "reduce",
    ...config.context,
    ...capture.context,
  });
  try {
    const page = await context.newPage();
    const problems: string[] = [];
    page.on("pageerror", (error) => problems.push(error.message));
    await config.setup?.(page);
    const url = new URL(capture.path ?? "/", config.url).href;
    const response = await page.goto(url);
    if (response && !response.ok()) throw new Error(`${url} answered ${response.status()}`);
    await capture.prepare?.(page);
    const result = await work(page, viewport);
    if (problems.length) throw new Error(`The page reported an error: ${problems[0]}`);
    return result;
  } finally {
    await context.close();
  }
}

/** Wait for a part of the page to show, and for the fonts and images around it. */
async function find(
  page: IPlaywrightPage,
  selector: string,
  { idle = 5000 }: IResolvedConfig,
): Promise<IPlaywrightLocator> {
  const target = page.locator(selector);
  await target.waitFor({ timeout: 10_000 }).catch((error: unknown) => {
    if (error instanceof Error && error.name === "TimeoutError") {
      throw new Error(`Nothing visible matched \`${selector}\` within 10 seconds`);
    }
    throw error;
  });
  await page.evaluate(() => document.fonts.ready);
  // Late images would otherwise pop in after the picture looks settled. Pages that keep polling
  // never go quiet, so don't wait for long.
  await page.waitForLoadState("networkidle", { timeout: idle }).catch(() => {});
  return target;
}

async function photograph(code: string, job: ICaptureJob): Promise<void> {
  const { config, size, directory } = job;
  const capture = config.captures[code];
  if (typeof capture.target !== "string" || capture.target === "scene") {
    throw new Error(`${code}: page capture needs a CSS selector in \`target\``);
  }
  const selector = capture.target;
  await visit(capture, job, async (page, viewport) => {
    const target = await find(page, selector, config);
    await target.scrollIntoViewIfNeeded();
    const box = await target.boundingBox();
    if (!box) throw new Error(`Target \`${selector}\` has no layout box`);
    const clip = region(box, size, viewport, capture.padding);
    const moving = { clip, animations: "allow", caret: "initial" };
    const result: IEncodeInput = {
      spotlight: capture.spotlight ? place(loosen(box, viewport), clip, config.scale) : undefined,
    };
    if (!capture.seconds) {
      result.still = join(directory, `${code}.png`);
      await writeFile(result.still, await settled(page, { clip, animations: "disabled" }));
    } else if (capture.frame) {
      result.frames = draw(page, target, capture, config.fps, moving);
    } else {
      result.frames = resample(await perform(page, target, capture, moving), capture.seconds, config.fps);
    }
    // Frames are drawn while they are encoded, so finish before the page closes.
    await encode(result, code, job);
  });
}

/**
 * Render the scenes of native applications, one run for each command in `config.scenes`.
 * Returns what `gpui-screenshots` reports about each picture, keyed by `runner/scene`.
 */
export async function renderScenes(
  captures: readonly { readonly scene?: string }[],
  { config, directory }: { readonly config: IResolvedConfig; readonly directory: string },
): Promise<Map<string, IRenderedScene>> {
  const wanted = new Map<string, Set<string>>();
  for (const { scene } of captures) {
    if (!scene) continue;
    const [runner, name] = scene.split("/");
    const set = wanted.get(runner) ?? new Set<string>();
    set.add(name);
    wanted.set(runner, set);
  }
  const scenes = new Map<string, IRenderedScene>();
  for (const [runner, names] of wanted) {
    const runnerCommand = config.scenes?.[runner];
    if (!runnerCommand?.length) throw new Error(`No scene command named \`${runner}\` in \`scenes\``);
    const [command, ...args] = runnerCommand;
    const output = await mkdtemp(join(directory, `${runner}-`));
    const frames = join(output, "frames");
    process.stderr.write(`Rendering ${names.size} ${runner} scene(s). The first run also compiles the application.\n`);
    await run(command, [...args, "capture", output, ...names, "--manifest"], {
      cwd: config.root,
      env: { ...process.env, GLOSSARY_FRAMES: frames, GLOSSARY_FPS: String(config.fps) },
    });
    const manifest = JSON.parse(await readFile(join(output, "manifest.json"), "utf8")) as readonly ISceneManifestItem[];
    for (const picture of manifest) {
      scenes.set(`${runner}/${picture.name}`, { ...picture, frames: join(frames, picture.name) });
    }
  }
  return scenes;
}

/** The picture of a scene, and the box in it that a capture shows. */
function rendered(name: string, { scenes }: ICaptureJob): IRenderedScene {
  const picture = scenes.get(name);
  if (!picture) throw new Error(`The command rendered no scene called ${name.split("/")[1]}`);
  return picture;
}

/** A capture's box. With `target: "scene"` the application measured it in its real view. */
function boxOf(code: string, job: ICaptureJob): IBox | undefined {
  const { scene, target } = job.config.captures[code];
  if (target === undefined) return undefined;
  if (target !== "scene") {
    if (typeof target === "string") throw new Error(`${code}: scene capture target must be a box or "scene"`);
    return target;
  }
  if (!scene) throw new Error(`${code}: target "scene" requires \`scene\``);
  const box = rendered(scene, job).target;
  if (!box) throw new Error(`Scene ${scene} reported no box. Let it report one, or write it in captures.ts`);
  return box;
}

async function useScene(code: string, job: ICaptureJob): Promise<void> {
  const { scene, padding, spotlight, seconds } = job.config.captures[code];
  if (!scene) throw new Error(`${code}: missing \`scene\``);
  const { path, scale, logical_width: width, logical_height: height, frames } = rendered(scene, job);
  const target = boxOf(code, job);
  const result: IEncodeInput = { still: path };
  if (target) {
    const shown = region(target, job.size, { width, height }, padding);
    result.crop = place(shown, { x: 0, y: 0 }, scale);
    result.spotlight = spotlight ? place(loosen(target, { width, height }), shown, scale) : undefined;
  }
  if (seconds) {
    const names = (await readdir(frames).catch(() => [] as string[])).filter((name) => name.endsWith(".png")).sort();
    if (!names.length) throw new Error(`The scene saved no pictures in $GLOSSARY_FRAMES/${scene.split("/")[1]}`);
    const shots = names.map((name, i) => ({ at: (i * seconds) / names.length, picture: join(frames, name) }));
    result.frames = (async function* () {
      for (const file of resample(shots, seconds, job.config.fps)) yield await readFile(file);
    })();
  }
  return encode(result, code, job);
}

/** Write CODE.webp, and CODE.webm for a clip, into `job.directory`. */
export async function record(code: string, job: ICaptureJob): Promise<void> {
  const { produce, scene } = job.config.captures[code];
  if (scene) return useScene(code, job);
  if (!produce) return photograph(code, job);
  const path = await produce(await mkdtemp(join(job.directory, `${code}-`)));
  return encode({ still: path, source: path }, code, job);
}

/**
 * Photograph a whole window as SLUG.webp and measure the parts on it, in the window's own pixels.
 * `codes` are the parts to look for.
 */
export async function photographScreen(
  screen: IScreenConfig,
  slug: string,
  codes: readonly string[],
  job: ICaptureJob,
): Promise<{ readonly width: number; readonly height: number; readonly parts: readonly IScreenPart[] }> {
  const { config, directory } = job;
  const target = join(directory, `${slug}.webp`);
  const pixels = ({ width, height }: ISize, scale: number) => ({ width: width * scale, height: height * scale });
  if (screen.scene) {
    const picture = rendered(screen.scene, job);
    const size = { width: picture.logical_width, height: picture.logical_height };
    const partBoxes =
      screen.parts && !Array.isArray(screen.parts) ? (screen.parts as Readonly<Record<string, IBox>>) : undefined;
    const parts: IScreenPart[] = codes.map((code) => {
      const box = partBoxes?.[code] ?? boxOf(code, job);
      if (!box) throw new Error(`${code}: missing box on screen ${screen.scene}`);
      return { code, ...box };
    });
    await writeStill(picture.path, target, { pixels: pixels(size, picture.scale), quality: screen.quality });
    return { ...size, parts };
  }
  return visit(screen, job, async (page, size) => {
    const parts: IScreenPart[] = [];
    for (const code of codes) {
      const selector = config.captures[code].target;
      if (typeof selector !== "string" || selector === "scene") {
        throw new Error(`${code}: page screen requires a CSS selector in \`target\``);
      }
      const box = await (await find(page, selector, config)).boundingBox();
      if (!box) throw new Error(`${code}: target \`${selector}\` has no layout box`);
      const [left, top] = [Math.max(box.x, 0), Math.max(box.y, 0)];
      const [right, bottom] = [Math.min(box.x + box.width, size.width), Math.min(box.y + box.height, size.height)];
      if (right - left < 1 || bottom - top < 1) throw new Error(`${code} is outside this window`);
      parts.push({
        code,
        x: Math.round(left),
        y: Math.round(top),
        width: Math.round(right - left),
        height: Math.round(bottom - top),
      });
    }
    const still = join(directory, `${slug}.png`);
    await writeFile(still, await settled(page, { animations: "disabled" }));
    await writeStill(still, target, { pixels: pixels(size, config.scale), quality: screen.quality });
    return { ...size, parts };
  });
}
