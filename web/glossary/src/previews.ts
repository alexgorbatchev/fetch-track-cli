interface IPreviewItem {
  readonly name: string;
  readonly source: string;
  readonly toggle: HTMLButtonElement;
  readonly video: HTMLVideoElement;
  enabled: boolean;
  visible: boolean;
}

export interface IPreviewController {
  add(card: Element, source: string, name: string, enabled: boolean): void;
  visible(card: Element, visible: boolean): void;
  hide(value: boolean): void;
  all(enabled: boolean): void;
}

// Play only the clips on screen, and remember which ones were paused by hand.
export function previews(onChange: (enabled: boolean) => void): IPreviewController {
  const items = new Map<Element, IPreviewItem>();
  let hidden = false;

  function update(item: IPreviewItem): void {
    const { video, toggle, name } = item;
    const play = item.enabled && item.visible && !hidden;
    toggle.classList.toggle("playing", play);
    toggle.setAttribute("aria-label", `${play ? "Pause " : "Play "}${name}`);
    toggle.querySelector("use")?.setAttribute("href", play ? "#pause" : "#play");
    if (play) {
      if (video.error) video.load();
      if (!video.src) video.src = item.source;
      video.play().catch((error: unknown) => {
        // Pausing or scrolling away interrupts play(). Anything else is a refusal or a broken file.
        if (error instanceof Error && error.name === "AbortError") return;
        item.enabled = false;
        update(item);
        changed();
      });
      return;
    }
    video.pause();
    if (!item.visible && video.src) {
      // Browsers limit how many clips can be decoded at once.
      video.removeAttribute("src");
      video.load();
    }
  }

  function changed(): void {
    onChange([...items.values()].some((item) => item.enabled));
  }

  return {
    add(card, source, name, enabled) {
      const toggle = card.querySelector<HTMLButtonElement>(".toggle");
      const video = card.querySelector<HTMLVideoElement>("video");
      if (!toggle || !video) return;
      const item: IPreviewItem = { name, source, toggle, video, enabled, visible: false };
      items.set(card, item);
      toggle.onclick = () => {
        item.enabled = !item.enabled;
        update(item);
        changed();
      };
      update(item);
    },
    visible(card, visible) {
      const item = items.get(card);
      if (!item) return;
      item.visible = visible;
      update(item);
    },
    hide(value) {
      hidden = value;
      for (const item of items.values()) if (item.visible) update(item);
    },
    all(enabled) {
      for (const item of items.values()) {
        item.enabled = enabled;
        update(item);
      }
      changed();
    },
  };
}
