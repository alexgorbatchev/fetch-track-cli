import { app, entries, groups, intro, size, title } from "../entries";
import { screens } from "../screens";
import type { IEntry, IScreenRecord } from "../types";
import { placeLabels } from "./labels";
import { previews } from "./previews";
import { search as find } from "./search";
import { viewer } from "./viewer";

function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing element #${id}`);
  return element as T;
}

const group = byId<HTMLSelectElement>("group");
const search = byId<HTMLInputElement>("search");
const motion = byId<HTMLButtonElement>("motion");
const toolbar = document.querySelector<HTMLElement>(".toolbar");
const cards = new Map<IEntry, HTMLElement>();
const isScreens = (code: string) => code === "screens";
const nameOf = (code: string) => entries.find((entry) => entry.code === code)?.name ?? "";

document.title = `${title} · ${app.name}`;
const headingElement = document.querySelector("h1");
if (headingElement) headingElement.textContent = title;
// Set the sample request apart from the sentence around it.
for (const part of intro.split(/(“[^”]*”)/)) {
  const isQuote = part.startsWith("“");
  byId("intro").append(isQuote ? Object.assign(document.createElement("em"), { textContent: part }) : part);
}
byId("entries").style.setProperty("--ratio", String(size.width / size.height));
const appLink = byId<HTMLAnchorElement>("app");
const appLabel = appLink.querySelector("span");
if (appLabel) appLabel.textContent = app.name;
if (app.href) appLink.href = app.href;
// The arrow means “back to the application”, so a link to somewhere else goes without.
appLink
  .querySelector("svg")
  ?.toggleAttribute("hidden", !app.href || new URL(app.href, location.href).origin !== location.origin);

const player = previews((enabled) => {
  const label = enabled ? "Pause all clips" : "Play all clips";
  motion.querySelector("use")?.setAttribute("href", enabled ? "#pause" : "#play");
  motion.setAttribute("aria-label", label);
  motion.title = label;
  motion.onclick = () => player.all(!enabled);
});
const onScreen = new IntersectionObserver((changes) => {
  for (const change of changes) player.visible(change.target, change.isIntersecting);
});
// The still of a clip has no lazy loading of its own.
const nearby = new IntersectionObserver(
  (changes) => {
    for (const { target, isIntersecting } of changes) {
      if (!isIntersecting) continue;
      const video = target as HTMLVideoElement;
      if (video.dataset.poster) video.poster = video.dataset.poster;
      nearby.unobserve(target);
    }
  },
  { rootMargin: "400px" },
);
document.addEventListener("visibilitychange", () => player.hide(document.hidden));

const viewed = viewer({
  list: () => entries.filter((entry) => !cards.get(entry)?.hidden),
  onOpen: (isOpen) => player.hide(isOpen || document.hidden),
});

function reference(card: HTMLElement, { code, name }: IEntry): void {
  const anchor = card.querySelector<HTMLAnchorElement>(".code");
  if (anchor) {
    const codeStrong = anchor.querySelector("strong");
    const groupSpan = anchor.querySelector("span");
    if (codeStrong) codeStrong.textContent = code;
    if (groupSpan) groupSpan.textContent = groups[code[0]] ?? "";
    anchor.href = `#${code}`;
    anchor.setAttribute("aria-label", `Link to ${code} ${name}`);
  }
  const copy = card.querySelector<HTMLButtonElement>(".copy");
  const manual = card.querySelector<HTMLInputElement>(".manual");
  if (!copy || !manual) return;
  // Several applications have a P03, so name this one. An agent finds the entry by that and the
  // code; the address of a page like this is often private, or only works on one machine.
  const text = [app.name, code, name].join(" ");
  copy.setAttribute("aria-label", `Copy ${text}`);
  let timer: ReturnType<typeof setTimeout> | undefined;
  function show(label: string, icon: string, done: boolean): void {
    copy?.classList.toggle("done", done);
    const labelSpan = copy?.querySelector("span");
    if (labelSpan) labelSpan.textContent = label;
    copy?.querySelector("use")?.setAttribute("href", icon);
  }
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(text);
      show("Copied", "#tick", true);
      byId("notice").textContent = `Copied ${text}`;
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => show("Copy", "#copy", false), 2000);
    } catch {
      // Clipboard access needs HTTPS and permission. Offer the text instead.
      manual.value = text;
      manual.hidden = false;
      manual.focus();
      manual.select();
      manual.onblur = () => {
        manual.hidden = true;
      };
    }
  };
}

