// MapLibre globe: one continuous map from the whole planet down to individual
// buildings. Basemap tiles are OpenStreetMap data served by OpenFreeMap.
import { Map as MapLibre, Marker, Popup } from "/vendor/maplibre/maplibre-gl.mjs";

export const RED = "#e5261b";
const CAP = "#101010";
const CAP_HOVER = "#2a2a2a";
const CAP_SELECTED = "#3a0b08";
const CAP_LINKED = "#26231f";
const LINK = "rgb(176,170,156)";
const LABEL = "#d9d5ca";
const LABEL_MUTED = "#8d897f";
const HALO = "#060606";
export const RATE_DOWN = "#5fae7b";

// Country shading fades out as the basemap's own detail takes over.
const COUNTRY_FADE = ["interpolate", ["linear"], ["zoom"], 0, 1, 4.5, 0.92, 6.5, 0];
const name = ["coalesce", ["get", "name:en"], ["get", "name:latin"], ["get", "name"]];
const roadClass = ["get", "class"];

const STYLE = {
  version: 8,
  projection: { type: "globe" },
  glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
  sources: {
    omt: { type: "vector", url: "https://tiles.openfreemap.org/planet" },
    // Aerial photos stay off the globe. At street scale they replace the drawn
    // map, so the real buildings and ground show instead of gray blocks.
    imagery: {
      type: "raster",
      tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"],
      tileSize: 256,
      maxzoom: 19,
      attribution: 'Imagery © <a href="https://www.esri.com" target="_blank">Esri</a>',
    },
  },
  sky: {
    "atmosphere-blend": ["interpolate", ["linear"], ["zoom"], 0, 0.55, 4, 0.35, 7, 0],
  },
  light: { anchor: "viewport", color: "#f3eee4", intensity: 0.65, position: [1.15, 200, 42] },
  layers: [
    { id: "land", type: "background", paint: { "background-color": "#0d0d0d" } },
    // Our own country polygons drive hover, selection and news tint. They sit
    // under the basemap's water so its detailed coastlines trim their coarse edges.
    {
      id: "countries-fill", type: "fill", source: "countries",
      paint: {
        "fill-color": ["interpolate", ["linear"], ["coalesce", ["feature-state", "heat"], 0],
          0, ["case",
            ["boolean", ["feature-state", "selected"], false], CAP_SELECTED,
            ["boolean", ["feature-state", "hover"], false], CAP_HOVER,
            ["boolean", ["feature-state", "linked"], false], CAP_LINKED,
            CAP],
          1, RED],
        "fill-opacity": COUNTRY_FADE,
      },
    },
    {
      id: "landuse", type: "fill", source: "omt", "source-layer": "landuse", minzoom: 9,
      paint: {
        "fill-color": ["match", ["get", "class"], ["residential", "suburb", "neighbourhood"], "#121211", "#0f0f0f"],
        "fill-opacity": ["interpolate", ["linear"], ["zoom"], 9, 0, 12, 1],
      },
    },
    {
      id: "parks", type: "fill", source: "omt", "source-layer": "park", minzoom: 8,
      paint: { "fill-color": "#0e120e", "fill-opacity": ["interpolate", ["linear"], ["zoom"], 8, 0, 11, 1] },
    },
    {
      id: "landcover", type: "fill", source: "omt", "source-layer": "landcover", minzoom: 8,
      filter: ["in", ["get", "class"], ["literal", ["wood", "grass", "farmland"]]],
      paint: { "fill-color": "#0f110e", "fill-opacity": ["interpolate", ["linear"], ["zoom"], 8, 0, 11, 0.8] },
    },
    { id: "water", type: "fill", source: "omt", "source-layer": "water", paint: { "fill-color": "#030303" } },
    {
      id: "waterway", type: "line", source: "omt", "source-layer": "waterway", minzoom: 9,
      paint: { "line-color": "#050505", "line-width": ["interpolate", ["linear"], ["zoom"], 9, 0.5, 16, 3] },
    },
    {
      id: "imagery", type: "raster", source: "imagery", minzoom: 13,
      paint: {
        "raster-opacity": ["interpolate", ["linear"], ["zoom"], 13.8, 0, 15.6, 1],
        "raster-saturation": -0.08,
        "raster-brightness-min": 0,
        "raster-brightness-max": 1,
        "raster-contrast": 0.05,
        "raster-fade-duration": 250,
      },
    },
    {
      id: "admin-1", type: "line", source: "omt", "source-layer": "boundary", minzoom: 4,
      filter: ["all", ["==", ["get", "admin_level"], 4], ["!=", ["get", "maritime"], 1]],
      paint: { "line-color": "#2a2a2a", "line-dasharray": [3, 2], "line-width": ["interpolate", ["linear"], ["zoom"], 4, 0.4, 10, 1] },
    },
    {
      id: "admin-0", type: "line", source: "omt", "source-layer": "boundary", minzoom: 4.5,
      filter: ["all", ["==", ["get", "admin_level"], 2], ["!=", ["get", "maritime"], 1]],
      paint: {
        "line-color": "#454545",
        "line-width": ["interpolate", ["linear"], ["zoom"], 4.5, 0.6, 10, 1.6],
        "line-opacity": ["interpolate", ["linear"], ["zoom"], 4.5, 0, 6, 1],
      },
    },
    {
      id: "roads-minor", type: "line", source: "omt", "source-layer": "transportation", minzoom: 11.5,
      filter: ["in", roadClass, ["literal", ["tertiary", "minor", "service", "track", "path", "pedestrian"]]],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": ["match", roadClass, ["path", "track", "pedestrian"], "#3a3833", "#4a4741"],
        "line-opacity": ["interpolate", ["linear"], ["zoom"], 14, 1, 16, 0.15],
        "line-width": ["interpolate", ["exponential", 1.6], ["zoom"], 12, ["match", roadClass, "tertiary", 1, 0.4], 18, ["match", roadClass, "tertiary", 12, ["path", "track", "pedestrian"], 2, 7]],
      },
    },
    {
      id: "roads-major", type: "line", source: "omt", "source-layer": "transportation", minzoom: 5,
      filter: ["in", roadClass, ["literal", ["motorway", "trunk", "primary", "secondary"]]],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": ["match", roadClass, ["motorway", "trunk"], "#6a655c", "#524e47"],
        "line-opacity": ["interpolate", ["linear"], ["zoom"], 14, 1, 16, 0.2],
        "line-width": ["interpolate", ["exponential", 1.6], ["zoom"],
          5, ["match", roadClass, ["motorway", "trunk"], 0.5, 0.2],
          12, ["match", roadClass, ["motorway", "trunk"], 2.5, 1.6],
          18, ["match", roadClass, ["motorway", "trunk"], 22, 16]],
      },
    },
    {
      id: "rail", type: "line", source: "omt", "source-layer": "transportation", minzoom: 11,
      filter: ["==", roadClass, "rail"],
      paint: {
        "line-color": "#2c2b28",
        "line-dasharray": [2, 2],
        "line-opacity": ["interpolate", ["linear"], ["zoom"], 14, 1, 16, 0.15],
        "line-width": ["interpolate", ["linear"], ["zoom"], 11, 0.5, 18, 2],
      },
    },
    {
      id: "countries-line", type: "line", source: "countries",
      paint: {
        "line-color": "#3b3b3b",
        "line-width": 0.6,
        "line-opacity": ["interpolate", ["linear"], ["zoom"], 0, 1, 3.5, 1, 5, 0],
      },
    },
    {
      id: "links", type: "line", source: "links",
      layout: { "line-cap": "round" },
      paint: {
        "line-color": ["case", ["boolean", ["get", "highlight"], false], RED, LINK],
        "line-opacity": ["case", ["boolean", ["get", "highlight"], false], 0.95, ["+", 0.3, ["*", 0.45, ["get", "weight"]]]],
        "line-width": ["case", ["boolean", ["get", "highlight"], false], 2.2, ["+", 0.6, ["*", 1.4, ["get", "weight"]]]],
      },
    },
    {
      id: "street-names", type: "symbol", source: "omt", "source-layer": "transportation_name", minzoom: 13.5,
      layout: {
        "symbol-placement": "line",
        "text-field": name,
        "text-font": ["Noto Sans Regular"],
        "text-size": ["interpolate", ["linear"], ["zoom"], 14, 9, 18, 13],
      },
      paint: { "text-color": "#c4bfb4", "text-halo-color": HALO, "text-halo-width": 1.3 },
    },
    {
      id: "house-numbers", type: "symbol", source: "omt", "source-layer": "housenumber", minzoom: 17,
      layout: { "text-field": ["get", "housenumber"], "text-font": ["Noto Sans Regular"], "text-size": 10 },
      paint: { "text-color": "#e4dfd4", "text-halo-color": HALO, "text-halo-width": 1.2 },
    },
    {
      id: "places-minor", type: "symbol", source: "omt", "source-layer": "place", minzoom: 10,
      filter: ["in", ["get", "class"], ["literal", ["suburb", "neighbourhood", "quarter", "village", "hamlet"]]],
      layout: {
        "text-field": name,
        "text-font": ["Noto Sans Regular"],
        "text-size": ["interpolate", ["linear"], ["zoom"], 10, 10, 16, 13],
        "text-transform": "uppercase",
        "text-letter-spacing": 0.08,
      },
      paint: { "text-color": LABEL_MUTED, "text-halo-color": HALO, "text-halo-width": 1.2 },
    },
    {
      id: "places-city", type: "symbol", source: "omt", "source-layer": "place", minzoom: 3.5,
      filter: ["in", ["get", "class"], ["literal", ["city", "town"]]],
      layout: {
        "text-field": name,
        "text-font": ["Noto Sans Regular"],
        "text-size": ["interpolate", ["linear"], ["zoom"], 4, ["match", ["get", "class"], "city", 11, 9], 12, ["match", ["get", "class"], "city", 18, 13]],
        "symbol-sort-key": ["coalesce", ["get", "rank"], 99],
      },
      paint: { "text-color": LABEL, "text-halo-color": HALO, "text-halo-width": 1.4 },
    },
    {
      id: "places-country", type: "symbol", source: "omt", "source-layer": "place", minzoom: 2.5, maxzoom: 7,
      filter: ["==", ["get", "class"], "country"],
      layout: {
        "text-field": name,
        "text-font": ["Noto Sans Bold"],
        "text-size": ["interpolate", ["linear"], ["zoom"], 2.5, 9, 6, 13],
        "text-transform": "uppercase",
        "text-letter-spacing": 0.12,
      },
      paint: {
        "text-color": "#a5a196", "text-halo-color": HALO, "text-halo-width": 1,
        "text-opacity": ["interpolate", ["linear"], ["zoom"], 2.5, 0, 3.2, 1],
      },
    },
    // Central banks: a bank badge that is always shown, plus a two-line label
    // ("Federal Reserve" / "Interest rate 3.75–4.00% ▲") once you zoom in a little.
    {
      id: "banks", type: "symbol", source: "banks",
      layout: {
        "icon-image": ["case", ["has", "rate"], "bank", "bank-muted"],
        "icon-size": ["interpolate", ["linear"], ["zoom"],
          ...[[1, 0.42], [4, 0.62], [8, 0.82], [15, 1]].flatMap(([z, s]) => [z, ["case", ["has", "rate"], s, s * 0.78]])],
        "icon-allow-overlap": true,
        "icon-ignore-placement": true,
      },
    },
    {
      id: "banks-label", type: "symbol", source: "banks", minzoom: 3.2,
      layout: {
        "text-field": ["format",
          ["get", "short"], {},
          ["case", ["has", "rate"], "\nInterest rate ", ""], { "text-color": "#a9a59a", "font-scale": 0.92 },
          ["case", ["has", "rate"], ["get", "rateText"], ""], { "text-font": ["literal", ["Noto Sans Bold"]], "font-scale": 0.92 },
          ["case", ["has", "arrow"], ["concat", " ", ["get", "arrow"]], ""],
          { "text-color": ["match", ["get", "dir"], "up", RED, "down", RATE_DOWN, LABEL], "font-scale": 0.8 },
          ["case", ["has", "via"], ["concat", " (", ["get", "via"], ")"], ""], { "text-color": "#a9a59a", "font-scale": 0.92 }],
        "text-font": ["Noto Sans Regular"],
        "text-size": ["interpolate", ["linear"], ["zoom"], 3.2, 11.5, 15, 14],
        "text-anchor": "left",
        "text-justify": "left",
        "text-line-height": 1.25,
        "text-offset": [1.35, 0],
        "text-optional": true,
        "symbol-sort-key": ["case", ["has", "rate"], 0, 1],
      },
      paint: { "text-color": "#f1ede2", "text-halo-color": HALO, "text-halo-width": 1.4 },
    },
  ],
};

