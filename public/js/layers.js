// Live map layers (traffic, incidents, flights, ships, rain radar, earthquakes)
// and the Layers dock that switches them on and off.
import { BANK_SVG } from "./map.js";

const STORE = "wo-layers";
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fmt = (n) => Math.round(n).toLocaleString();
const svg = (inner, attrs = 'fill="currentColor"') => `<svg viewBox="0 0 24 24" aria-hidden="true" ${attrs}>${inner}</svg>`;

const PATHS = {
  plane: "M21 16v-2l-8-5V3.5c0-.83-.67-1.5-1.5-1.5S10 2.67 10 3.5V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5l8 2.5z",
  hull: "M12 2 17 9v11q-5 3-10 0V9Z",
  car: "M18.92 6.01C18.72 5.42 18.16 5 17.5 5h-11c-.66 0-1.21.42-1.42 1.01L3 12v8c0 .55.45 1 1 1h1c.55 0 1-.45 1-1v-1h12v1c0 .55.45 1 1 1h1c.55 0 1-.45 1-1v-8l-2.08-5.99zM6.5 16c-.83 0-1.5-.67-1.5-1.5S5.67 13 6.5 13s1.5.67 1.5 1.5S7.33 16 6.5 16zm11 0c-.83 0-1.5-.67-1.5-1.5s.67-1.5 1.5-1.5 1.5.67 1.5 1.5-.67 1.5-1.5 1.5zM5 11l1.5-4.5h11L19 11H5z",
  warning: "M1 21h22L12 2 1 21zm12-3h-2v-2h2v2zm0-4h-2v-4h2v4z",
  boat: "M20 21c-1.39 0-2.78-.47-4-1.32-2.44 1.71-5.56 1.71-8 0C6.78 20.53 5.39 21 4 21H2v2h2c1.38 0 2.74-.35 4-.99 2.52 1.29 5.48 1.29 8 0 1.26.65 2.62.99 4 .99h2v-2h-2zM3.95 19H4c1.6 0 3.02-.88 4-2 .98 1.12 2.4 2 4 2s3.02-.88 4-2c.98 1.12 2.4 2 4 2h.05l1.89-6.68c.08-.26.06-.54-.06-.78s-.34-.42-.6-.5L20 10.62V6c0-1.1-.9-2-2-2h-3V1H9v3H6c-1.1 0-2 .9-2 2v4.62l-1.29.42c-.26.08-.48.26-.6.5s-.15.52-.06.78L3.95 19zM6 6h12v3.97L12 8 6 9.97V6z",
  cloud: "M19.35 10.04C18.67 6.59 15.64 4 12 4 9.11 4 6.6 5.64 5.35 8.04 2.34 8.36 0 10.91 0 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96z",
  stack: "M11.99 18.54l-7.37-5.73L3 14.07l9 7 9-7-1.63-1.27-7.38 5.74zM12 16l7.36-5.73L21 9l-9-7-9 7 1.63 1.27L12 16z",
};

const ICONS = {
  traffic: svg(`<path d="${PATHS.car}"/>`),
  incidents: svg(`<path d="${PATHS.warning}"/>`),
  flights: svg(`<path d="${PATHS.plane}"/>`),
  ships: svg(`<path d="${PATHS.boat}"/>`),
  weather: svg(`<path d="${PATHS.cloud}"/>`),
  quakes: svg('<path d="M2 12h4l2.5-7 3.5 14 3-10 2 3h5"/>', 'fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"'),
  news: svg('<circle cx="12" cy="12" r="2.2" fill="currentColor"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="10" opacity=".5"/>', 'fill="none" stroke="currentColor" stroke-width="1.8"'),
  banks: BANK_SVG.replace('class="bank-ico" ', 'fill="currentColor" '),
  stack: svg(`<path d="${PATHS.stack}"/>`),
};

const TRAFFIC = { free: "#3e8a5c", slow: "#f2b134", heavy: "#ef6b24", jam: "#c4161c", closed: "#8e1016" };
const SHIP = "#57b6c2";
const QUAKE = "#f2b134";

const DEFS = [
  { id: "traffic", group: "live", title: "Traffic", minZoom: 6, zoomHint: "Zoom in to a region to see traffic", needs: "traffic" },
  { id: "incidents", group: "live", title: "Incidents", minZoom: 9, zoomHint: "Zoom in to a city to see accidents and closures", needs: "traffic" },
  { id: "flights", group: "live", title: "Flights", minZoom: 4.5, zoomHint: "Zoom in to a region to see aircraft" },
  { id: "ships", group: "live", title: "Ships", minZoom: 4, zoomHint: "Zoom in to a coast or sea to see ships", needs: "ships" },
  { id: "weather", group: "live", title: "Rain radar" },
  { id: "quakes", group: "live", title: "Earthquakes" },
  { id: "news", group: "map", title: "News ripples", on: true },
  { id: "banks", group: "map", title: "Central banks", on: true },
];

