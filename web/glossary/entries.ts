import type { IAppLink, IEntry, ISize } from "./types";

export const title = "Fetch Track Glossary";
export const intro = "Find the names and codes for the panels on the download screen.";
export const app: IAppLink = { name: "Fetch Track", href: "../" };
export const size: ISize = { width: 640, height: 360 };
export const groups: Readonly<Record<string, string>> = { P: "Panels" };
export const retired: readonly string[] = [];

export const entries: readonly IEntry[] = [
  {
    code: "P01",
    name: "Track and sources",
    description:
      "Enter a title or link and choose which providers to search. The two actions beneath the input start a download or list available versions.",
    adjustments: [["Sources", "YouTube and SoundCloud are selected initially. Bandcamp is available."]],
    keywords: "query URL search download versions",
  },
  {
    code: "P02",
    name: "Download options",
    description:
      "Set verification, tagging, recording confirmation, cache use, diagnostics, and the JavaScript runtime for this download.",
    adjustments: [["Bandwidth", "Verification starts with a 19 kHz minimum."]],
    keywords: "advanced settings fingerprint quality metadata",
  },
  {
    code: "P03",
    name: "Download destination",
    description: "Shows the server folder that receives completed audio files.",
    adjustments: [
      ["Folder", "The operator sets the path through the server environment. Open the path to copy it in full."],
    ],
    keywords: "mount music assistant output path",
  },
  {
    code: "P04",
    name: "Activity",
    description: "Shows jobs, progress, available versions, and the result of each download.",
    adjustments: [["State", "The panel starts empty and shows the most recent jobs first."]],
    keywords: "queue history progress candidates results",
  },
];
