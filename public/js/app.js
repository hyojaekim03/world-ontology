import { COUNTRY_META, STOP_PHRASES, BLOCKED_DEFAULT_NAMES } from "./countries.js";
import { createWorldMap, RED } from "./map.js";

const LIVE_POLL_MS = 60_000;
const ARRIVAL_MS = 2_500;
const FLASH_MS = 6_000;
const RECENT_S = 2 * 3600;
const WIRE_SIZE = 5;
const ZOOM_SELECT = 4.3;

const SECTION_LABELS = {
  politics: "Politics",
  economy: "Economy",
  real_estate: "Real estate",
  business: "Business",
  security: "Security",
  tech: "Tech",
};

// Natural Earth codes that differ from ISO 3166 (used by the central bank data).
const ISO_FROM_NE = { PSX: "PSE", SDS: "SSD" };

const BANK_SHORT = {
  USA: "Fed", EUR: "ECB", GBR: "Bank of England", JPN: "Bank of Japan", CHN: "PBoC",
  IND: "RBI", CHE: "SNB", CAN: "Bank of Canada", AUS: "RBA", DEU: "Bundesbank",
  FRA: "Banque de France", ITA: "Banca d'Italia", ESP: "Banco de España", KOR: "Bank of Korea",
  BRA: "Banco Central", MEX: "Banxico", RUS: "Bank of Russia", TUR: "CBRT", ZAF: "SARB",
  SAU: "SAMA", NZL: "RBNZ", SWE: "Riksbank", NOR: "Norges Bank",
};

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const state = {
  countries: new Map(), // iso -> { iso, name, feature, centroid, bounds, size }
  hovered: null,
  selected: null,
  live: new Map(), // headline id -> item tagged with countries
  recent: new Map(), // iso -> { n, age } for headlines in the last RECENT_S
  flash: new Map(), // iso -> timestamp of a newly arrived headline
  heat: new Map(), // iso -> last heat value pushed to the map
  arrivals: [],
  freshIds: new Set(),
  links: [],
  linked: new Set(),
  highlight: null,
  banks: new Map(), // iso3 (or "EUR") -> bank record with rate info
  rates: {},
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

function largestPolygon(feature) {
  return polygonsOf(feature.geometry).reduce((best, poly) => (ringArea(poly[0]) > ringArea(best[0]) ? poly : best));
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
  lng = ((((lng + 180) % 360) + 360) % 360) - 180;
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
const rateText = (v) => `${+v.toFixed(3)}%`;
const dateText = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

function ago(ts) {
  if (!ts) return "";
  const s = Math.max(0, Date.now() / 1000 - ts);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

function sparkline(values, startLabel, ariaLabel) {
  if (values.length < 2) return "";
  const w = 150, h = 48, pad = 4;
  const min = Math.min(...values), max = Math.max(...values);
  const x = (i) => pad + (i / (values.length - 1)) * (w - pad * 2);
  const y = (v) => h - pad - ((v - min) / (max - min || 1)) * (h - pad * 2);
  const d = values.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join("");
  return `
    <svg class="spark" viewBox="0 0 ${w} ${h}" aria-label="${esc(ariaLabel)}">
      <path d="${d}" fill="none" stroke="#0b0b0b" stroke-width="1.3" />
      <circle cx="${x(values.length - 1)}" cy="${y(values.at(-1))}" r="3" fill="${RED}" />
      <text x="${pad}" y="${h}" font-size="8" font-family="JetBrains Mono" fill="#7a776e">${esc(startLabel)}</text>
    </svg>`;
}

/* ---------- map ---------- */

const world = createWorldMap($("globe"), {
  onCountryClick: (iso) => selectCountry(iso, { fly: true }),
  onCountryHover: (iso) => {
    state.hovered = iso;
    setHighlight(state.linked.has(iso) ? iso : null);
  },
  onBankClick: (props) => openBankPopup(props.id),
  onUserMoveEnd: (center, zoom) => {
    if (!state.selected) world.resumeSpinSoon();
    if (zoom < ZOOM_SELECT) return;
    const c = countryAt(center.lat, center.lng);
    if (c && c.iso !== state.selected?.iso) selectCountry(c.iso, { fly: false });
  },
  countryTooltip: (iso) => {
    const c = state.countries.get(iso);
    const n = state.recent.get(iso)?.n;
    return `<div>${esc(c.name)}</div><div class="tip-sub">${n ? `${n} ${n === 1 ? "story" : "stories"} in the last 2h · ` : ""}click to explore</div>`;
  },
  bankTooltip: (props) => {
    const bank = state.banks.get(props.id);
    const rate = bank?.rate;
    return `<div>${esc(bank?.name)}</div><div class="tip-sub">${rate ? `Policy rate ${rateText(rate.rate)}` : "Central bank"} · click for details</div>`;
  },
});

function pushHeat() {
  const now = Date.now();
  for (const iso of state.countries.keys()) {
    const recent = state.recent.get(iso);
    const tint = recent ? 0.14 * (1 - recent.age / RECENT_S) : 0;
    const flashAt = state.flash.get(iso);
    const flash = flashAt ? 0.6 * Math.exp(-(now - flashAt) / (FLASH_MS / 4)) : 0;
    const heat = Math.round(Math.max(tint, flash) * 100) / 100;
    if ((state.heat.get(iso) ?? 0) !== heat) {
      state.heat.set(iso, heat);
      world.setCountryState(iso, { heat });
    }
  }
}

// Re-tint while a new-arrival flash is fading.
setInterval(() => {
  const now = Date.now();
  if ([...state.flash.values()].some((t) => now - t < FLASH_MS + 1000)) pushHeat();
}, 250);

function renderLinks() {
  if (!state.selected) return world.setLinks({ lat: 0, lng: 0 }, [], null);
  world.setLinks(state.selected.centroid, state.links, state.highlight);
}

function setHighlight(iso) {
  if (iso === state.highlight) return;
  state.highlight = iso;
  renderLinks();
}

function setLinked(isos) {
  for (const iso of state.linked) world.setCountryState(iso, { linked: false });
  state.linked = new Set(isos);
  for (const iso of state.linked) world.setCountryState(iso, { linked: true });
}

function panelWidth() {
  return document.body.classList.contains("panel-open") && window.innerWidth > 760 ? $("panel").offsetWidth : 0;
}
window.addEventListener("resize", () => world.setPadding({ right: panelWidth() }));

/* ---------- live layer: ripples for the last 2h, pulses for new arrivals ---------- */

const ageOf = (item) => (item.published ? Date.now() / 1000 - item.published : Infinity);

function updateRecent() {
  state.recent = new Map();
  for (const item of state.live.values()) {
    const age = ageOf(item);
    if (age > RECENT_S) continue;
    for (const iso of item.countries) {
      const r = state.recent.get(iso) ?? { n: 0, age };
      r.n += 1;
      r.age = Math.min(r.age, age);
      state.recent.set(iso, r);
    }
  }
  // Newer news ripples brighter and a little more often; quiet after 2h.
  world.setRipples(
    [...state.recent.entries()].map(([iso, r]) => {
      const c = state.countries.get(iso);
      const fade = r.age / RECENT_S;
      return {
        iso,
        ...c.centroid,
        size: 26 + Math.min(r.n, 6) * 4 + Math.min(c.size, 6) * 2,
        alpha: 0.85 - fade * 0.55,
        period: 2600 + fade * 3400,
      };
    }),
  );
  pushHeat();
  updateStats();
}

function pulse(iso, item) {
  const c = state.countries.get(iso);
  if (!c) return;
  state.flash.set(iso, Date.now());
  const title = item && (item.title.length > 90 ? `${item.title.slice(0, 88)}…` : item.title);
  world.burst(c.centroid.lng, c.centroid.lat, item ? `<b>${esc(c.name)}</b>${esc(title)}` : null);
  pushHeat();
}

function nextArrival() {
  const item = state.arrivals.shift();
  if (!item) return;
  item.countries.forEach((iso, i) => setTimeout(() => pulse(iso, i === 0 ? item : null), i * 300));
}

/* ---------- live wire ---------- */

async function pollLive(initial = false) {
  try {
    const data = await (await fetch("/api/live")).json();
    const arrived = [];
    for (const item of data.items || []) {
      if (state.live.has(item.id)) continue;
      const countries = [...matchCountries(item.title).keys()];
      if (!countries.length) continue;
      const tagged = { ...item, countries };
      state.live.set(item.id, tagged);
      if (ageOf(tagged) <= RECENT_S) arrived.push(tagged);
    }
    arrived.sort((a, b) => (a.published || 0) - (b.published || 0));
    // On first load only replay the few newest stories; after that every new
    // story from the last 2h gets its moment.
    state.arrivals.push(...(initial ? arrived.slice(-3) : arrived));
    state.freshIds = new Set(initial ? [] : arrived.map((i) => i.id));
    $("wire-updated").textContent = `updated ${new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
  } catch {
    $("wire-updated").textContent = "offline, retrying";
  }
  updateRecent();
  renderWire();
}

function renderWire() {
  const items = [...state.live.values()]
    .sort((a, b) => (b.published || 0) - (a.published || 0))
    .slice(0, WIRE_SIZE);
  $("wire-list").innerHTML = items
    .map((item) => {
      const places = item.countries
        .slice(0, 3)
        .map((iso) => `<button class="w-place" data-iso="${iso}">${esc(state.countries.get(iso)?.name ?? iso)}</button>`)
        .join(" · ");
      const cls = [ageOf(item) <= RECENT_S ? "recent" : "", state.freshIds.has(item.id) ? "fresh" : ""].join(" ");
      return `
        <li class="${cls}">
          <div class="w-meta mono"><span class="w-time">${ago(item.published)}</span>${places}</div>
          <a class="w-title" href="${esc(item.link)}" target="_blank" rel="noopener" title="${esc(item.title)}">${esc(item.title)}</a>
        </li>`;
    })
    .join("");
}

function tagsHtml(isos) {
  return isos
    .slice(0, 4)
    .map((iso) => `<button class="tag" data-iso="${iso}">${esc(state.countries.get(iso)?.name ?? iso)}</button>`)
    .join("");
}

function updateStats() {
  const stories = [...state.live.values()].filter((i) => ageOf(i) <= RECENT_S).length;
  $("live-stats").textContent = `${stories} stories in the last 2h · ${state.recent.size} countries`;
}

$("wire-toggle").addEventListener("click", () => {
  const collapsed = $("wire").classList.toggle("collapsed");
  $("wire-toggle").textContent = collapsed ? "+" : "–";
  $("wire-toggle").setAttribute("aria-expanded", String(!collapsed));
});

document.addEventListener("click", (e) => {
  const fly = e.target.closest("[data-fly-bank]");
  if (fly) {
    e.preventDefault();
    const bank = state.banks.get(fly.dataset.flyBank);
    if (bank) world.flyToBuilding(bank.lng, bank.lat);
    return;
  }
  const tag = e.target.closest("[data-iso]");
  if (tag) {
    e.preventDefault();
    selectCountry(tag.dataset.iso, { fly: true });
  }
});

/* ---------- central banks ---------- */

async function loadBanks() {
  const [banks, rates] = await Promise.all([
    fetch("/data/central_banks.json").then((r) => r.json()),
    fetch("/api/rates").then((r) => r.json()).catch(() => ({ areas: {} })),
  ]);
  state.rates = rates.areas || {};
  for (const b of banks) {
    state.banks.set(b.iso3, { ...b, rate: b.bis ? state.rates[b.bis] : null });
  }
  world.setBanks(
    [...state.banks.values()].map((b) => {
      const props = { id: b.iso3, short: BANK_SHORT[b.iso3] ?? b.name, lng: b.lng, lat: b.lat };
      // Euro members all carry the ECB rate; label it once, on the ECB itself.
      if (b.rate && !b.rate_setter) {
        props.rate = b.rate.rate;
        props.rateText = rateText(b.rate.rate);
      }
      return props;
    }),
  );
  if (state.selected) renderCentralBank(state.selected);
}

function bankFor(iso) {
  return state.banks.get(ISO_FROM_NE[iso] ?? iso);
}

function rateChangeHtml(rate) {
  if (!rate.changed || rate.previous == null) {
    return `<div class="delta up">Unchanged since at least ${dateText(rate.since)}</div>`;
  }
  const bp = Math.round((rate.rate - rate.previous) * 100);
  const dir = bp > 0 ? "up" : "down";
  return `<div class="delta ${dir}">${bp > 0 ? "▲ +" : "▼ "}${bp} bp on ${dateText(rate.changed)} (from ${rateText(rate.previous)})</div>`;
}

function rateHeroHtml(bank, rate, label) {
  const history = rate.history.map((h) => h.rate);
  return `
    <div class="econ-hero">
      <div>
        <div class="econ-label">${esc(label)}</div>
        <div class="econ-big">${rateText(rate.rate)}</div>
        ${rateChangeHtml(rate)}
      </div>
      ${sparkline(history, rate.history[0].month.slice(0, 4), `${bank.name} policy rate`)}
    </div>`;
}

function renderCentralBank(c) {
  const bank = bankFor(c.iso);
  if (!bank) {
    $("p-bank").innerHTML = '<p class="empty">No central bank on record for this territory.</p>';
    return;
  }
  const ecb = state.banks.get("EUR");
  const rate = bank.rate;
  const where = [bank.hq, bank.precision === "city" ? "city-level location" : null].filter(Boolean).join(" · ");
  $("p-bank").innerHTML = `
    <div class="cb-name">${esc(bank.name)}</div>
    ${rate
      ? rateHeroHtml(bank, rate, bank.rate_setter ? `Policy rate · set by the ${bank.rate_setter}` : "Policy rate")
      : '<p class="empty">This central bank isn\'t covered by the BIS policy-rate dataset.</p>'}
    ${rate ? `<div class="cb-asof mono">As of ${dateText(rate.as_of)} · BIS</div>` : ""}
    <div class="cb-actions">
      <button class="cb-btn" data-fly-bank="${esc(bank.iso3)}">View the building</button>
      ${bank.rate_setter && ecb ? '<button class="cb-btn ghost" data-fly-bank="EUR">View the ECB</button>' : ""}
      ${bank.website ? `<a class="cb-link mono" href="${esc(bank.website)}" target="_blank" rel="noopener">Website ↗</a>` : ""}
    </div>
    ${where ? `<div class="cb-where mono">${esc(where)}</div>` : ""}`;
}

function openBankPopup(id) {
  const bank = state.banks.get(id);
  if (!bank) return;
  const rate = bank.rate;
  const countryIso = [...state.countries.keys()].find((iso) => (ISO_FROM_NE[iso] ?? iso) === bank.iso3);
  world.popup(bank.lng, bank.lat, `
    <div class="pop-name">${esc(bank.name)}</div>
    ${rate
      ? `<div class="pop-rate">${rateText(rate.rate)}</div>${rateChangeHtml(rate)}
         ${bank.rate_setter ? `<div class="pop-note">Rate set by the ${esc(bank.rate_setter)}</div>` : ""}`
      : '<div class="pop-note">Policy rate not in the BIS dataset</div>'}
    <div class="cb-actions">
      <button class="cb-btn" data-fly-bank="${esc(bank.iso3)}">View the building</button>
      ${countryIso ? `<button class="cb-btn ghost" data-iso="${countryIso}">Open ${esc(state.countries.get(countryIso).name)}</button>` : ""}
    </div>`);
}

/* ---------- country panel ---------- */

async function selectCountry(iso, { fly }) {
  const c = state.countries.get(iso);
  if (!c) return;
  if (state.selected && state.selected !== c) world.setCountryState(state.selected.iso, { selected: false });
  state.selected = c;
  state.activeTab = "all";
  world.stopSpin();
  world.setCountryState(iso, { selected: true });
  document.body.classList.add("panel-open");
  $("panel").setAttribute("aria-hidden", "false");
  document.querySelector(".panel-scroll").scrollTop = 0;
  world.setPadding({ right: panelWidth() });
  if (fly) world.flyToCountry(c.bounds);

  const p = c.feature.properties;
  $("p-name").textContent = c.name;
  $("p-meta").textContent = [p.CONTINENT, p.SUBREGION, iso].filter(Boolean).join(" · ");
  $("p-econ-src").textContent = "";
  $("p-econ").innerHTML = '<div class="skeleton"></div><div class="skeleton" style="width:70%"></div>';
  $("p-links").innerHTML = '<div class="skeleton" style="width:60%"></div>';
  $("p-tabs").innerHTML = "";
  $("p-news").innerHTML = '<div class="skeleton"></div><div class="skeleton"></div><div class="skeleton" style="width:80%"></div>';
  state.links = [];
  state.highlight = null;
  setLinked([]);
  renderLinks();
  renderCentralBank(c);

  loadBriefing(c);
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
  briefStream?.close();
  if (state.selected) world.setCountryState(state.selected.iso, { selected: false });
  state.selected = null;
  state.links = [];
  state.highlight = null;
  setLinked([]);
  renderLinks();
  document.body.classList.remove("panel-open");
  $("panel").setAttribute("aria-hidden", "true");
  world.setPadding({ right: 0 });
  world.zoomOut();
  world.resumeSpinSoon(1500);
}

$("panel-close").addEventListener("click", closePanel);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && state.selected) closePanel();
});

/* ---------- AI briefing (streamed) ---------- */

let briefStream = null;

function renderBrief(text, streaming) {
  const paras = esc(text)
    .split(/\n+/)
    .map((line) => line.replace(/^\s*[-*•]\s+/, "").trim())
    .filter(Boolean)
    .map((line) => line.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>"));
  if (streaming) {
    if (!paras.length) paras.push("");
    paras[paras.length - 1] += '<span class="caret"></span>';
  }
  return paras.map((p) => `<p>${p}</p>`).join("");
}

function loadBriefing(c, refresh = false) {
  briefStream?.close();
  const params = new URLSearchParams({ country: COUNTRY_META[c.iso]?.query ?? c.name, name: c.name, iso3: c.iso });
  if (refresh) params.set("refresh", "1");

  $("p-brief").innerHTML = '<div class="skeleton"></div><div class="skeleton" style="width:85%"></div><div class="skeleton" style="width:60%"></div>';
  $("p-brief-src").textContent = "";
  $("p-brief-refresh").disabled = true;

  const es = new EventSource(`/api/summary?${params}`);
  briefStream = es;
  const current = () => state.selected === c && briefStream === es;
  let text = "";
  let finished = false;

  es.addEventListener("meta", (e) => {
    if (current()) $("p-brief-src").textContent = JSON.parse(e.data).model;
  });
  es.addEventListener("chunk", (e) => {
    if (!current()) return;
    text += JSON.parse(e.data).text;
    $("p-brief").innerHTML = renderBrief(text, true);
  });
  es.addEventListener("done", (e) => {
    finished = true;
    es.close();
    if (!current()) return;
    const when = ago(JSON.parse(e.data).generated);
    $("p-brief").innerHTML = `${renderBrief(text, false)}
      <div class="brief-foot">Written ${when === "now" ? "just now" : `${when} ago`} from this week's headlines · AI can make mistakes</div>`;
    $("p-brief-refresh").disabled = false;
  });
  es.addEventListener("fail", (e) => {
    finished = true;
    es.close();
    if (!current()) return;
    const { code, message } = JSON.parse(e.data);
    $("p-brief").innerHTML = code === "no_key"
      ? `<p class="brief-note">AI briefings are off. Copy <code>.env.example</code> to <code>.env</code>, add an Anthropic, OpenAI or Gemini API key, and restart the server.</p>`
      : `<p class="brief-note">Couldn't write a briefing: ${esc(message)}</p>`;
    $("p-brief-refresh").disabled = code === "no_key";
  });
  es.onerror = () => {
    es.close();
    if (finished || !current()) return;
    $("p-brief").innerHTML = text
      ? renderBrief(text, false)
      : '<p class="brief-note">Briefing unavailable right now.</p>';
    $("p-brief-refresh").disabled = false;
  };
}

$("p-brief-refresh").addEventListener("click", () => {
  if (state.selected) loadBriefing(state.selected, true);
});

/* ---------- economy ---------- */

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
  const recentGdp = gdp.slice(-15);

  $("p-econ").innerHTML = `
    <div class="econ-hero">
      <div>
        <div class="econ-label">GDP${cur ? `, ${cur.year}` : ""} (current US$)</div>
        <div class="econ-big">${money(cur?.value)}</div>
        <div class="delta ${yoy != null && yoy < 0 ? "down" : "up"}">
          ${yoy == null ? "" : `${yoy >= 0 ? "▲" : "▼"} ${pct(yoy)} vs ${prev.year} (${money(prev.value)})`}
        </div>
      </div>
      ${recentGdp.length ? sparkline(recentGdp.map((d) => d.value), String(recentGdp[0].year), "GDP history") : ""}
    </div>
    <div class="econ-grid">
      ${cell("Real growth", last("gdp_growth"), pct)}
      ${cell("Per capita", last("gdp_per_capita"), money)}
      ${cell("Inflation", last("inflation"), pct)}
      ${cell("Unemployment", last("unemployment"), (v) => `${v.toFixed(1)}%`)}
      ${cell("Population", last("population"), count)}
      ${cell("Breaking", state.recent.get(c.iso) ? { value: state.recent.get(c.iso).n, year: "stories, last 2h" } : null, String)}
    </div>`;
}

/* ---------- news + connections ---------- */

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
  state.links = top.map(([iso, n]) => ({ iso, weight: n / maxN, ...state.countries.get(iso).centroid }));
  setLinked(top.map(([iso]) => iso));
  renderLinks();
  $("p-links").innerHTML = top
    .map(([iso, n]) => `<button class="link-chip" data-iso="${iso}">${esc(state.countries.get(iso).name)}<span class="n">${n}</span></button>`)
    .join("");
}