const slug = (screen: IScreenRecord) => `screen-${screen.file.replace(".webp", "")}`;
function anchorTo(href: string, ...content: (string | Node)[]): HTMLAnchorElement {
  const anchor = document.createElement("a");
  anchor.href = href;
  anchor.append(...content);
  return anchor;
}
function strong(textContent: string): HTMLElement {
  return Object.assign(document.createElement("strong"), { textContent });
}

const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const cardTemplate = byId<HTMLTemplateElement>("card");
for (const entry of entries) {
  const { code, name, description, adjustments, note, clip } = entry;
  const card = cardTemplate.content.firstElementChild?.cloneNode(true) as HTMLElement;
  card.id = code;
  const heading = card.querySelector("h2");
  if (heading) {
    heading.textContent = name;
    heading.id = `title-${code}`;
    card.setAttribute("aria-labelledby", heading.id);
  }
  const summary = card.querySelector("p");
  if (summary) summary.textContent = description;
  const list = card.querySelector("dl");
  for (const [term, meaning] of adjustments) {
    const row = document.createElement("div");
    const dt = document.createElement("dt");
    const dd = document.createElement("dd");
    dt.textContent = term;
    dd.textContent = meaning;
    row.append(dt, dd);
    list?.append(row);
  }
  const noteElement = card.querySelector<HTMLElement>(".note");
  if (noteElement) {
    noteElement.hidden = !note;
    noteElement.textContent = note ?? "";
  }
  reference(card, entry);
  const shown = card.querySelector<HTMLElement>(".shown");
  const places = screens.filter(({ parts }) => parts.some((part) => part.code === code));
  if (shown) {
    places.forEach((screen, i) => {
      const anchor = anchorTo(`#${slug(screen)}`, screen.name);
      anchor.onclick = () => mark(code);
      shown.append(i ? ", " : "Appears on ", anchor);
    });
    shown.hidden = !places.length;
  }
  const open = card.querySelector<HTMLButtonElement>(clip ? ".zoom" : ".open");
  if (open) {
    open.setAttribute("aria-label", `Enlarge ${name}`);
    open.onclick = () => viewed.open(entry);
  }
  if (clip) {
    card.querySelector(".open")?.remove();
    const video = card.querySelector<HTMLVideoElement>("video");
    if (video) {
      video.dataset.poster = `media/${code}.webp`;
      nearby.observe(video);
    }
    const toggle = card.querySelector<HTMLElement>(".toggle");
    if (toggle) toggle.hidden = false;
    motion.hidden = false;
    player.add(card, `media/${code}.webm`, name, !reduced.matches);
    onScreen.observe(card);
  } else {
    const image = card.querySelector<HTMLImageElement>("img");
    if (image) {
      image.src = `media/${code}.webp`;
      image.alt = name;
    }
    card.querySelector(".toggle")?.remove();
    card.querySelector(".zoom")?.remove();
  }
  byId("entries").append(card);
  cards.set(entry, card);
}
player.all(!reduced.matches);
reduced.addEventListener("change", () => player.all(!reduced.matches));

const screenTemplate = byId<HTMLTemplateElement>("screen");
for (const screen of screens) {
  const section = screenTemplate.content.firstElementChild?.cloneNode(true) as HTMLElement;
  section.id = slug(screen);
  const sectionTitle = section.querySelector("h2");
  if (sectionTitle) sectionTitle.textContent = screen.name;
  const map = section.querySelector<HTMLElement>(".map");
  if (!map) continue;
  map.style.setProperty("--width", `${screen.width}px`);
  const image = map.querySelector<HTMLImageElement>("img");
  if (image) {
    image.src = `screens/${screen.file}`;
    image.alt = screen.name;
    image.width = screen.width;
    image.height = screen.height;
    image.addEventListener("load", () => placeLabels(map));
  }
  const percent = (value: number, total: number) => `${(100 * value) / total}%`;
  // Small parts go on top of the regions that hold them.
  const byArea = [...screen.parts].sort((a, b) => b.width * b.height - a.width * a.height);
  for (const part of byArea) {
    const box = anchorTo(`#${part.code}`, strong(part.code));
    box.className = "part";
    box.dataset.code = part.code;
    box.title = `${part.code} ${nameOf(part.code)}`;
    box.setAttribute("aria-label", box.title);
    box.style.left = percent(part.x, screen.width);
    box.style.top = percent(part.y, screen.height);
    box.style.width = percent(part.width, screen.width);
    box.style.height = percent(part.height, screen.height);
    map.append(box);
  }
  const byCode = [...screen.parts].sort((a, b) => a.code.localeCompare(b.code));
  const partsList = section.querySelector(".parts");
  for (const { code } of byCode) {
    const item = document.createElement("li");
    item.append(anchorTo(`#${code}`, strong(code), nameOf(code)));
    partsList?.append(item);
  }
  byId("screens").append(section);
  // Also runs when the screens are shown for the first time: hidden, they have no size.
  new ResizeObserver(() => placeLabels(map)).observe(map);
}