const SOURCES = {
  traffic: "Live road speeds from TomTom, refreshed every minute",
  incidents: "Accidents, closures and roadworks from TomTom",
  flights: "Live aircraft positions from adsb.lol",
  ships: "Live vessel positions (AIS) from aisstream.io",
  weather: "Rain and snow over the past 10 minutes, from RainViewer",
  quakes: "Magnitude 2.5+ in the past 24 hours, from USGS",
  news: "Countries with headlines in the last 2 hours",
  banks: "Central bank headquarters and interest rates",
};

const NEEDS_KEY = {
  traffic: "Add a free TOMTOM_API_KEY to .env and restart the server",
  ships: "Add a free AISSTREAM_API_KEY to .env and restart the server",
};

/* ---------- small helpers ---------- */

function icon(draw, size = 28) {
  const ratio = 2, px = size * ratio;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = px;
  const ctx = canvas.getContext("2d");
  ctx.scale(ratio, ratio);
  draw(ctx, size);
  return { image: ctx.getImageData(0, 0, px, px), options: { pixelRatio: ratio } };
}

function pathIcon(d, fill, stroke, size = 28) {
  return icon((ctx, s) => {
    ctx.translate(s / 2, s / 2);
    ctx.scale(s / 26, s / 26);
    ctx.translate(-12, -12);
    const p = new Path2D(d);
    ctx.lineJoin = "round";
    ctx.lineWidth = 2.4;
    ctx.strokeStyle = stroke;
    ctx.stroke(p);
    ctx.fillStyle = fill;
    ctx.fill(p);
  }, size);
}