$("p-links").addEventListener("mouseover", (e) => setHighlight(e.target.closest("[data-iso]")?.dataset.iso ?? null));
$("p-links").addEventListener("mouseleave", () => setHighlight(null));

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
  const [geo] = await Promise.all([fetch("/data/countries.geojson").then((r) => r.json()), world.ready]);
  const features = geo.features.filter((f) => f.properties.ADM0_A3 !== "ATA");
  for (const f of features) {
    const iso = f.properties.ADM0_A3;
    f.properties.iso = iso;
    const outer = largestPolygon(f)[0];
    const lngs = outer.map((p) => p[0]), lats = outer.map((p) => p[1]);
    const bounds = [[Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)]];
    const size = Math.log2(1 + Math.max(bounds[1][0] - bounds[0][0], bounds[1][1] - bounds[0][1]));
    const [lng, lat] = ringCentroid(outer);
    const name = COUNTRY_META[iso]?.name ?? f.properties.ADMIN;
    state.countries.set(iso, { iso, name, feature: f, centroid: { lat, lng }, bounds, size });
  }
  world.setCountries(features);
  buildMatchers();

  $("country-list").innerHTML = [...state.countries.values()]
    .map((c) => c.name)
    .sort()
    .map((n) => `<option value="${esc(n)}"></option>`)
    .join("");

  loadBanks().catch((err) => console.warn("central banks unavailable", err));
  await pollLive(true);
  setInterval(pollLive, LIVE_POLL_MS);
  setInterval(nextArrival, ARRIVAL_MS);
  setTimeout(nextArrival, 800);
  // Ages tick forward between polls, so ripples fade and wire times update.
  setInterval(() => {
    updateRecent();
    renderWire();
  }, 30_000);
}

boot();
