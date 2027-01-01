export type Adjustment = readonly [term: string, meaning: string];

export interface IAppLink {
  readonly name: string;
  readonly href?: string;
}

export interface ISize {
  readonly width: number;
  readonly height: number;
}

export interface IBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface IEntry {
  readonly code: string;
  readonly name: string;
  readonly description: string;
  readonly adjustments: readonly Adjustment[];
  readonly keywords?: string;
  readonly clip?: boolean;
  readonly note?: string;
}

export interface IGlossary {
  readonly title: string;
  readonly intro: string;
  readonly app: IAppLink;
  readonly size: ISize;
  readonly groups: Readonly<Record<string, string>>;
  readonly retired?: readonly string[];
  readonly entries: readonly IEntry[];
}

export interface IScreenPart extends IBox {
  readonly code: string;
}

export interface IScreenRecord {
  readonly name: string;
  readonly file: string;
  readonly width: number;
  readonly height: number;
  readonly parts: readonly IScreenPart[];
}

export type SourceSpec = string | readonly string[];

export interface IPlaywrightLocator {
  waitFor(options?: { timeout?: number }): Promise<void>;
  scrollIntoViewIfNeeded(): Promise<void>;
  boundingBox(): Promise<IBox | null>;
}

export interface IPlaywrightPage {
  on(event: "pageerror", listener: (error: Error) => void): void;
  goto(url: string): Promise<{ ok(): boolean; status(): number } | null>;
  locator(selector: string): IPlaywrightLocator;
  screenshot(options?: Record<string, unknown>): Promise<Buffer>;
  evaluate<T, A = undefined>(pageFunction: (arg: A) => T, arg?: A): Promise<T>;
  waitForLoadState(state?: string, options?: { timeout?: number }): Promise<void>;
  waitForTimeout(timeout: number): Promise<void>;
  click(selector: string): Promise<void>;
  addStyleTag(options: { content?: string; path?: string; url?: string }): Promise<unknown>;
  route?(url: string | RegExp, handler: (...args: unknown[]) => unknown): Promise<void>;
}

export interface IPlaywrightContext {
  newPage(): Promise<IPlaywrightPage>;
  close(): Promise<void>;
}

export interface IPlaywrightBrowser {
  newContext(options?: Record<string, unknown>): Promise<IPlaywrightContext>;
  close(): Promise<void>;
}

export interface ICapture {
  readonly source: SourceSpec;
  readonly path?: string;
  readonly target?: string | IBox | "scene";
  readonly scene?: string;
  readonly padding?: number;
  readonly spotlight?: boolean;
  readonly viewport?: ISize;
  readonly context?: Record<string, unknown>;
  readonly background?: string;
  readonly quality?: number;
  readonly tolerance?: number;
  readonly seconds?: number;
  readonly poster?: number;
  readonly prepare?: (page: IPlaywrightPage) => Promise<void> | void;
  readonly act?: (page: IPlaywrightPage, target: IPlaywrightLocator) => Promise<void>;
  readonly frame?: (page: IPlaywrightPage, t: number, target: IPlaywrightLocator) => Promise<unknown> | unknown;
  readonly produce?: (directory: string) => Promise<string>;
}

export interface IScreenConfig {
  readonly path?: string;
  readonly scene?: string;
  readonly viewport?: ISize;
  readonly context?: Record<string, unknown>;
  readonly quality?: number;
  readonly tolerance?: number;
  readonly parts?: readonly string[] | Readonly<Record<string, IBox>>;
  readonly prepare?: (page: IPlaywrightPage) => Promise<void> | void;
}

export interface IGlossaryConfig {
  readonly url?: string;
  readonly serve?: readonly string[];
  readonly root: URL | string;
  readonly scenes?: Readonly<Record<string, readonly string[]>>;
  readonly scale?: number;
  readonly fps?: number;
  readonly idle?: number;
  readonly quality?: number;
  readonly viewport?: ISize;
  readonly context?: Record<string, unknown>;
  readonly launch?: Record<string, unknown>;
  readonly shared?: SourceSpec;
  readonly screens?: Readonly<Record<string, IScreenConfig>>;
  readonly setup?: (page: IPlaywrightPage) => Promise<void> | void;
  readonly captures: Readonly<Record<string, ICapture>>;
}

export interface IResolvedConfig extends Omit<IGlossaryConfig, "root" | "scale" | "fps" | "screens"> {
  readonly root: string;
  readonly scale: number;
  readonly fps: number;
  readonly screens: Readonly<Record<string, IScreenConfig>>;
}

export interface ISceneManifestItem {
  readonly name: string;
  readonly path: string;
  readonly width: number;
  readonly height: number;
  readonly logical_width: number;
  readonly logical_height: number;
  readonly scale: number;
  readonly target?: IBox;
}

export interface IRenderedScene extends ISceneManifestItem {
  readonly frames: string;
}

export interface IMediaFilePair {
  readonly from: string;
  readonly to: string;
}

export interface IChangeOutcome {
  readonly error?: Error;
  readonly files?: readonly IMediaFilePair[];
  readonly change?: number;
  readonly frame?: number;
  readonly live?: boolean;
  readonly tolerance?: number;
  readonly isChanged?: boolean;
  readonly isMoved?: boolean;
  readonly screen?: IScreenRecord;
}
