(() => {
  // glossary/src/theme.ts
  var key = "glossary-theme";
  var root = document.documentElement;
  function paint() {
    const meta = document.querySelector("meta[name=theme-color]");
    if (meta)
      meta.content = getComputedStyle(root).backgroundColor;
  }
  function apply(saved) {
    const theme = saved === "light" || saved === "dark" ? saved : "system";
    if (theme === "system")
      delete root.dataset.theme;
    else
      root.dataset.theme = theme;
    const select = document.getElementById("theme");
    if (!select)
      return;
    select.value = theme;
    paint();
  }
  function read() {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }
  var current = read();
  apply(current);
  document.addEventListener("DOMContentLoaded", () => {
    apply(current);
    const unserved = document.getElementById("unserved");
    if (location.protocol === "file:" && unserved)
      unserved.hidden = false;
    const select = document.getElementById("theme");
    if (!select)
      return;
    select.onchange = (event) => {
      current = event.target.value;
      apply(current);
      try {
        if (current === "system")
          localStorage.removeItem(key);
        else
          localStorage.setItem(key, current);
      } catch {}
    };
  });
  addEventListener("load", paint);
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", paint);
  addEventListener("storage", (event) => {
    const storageEvent = event;
    if (storageEvent.key === key || storageEvent.key === null) {
      current = read();
      apply(current);
    }
  });
})();
