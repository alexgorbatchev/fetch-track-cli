// glossary/entries.ts
var title = "Fetch Track Glossary";
var intro = "Find the names and codes for the panels on the download screen.";
var app = { name: "Fetch Track", href: "../" };
var size = { width: 640, height: 360 };
var groups = { P: "Panels" };
var entries = [
  {
    code: "P01",
    name: "Track and sources",
    description: "Enter a title or link and choose which providers to search. The two actions beneath the input start a download or list available versions.",
    adjustments: [["Sources", "YouTube and SoundCloud are selected initially. Bandcamp is available."]],
    keywords: "query URL search download versions"
  },
  {
    code: "P02",
    name: "Download options",
    description: "Set verification, tagging, recording confirmation, cache use, diagnostics, and the JavaScript runtime for this download.",
    adjustments: [["Bandwidth", "Verification starts with a 19 kHz minimum."]],
    keywords: "advanced settings fingerprint quality metadata"
  },
  {
    code: "P03",
    name: "Download destination",
    description: "Shows the server folder that receives completed audio files.",
    adjustments: [
      ["Folder", "The operator sets the path through the server environment. Open the path to copy it in full."]
    ],
    keywords: "mount music assistant output path"
  },
  {
    code: "P04",
    name: "Activity",
    description: "Shows jobs, progress, available versions, and the result of each download.",
    adjustments: [["State", "The panel starts empty and shows the most recent jobs first."]],
    keywords: "queue history progress candidates results"
  }
];

// glossary/screens.ts
var screens = [
  {
    "name": "Download workspace",
    "file": "download-workspace.webp",
    "width": 1280,
    "height": 840,
    "parts": [
      {
        "code": "P01",
        "x": 96,
        "y": 207,
        "width": 670,
        "height": 195
      },
      {
        "code": "P02",
        "x": 96,
        "y": 473,
        "width": 670,
        "height": 336
      },
      {
        "code": "P03",
        "x": 791,
        "y": 206,
        "width": 393,
        "height": 85
      },
      {
        "code": "P04",
        "x": 791,
        "y": 311,
        "width": 393,
        "height": 204
      }
    ]
  }
];

// glossary/src/labels.ts
function overlap(a, b) {
  return Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
}
function detail(image, width, height) {
  const canvas = Object.assign(document.createElement("canvas"), { width, height });
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context)
    return () => 0;
  context.drawImage(image, 0, 0, width, height);
  const { data } = context.getImageData(0, 0, width, height);
  const differs = (a, b) => Math.abs(data[a] - data[b]) + Math.abs(data[a + 1] - data[b + 1]) + Math.abs(data[a + 2] - data[b + 2]) > 60;
  return (spot) => {
    let busy = 0;
    const [left, top] = [Math.floor(spot.x), Math.floor(spot.y)];
    const [right, bottom] = [Math.min(width - 1, left + spot.width), Math.min(height - 1, top + spot.height)];
    for (let y = top;y < bottom; y++) {
      for (let x = left;x < right; x++) {
        const at = 4 * (y * width + x);
        if (differs(at, at + 4) || differs(at, at + 4 * width))
          busy++;
      }
    }
    return busy / (spot.width * spot.height);
  };
}
function around({ x, y, width, height }) {
  return { x: x - 8, y: y - 8, width: width + 16, height: height + 16 };
}
function* spots(box, { width, height }) {
  const right = box.x + box.width;
  const bottom = box.y + box.height;
  for (let x = box.x;x <= Math.max(box.x, right - width); x += 6) {
    for (const y of [box.y, box.y - height, bottom - height, bottom])
      yield { x, y, width, height };
  }
  for (let y = box.y;y <= Math.max(box.y, bottom - height); y += 6) {
    for (const x of [box.x, box.x - width, right - width, right])
      yield { x, y, width, height };
  }
}
function placeLabels(map) {
  const image = map.querySelector("img");
  const { clientWidth: width, clientHeight: height } = map;
  if (!width || !image?.naturalWidth)
    return;
  const busy = detail(image, width, height);
  const parts = [...map.querySelectorAll(".part")].flatMap((part) => {
    const label = part.querySelector("strong");
    if (!label)
      return [];
    return [
      {
        label,
        box: { x: part.offsetLeft, y: part.offsetTop, width: part.offsetWidth, height: part.offsetHeight }
      }
    ];
  });
  const placed = [];
  const ordered = [...parts].sort((a, b) => a.box.width * a.box.height - b.box.width * b.box.height);
  for (const { label, box } of ordered) {
    const size = { width: label.offsetWidth, height: label.offsetHeight };
    const area = size.width * size.height;
    if (!area)
      continue;
    let best;
    for (const spot of spots(box, size)) {
      if (spot.x < 0 || spot.y < 0 || spot.x + spot.width > width || spot.y + spot.height > height)
        continue;
      const others = parts.filter((other) => other.box !== box);
      const cost = 8 * busy(spot) + placed.reduce((sum, other) => sum + 10 * overlap(spot, other) / area, 0) + others.reduce((sum, other) => {
        const holdsBoth = overlap(other.box, box) >= box.width * box.height && overlap(other.box, spot) >= area;
        return sum + (holdsBoth ? 0 : 2 * overlap(spot, around(other.box)) / area);
      }, 0) + 0.3 * (spot.x - box.x + Math.abs(spot.y - box.y)) / (box.width + box.height);
      if (!best || cost < best.cost)
        best = { ...spot, cost };
    }
    if (!best)
      continue;
    placed.push(best);
    label.style.left = `${best.x - box.x}px`;
    label.style.top = `${best.y - box.y}px`;
  }
}