// GeoJSON overlay layers need their sources to exist first, so they're split
// out of the style and added on load, keeping their place in the stacking order.
const OVERLAY_SOURCES = ["countries", "links", "banks"];
const ALL_LAYERS = STYLE.layers;
const OVERLAY_LAYERS = ALL_LAYERS.filter((l) => OVERLAY_SOURCES.includes(l.source));
STYLE.layers = ALL_LAYERS.filter((l) => !OVERLAY_SOURCES.includes(l.source));

/* ---------- geometry helpers ---------- */

function greatCircle([lng1, lat1], [lng2, lat2], steps = 64) {
  const toRad = Math.PI / 180;
  const [φ1, λ1, φ2, λ2] = [lat1 * toRad, lng1 * toRad, lat2 * toRad, lng2 * toRad];
  const d = 2 * Math.asin(Math.sqrt(Math.sin((φ2 - φ1) / 2) ** 2 + Math.cos(φ1) * Math.cos(φ2) * Math.sin((λ2 - λ1) / 2) ** 2));
  if (d === 0) return [[lng1, lat1], [lng2, lat2]];
  const coords = [];
  let prevLng = null;
  for (let i = 0; i <= steps; i++) {
    const f = i / steps;
    const A = Math.sin((1 - f) * d) / Math.sin(d), B = Math.sin(f * d) / Math.sin(d);
    const x = A * Math.cos(φ1) * Math.cos(λ1) + B * Math.cos(φ2) * Math.cos(λ2);
    const y = A * Math.cos(φ1) * Math.sin(λ1) + B * Math.cos(φ2) * Math.sin(λ2);
    const z = A * Math.sin(φ1) + B * Math.sin(φ2);
    let lng = Math.atan2(y, x) / toRad;
    const lat = Math.atan2(z, Math.sqrt(x * x + y * y)) / toRad;
    // Keep longitudes continuous so lines crossing the antimeridian don't wrap.
    if (prevLng !== null) while (lng - prevLng > 180) lng -= 360;
    if (prevLng !== null) while (prevLng - lng > 180) lng += 360;
    prevLng = lng;
    coords.push([lng, lat]);
  }
  return coords;
}

