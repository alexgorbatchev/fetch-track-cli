// A classic script in the head, so a saved choice applies before the first paint.
const key = "glossary-theme";
const root = document.documentElement;

// Give the browser's own bars the color of the page.
function paint(): void {
  const meta = document.querySelector<HTMLMetaElement>("meta[name=theme-color]");
  if (meta) meta.content = getComputedStyle(root).backgroundColor;
}

function apply(saved: string | null): void {
  const theme = saved === "light" || saved === "dark" ? saved : "system";
  if (theme === "system") delete root.dataset.theme;
  else root.dataset.theme = theme;
  const select = document.getElementById("theme") as HTMLSelectElement | null;
  if (!select) return;
  select.value = theme;
  paint();
}

function read(): string | null {
  // Browsers that block site data throw here. The choice then lasts until the page closes.
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

let current = read();
apply(current);
document.addEventListener("DOMContentLoaded", () => {
  apply(current);
  const unserved = document.getElementById("unserved");
  if (location.protocol === "file:" && unserved) unserved.hidden = false;
  const select = document.getElementById("theme") as HTMLSelectElement | null;
  if (!select) return;
  select.onchange = (event) => {
    current = (event.target as HTMLSelectElement).value;
    apply(current);
    try {
      if (current === "system") localStorage.removeItem(key);
      else localStorage.setItem(key, current);
    } catch {
      /* see read() */
    }
  };
});
addEventListener("load", paint);
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", paint);
addEventListener("storage", (event) => {
  const storageEvent = event as StorageEvent;
  if (storageEvent.key === key || storageEvent.key === null) {
    current = read();
    apply(current);
  }
});
