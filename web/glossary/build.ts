#!/usr/bin/env bun
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

interface IBundleSpec {
  readonly entry: string;
  readonly output: string;
  readonly format: "esm" | "iife";
}

const BUNDLES: readonly IBundleSpec[] = [
  { entry: "src/theme.ts", output: "site/theme.js", format: "iife" },
  { entry: "src/glossary.ts", output: "site/glossary.js", format: "esm" },
];

async function compileBundle(directory: string, spec: IBundleSpec): Promise<Uint8Array> {
  const result = await Bun.build({
    entrypoints: [join(directory, spec.entry)],
    format: spec.format,
    target: "browser",
    minify: false,
  });
  if (!result.success) {
    const messages = result.logs.map((log) => log.message).join("\n");
    throw new Error(`Failed to build ${spec.entry}:\n${messages}`);
  }
  const artifact = result.outputs[0];
  if (!artifact) throw new Error(`Build of ${spec.entry} produced no output`);
  return new Uint8Array(await artifact.arrayBuffer());
}

/** Build the browser bundles in `site/` from `src/`, `entries.ts`, and `screens.ts`. */
export async function buildSite(directory: string): Promise<void> {
  await mkdir(join(directory, "site"), { recursive: true });
  for (const spec of BUNDLES) {
    const content = await compileBundle(directory, spec);
    await writeFile(join(directory, spec.output), content);
  }
}

/** Return site bundles that are missing or out of date with their TypeScript sources. */
export async function auditSite(directory: string): Promise<string[]> {
  const problems: string[] = [];
  for (const spec of BUNDLES) {
    const target = join(directory, spec.output);
    const expected = await compileBundle(directory, spec);
    if (!existsSync(target)) {
      problems.push(`${spec.output}: missing`);
      continue;
    }
    const actual = new Uint8Array(await readFile(target));
    if (actual.length !== expected.length || !actual.every((byte, index) => byte === expected[index])) {
      problems.push(`${spec.output}: out of date with its TypeScript sources`);
    }
  }
  return problems;
}

if (import.meta.main) {
  const { values } = parseArgs({
    args: Bun.argv.slice(2),
    options: {
      dir: { type: "string", default: dirname(fileURLToPath(import.meta.url)) },
      check: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help) {
    console.log(
      "Build site/glossary.js and site/theme.js from TypeScript.\n\nUsage: bun build.ts [--dir PATH] [--check]",
    );
    process.exit(0);
  }
  const target = resolve(values.dir);
  if (values.check) {
    const problems = await auditSite(target);
    if (problems.length) {
      process.stderr.write(`${problems.join("\n")}\n`);
      process.exit(1);
    }
    process.exit(0);
  }
  await buildSite(target);
}
