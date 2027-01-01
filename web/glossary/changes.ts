import { existsSync } from "node:fs";
import { copyFile, mkdir, rm, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { writeDifference } from "./media";
import type { IChangeOutcome, IEntry, IGlossary } from "./types";

/** One outcome as a line for the terminal. */
export function describeChange({ error, change, isChanged, isMoved }: IChangeOutcome): string {
  if (error) {
    // The reason is in the first line, and for a command also at the end of what it printed.
    const [first, ...rest] = error.message.trim().split("\n");
    return [`failed   ${first}`, ...rest.slice(-6).map((line) => `       ${line}`)].join("\n");
  }
  if (change === Infinity) return "new";
  if (!isChanged) return "same";
  return `changed  ${(100 * (change ?? 0)).toFixed(2)}% of pixels${isMoved ? ", and its parts moved" : ""}`;
}

function escapeHtml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
}

const style = `
:root { color-scheme: light dark; font: 15px/1.5 system-ui, sans-serif }
body { max-width: 1800px; margin: 24px auto; padding: 0 20px }
section { border-top: 1px solid #8886; padding: 20px 0 }
h1, h2 { font-size: 20px; margin: 0 } h2 small { color: GrayText; font-weight: 400 }
p, dl { max-width: 80ch; margin: 6px 0 } dt { font-weight: 600 } dt, dd { display: inline; margin: 0 6px 0 0 }
.row { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; margin-top: 12px }
figure { margin: 0 } img, video { width: 100%; border: 1px solid #8886 } figcaption { color: GrayText }
@media (max-width: 800px) { .row { grid-template-columns: 1fr } }`;

function picture(label: string, file: string): string {
  const isClip = file.endsWith(".webm");
  const media = isClip ? `<video src="${file}" muted loop autoplay controls></video>` : `<img src="${file}" alt="" />`;
  return `<figure>${media}<figcaption>${label}</figcaption></figure>`;
}

function describeEntry({ description, adjustments }: IEntry): string {
  const rows = adjustments.map(
    ([term, meaning]) => `<div><dt>${escapeHtml(term)}</dt><dd>${escapeHtml(meaning)}</dd></div>`,
  );
  return `<p>${escapeHtml(description)}</p><dl>${rows.join("")}</dl>`;
}

/**
 * Write a page that shows everything new or changed: old, new, and what differs, beside the text
 * that must still describe it. Returns its path, or nothing when there is nothing to compare.
 */
export async function writeSheet(
  directory: string,
  outcomes: ReadonlyMap<string, IChangeOutcome>,
  { entries }: Pick<IGlossary, "entries">,
): Promise<string | undefined> {
  await rm(directory, { recursive: true, force: true });
  const changed = [...outcomes].filter(([, { error, isChanged }]) => !error && isChanged);
  if (!changed.length) return undefined;
  await mkdir(directory, { recursive: true });
  const sections: string[] = [];
  for (const [name, { files, change, frame, live, ...outcome }] of changed) {
    const primary = files?.[0];
    if (!primary) continue;
    const { from, to } = primary;
    const extension = extname(from).slice(1);
    const stem = basename(from, extname(from));
    const [before, after, diff] = [`${stem}-old.${extension}`, `${stem}-new.${extension}`, `${stem}-difference.webp`];
    const pictures: string[] = [];
    if (existsSync(to)) {
      await copyFile(to, join(directory, before));
      pictures.push(picture("Before", before));
    }
    await copyFile(from, join(directory, after));
    pictures.push(picture("After", after));
    const isComparable =
      change !== Infinity &&
      (await writeDifference(to, from, join(directory, diff), { frame, live }).catch(() => false));
    if (isComparable) {
      pictures.push(picture(extension === "webm" ? "Different in red, where most differs" : "Different in red", diff));
    }
    const entry = entries.find(({ code }) => code === name);
    const title = entry ? `${name} ${entry.name}` : name;
    const state = describeChange({ change, isChanged: true, ...outcome });
    const heading = `<h2>${escapeHtml(title)} <small>${state}</small></h2>`;
    sections.push(
      `<section>${heading}${entry ? describeEntry(entry) : ""}<div class="row">${pictures.join("")}</div></section>`,
    );
  }
  const path = join(directory, "index.html");
  const head = `<!doctype html><html lang="en"><meta charset="utf-8" /><title>Glossary changes</title><style>${style}</style>`;
  await writeFile(path, `${head}<h1>Glossary changes</h1>${sections.join("\n")}</html>\n`);
  return path;
}