function mark(code: string): void {
  for (const part of document.querySelectorAll<HTMLElement>(".part")) {
    part.classList.toggle("linked", part.dataset.code === code);
  }
}

function filter(code = "", query = ""): void {
  group.value = code;
  search.value = query;
  for (const child of byId("groups").children) {
    const button = child as HTMLButtonElement;
    button.setAttribute("aria-pressed", String(button.value === code));
  }
  byId("screens").hidden = !isScreens(code);
  const { found, closest } = isScreens(code)
    ? { found: [] as readonly IEntry[], closest: false }
    : find(entries, groups, query, code);
  for (const [entry, card] of cards) card.hidden = !found.includes(entry);
  const count = `${found.length}${found.length === 1 ? " entry" : " entries"}`;
  let results = "";
  if (isScreens(code)) {
    results = "Choose a part to see its name and what can change. A picture wider than the page scrolls sideways.";
  } else if (closest) {
    results = `Nothing matches every word. Closest: ${count}`;
  } else if (!found.length) {
    results = "No entries match this search.";
  } else if (query.trim() || code) {
    results = count;
  }
  byId("results").textContent = results;
  byId("clear").hidden = found.length > 0 || isScreens(code);
}

function change(code: string, query: string): void {
  link();
  const main = document.querySelector("main");
  if (main && main.getBoundingClientRect().top < 0) main.scrollIntoView();
  filter(code, query);
  // Keep the filter when the page is reloaded or its address shared, and drop the last linked
  // entry, which a filtered list would otherwise scroll back to.
  const address = new URL(location.href);
  for (const [name, value] of Object.entries({ group: code, q: query.trim() })) {
    if (value) address.searchParams.set(name, value);
    else address.searchParams.delete(name);
  }
  address.hash = "";
  history.replaceState(null, "", address);
}

// Tabs when they fit, a menu when they don't.
const tabs: Record<string, string> = {
  "": `All ${entries.length}`,
  ...(screens.length ? { screens: "Screens" } : {}),
  ...groups,
};
for (const [code, name] of Object.entries(tabs)) {
  group.add(new Option(name, code));
  const button = document.createElement("button");
  button.value = code;
  button.textContent = name;
  button.onclick = () => change(code, isScreens(code) ? "" : search.value);
  byId("groups").append(button);
}
function fit(): void {
  if (!toolbar) return;
  toolbar.classList.remove("compact");
  const list = byId("groups");
  toolbar.classList.toggle("compact", innerWidth <= 1040 || list.scrollWidth > list.clientWidth);
}
addEventListener("resize", fit);
document.fonts.ready.then(fit);
fit();

search.oninput = () => change(isScreens(group.value) ? "" : group.value, search.value);
group.onchange = () => change(group.value, isScreens(group.value) ? "" : search.value);
byId("clear").onclick = () => {
  change("", "");
  search.focus();
};
document.addEventListener("keydown", (event) => {
  if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.target instanceof Element && event.target.closest("input, select, dialog")) return;
  event.preventDefault();
  search.focus();
  search.select();
});

function link(card?: HTMLElement): void {
  document.querySelector("article.linked")?.classList.remove("linked");
  card?.classList.add("linked");
}

function followLink(): void {
  const id = location.hash.slice(1);
  if (screens.some((screen) => slug(screen) === id)) {
    filter("screens");
    byId(id).scrollIntoView();
    return;
  }
  const code = id.toUpperCase();
  const entry = entries.find((candidate) => candidate.code === code);
  if (!entry) return;
  const card = cards.get(entry);
  if (!card) return;
  if (card.hidden) filter();
  link(card);
  card.scrollIntoView();
}

const address = new URLSearchParams(location.search);
const wanted = address.get("group") ?? "";
filter(wanted in tabs ? wanted : "", address.get("q") ?? "");
followLink();
window.addEventListener("hashchange", followLink);