// glossary/src/previews.ts
function previews(onChange) {
  const items = new Map;
  let hidden = false;
  function update(item) {
    const { video, toggle, name } = item;
    const play = item.enabled && item.visible && !hidden;
    toggle.classList.toggle("playing", play);
    toggle.setAttribute("aria-label", `${play ? "Pause " : "Play "}${name}`);
    toggle.querySelector("use")?.setAttribute("href", play ? "#pause" : "#play");
    if (play) {
      if (video.error)
        video.load();
      if (!video.src)
        video.src = item.source;
      video.play().catch((error) => {
        if (error instanceof Error && error.name === "AbortError")
          return;
        item.enabled = false;
        update(item);
        changed();
      });
      return;
    }
    video.pause();
    if (!item.visible && video.src) {
      video.removeAttribute("src");
      video.load();
    }
  }
  function changed() {
    onChange([...items.values()].some((item) => item.enabled));
  }
  return {
    add(card, source, name, enabled) {
      const toggle = card.querySelector(".toggle");
      const video = card.querySelector("video");
      if (!toggle || !video)
        return;
      const item = { name, source, toggle, video, enabled, visible: false };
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
      if (!item)
        return;
      item.visible = visible;
      update(item);
    },
    hide(value) {
      hidden = value;
      for (const item of items.values())
        if (item.visible)
          update(item);
    },
    all(enabled) {
      for (const item of items.values()) {
        item.enabled = enabled;
        update(item);
      }
      changed();
    }
  };
}

