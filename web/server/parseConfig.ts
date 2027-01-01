import { isAbsolute, resolve } from "node:path";
import { z } from "zod";
import { DEFAULT_FETCH_TRACK_BIN, DEFAULT_PORT } from "./constants.ts";
import type { IWebConfig } from "./types.ts";

function blankToUndefined(value: unknown): unknown {
  if (typeof value === "string" && value.trim() === "") return undefined;
  return value;
}

function blankPasswordToUndefined(value: unknown): unknown {
  if (value === "") return undefined;
  return value;
}

const portSchema = z.preprocess(
  (value) => (value === undefined || blankToUndefined(value) === undefined ? String(DEFAULT_PORT) : value),
  z
    .string()
    .trim()
    .regex(/^\d+$/, "PORT must be an integer from 1 to 65535")
    .transform((value) => Number(value))
    .refine((value) => value >= 1 && value <= 65535, "PORT must be an integer from 1 to 65535"),
);

const envSchema = z.object({
  FETCH_TRACK_OUTPUT_DIR: z
    .string()
    .trim()
    .min(1, "FETCH_TRACK_OUTPUT_DIR is required")
    .refine(isAbsolute, "FETCH_TRACK_OUTPUT_DIR must be an absolute path")
    .transform((value) => resolve(value)),
  FETCH_TRACK_BIN: z.preprocess(
    blankToUndefined,
    z
      .string()
      .trim()
      .min(1, "FETCH_TRACK_BIN must not be empty")
      .refine((value) => !value.includes("\0"), "FETCH_TRACK_BIN must not contain NUL")
      .default(DEFAULT_FETCH_TRACK_BIN),
  ),
  PORT: portSchema,
  FETCH_TRACK_WEB_PASSWORD: z.preprocess(blankPasswordToUndefined, z.string().optional()),
});

export function parseConfig(env: Record<string, string | undefined>): IWebConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue === undefined ? "" : issue.path.map(String).join(".");
    const message = issue === undefined ? "invalid configuration" : issue.message;
    throw new Error(path.length > 0 ? `${path}: ${message}` : message);
  }
  return {
    outputDirectory: parsed.data.FETCH_TRACK_OUTPUT_DIR,
    fetchTrackBin: parsed.data.FETCH_TRACK_BIN,
    port: parsed.data.PORT,
    password: parsed.data.FETCH_TRACK_WEB_PASSWORD,
  };
}