/* ---------- bank badge ---------- */

// The same classical-bank pictogram is used in the panel and popup as inline SVG.
export const BANK_SVG = `<svg class="bank-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.5 21.5 7.5v1.6h-19V7.5Z"/><rect x="4.2" y="10.4" width="2.2" height="7.4"/><rect x="8.6" y="10.4" width="2.2" height="7.4"/><rect x="13.2" y="10.4" width="2.2" height="7.4"/><rect x="17.6" y="10.4" width="2.2" height="7.4"/><rect x="2.5" y="18.8" width="19" height="2.4"/></svg>`;

function bankBadge(fill, ink) {
  const ratio = 2, size = 28 * ratio;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d");
  const r = 7 * ratio, inset = 1.5 * ratio;
  ctx.beginPath();
  ctx.roundRect(inset, inset, size - inset * 2, size - inset * 2, r);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = 1.5 * ratio;
  ctx.strokeStyle = "#000";
  ctx.stroke();
  // Pictogram drawn on the SVG's 24-unit grid, scaled into the badge.
  const s = (size * 0.6) / 24, o = size * 0.2;
  ctx.save();
  ctx.translate(o, o);
  ctx.scale(s, s);
  ctx.fillStyle = ink;
  ctx.beginPath();
  ctx.moveTo(12, 2.5); ctx.lineTo(21.5, 7.5); ctx.lineTo(21.5, 9.1); ctx.lineTo(2.5, 9.1); ctx.lineTo(2.5, 7.5); ctx.closePath();
  ctx.fill();
  for (const x of [4.2, 8.6, 13.2, 17.6]) ctx.fillRect(x, 10.4, 2.2, 7.4);
  ctx.fillRect(2.5, 18.8, 19, 2.4);
  ctx.restore();
  return { image: ctx.getImageData(0, 0, size, size), options: { pixelRatio: ratio } };
}

