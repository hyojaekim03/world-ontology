import { COUNTRY_META, STOP_PHRASES, BLOCKED_DEFAULT_NAMES } from "./countries.js";

const RED = "#e5261b";
const CAP = "#101010";
const CAP_HOVER = "#2a2a2a";
const CAP_SELECTED = "#3a0b08";
const LIVE_POLL_MS = 60_000;
const DRIP_MS = 2_600;
const HEAT_DECAY_MS = 15_000;
const ZOOM_SELECT_ALTITUDE = 1.15;

const SECTION_LABELS = {
  politics: "Politics",
  economy: "Economy",
  real_estate: "Real estate",
  business: "Business",
  security: "Security",
  tech: "Tech",
};

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const state = {
  countries: new Map(), // iso -> { iso, name, feature, centroid, ... }
  features: [],
  hovered: null,
  selected: null,
  heat: new Map(), // iso -> timestamp of most recent ping
  mentions: new Map(), // iso -> live mentions this session
  seen: new Set(),
  queue: [],
  wire: [],
  rings: [],
  bubbles: [],
  liveArcs: [],
  selectionArcs: [],
  newsCache: new Map(),
  activeTab: "all",
};

/* ---------- geometry ---------- */

function ringArea(ring) {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    a += (ring[j][0] + ring[i][0]) * (ring[j][1] - ring[i][1]);
  }
  return Math.abs(a / 2);
}

function ringCentroid(ring) {
  let x = 0, y = 0, a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const f = ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
    x += (ring[j][0] + ring[i][0]) * f;
    y += (ring[j][1] + ring[i][1]) * f;
    a += f;
  }
  if (Math.abs(a) < 1e-9) return ring[0];
  return [x / (3 * a), y / (3 * a)];
}

function polygonsOf(geometry) {
  return geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
}

function centroidOf(feature) {
  const largest = polygonsOf(feature.geometry).reduce((best, poly) =>
    ringArea(poly[0]) > ringArea(best[0]) ? poly : best);
  const [lng, lat] = ringCentroid(largest[0]);
  return { lat, lng };
}