// glossary/src/search.ts
var alike = [
  ["graph", "chart", "plot"],
  ["popup", "dialog", "modal", "popover"],
  ["dropdown", "menu", "select"],
  ["toggle", "switch", "checkbox"],
  ["tab", "segment"],
  ["toast", "notification", "snackbar", "banner"],
  ["sidebar", "drawer", "side panel"],
  ["header", "title bar", "top bar"],
  ["spinner", "loading", "progress"],
  ["badge", "pill", "tag", "chip"],
  ["picture", "image", "photo", "thumbnail"],
  ["delete", "remove"],
  ["color", "colour"]
];
function normalize(text) {
  return text.toLowerCase().replaceAll(/[#-]/g, " ").trim();
}
function singular(word) {
  return word.length > 3 && /[^s]s$/.test(word) ? word.slice(0, -1) : word;
}
function search(entries, groups, query, group = "") {
  const inGroup = entries.filter(({ code }) => code.startsWith(group));
  const words = normalize(query).split(/\s+/).filter(Boolean).map(singular);
  if (!words.length)
    return { found: inGroup, closest: false };
  const scored = inGroup.map((entry) => {
    const { code, name, description, adjustments, keywords = "" } = entry;
    const text = normalize([code, groups[code[0]] ?? "", name, description, ...adjustments.flat(), keywords].join(" "));
    const matched = words.filter((word) => (alike.find((set) => set.includes(word)) ?? [word]).some((other) => text.includes(other)));
    return { entry, count: matched.length };
  });
  const most = Math.max(0, ...scored.map(({ count }) => count));
  const found = most ? scored.filter(({ count }) => count === most).map(({ entry }) => entry) : [];
  return { found, closest: most > 0 && most < words.length };
}

// glossary/src/viewer.ts
function viewer({ list, onOpen }) {
  const dialog = document.getElementById("viewer");
  const heading = dialog.querySelector("h2");
  const figure = dialog.querySelector("figure");
  let current;
  function show(entry) {
    current = entry;
    const { code, name, clip } = entry;
    const codeElement = heading.querySelector("strong");
    const nameElement = heading.querySelector("span");
    if (codeElement)
      codeElement.textContent = code;
    if (nameElement)
      nameElement.textContent = name;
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
  function step(by) {
    const entries = list();
    if (!entries.length || !current)
      return;
    show(entries[(entries.indexOf(current) + by + entries.length) % entries.length]);
  }
  const previous = document.getElementById("previous");
  const next = document.getElementById("next");
  const close = document.getElementById("close");
  if (previous)
    previous.onclick = () => step(-1);
  if (next)
    next.onclick = () => step(1);
  if (close)
    close.onclick = () => dialog.close();
  figure.onclick = (event) => {
    if (event.target === figure)
      dialog.close();
  };
  dialog.onkeydown = (event) => {
    if (event.target instanceof Element && event.target.closest("video"))
      return;
    if (event.key === "ArrowLeft")
      step(-1);
    else if (event.key === "ArrowRight")
      step(1);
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
    }
  };
}

// glossary/src/glossary.ts
function byId(id) {
  const element = document.getElementById(id);
  if (!element)
    throw new Error(`Missing element #${id}`);
  return element;
}
var group = byId("group");
var search2 = byId("search");
var motion = byId("motion");
var toolbar = document.querySelector(".toolbar");
var cards = new Map;
var isScreens = (code) => code === "screens";
var nameOf = (code) => entries.find((entry) => entry.code === code)?.name ?? "";
document.title = `${title} · ${app.name}`;
var headingElement = document.querySelector("h1");
if (headingElement)
  headingElement.textContent = title;
for (const part of intro.split(/(“[^”]*”)/)) {
  const isQuote = part.startsWith("“");
  byId("intro").append(isQuote ? Object.assign(document.createElement("em"), { textContent: part }) : part);
}
byId("entries").style.setProperty("--ratio", String(size.width / size.height));
var appLink = byId("app");
var appLabel = appLink.querySelector("span");
if (appLabel)
  appLabel.textContent = app.name;
if (app.href)
  appLink.href = app.href;
appLink.querySelector("svg")?.toggleAttribute("hidden", !app.href || new URL(app.href, location.href).origin !== location.origin);
var player = previews((enabled) => {
  const label = enabled ? "Pause all clips" : "Play all clips";
  motion.querySelector("use")?.setAttribute("href", enabled ? "#pause" : "#play");
  motion.setAttribute("aria-label", label);
  motion.title = label;
  motion.onclick = () => player.all(!enabled);
});
var onScreen = new IntersectionObserver((changes) => {
  for (const change of changes)
    player.visible(change.target, change.isIntersecting);
});
var nearby = new IntersectionObserver((changes) => {
  for (const { target, isIntersecting } of changes) {
    if (!isIntersecting)
      continue;
    const video = target;
    if (video.dataset.poster)
      video.poster = video.dataset.poster;
    nearby.unobserve(target);
  }
}, { rootMargin: "400px" });
document.addEventListener("visibilitychange", () => player.hide(document.hidden));
var viewed = viewer({
  list: () => entries.filter((entry) => !cards.get(entry)?.hidden),
  onOpen: (isOpen) => player.hide(isOpen || document.hidden)
});
function reference(card, { code, name }) {
  const anchor = card.querySelector(".code");
  if (anchor) {
    const codeStrong = anchor.querySelector("strong");
    const groupSpan = anchor.querySelector("span");
    if (codeStrong)
      codeStrong.textContent = code;
    if (groupSpan)
      groupSpan.textContent = groups[code[0]] ?? "";
    anchor.href = `#${code}`;
    anchor.setAttribute("aria-label", `Link to ${code} ${name}`);
  }
  const copy = card.querySelector(".copy");
  const manual = card.querySelector(".manual");
  if (!copy || !manual)
    return;
  const text = [app.name, code, name].join(" ");
  copy.setAttribute("aria-label", `Copy ${text}`);
  let timer;
  function show(label, icon, done) {
    copy?.classList.toggle("done", done);
    const labelSpan = copy?.querySelector("span");
    if (labelSpan)
      labelSpan.textContent = label;
    copy?.querySelector("use")?.setAttribute("href", icon);
  }
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(text);
      show("Copied", "#tick", true);
      byId("notice").textContent = `Copied ${text}`;
      if (timer !== undefined)
        clearTimeout(timer);
      timer = setTimeout(() => show("Copy", "#copy", false), 2000);
    } catch {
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
var slug = (screen) => `screen-${screen.file.replace(".webp", "")}`;
function anchorTo(href, ...content) {
  const anchor = document.createElement("a");
  anchor.href = href;
  anchor.append(...content);
  return anchor;
}
function strong(textContent) {
  return Object.assign(document.createElement("strong"), { textContent });
}
var reduced = matchMedia("(prefers-reduced-motion: reduce)");
var cardTemplate = byId("card");
for (const entry of entries) {
  const { code, name, description, adjustments, note, clip } = entry;
  const card = cardTemplate.content.firstElementChild?.cloneNode(true);
  card.id = code;
  const heading = card.querySelector("h2");
  if (heading) {
    heading.textContent = name;
    heading.id = `title-${code}`;
    card.setAttribute("aria-labelledby", heading.id);
  }
  const summary = card.querySelector("p");
  if (summary)
    summary.textContent = description;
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
  const noteElement = card.querySelector(".note");
  if (noteElement) {
    noteElement.hidden = !note;
    noteElement.textContent = note ?? "";
  }
  reference(card, entry);
  const shown = card.querySelector(".shown");
  const places = screens.filter(({ parts }) => parts.some((part) => part.code === code));
  if (shown) {
    places.forEach((screen, i) => {
      const anchor = anchorTo(`#${slug(screen)}`, screen.name);
      anchor.onclick = () => mark(code);
      shown.append(i ? ", " : "Appears on ", anchor);
    });
    shown.hidden = !places.length;
  }
  const open = card.querySelector(clip ? ".zoom" : ".open");
  if (open) {
    open.setAttribute("aria-label", `Enlarge ${name}`);
    open.onclick = () => viewed.open(entry);
  }
  if (clip) {
    card.querySelector(".open")?.remove();
    const video = card.querySelector("video");
    if (video) {
      video.dataset.poster = `media/${code}.webp`;
      nearby.observe(video);
    }
    const toggle = card.querySelector(".toggle");
    if (toggle)
      toggle.hidden = false;
    motion.hidden = false;
    player.add(card, `media/${code}.webm`, name, !reduced.matches);
    onScreen.observe(card);
  } else {
    const image = card.querySelector("img");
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
var screenTemplate = byId("screen");
for (const screen of screens) {
  const section = screenTemplate.content.firstElementChild?.cloneNode(true);
  section.id = slug(screen);
  const sectionTitle = section.querySelector("h2");
  if (sectionTitle)
    sectionTitle.textContent = screen.name;
  const map = section.querySelector(".map");
  if (!map)
    continue;
  map.style.setProperty("--width", `${screen.width}px`);
  const image = map.querySelector("img");
  if (image) {
    image.src = `screens/${screen.file}`;
    image.alt = screen.name;
    image.width = screen.width;
    image.height = screen.height;
    image.addEventListener("load", () => placeLabels(map));
  }
  const percent = (value, total) => `${100 * value / total}%`;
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
  new ResizeObserver(() => placeLabels(map)).observe(map);
}
function mark(code) {
  for (const part of document.querySelectorAll(".part")) {
    part.classList.toggle("linked", part.dataset.code === code);
  }
}
function filter(code = "", query = "") {
  group.value = code;
  search2.value = query;
  for (const child of byId("groups").children) {
    const button = child;
    button.setAttribute("aria-pressed", String(button.value === code));
  }
  byId("screens").hidden = !isScreens(code);
  const { found, closest } = isScreens(code) ? { found: [], closest: false } : search(entries, groups, query, code);
  for (const [entry, card] of cards)
    card.hidden = !found.includes(entry);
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
function change(code, query) {
  link();
  const main = document.querySelector("main");
  if (main && main.getBoundingClientRect().top < 0)
    main.scrollIntoView();
  filter(code, query);
  const address = new URL(location.href);
  for (const [name, value] of Object.entries({ group: code, q: query.trim() })) {
    if (value)
      address.searchParams.set(name, value);
    else
      address.searchParams.delete(name);
  }
  address.hash = "";
  history.replaceState(null, "", address);
}
var tabs = {
  "": `All ${entries.length}`,
  ...screens.length ? { screens: "Screens" } : {},
  ...groups
};
for (const [code, name] of Object.entries(tabs)) {
  group.add(new Option(name, code));
  const button = document.createElement("button");
  button.value = code;
  button.textContent = name;
  button.onclick = () => change(code, isScreens(code) ? "" : search2.value);
  byId("groups").append(button);
}
function fit() {
  if (!toolbar)
    return;
  toolbar.classList.remove("compact");
  const list = byId("groups");
  toolbar.classList.toggle("compact", innerWidth <= 1040 || list.scrollWidth > list.clientWidth);
}
addEventListener("resize", fit);
document.fonts.ready.then(fit);
fit();
search2.oninput = () => change(isScreens(group.value) ? "" : group.value, search2.value);
group.onchange = () => change(group.value, isScreens(group.value) ? "" : search2.value);
byId("clear").onclick = () => {
  change("", "");
  search2.focus();
};
document.addEventListener("keydown", (event) => {
  if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey)
    return;
  if (event.target instanceof Element && event.target.closest("input, select, dialog"))
    return;
  event.preventDefault();
  search2.focus();
  search2.select();
});
function link(card) {
  document.querySelector("article.linked")?.classList.remove("linked");
  card?.classList.add("linked");
}
function followLink() {
  const id = location.hash.slice(1);
  if (screens.some((screen) => slug(screen) === id)) {
    filter("screens");
    byId(id).scrollIntoView();
    return;
  }
  const code = id.toUpperCase();
  const entry = entries.find((candidate) => candidate.code === code);
  if (!entry)
    return;
  const card = cards.get(entry);
  if (!card)
    return;
  if (card.hidden)
    filter();
  link(card);
  card.scrollIntoView();
}
var address = new URLSearchParams(location.search);
var wanted = address.get("group") ?? "";
filter(wanted in tabs ? wanted : "", address.get("q") ?? "");
followLink();
window.addEventListener("hashchange", followLink);