/* ---------- the map ---------- */

// Globe diameter is ~355px at zoom 1.55 with this center; aim for ~72% of the short side.
function initialZoom(el) {
  const side = Math.min(el.clientWidth || innerWidth, el.clientHeight || innerHeight);
  return Math.max(1, Math.min(2.6, 1.55 + Math.log2((side * 0.72) / 355)));
}

export function createWorldMap(container, handlers) {
  const map = new MapLibre({
    container,
    style: STYLE,
    center: [10, 22],
    zoom: initialZoom(container),
    minZoom: 0.6,
    maxZoom: 19,
    maxPitch: 70,
    attributionControl: { compact: true },
    renderWorldCopies: false,
  });

  const ready = new Promise((resolve) => map.on("load", resolve));
  const countryIds = new Map(); // iso -> numeric feature id
  const ripples = new Map(); // iso -> Marker
  let hoveredIso = null;
  let padding = { top: 0, bottom: 0, left: 0, right: 0 };

  map.on("style.load", () => {
    for (const [id, fill, ink] of [["bank", "#f1ede2", "#111"], ["bank-muted", "#5c5a54", "#1a1a1a"]]) {
      const { image, options } = bankBadge(fill, ink);
      if (!map.hasImage(id)) map.addImage(id, image, options);
    }
    for (const id of OVERLAY_SOURCES) map.addSource(id, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    const order = ALL_LAYERS.map((l) => l.id);
    for (const layer of OVERLAY_LAYERS) {
      const before = order.slice(order.indexOf(layer.id) + 1).find((id) => map.getLayer(id));
      map.addLayer(layer, before);
    }
  });

  /* hover tooltip */
  const tip = document.createElement("div");
  tip.className = "map-tip";
  container.appendChild(tip);

  // Extra layers (flights, quakes, ...) register their own tooltip and click.
  const interactive = []; // { layers, tooltip(feature), click?(feature) }
  const pickExtra = (point) => {
    for (const entry of interactive) {
      const layers = entry.layers.filter((id) => map.getLayer(id) && map.getLayoutProperty(id, "visibility") !== "none");
      if (!layers.length) continue;
      const feature = map.queryRenderedFeatures(point, { layers })[0];
      if (feature) return { entry, feature };
    }
    return null;
  };

  map.on("mousemove", (e) => {
    const bank = map.queryRenderedFeatures(e.point, { layers: ["banks", "banks-label"] })[0];
    const extra = bank ? null : pickExtra(e.point);
    const country = !bank && !extra && map.getZoom() < 6.5 ? map.queryRenderedFeatures(e.point, { layers: ["countries-fill"] })[0] : null;
    const iso = country?.properties.iso ?? null;
    if (iso !== hoveredIso) {
      if (hoveredIso && countryIds.has(hoveredIso)) map.setFeatureState({ source: "countries", id: countryIds.get(hoveredIso) }, { hover: false });
      if (iso) map.setFeatureState({ source: "countries", id: countryIds.get(iso) }, { hover: true });
      hoveredIso = iso;
      handlers.onCountryHover?.(iso);
    }
    const html = bank
      ? handlers.bankTooltip?.(bank.properties)
      : extra ? extra.entry.tooltip(extra.feature) : iso ? handlers.countryTooltip?.(iso) : null;
    map.getCanvas().style.cursor = bank || iso || extra?.entry.click ? "pointer" : "";
    if (html) {
      tip.innerHTML = html;
      tip.style.transform = `translate(${e.point.x + 14}px, ${e.point.y + 14}px)`;
      tip.classList.add("on");
    } else {
      tip.classList.remove("on");
    }
  });
  // Not movestart: the idle spin jumps the camera every frame.
  for (const ev of ["mouseout", "click", "dragstart", "zoomstart"]) map.on(ev, () => tip.classList.remove("on"));

  let swallowClick = false;
  map.on("click", (e) => {
    // A just-finished area drag should not also select the country under the cursor.
    if (swallowClick) {
      swallowClick = false;
      return;
    }
    const bank = map.queryRenderedFeatures(e.point, { layers: ["banks", "banks-label"] })[0];
    if (bank) return handlers.onBankClick?.(bank.properties);
    const extra = pickExtra(e.point);
    if (extra?.entry.click) return extra.entry.click(extra.feature);
    if (extra) return;
    const country = map.getZoom() < 6.5 ? map.queryRenderedFeatures(e.point, { layers: ["countries-fill"] })[0] : null;
    if (country) handlers.onCountryClick?.(country.properties.iso);
  });

  /* slow spin while idle */
  let spinning = true;
  let idleTimer = null;
  let last = performance.now();
  function spin(now) {
    const dt = Math.min(now - last, 100);
    last = now;
    if (spinning && !map.isMoving() && map.getZoom() < 3.2) {
      const c = map.getCenter();
      map.jumpTo({ center: [c.lng + dt * 0.0035, c.lat] });
    }
    requestAnimationFrame(spin);
  }
  requestAnimationFrame(spin);
  let userMoving = false;
  const pause = () => {
    spinning = false;
    clearTimeout(idleTimer);
  };
  for (const ev of ["mousedown", "touchstart", "wheel", "dragstart"]) map.on(ev, pause);
  // Only gestures carry an originalEvent; camera animations we start ourselves don't.
  map.on("movestart", (e) => {
    if (e.originalEvent) userMoving = true;
  });
  map.on("moveend", () => {
    if (!userMoving) return;
    userMoving = false;
    handlers.onUserMoveEnd?.(map.getCenter(), map.getZoom());
  });
  // Ripples describe whole countries, so hide them once you're down at city level.
  map.on("zoom", () => {
    container.classList.toggle("street-level", map.getZoom() > 6.5);
    container.classList.toggle("zoomed", map.getZoom() > 3);
  });

  /* public API */
  return {
    map,
    ready,

    addInteractive(entry) {
      interactive.push(entry);
    },

    // Insert a layer just under the first of `beforeIds` that exists.
    addLayerBelow(layer, beforeIds) {
      map.addLayer(layer, beforeIds.find((id) => map.getLayer(id)));
    },

    resumeSpinSoon(ms = 6000) {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => (spinning = true), ms);
    },
    stopSpin: pause,

    setPadding(p, { animate = true } = {}) {
      padding = { ...padding, ...p };
      if (animate) map.easeTo({ padding, duration: 450 });
      else map.setPadding(padding);
    },

    setCountries(features) {
      features.forEach((f, i) => {
        f.id = i;
        countryIds.set(f.properties.iso, i);
      });
      map.getSource("countries").setData({ type: "FeatureCollection", features });
    },

    setCountryState(iso, stateObj) {
      if (countryIds.has(iso)) map.setFeatureState({ source: "countries", id: countryIds.get(iso) }, stateObj);
    },

    flyToCountry(bounds) {
      map.fitBounds(bounds, { padding: { top: 70, bottom: 70, left: 70, right: 70 + padding.right }, maxZoom: 5, duration: 1500, pitch: 0, bearing: 0 });
    },

    swallowNextClick() {
      swallowClick = true;
    },

    // City scale stays flat. An address tilts so the building reads in 3D.
    flyToCity(lng, lat, zoom = 11.5, pitch = 0) {
      map.flyTo({
        center: [lng, lat],
        zoom,
        pitch,
        bearing: pitch ? -18 : 0,
        duration: pitch ? 3000 : 2400,
        essential: true,
        padding: { top: 70, bottom: 70, left: 70, right: 70 + padding.right },
      });
    },

    flyToBuilding(lng, lat) {
      map.flyTo({ center: [lng, lat], zoom: 17, pitch: 0, bearing: 0, duration: 3200, essential: true });
    },

    zoomOut() {
      map.easeTo({ zoom: Math.min(map.getZoom(), initialZoom(container)), pitch: 0, bearing: 0, duration: 1100 });
    },

    setLinks(from, links, highlightIso) {
      map.getSource("links")?.setData({
        type: "FeatureCollection",
        features: links.map((l) => ({
          type: "Feature",
          properties: { iso: l.iso, weight: l.weight, highlight: l.iso === highlightIso },
          geometry: { type: "LineString", coordinates: greatCircle([from.lng, from.lat], [l.lng, l.lat]) },
        })),
      });
    },

    setBanks(banks) {
      map.getSource("banks").setData({
        type: "FeatureCollection",
        features: banks.map((b) => ({ type: "Feature", properties: b, geometry: { type: "Point", coordinates: [b.lng, b.lat] } })),
      });
    },

    // Steady ripples for countries with news in the last 2 hours.
    setRipples(list) {
      const keep = new Set();
      for (const r of list) {
        keep.add(r.iso);
        let marker = ripples.get(r.iso);
        if (!marker) {
          const el = document.createElement("div");
          el.className = "ripple";
          el.innerHTML = "<i></i><i></i><b></b>";
          marker = new Marker({ element: el, opacityWhenCovered: "0" }).setLngLat([r.lng, r.lat]).addTo(map);
          ripples.set(r.iso, marker);
        }
        const el = marker.getElement();
        el.style.setProperty("--a", r.alpha.toFixed(2));
        el.style.setProperty("--p", `${Math.round(r.period)}ms`);
        el.style.setProperty("--s", `${Math.round(r.size)}px`);
      }
      for (const [iso, marker] of ripples) {
        if (!keep.has(iso)) {
          marker.remove();
          ripples.delete(iso);
        }
      }
    },

    // A one-off pulse (and optional headline bubble) for a brand-new story.
    burst(lng, lat, bubble) {
      const el = document.createElement("div");
      el.className = "burst";
      const marker = new Marker({ element: el, opacityWhenCovered: "0" }).setLngLat([lng, lat]).addTo(map);
      setTimeout(() => marker.remove(), 2200);
      if (!bubble) return;
      const b = document.createElement("div");
      b.className = "bubble-anchor";
      b.innerHTML = `<div class="bubble">${bubble}</div>`;
      const bm = new Marker({ element: b, anchor: "bottom", offset: [0, -10], opacityWhenCovered: "0" }).setLngLat([lng, lat]).addTo(map);
      setTimeout(() => bm.remove(), 6000);
    },

    popup(lng, lat, html) {
      return new Popup({ closeButton: true, maxWidth: "300px", className: "bank-popup", offset: 12 })
        .setLngLat([lng, lat])
        .setHTML(html)
        .addTo(map);
    },
  };
}