function badgeIcon(shape, fill, mark, markColor = "#fff") {
  return icon((ctx, s) => {
    const c = s / 2, r = s / 2 - 2;
    ctx.beginPath();
    if (shape === "diamond") {
      ctx.moveTo(c, 1); ctx.lineTo(s - 1, c); ctx.lineTo(c, s - 1); ctx.lineTo(1, c); ctx.closePath();
    } else if (shape === "triangle") {
      ctx.moveTo(c, 1.5); ctx.lineTo(s - 1.5, s - 3); ctx.lineTo(1.5, s - 3); ctx.closePath();
    } else {
      ctx.arc(c, c, r, 0, Math.PI * 2);
    }
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = "#0a0a0a";
    ctx.stroke();
    ctx.fillStyle = markColor;
    if (mark === "bar") {
      ctx.fillRect(c - r * 0.55, c - 2, r * 1.1, 4);
    } else if (mark === "cloud") {
      ctx.save();
      ctx.translate(c - 7, c - 6);
      ctx.scale(14 / 24, 14 / 24);
      ctx.fill(new Path2D(PATHS.cloud));
      ctx.restore();
    } else if (mark === "car") {
      ctx.save();
      ctx.translate(c - 7, c - 7.5);
      ctx.scale(14 / 24, 14 / 24);
      ctx.fill(new Path2D(PATHS.car));
      ctx.restore();
    } else {
      ctx.font = `bold ${s * 0.5}px Inter, system-ui, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("!", c, shape === "triangle" ? c + 2.5 : c + 0.5);
    }
  }, 24);
}

function haversineNm(a, b) {
  const toRad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * toRad, dLng = (b.lng - a.lng) * toRad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * toRad) * Math.cos(b.lat * toRad) * Math.sin(dLng / 2) ** 2;
  return 3440.065 * 2 * Math.asin(Math.sqrt(h));
}

// Move a point `nm` nautical miles along compass bearing `deg`.
function project(lng, lat, deg, nm) {
  const rad = (deg * Math.PI) / 180;
  const dLat = (nm * Math.cos(rad)) / 60;
  const dLng = (nm * Math.sin(rad)) / (60 * Math.max(0.05, Math.cos((lat * Math.PI) / 180)));
  return [lng + dLng, lat + dLat];
}

function ago(seconds) {
  if (seconds < 90) return "just now";
  if (seconds < 3600) return `${Math.round(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)} h ago`;
  return `${Math.round(seconds / 86400)} d ago`;
}

const featureCollection = (features) => ({ type: "FeatureCollection", features });
const point = (lng, lat, properties) => ({ type: "Feature", properties, geometry: { type: "Point", coordinates: [lng, lat] } });

/* ---------- the layers ---------- */

export function createLayers(world, root) {
  const map = world.map;
  const origin = location.origin;
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem(STORE) || "{}");
  } catch {
    saved = {};
  }
  const on = Object.fromEntries(DEFS.map((d) => [d.id, saved[d.id] ?? d.on ?? false]));
  const status = {}; // id -> { text, kind: "info" | "hint" | "warn" }
  let server = { traffic: { ready: false }, ships: { ready: false } };

  const setGeo = (id, features) => map.getSource(id)?.setData(featureCollection(features));
  const ensureImage = (id, make) => {
    if (map.hasImage(id)) return;
    const { image, options } = make();
    map.addImage(id, image, options);
  };
  const setStatus = (id, text, kind = "info") => {
    status[id] = { text, kind };
    renderStatus(id);
  };

  /* traffic flow */
  const traffic = {
    add() {
      map.addSource("traffic", {
        type: "vector",
        tiles: [`${origin}/api/tiles/traffic/{z}/{x}/{y}`],
        minzoom: 6, maxzoom: 16,
        attribution: '<a href="https://www.tomtom.com" target="_blank">© TomTom</a>',
      });
      const speed = ["coalesce", ["get", "relative_speed"], 1];
      const closed = ["==", ["get", "road_closure"], true];
      const side = (w) => ["case", ["==", ["get", "left_hand_traffic"], true], -w, w];
      const paint = (wide) => ({
        "line-color": ["case", closed, TRAFFIC.closed,
          ["step", speed, TRAFFIC.jam, 0.35, TRAFFIC.heavy, 0.6, TRAFFIC.slow, 0.85, TRAFFIC.free]],
        "line-opacity": ["case", closed, 0.95, [">=", speed, 0.85], 0.45, 0.95],
        "line-width": ["interpolate", ["linear"], ["zoom"], 6, wide ? 1.2 : 0.6, 10, wide ? 2 : 1, 14, wide ? 3.5 : 2, 18, wide ? 7 : 4],
        "line-offset": ["interpolate", ["linear"], ["zoom"], 12, 0, 15, side(2), 18, side(4.5)],
      });
      const major = ["motorway", "motorway_link", "trunk", "trunk_link", "primary", "primary_link"];
      const isMajor = ["in", ["get", "road_category"], ["literal", major]];
      const before = ["inc-lines", "buildings", "street-names"];
      world.addLayerBelow({ id: "traffic-minor", type: "line", source: "traffic", "source-layer": "Traffic flow", minzoom: 11, filter: ["!", isMajor], layout: { "line-cap": "round" }, paint: paint(false) }, before);
      world.addLayerBelow({ id: "traffic-major", type: "line", source: "traffic", "source-layer": "Traffic flow", minzoom: 6, filter: isMajor, layout: { "line-cap": "round" }, paint: paint(true) }, before);
    },
    remove() {
      for (const id of ["traffic-major", "traffic-minor"]) if (map.getLayer(id)) map.removeLayer(id);
      if (map.getSource("traffic")) map.removeSource("traffic");
    },
    update() {
      if (server.traffic.error) return setStatus("traffic", server.traffic.error, "warn");
      if (map.getZoom() < 6) return setStatus("traffic", DEFS[0].zoomHint, "hint");
      setStatus("traffic", "Colored by speed compared with free-flowing traffic");
    },
  };

  /* traffic incidents */
  const INCIDENT_ICON = [
    "match", ["to-string", ["coalesce", ["get", "icon_category_0"], ["get", "icon_category"], "unknown"]],
    ["accident", "1"], "inc-accident",
    ["jam", "6"], "inc-jam",
    ["roadClosed", "8"], "inc-closed",
    ["laneClosed", "7"], "inc-lane",
    ["roadWorks", "9"], "inc-works",
    ["fog", "rain", "ice", "wind", "flooding", "2", "4", "5", "10", "11"], "inc-weather",
    "inc-other",
  ];
  const INCIDENT_NAMES = {
    accident: "Accident", jam: "Traffic jam", roadClosed: "Road closed", laneClosed: "Lane closed",
    roadWorks: "Roadworks", fog: "Fog", rain: "Rain", ice: "Ice", wind: "Wind", flooding: "Flooding",
    dangerousConditions: "Dangerous conditions", brokenDownVehicle: "Broken-down vehicle", unknown: "Incident",
  };
  const DELAY_NAMES = { minor: "slow traffic", moderate: "queuing traffic", major: "standing traffic", undefined: "indefinite delay" };
  const incidents = {
    add() {
      ensureImage("inc-accident", () => badgeIcon("circle", "#c62828", "!"));
      ensureImage("inc-jam", () => badgeIcon("circle", "#e0901f", "car"));
      ensureImage("inc-closed", () => badgeIcon("circle", "#c62828", "bar"));
      ensureImage("inc-lane", () => badgeIcon("circle", "#e0701f", "bar"));
      ensureImage("inc-works", () => badgeIcon("diamond", "#ef8a1f", "!", "#111"));
      ensureImage("inc-weather", () => badgeIcon("circle", "#3d7cc9", "cloud"));
      ensureImage("inc-other", () => badgeIcon("triangle", "#f2b134", "!", "#111"));
      map.addSource("incidents", {
        type: "vector",
        tiles: [`${origin}/api/tiles/incidents/{z}/{x}/{y}`],
        minzoom: 8, maxzoom: 16,
        attribution: '<a href="https://www.tomtom.com" target="_blank">© TomTom</a>',
      });
      world.addLayerBelow({
        id: "inc-lines", type: "line", source: "incidents", "source-layer": "Traffic incident flow", minzoom: 9,
        layout: { "line-cap": "butt" },
        paint: {
          "line-color": ["match", ["get", "magnitude_of_delay"], "minor", TRAFFIC.slow, "moderate", TRAFFIC.heavy, "major", TRAFFIC.jam, TRAFFIC.closed],
          "line-width": ["interpolate", ["linear"], ["zoom"], 9, 2, 14, 4, 18, 8],
          "line-dasharray": [1, 1.2],
          "line-opacity": 0.85,
        },
      }, ["buildings", "street-names"]);
      world.addLayerBelow({
        id: "inc-points", type: "symbol", source: "incidents", "source-layer": "Traffic incident points", minzoom: 10,
        layout: {
          "icon-image": INCIDENT_ICON,
          "icon-size": ["interpolate", ["linear"], ["zoom"], 10, 0.75, 15, 1.05],
          "icon-allow-overlap": true,
          "symbol-sort-key": ["match", ["get", "magnitude_of_delay"], "major", 0, "moderate", 1, "minor", 2, 3],
        },
      }, ["banks"]);
    },
    remove() {
      for (const id of ["inc-points", "inc-lines"]) if (map.getLayer(id)) map.removeLayer(id);
      if (map.getSource("incidents")) map.removeSource("incidents");
    },
    update() {
      if (server.traffic.error) return setStatus("incidents", server.traffic.error, "warn");
      if (map.getZoom() < 9) return setStatus("incidents", DEFS[1].zoomHint, "hint");
      setStatus("incidents", "Hover an icon for details and the expected delay");
    },
  };
  world.addInteractive({
    layers: ["inc-points", "inc-lines"],
    tooltip: (f) => {
      const p = f.properties;
      const kind = String(p.icon_category_0 ?? p.icon_category ?? "unknown");
      const title = INCIDENT_NAMES[kind] ?? "Incident";
      const desc = [p.description_0, p.description_1].filter(Boolean).map(esc).join(" · ");
      const delay = p.delay_in_seconds ? `+${Math.max(1, Math.round(p.delay_in_seconds / 60))} min delay` : DELAY_NAMES[p.magnitude_of_delay] ?? "";
      return `<div>${esc(title)}</div><div class="tip-sub">${[desc, esc(delay)].filter(Boolean).join("<br>")}</div>`;
    },
  });

  /* flights */
  const flights = {
    list: [], received: 0, timer: null, tick: null, loading: false, radius: 0,
    add() {
      ensureImage("plane", () => pathIcon(PATHS.plane, "#f1ede2", "#0a0a0a"));
      ensureImage("plane-ground", () => pathIcon(PATHS.plane, "#7d7a72", "#0a0a0a"));
      map.addSource("flights", { type: "geojson", data: featureCollection([]), attribution: '<a href="https://adsb.lol" target="_blank">Flights: adsb.lol (ODbL)</a>' });
      world.addLayerBelow({
        id: "flights", type: "symbol", source: "flights",
        layout: {
          "icon-image": ["case", ["get", "ground"], "plane-ground", "plane"],
          "icon-rotate": ["get", "trk"],
          "icon-rotation-alignment": "map",
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
          "icon-size": ["interpolate", ["linear"], ["zoom"], 4.5, 0.5, 8, 0.7, 12, 0.95],
          "symbol-sort-key": ["coalesce", ["get", "alt"], 0],
        },
      }, ["inc-points", "banks"]);
      this.refresh();
      this.timer = setInterval(() => this.refresh(), 8000);
      this.tick = setInterval(() => this.render(), 1000);
    },
    remove() {
      clearInterval(this.timer);
      clearInterval(this.tick);
      this.list = [];
      if (map.getLayer("flights")) map.removeLayer("flights");
      if (map.getSource("flights")) map.removeSource("flights");
    },
    async refresh() {
      if (document.hidden || this.loading) return;
      if (map.getZoom() < 4.5) {
        this.list = [];
        this.render();
        return setStatus("flights", DEFS[2].zoomHint, "hint");
      }
      const center = map.getCenter();
      const bounds = map.getBounds();
      const radius = Math.min(250, haversineNm(center, bounds.getNorthEast()));
      this.loading = true;
      try {
        const res = await fetch(`/api/flights?lat=${center.lat.toFixed(3)}&lon=${center.lng.toFixed(3)}&r=${Math.round(radius)}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (!on.flights) return;
        this.list = data.flights;
        this.received = performance.now();
        this.radius = data.radius_nm;
        this.render();
        const airborne = this.list.filter((f) => !f.ground).length;
        setStatus("flights", `${fmt(airborne)} aircraft in the air within ${data.radius_nm} nm of the map's center`);
      } catch {
        setStatus("flights", "Flight data is unavailable right now", "warn");
      } finally {
        this.loading = false;
      }
    },
    render() {
      const elapsed = (performance.now() - this.received) / 1000;
      setGeo("flights", this.list.map((f) => {
        const [lng, lat] = f.ground ? [f.lon, f.lat] : project(f.lon, f.lat, f.trk, (f.gs * (elapsed + f.age)) / 3600);
        return point(lng, lat, { id: f.id, cs: f.cs, trk: f.trk, gs: f.gs, alt: f.alt, ground: f.ground, vr: f.vr, type: f.type, reg: f.reg });
      }));
    },
    update() {
      this.refresh();
    },
  };
  world.addInteractive({
    layers: ["flights"],
    tooltip: (f) => {
      const p = f.properties;
      const climb = p.vr > 400 ? " · climbing" : p.vr < -400 ? " · descending" : "";
      const height = p.ground ? "on the ground" : p.alt ? `${fmt(p.alt)} ft` : "altitude unknown";
      const what = [p.type, p.reg].filter(Boolean).join(" · ");
      return `<div>${esc(p.cs || p.reg || p.id)}</div><div class="tip-sub">${esc(what)}${what ? "<br>" : ""}${height} · ${fmt(p.gs)} kt${climb}</div>`;
    },
  });

  /* ships */
  const ships = {
    list: [], received: 0, timer: null, tick: null, loading: false, since: 0,
    add() {
      ensureImage("ship", () => pathIcon(PATHS.hull, SHIP, "#06191c", 20));
      ensureImage("ship-still", () => icon((ctx, s) => {
        ctx.beginPath();
        ctx.arc(s / 2, s / 2, 3.2, 0, Math.PI * 2);
        ctx.fillStyle = "#3d7f88";
        ctx.fill();
        ctx.lineWidth = 1.2;
        ctx.strokeStyle = "#06191c";
        ctx.stroke();
      }, 12));
      map.addSource("ships", { type: "geojson", data: featureCollection([]), attribution: '<a href="https://aisstream.io" target="_blank">Ships: aisstream.io</a>' });
      world.addLayerBelow({
        id: "ships", type: "symbol", source: "ships",
        layout: {
          "icon-image": ["case", ["get", "moving"], "ship", "ship-still"],
          "icon-rotate": ["coalesce", ["get", "dir"], 0],
          "icon-rotation-alignment": "map",
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
          "icon-size": ["interpolate", ["linear"], ["zoom"], 4, 0.45, 9, 0.75, 14, 1],
          "symbol-sort-key": ["case", ["get", "moving"], 1, 0],
        },
      }, ["flights", "inc-points", "banks"]);
      this.since = Date.now();
      this.refresh();
      this.timer = setInterval(() => this.refresh(), 15000);
      this.tick = setInterval(() => this.render(), 2000);
    },
    remove() {
      clearInterval(this.timer);
      clearInterval(this.tick);
      this.list = [];
      if (map.getLayer("ships")) map.removeLayer("ships");
      if (map.getSource("ships")) map.removeSource("ships");
    },
    async refresh() {
      if (document.hidden || this.loading) return;
      if (map.getZoom() < 4) {
        this.list = [];
        this.render();
        return setStatus("ships", DEFS[3].zoomHint, "hint");
      }
      const b = map.getBounds();
      const bbox = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].map((v) => v.toFixed(3));
      this.loading = true;
      try {
        const data = await (await fetch(`/api/ships?bbox=${bbox.join(",")}`)).json();
        if (!on.ships) return;
        this.list = data.ships || [];
        this.received = performance.now();
        this.render();
        const warming = Date.now() - this.since < 4 * 60_000;
        if (data.status === "rejected") setStatus("ships", "aisstream.io rejected the API key. Check AISSTREAM_API_KEY in .env", "warn");
        else if (data.status === "connecting" || data.status === "off") setStatus("ships", "Connecting to the live AIS stream…", "hint");
        else if (String(data.status).startsWith("error")) setStatus("ships", "The AIS stream dropped; reconnecting…", "hint");
        else {
          const shown = data.in_view > this.list.length ? ` (showing the ${fmt(this.list.length)} most active)` : "";
          setStatus("ships", `${fmt(data.in_view)} ships in view${shown}${warming ? ". More appear as they report in" : ""}`);
        }
      } catch {
        setStatus("ships", "Ship data is unavailable right now", "warn");
      } finally {
        this.loading = false;
      }
    },
    render() {
      const elapsed = (performance.now() - this.received) / 1000;
      setGeo("ships", this.list.map(([mmsi, lat, lon, sog, cog, heading, name, age]) => {
        const moving = (sog ?? 0) >= 0.5 && (cog ?? heading) != null;
        const dir = cog ?? heading;
        const [x, y] = moving ? project(lon, lat, dir, (sog * (elapsed + age)) / 3600) : [lon, lat];
        return point(x, y, { mmsi, name, sog, dir, moving, age });
      }));
    },
    update() {
      this.refresh();
    },
  };
  world.addInteractive({
    layers: ["ships"],
    tooltip: (f) => {
      const p = f.properties;
      const motion = p.moving ? `${(+p.sog).toFixed(1)} knots · heading ${Math.round(p.dir)}°` : "Stationary or moored";
      return `<div>${esc(p.name || `Vessel ${p.mmsi}`)}</div><div class="tip-sub">${motion}<br>Last report ${ago(p.age)}</div>`;
    },
  });

  /* rain radar */
  const weather = {
    frame: null, timer: null, clock: null,
    async latest() {
      const data = await (await fetch("https://api.rainviewer.com/public/weather-maps.json")).json();
      const frame = data.radar?.past?.at(-1);
      return frame && { time: frame.time, url: `${data.host}${frame.path}/256/{z}/{x}/{y}/2/1_1.png` };
    },
    async add() {
      try {
        this.frame = await this.latest();
      } catch {
        return setStatus("weather", "Radar data is unavailable right now", "warn");
      }
      if (!on.weather || !this.frame || map.getSource("radar")) return;
      map.addSource("radar", {
        type: "raster", tiles: [this.frame.url], tileSize: 256, maxzoom: 7,
        attribution: '<a href="https://www.rainviewer.com/" target="_blank">Weather data by RainViewer</a>',
      });
      world.addLayerBelow({ id: "radar", type: "raster", source: "radar", paint: { "raster-opacity": 0.72, "raster-fade-duration": 0 } }, ["links", "street-names"]);
      this.update();
      this.timer = setInterval(() => this.refresh(), 5 * 60_000);
      this.clock = setInterval(() => this.update(), 60_000);
    },
    async refresh() {
      try {
        const frame = await this.latest();
        if (frame && frame.time !== this.frame?.time && map.getSource("radar")) {
          this.frame = frame;
          map.getSource("radar").setTiles([frame.url]);
        }
        this.update();
      } catch {
        /* keep showing the last frame */
      }
    },
    remove() {
      clearInterval(this.timer);
      clearInterval(this.clock);
      if (map.getLayer("radar")) map.removeLayer("radar");
      if (map.getSource("radar")) map.removeSource("radar");
    },
    update() {
      if (!this.frame) return;
      const age = Date.now() / 1000 - this.frame.time;
      setStatus("weather", `Radar image from ${ago(age)}. Detail stops sharpening past city scale`);
    },
  };

  /* earthquakes */
  const magRadius = (k) => ["interpolate", ["linear"], ["get", "mag"], 2.5, 2.5 * k, 4, 4.5 * k, 5, 7 * k, 6, 11 * k, 7, 16 * k];
  const quakes = {
    list: [], timer: null,
    add() {
      map.addSource("quakes", { type: "geojson", data: featureCollection([]), attribution: '<a href="https://earthquake.usgs.gov" target="_blank">Earthquakes: USGS</a>' });
      const before = ["ships", "flights", "inc-points", "banks"];
      world.addLayerBelow({
        id: "quakes-halo", type: "circle", source: "quakes",
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 1, magRadius(2.4), 8, magRadius(4)],
          "circle-color": QUAKE,
          "circle-opacity": ["interpolate", ["linear"], ["get", "hours"], 0, 0.32, 3, 0.14, 24, 0.05],
          "circle-blur": 0.4,
        },
      }, before);
      world.addLayerBelow({
        id: "quakes", type: "circle", source: "quakes",
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 1, magRadius(1), 8, magRadius(1.7)],
          "circle-color": QUAKE,
          "circle-opacity": ["interpolate", ["linear"], ["get", "hours"], 0, 0.95, 24, 0.55],
          "circle-stroke-color": "#1a1206",
          "circle-stroke-width": 1,
        },
      }, before);
      world.addLayerBelow({
        id: "quakes-label", type: "symbol", source: "quakes", minzoom: 2.5,
        filter: [">=", ["get", "mag"], 4.5],
        layout: {
          "text-field": ["concat", "M", ["to-string", ["get", "mag"]]],
          "text-font": ["Noto Sans Bold"],
          "text-size": 10,
          "text-offset": [0, 1.3],
          "text-anchor": "top",
          "text-optional": true,
        },
        paint: { "text-color": QUAKE, "text-halo-color": "#060606", "text-halo-width": 1.2 },
      }, before);
      this.refresh();
      this.timer = setInterval(() => this.refresh(), 2 * 60_000);
    },
    remove() {
      clearInterval(this.timer);
      for (const id of ["quakes-label", "quakes", "quakes-halo"]) if (map.getLayer(id)) map.removeLayer(id);
      if (map.getSource("quakes")) map.removeSource("quakes");
    },
    async refresh() {
      try {
        const data = await (await fetch("/api/quakes")).json();
        if (!on.quakes) return;
        this.list = data.quakes || [];
        const now = Date.now();
        setGeo("quakes", this.list.map((q) => point(q.lng, q.lat, { ...q, hours: (now - q.time) / 3_600_000 })));
        const big = this.list.reduce((a, b) => (b.mag > (a?.mag ?? 0) ? b : a), null);
        setStatus("quakes", big
          ? `${this.list.length} in the past 24 hours. Largest: M${big.mag.toFixed(1)}, ${big.place}`
          : "No magnitude 2.5+ earthquakes in the past 24 hours");
      } catch {
        setStatus("quakes", "Earthquake data is unavailable right now", "warn");
      }
    },
    update() {},
  };
  world.addInteractive({
    layers: ["quakes"],
    tooltip: (f) => {
      const p = f.properties;
      const depth = p.depth != null ? ` · ${Math.round(p.depth)} km deep` : "";
      const tsunami = p.tsunami ? "<br>Tsunami alert issued" : "";
      return `<div>Magnitude ${(+p.mag).toFixed(1)} earthquake</div><div class="tip-sub">${esc(p.place)}<br>${ago((Date.now() - p.time) / 1000)}${depth}${tsunami}<br>Click for USGS details</div>`;
    },
    click: (f) => f.properties.url && window.open(f.properties.url, "_blank", "noopener"),
  });

  /* map extras that already exist */
  const news = {
    add: () => document.body.classList.remove("hide-news"),
    remove: () => document.body.classList.add("hide-news"),
    update: () => setStatus("news", SOURCES.news),
  };
  const banks = {
    add: () => ["banks", "banks-label"].forEach((id) => map.getLayer(id) && map.setLayoutProperty(id, "visibility", "visible")),
    remove: () => ["banks", "banks-label"].forEach((id) => map.getLayer(id) && map.setLayoutProperty(id, "visibility", "none")),
    update: () => setStatus("banks", SOURCES.banks),
  };

  const impl = { traffic, incidents, flights, ships, weather, quakes, news, banks };

  /* ---------- the dock ---------- */

  root.innerHTML = `
    <div class="ly-card" id="ly-card" role="dialog" aria-label="Map layers" hidden>
      <div class="ly-head"><span>Map layers</span><button class="ly-close" aria-label="Close layers">×</button></div>
      <div class="ly-group mono">Live</div>
      ${DEFS.filter((d) => d.group === "live").map(row).join("")}
      <div class="ly-group mono">On the map</div>
      ${DEFS.filter((d) => d.group === "map").map(row).join("")}
      <div class="ly-foot mono">Press L to open or close</div>
    </div>
    <button class="ly-toggle" aria-expanded="false" aria-controls="ly-card">
      ${ICONS.stack}<span>Layers</span><span class="ly-active"></span>
    </button>`;

  function row(d) {
    const legend = d.id === "traffic"
      ? `<span class="ly-legend">${["free", "slow", "heavy", "jam"].map((k) => `<i style="background:${TRAFFIC[k]}"></i>`).join("")}<em>Free</em><em>Jammed</em></span>`
      : "";
    return `
      <button class="ly-row" role="switch" aria-checked="false" data-layer="${d.id}">
        <span class="ly-ico ly-ico-${d.id}">${ICONS[d.id]}</span>
        <span class="ly-text">
          <span class="ly-title">${esc(d.title)}</span>
          <span class="ly-status">${esc(SOURCES[d.id])}</span>
          ${legend}
        </span>
        <span class="ly-switch" aria-hidden="true"></span>
      </button>`;
  }

  const card = root.querySelector(".ly-card");
  const toggle = root.querySelector(".ly-toggle");
  const rowEl = (id) => root.querySelector(`.ly-row[data-layer="${id}"]`);

  function renderStatus(id) {
    const el = rowEl(id);
    if (!el) return;
    const s = status[id];
    const node = el.querySelector(".ly-status");
    node.textContent = on[id] && s ? s.text : SOURCES[id];
    node.dataset.kind = on[id] && s ? s.kind : "";
    renderActive();
  }

  function locked(d) {
    return d.needs && !server[d.needs]?.ready;
  }

  function renderRows() {
    for (const d of DEFS) {
      const el = rowEl(d.id);
      const isLocked = locked(d);
      el.setAttribute("aria-checked", String(on[d.id] && !isLocked));
      el.classList.toggle("locked", isLocked);
      if (isLocked) {
        el.querySelector(".ly-status").textContent = NEEDS_KEY[d.needs];
        el.querySelector(".ly-status").dataset.kind = "warn";
      } else {
        renderStatus(d.id);
      }
    }
    renderActive();
  }

  function renderActive() {
    const zoom = map.getZoom();
    const live = DEFS.filter((d) => d.group === "live" && on[d.id] && !locked(d));
    root.querySelector(".ly-active").innerHTML = live
      .map((d) => `<span class="${d.minZoom && zoom < d.minZoom ? "idle" : ""}" title="${esc(d.title)}">${ICONS[d.id]}</span>`)
      .join("");
    toggle.classList.toggle("has-active", live.length > 0);
  }

  function setOn(id, value) {
    const d = DEFS.find((x) => x.id === id);
    if (value && locked(d)) return;
    if (on[id] === value) return;
    on[id] = value;
    localStorage.setItem(STORE, JSON.stringify(on));
    if (value) {
      impl[id].add();
      impl[id].update();
      if (d.needs === "traffic") setTimeout(refreshServer, 6000);
    } else {
      impl[id].remove();
    }
    renderRows();
  }

  function openCard(open) {
    card.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    root.classList.toggle("open", open);
    if (open) refreshServer();
  }

  toggle.addEventListener("click", () => openCard(card.hidden));
  root.querySelector(".ly-close").addEventListener("click", () => openCard(false));
  card.addEventListener("click", (e) => {
    const el = e.target.closest(".ly-row");
    if (el) setOn(el.dataset.layer, !on[el.dataset.layer]);
  });
  document.addEventListener("click", (e) => {
    if (!card.hidden && !root.contains(e.target)) openCard(false);
  });
  document.addEventListener("keydown", (e) => {
    if (e.target.closest("input, textarea, [contenteditable]") || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "l" || e.key === "L") openCard(card.hidden);
    else if (e.key === "Escape" && !card.hidden) openCard(false);
  });

  let moveTimer = null;
  map.on("moveend", () => {
    clearTimeout(moveTimer);
    moveTimer = setTimeout(() => {
      for (const d of DEFS) if (on[d.id] && !locked(d)) impl[d.id].update();
      renderActive();
    }, 350);
  });
  map.on("zoomend", renderActive);

  async function refreshServer() {
    try {
      const next = await (await fetch("/api/layers")).json();
      const unlocked = DEFS.filter((d) => d.needs && !server[d.needs]?.ready && next[d.needs]?.ready);
      server = next;
      for (const d of unlocked) if (on[d.id]) impl[d.id].add();
      if (unlocked.some((d) => on[d.id] && d.needs === "traffic")) setTimeout(refreshServer, 6000);
      for (const d of DEFS) if (on[d.id] && !locked(d)) impl[d.id].update();
      renderRows();
    } catch {
      /* keep the last known status */
    }
  }

  // Start whatever was on last time; key-gated layers wait for the server check.
  for (const d of DEFS) if (on[d.id] && !d.needs) {
    impl[d.id].add();
    impl[d.id].update();
  }
  renderRows();
  refreshServer();
  setInterval(() => (on.traffic || on.incidents) && refreshServer(), 60_000);

  // The ask box turns traffic on when a question is about getting somewhere.
  window.addEventListener("wo-show-layers", (event) => {
    for (const id of event.detail || []) setOn(id, true);
  });
}
