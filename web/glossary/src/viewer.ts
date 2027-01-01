import type { IEntry } from "../types";

export interface IViewerOptions {
  readonly list: () => readonly IEntry[];
  readonly onOpen: (isOpen: boolean) => void;
}

export interface IViewer {
  open(entry: IEntry): void;
}

// Shows a picture or clip at its full size, and steps through the entries listed on the page.
export function viewer({ list, onOpen }: IViewerOptions): IViewer {
  const dialog = document.getElementById("viewer") as HTMLDialogElement;
  const heading = dialog.querySelector("h2") as HTMLElement;
  const figure = dialog.querySelector("figure") as HTMLElement;
  let current: IEntry | undefined;

  function show(entry: IEntry): void {
    current = entry;
    const { code, name, clip } = entry;
    const codeElement = heading.querySelector("strong");
    const nameElement = heading.querySelector("span");
    if (codeElement) codeElement.textContent = code;
    if (nameElement) nameElement.textContent = name;
    if (clip) {
      const video = document.createElement("video");
      Object.assign(video, { muted: true, loop: true, autoplay: true, controls: true, playsInline: true });
      video.poster = `media/${code}.webp`;
      video.src = `media/${code}.webm`;
      figure.replaceChildren(video);
    } else {
      const image = document.createElement("img");
      image.src = `media/${code}.webp`;
      image.alt = name;
      figure.replaceChildren(image);
    }
  }

  function step(by: number): void {
    const entries = list();
    if (!entries.length || !current) return;
    show(entries[(entries.indexOf(current) + by + entries.length) % entries.length]);
  }

  const previous = document.getElementById("previous");
  const next = document.getElementById("next");
  const close = document.getElementById("close");
  if (previous) previous.onclick = () => step(-1);
  if (next) next.onclick = () => step(1);
  if (close) close.onclick = () => dialog.close();
  figure.onclick = (event) => {
    if (event.target === figure) dialog.close();
  };
  dialog.onkeydown = (event) => {
    // The arrow keys also seek in a focused clip.
    if (event.target instanceof Element && event.target.closest("video")) return;
    if (event.key === "ArrowLeft") step(-1);
    else if (event.key === "ArrowRight") step(1);
  };
  dialog.onclose = () => {
    figure.replaceChildren();
    onOpen(false);
  };

  return {
    open(entry) {
      show(entry);
      dialog.showModal();
      onOpen(true);
    },
  };
}