function pointInRing([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function countryAt(lat, lng) {
  for (const c of state.countries.values()) {
    for (const poly of polygonsOf(c.feature.geometry)) {
      if (pointInRing([lng, lat], poly[0]) && !poly.slice(1).some((hole) => pointInRing([lng, lat], hole))) return c;
    }
  }
  return null;
}

/* ---------- headline -> countries matching ---------- */

let matchers = [];

function buildMatchers() {
  const entries = new Map();
  const add = (phrase, iso) => {
    if (phrase && phrase.length > 1 && !entries.has(phrase)) entries.set(phrase, iso);
  };
  for (const phrase of STOP_PHRASES) add(phrase, null);
  for (const c of state.countries.values()) {
    for (const alias of COUNTRY_META[c.iso]?.aliases ?? []) add(alias, c.iso);
    const p = c.feature.properties;
    for (const name of [p.ADMIN, p.NAME, p.NAME_LONG, p.BRK_NAME]) {
      if (name && !BLOCKED_DEFAULT_NAMES.has(name) && !name.includes(".")) add(name, c.iso);
    }
  }
  matchers = [...entries.entries()]
    .sort((a, b) => b[0].length - a[0].length)
    .map(([phrase, iso]) => ({
      iso,
      re: new RegExp(`(?<![\\p{L}\\p{N}])${phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "gu"),
    }));
}

function matchCountries(text) {
  const found = new Map();
  let s = text;
  for (const { iso, re } of matchers) {
    s = s.replace(re, (m) => {
      if (iso) found.set(iso, (found.get(iso) || 0) + 1);
      return " ".repeat(m.length);
    });
  }
  return found;
}

/* ---------- formatting ---------- */

function money(v) {
  if (v == null) return "—";
  const abs = Math.abs(v);
  if (abs >= 1e12) return `$${(v / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `$${(v / 1e9).toFixed(1)}B`;
  if (abs >= 1e6) return `$${(v / 1e6).toFixed(0)}M`;
  return `$${Math.round(v).toLocaleString()}`;
}

function count(v) {
  if (v == null) return "—";
  if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(0)}K`;
  return String(v);
}

const pct = (v) => (v == null ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(1)}%`);

function ago(ts) {
  if (!ts) return "";
  const s = Math.max(0, Date.now() / 1000 - ts);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

/* ---------- globe ---------- */

const globeEl = $("globe");
const globe = Globe({ animateIn: true })(globeEl)
  .backgroundColor("rgba(0,0,0,0)")
  .showAtmosphere(true)
  .atmosphereColor("#cfc9b8")
  .atmosphereAltitude(0.14)
  .polygonCapColor(capColor)
  .polygonSideColor(() => "rgba(0,0,0,0.85)")
  .polygonStrokeColor(() => "#3b3b3b")
  .polygonAltitude((f) => (f.__iso === state.selected?.iso ? 0.035 : f.__iso === state.hovered ? 0.018 : 0.008))
  .polygonsTransitionDuration(220)
  .polygonLabel((f) => {
    const c = state.countries.get(f.__iso);
    const n = state.mentions.get(f.__iso);
    return `<div>${esc(c.name)}</div><div class="tip-sub">${n ? `${n} live ${n === 1 ? "story" : "stories"} · ` : ""}click to explore</div>`;
  })
  .onPolygonHover((f) => {
    state.hovered = f?.__iso ?? null;
    globeEl.style.cursor = f ? "pointer" : "grab";
    refreshPolygons();
  })
  .onPolygonClick((f) => selectCountry(f.__iso, { fly: true }))
  .ringColor(() => (t) => `rgba(229,38,27,${Math.max(0, 1 - t)})`)
  .ringMaxRadius((r) => r.radius)
  .ringPropagationSpeed(2.2)
  .ringRepeatPeriod(700)
  .ringAltitude(0.012)
  .pointColor(() => RED)
  .pointAltitude((p) => 0.01 + Math.min(p.n, 12) * 0.012)
  .pointRadius(0.22)
  .pointsMerge(false)
  .pointLabel((p) => `${esc(p.name)} · ${p.n} live`)
  .onPointClick((p) => selectCountry(p.iso, { fly: true }))
  .arcColor((a) => a.colors)
  .arcStroke((a) => a.stroke)
  .arcAltitudeAutoScale(0.28)
  .arcDashLength(0.5)
  .arcDashGap(0.25)
  .arcDashAnimateTime(2200)
  .arcsTransitionDuration(400)
  .htmlElement((b) => {
    // The renderer owns the outer element's transform, so animate an inner one.
    const el = document.createElement("div");
    el.innerHTML = `<div class="bubble"><b>${esc(b.name)}</b>${esc(b.title.length > 90 ? `${b.title.slice(0, 88)}…` : b.title)}</div>`;
    return el;
  })
  .htmlAltitude(0.02);

const material = globe.globeMaterial();
material.color.set("#050505");
if (material.emissive) material.emissive.set("#000000");
if ("shininess" in material) material.shininess = 6;

const controls = globe.controls();
controls.autoRotate = true;
controls.autoRotateSpeed = 0.35;
controls.enableDamping = true;
controls.minDistance = 130;
controls.maxDistance = 700;
globe.pointOfView({ lat: 22, lng: 10, altitude: 2.4 });

function capColor(f) {
  const iso = f.__iso;
  const base = iso === state.selected?.iso ? CAP_SELECTED : iso === state.hovered ? CAP_HOVER : CAP;
  const t = state.heat.get(iso);
  if (!t) return base;
  const k = Math.exp(-(Date.now() - t) / (HEAT_DECAY_MS / 4));
  if (k < 0.02) return base;
  return mix(base, RED, k * 0.75);
}

function mix(a, b, k) {
  const pa = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16));
  const pb = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16));
  return `rgb(${pa.map((v, i) => Math.round(v + (pb[i] - v) * k)).join(",")})`;
}

function refreshPolygons() {
  globe.polygonCapColor(capColor).polygonAltitude(globe.polygonAltitude());
}

// Re-tint every second while any country is still glowing from a recent ping.
setInterval(() => {
  const now = Date.now();
  if ([...state.heat.values()].some((t) => now - t < HEAT_DECAY_MS)) refreshPolygons();
}, 1000);

function resize() {
  const panelOpen = document.body.classList.contains("panel-open");
  const panelW = panelOpen && window.innerWidth > 760 ? $("panel").offsetWidth : 0;
  globe.width(window.innerWidth - panelW).height(window.innerHeight);
}
window.addEventListener("resize", resize);
resize();

/* ---------- auto-rotate + zoom-to-select ---------- */

let idleTimer = null;
let zoomTimer = null;
controls.addEventListener("start", () => {
  controls.autoRotate = false;
  clearTimeout(idleTimer);
});
controls.addEventListener("end", () => {
  clearTimeout(idleTimer);
  if (!state.selected) idleTimer = setTimeout(() => (controls.autoRotate = true), 6000);
  clearTimeout(zoomTimer);
  zoomTimer = setTimeout(checkZoomSelect, 500);
});

function checkZoomSelect() {
  const { lat, lng, altitude } = globe.pointOfView();
  if (altitude > ZOOM_SELECT_ALTITUDE) return;
  const c = countryAt(lat, lng);
  if (c && c.iso !== state.selected?.iso) selectCountry(c.iso, { fly: false });
}

/* ---------- live layer: rings, bubbles, dots, arcs ---------- */

function ping(iso, item) {
  const c = state.countries.get(iso);
  if (!c) return;
  const now = Date.now();
  state.heat.set(iso, now);
  state.mentions.set(iso, (state.mentions.get(iso) || 0) + 1);

  const ring = { ...c.centroid, radius: 4 + Math.min(c.size, 6), born: now };
  state.rings.push(ring);
  globe.ringsData(state.rings);
  setTimeout(() => {
    state.rings = state.rings.filter((r) => r !== ring);
    globe.ringsData(state.rings);
  }, 4200);

  if (item) {
    const bubble = { ...c.centroid, name: c.name, title: item.title };
    state.bubbles = [...state.bubbles.slice(-2), bubble];
    globe.htmlElementsData(state.bubbles);
    setTimeout(() => {
      state.bubbles = state.bubbles.filter((b) => b !== bubble);
      globe.htmlElementsData(state.bubbles);
    }, 6000);
  }

  updatePoints();
  refreshPolygons();
}

function updatePoints() {
  globe.pointsData(
    [...state.mentions.entries()].map(([iso, n]) => {
      const c = state.countries.get(iso);
      return { ...c.centroid, iso, name: c.name, n };
    }),
  );
}

function liveArc(isoA, isoB) {
  const a = state.countries.get(isoA), b = state.countries.get(isoB);
  if (!a || !b) return;
  const arc = {
    startLat: a.centroid.lat, startLng: a.centroid.lng,
    endLat: b.centroid.lat, endLng: b.centroid.lng,
    colors: ["rgba(229,38,27,0.95)", "rgba(229,38,27,0.25)"], stroke: 0.45,
  };
  state.liveArcs.push(arc);
  renderArcs();
  setTimeout(() => {
    state.liveArcs = state.liveArcs.filter((x) => x !== arc);
    renderArcs();
  }, 7000);
}

function renderArcs() {
  globe.arcsData([...state.selectionArcs, ...state.liveArcs]);
}

/* ---------- live wire ---------- */

async function pollLive(initial = false) {
  try {
    const res = await fetch("/api/live");
    const data = await res.json();
    const fresh = [];
    for (const item of data.items || []) {
      if (state.seen.has(item.id)) continue;
      state.seen.add(item.id);
      const countries = [...matchCountries(item.title).keys()];
      if (countries.length) fresh.push({ ...item, countries });
    }
    // Oldest first so the drip plays in chronological order.
    fresh.sort((a, b) => (a.published || 0) - (b.published || 0));
    state.queue.push(...(initial ? fresh.slice(-40) : fresh));
    $("wire-updated").textContent = `updated ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
  } catch {
    $("wire-updated").textContent = "offline — retrying";
  }
  updateStats();
}

function drip() {
  const item = state.queue.shift();
  if (!item) return;
  item.countries.forEach((iso, i) => setTimeout(() => ping(iso, i === 0 ? item : null), i * 250));
  for (let i = 1; i < item.countries.length && i < 4; i++) liveArc(item.countries[0], item.countries[i]);
  state.wire.unshift(item);
  state.wire = state.wire.slice(0, 6);
  renderWire(item.id);
  updateStats();
}

function tagsHtml(isos) {
  return isos
    .slice(0, 4)
    .map((iso) => `<button class="tag" data-iso="${iso}">${esc(state.countries.get(iso)?.name ?? iso)}</button>`)
    .join("");
}

function renderWire(freshId) {
  $("wire-list").innerHTML = state.wire
    .map((item) => `
      <li class="${item.id === freshId ? "fresh" : ""}">
        <span class="w-time mono">${ago(item.published)}</span>
        <div>
          <a class="w-title" href="${esc(item.link)}" target="_blank" rel="noopener">${esc(item.title)}</a>
          <div class="tags">${tagsHtml(item.countries)}</div>
        </div>
      </li>`)
    .join("");
}

function updateStats() {
  const signals = [...state.mentions.values()].reduce((a, b) => a + b, 0);
  $("live-stats").textContent = `${signals} signals · ${state.mentions.size} countries · ${state.queue.length} queued`;
}

document.addEventListener("click", (e) => {
  const tag = e.target.closest("[data-iso]");
  if (tag) {
    e.preventDefault();
    selectCountry(tag.dataset.iso, { fly: true });
  }
});

/* ---------- country panel ---------- */

async function selectCountry(iso, { fly }) {
  const c = state.countries.get(iso);
  if (!c) return;
  state.selected = c;
  state.activeTab = "all";
  controls.autoRotate = false;
  clearTimeout(idleTimer);
  document.body.classList.add("panel-open");
  $("panel").setAttribute("aria-hidden", "false");
  document.querySelector(".panel-scroll").scrollTop = 0;
  resize();
  refreshPolygons();
  if (fly) globe.pointOfView({ ...c.centroid, altitude: Math.max(1.8, Math.min(2.7, 1.2 + c.size * 0.2)) }, 1100);

  const p = c.feature.properties;
  $("p-name").textContent = c.name;
  $("p-meta").textContent = [p.CONTINENT, p.SUBREGION, iso].filter(Boolean).join(" · ");
  $("p-econ-src").textContent = "";
  $("p-econ").innerHTML = '<div class="skeleton"></div><div class="skeleton" style="width:70%"></div>';
  $("p-links").innerHTML = '<div class="skeleton" style="width:60%"></div>';
  $("p-tabs").innerHTML = "";
  $("p-news").innerHTML = '<div class="skeleton"></div><div class="skeleton"></div><div class="skeleton" style="width:80%"></div>';
  state.selectionArcs = [];
  renderArcs();

  loadEcon(c).catch(() => {
    if (state.selected === c) $("p-econ").innerHTML = '<p class="empty">Economic data unavailable right now.</p>';
  });
  loadNews(c).catch(() => {
    if (state.selected !== c) return;
    $("p-news").innerHTML = '<p class="empty">Couldn\'t load news. Try again in a moment.</p>';
    $("p-links").innerHTML = "";
  });
}

function closePanel() {
  state.selected = null;
  state.selectionArcs = [];
  renderArcs();
  document.body.classList.remove("panel-open");
  $("panel").setAttribute("aria-hidden", "true");
  resize();
  refreshPolygons();
  const pov = globe.pointOfView();
  globe.pointOfView({ ...pov, altitude: Math.max(pov.altitude, 2.2) }, 900);
  idleTimer = setTimeout(() => (controls.autoRotate = true), 1200);
}

$("panel-close").addEventListener("click", closePanel);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && state.selected) closePanel();
});

async function loadEcon(c) {
  const data = await (await fetch(`/api/econ?iso3=${c.iso}`)).json();
  if (state.selected !== c) return;
  $("p-econ-src").textContent = data.source || "";
  const ind = data.indicators || {};
  const last = (k) => ind[k]?.at(-1);
  const gdp = ind.gdp || [];
  if (!gdp.length && !last("population")) {
    $("p-econ").innerHTML = '<p class="empty">No World Bank data for this territory.</p>';
    return;
  }
  const cur = gdp.at(-1), prev = gdp.at(-2);
  const yoy = cur && prev ? (cur.value / prev.value - 1) * 100 : null;
  const cell = (label, entry, fmt) => `
    <div class="econ-cell">
      <div class="econ-label">${label}</div>
      <div class="v">${entry ? fmt(entry.value) : "—"}</div>
      <div class="y">${entry ? entry.year : ""}</div>
    </div>`;

  $("p-econ").innerHTML = `
    <div class="econ-hero">
      <div>
        <div class="econ-label">GDP${cur ? `, ${cur.year}` : ""} (current US$)</div>
        <div class="econ-big">${money(cur?.value)}</div>
        <div class="delta ${yoy != null && yoy < 0 ? "down" : "up"}">
          ${yoy == null ? "" : `${yoy >= 0 ? "▲" : "▼"} ${pct(yoy)} vs ${prev.year} (${money(prev.value)})`}
        </div>
      </div>
      ${sparkline(gdp.slice(-15))}
    </div>
    <div class="econ-grid">
      ${cell("Real growth", last("gdp_growth"), pct)}
      ${cell("Per capita", last("gdp_per_capita"), money)}
      ${cell("Inflation", last("inflation"), pct)}
      ${cell("Unemployment", last("unemployment"), (v) => `${v.toFixed(1)}%`)}
      ${cell("Population", last("population"), count)}
      ${cell("Live signals", state.mentions.get(c.iso) ? { value: state.mentions.get(c.iso), year: "this session" } : null, String)}
    </div>`;
}

function sparkline(series) {
  if (series.length < 2) return "";
  const w = 150, h = 48, pad = 4;
  const vals = series.map((d) => d.value);
  const min = Math.min(...vals), max = Math.max(...vals);
  const x = (i) => pad + (i / (series.length - 1)) * (w - pad * 2);
  const y = (v) => h - pad - ((v - min) / (max - min || 1)) * (h - pad * 2);
  const d = series.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join("");
  const lx = x(series.length - 1), ly = y(vals.at(-1));
  return `
    <svg class="spark" viewBox="0 0 ${w} ${h}" aria-label="GDP ${series[0].year}–${series.at(-1).year}">
      <path d="${d}" fill="none" stroke="#0b0b0b" stroke-width="1.3" />
      <circle cx="${lx}" cy="${ly}" r="3" fill="${RED}" />
      <text x="${pad}" y="${h}" font-size="8" font-family="JetBrains Mono" fill="#7a776e">${series[0].year}</text>
    </svg>`;
}

async function loadNews(c) {
  const query = COUNTRY_META[c.iso]?.query ?? c.name;
  let data = state.newsCache.get(query);
  if (!data) {
    const res = await fetch(`/api/news?country=${encodeURIComponent(query)}`);
    if (!res.ok) throw new Error("news failed");
    data = await res.json();
    state.newsCache.set(query, data);
  }
  if (state.selected !== c) return;

  const items = [];
  for (const [section, list] of Object.entries(data.sections || {})) {
    for (const item of list) items.push({ ...item, section, countries: matchCountries(item.title) });
  }
  c.news = items;
  renderConnections(c, items);
  renderTabs(c);
  renderNews(c);
}

function renderConnections(c, items) {
  const counts = new Map();
  for (const item of items) {
    for (const [iso] of item.countries) {
      if (iso !== c.iso) counts.set(iso, (counts.get(iso) || 0) + 1);
    }
  }
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10);
  if (!top.length) {
    $("p-links").innerHTML = '<p class="empty">No cross-border links in this week\'s headlines.</p>';
    return;
  }
  const maxN = top[0][1];
  state.selectionArcs = top.map(([iso, n]) => {
    const o = state.countries.get(iso);
    const k = n / maxN;
    return {
      startLat: c.centroid.lat, startLng: c.centroid.lng,
      endLat: o.centroid.lat, endLng: o.centroid.lng,
      colors: [`rgba(229,38,27,${0.5 + 0.5 * k})`, `rgba(11,11,11,${0.35 + 0.4 * k})`],
      stroke: 0.25 + 0.6 * k,
    };
  });
  renderArcs();
  $("p-links").innerHTML = top
    .map(([iso, n]) => `<button class="link-chip" data-iso="${iso}">${esc(state.countries.get(iso).name)}<span class="n">${n}</span></button>`)
    .join("");
}

function renderTabs(c) {
  const counts = { all: c.news.length };
  for (const item of c.news) counts[item.section] = (counts[item.section] || 0) + 1;
  const tabs = [["all", "All"], ...Object.entries(SECTION_LABELS)];
  $("p-tabs").innerHTML = tabs
    .map(([key, label]) => `<button class="tab ${state.activeTab === key ? "active" : ""}" data-tab="${key}" role="tab">${label}<span class="n">${counts[key] || 0}</span></button>`)
    .join("");
}

$("p-tabs").addEventListener("click", (e) => {
  const tab = e.target.closest("[data-tab]");
  if (!tab || !state.selected?.news) return;
  state.activeTab = tab.dataset.tab;
  renderTabs(state.selected);
  renderNews(state.selected);
});

function renderNews(c) {
  const list = c.news
    .filter((i) => state.activeTab === "all" || i.section === state.activeTab)
    .sort((a, b) => (b.published || 0) - (a.published || 0));
  if (!list.length) {
    $("p-news").innerHTML = '<p class="empty">Nothing in this section this week.</p>';
    return;
  }
  $("p-news").innerHTML = list
    .map((item) => {
      const others = [...item.countries.keys()].filter((iso) => iso !== c.iso);
      return `
        <li>
          <a href="${esc(item.link)}" target="_blank" rel="noopener">${esc(item.title)}</a>
          <div class="meta"><span class="sec">${SECTION_LABELS[item.section]}</span>${esc(item.source)} · ${ago(item.published)} ago</div>
          ${others.length ? `<div class="tags">${tagsHtml(others)}</div>` : ""}
        </li>`;
    })
    .join("");
}

/* ---------- search ---------- */

$("search").addEventListener("change", (e) => {
  const q = e.target.value.trim().toLowerCase();
  const c = [...state.countries.values()].find((x) => x.name.toLowerCase() === q)
    ?? [...state.countries.values()].find((x) => x.name.toLowerCase().startsWith(q));
  if (c) {
    selectCountry(c.iso, { fly: true });
    e.target.value = "";
    e.target.blur();
  }
});

/* ---------- boot ---------- */

async function boot() {
  const geo = await (await fetch("/data/countries.geojson")).json();
  state.features = geo.features.filter((f) => f.properties.ADM0_A3 !== "ATA");
  for (const f of state.features) {
    const iso = f.properties.ADM0_A3;
    f.__iso = iso;
    const bbox = polygonsOf(f.geometry).flat(2);
    const lngs = bbox.map((p) => p[0]), lats = bbox.map((p) => p[1]);
    const size = Math.log2(1 + Math.max(Math.max(...lngs) - Math.min(...lngs), Math.max(...lats) - Math.min(...lats)));
    const name = COUNTRY_META[iso]?.name ?? f.properties.ADMIN;
    state.countries.set(iso, { iso, name, feature: f, centroid: centroidOf(f), size });
  }
  globe.polygonsData(state.features);
  buildMatchers();

  $("country-list").innerHTML = [...state.countries.values()]
    .map((c) => c.name)
    .sort()
    .map((n) => `<option value="${esc(n)}"></option>`)
    .join("");

  await pollLive(true);
  setInterval(pollLive, LIVE_POLL_MS);
  setInterval(drip, DRIP_MS);
  setTimeout(drip, 600);
  setInterval(() => renderWire(null), 30_000);
}

boot();
