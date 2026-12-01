"""World Ontology dev server.

Serves the static front end from ./public and exposes a small API that proxies
Google News RSS (news), the IMF and World Bank (economics), and streams AI
country briefings (see ai.py). Standard library only, so it runs anywhere
Python 3.9+ is installed:

    python server.py            # http://localhost:8000
    python server.py --port 9000
"""

from __future__ import annotations

import argparse
import json
import math
import re
import threading
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from email.utils import parsedate_to_datetime
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import ai
import live_layers

ROOT = Path(__file__).resolve().parent
PUBLIC = ROOT / "public"
USER_AGENT = "Mozilla/5.0 (WorldOntology; personal news globe)"

GNEWS_SEARCH = "https://news.google.com/rss/search?q={q}&hl=en-US&gl=US&ceid=US:en"
GNEWS_TOPIC = "https://news.google.com/rss/headlines/section/topic/{topic}?hl=en-US&gl=US&ceid=US:en"
LIVE_TOPICS = ["WORLD", "BUSINESS", "NATION", "TECHNOLOGY"]
# Topic feeds lag by hours; time-boxed searches surface what broke recently.
LIVE_SEARCHES = [
    "world when:2h",
    "(government OR president OR minister OR election) when:2h",
    "(economy OR market OR trade OR tariffs) when:2h",
    "(war OR military OR attack OR strike) when:2h",
]

SECTIONS = {
    "politics": "(politics OR election OR government OR parliament OR president OR minister)",
    "economy": "(economy OR GDP OR inflation OR \"central bank\" OR trade OR tariffs)",
    "real_estate": "(\"real estate\" OR housing OR property OR mortgage OR rent)",
    "business": "(business OR company OR stocks OR market OR investment)",
    "security": "(military OR conflict OR defense OR war OR attack)",
    "tech": "(technology OR tech OR AI OR startup OR semiconductor)",
}

WB_INDICATORS = {
    "gdp": "NY.GDP.MKTP.CD",
    "gdp_growth": "NY.GDP.MKTP.KD.ZG",
    "gdp_per_capita": "NY.GDP.PCAP.CD",
    "inflation": "FP.CPI.TOTL.ZG",
    "unemployment": "SL.UEM.TOTL.ZS",
    "population": "SP.POP.TOTL",
}

# IMF World Economic Outlook (DataMapper): one fast request per indicator
# covers every country, including current-year estimates. (code, multiplier)
IMF_INDICATORS = {
    "gdp": ("NGDPD", 1e9),
    "gdp_growth": ("NGDP_RPCH", 1),
    "gdp_per_capita": ("NGDPDPC", 1),
    "inflation": ("PCPIPCH", 1),
    "unemployment": ("LUR", 1),
    "population": ("LP", 1e6),
}

# Natural Earth ADM0_A3 codes that differ from each source's country codes.
IMF_CODES = {"KOS": "UVK", "PSX": "WBG", "SDS": "SSD"}
WB_CODES = {"KOS": "XKX", "PSX": "PSE", "SDS": "SSD"}

pool = ThreadPoolExecutor(max_workers=16)
# The World Bank API throttles bursts of parallel requests.
wb_pool = ThreadPoolExecutor(max_workers=2)


class TTLCache:
    def __init__(self):
        self._data: dict[str, tuple[float, object]] = {}
        self._lock = threading.Lock()

    def get(self, key, ttl, producer):
        now = time.time()
        with self._lock:
            hit = self._data.get(key)
            if hit and now - hit[0] < ttl:
                return hit[1]
        value = producer()
        with self._lock:
            self._data[key] = (now, value)
        return value


cache = TTLCache()


def http_get(url: str, timeout: float = 12, retries: int = 2) -> bytes:
    last_err = None
    for attempt in range(retries + 1):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "*/*"})
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return resp.read()
        except Exception as err:  # noqa: BLE001 - upstream flakiness is expected
            last_err = err
            time.sleep(0.6 * (attempt + 1))
    raise last_err


def parse_rss(raw: bytes) -> list[dict]:
    items = []
    root = ET.fromstring(raw)
    for item in root.iter("item"):
        title = (item.findtext("title") or "").strip()
        source_el = item.find("source")
        source = source_el.text.strip() if source_el is not None and source_el.text else ""
        if source and title.endswith(" - " + source):
            title = title[: -len(" - " + source)]
        published = None
        pub = item.findtext("pubDate")
        if pub:
            try:
                published = parsedate_to_datetime(pub).timestamp()
            except (TypeError, ValueError):
                pass
        items.append({
            "id": (item.findtext("guid") or item.findtext("link") or title).strip(),
            "title": title,
            "link": (item.findtext("link") or "").strip(),
            "source": source,
            "published": published,
        })
    return items


def fetch_search(query: str) -> list[dict]:
    return parse_rss(http_get(GNEWS_SEARCH.format(q=urllib.parse.quote(query))))


def country_news(name: str) -> dict:
    def section(key_query):
        key, query = key_query
        try:
            return key, fetch_search(f"{phrase} {query} when:7d")
        except Exception:  # noqa: BLE001
            return key, []

    phrase = name if '"' in name else f'"{name}"'
    results = dict(pool.map(section, SECTIONS.items()))

    # Google News returns the same story under several sections; keep each
    # story only in the first section it appears in.
    seen: set[str] = set()
    sections = {}
    for key in SECTIONS:
        unique = []
        for item in results.get(key, []):
            norm = re.sub(r"\W+", "", item["title"].lower())[:80]
            if norm in seen:
                continue
            seen.add(norm)
            unique.append(item)
        sections[key] = unique[:8]
    return {"country": name, "fetched": time.time(), "sections": sections}


def live_feed() -> dict:
    def feed(url):
        try:
            return parse_rss(http_get(url))
        except Exception:  # noqa: BLE001
            return []

    urls = [GNEWS_TOPIC.format(topic=t) for t in LIVE_TOPICS]
    urls += [GNEWS_SEARCH.format(q=urllib.parse.quote(q)) for q in LIVE_SEARCHES]
    merged: dict[str, dict] = {}
    for items in pool.map(feed, urls):
        for item in items:
            merged.setdefault(item["id"], item)
    items = sorted(merged.values(), key=lambda i: i["published"] or 0, reverse=True)
    return {"fetched": time.time(), "items": items[:300]}


def imf_indicator(code: str, scale: float) -> dict[str, list[dict]]:
    def fetch():
        payload = json.loads(http_get(f"https://www.imf.org/external/datamapper/api/v1/{code}", timeout=20))
        this_year = time.gmtime().tm_year
        table = {}
        for iso, years in payload["values"][code].items():
            table[iso] = sorted(
                ({"year": int(y), "value": v * scale} for y, v in years.items()
                 if v is not None and int(y) <= this_year),
                key=lambda r: r["year"],
            )
        return table

    return cache.get(f"imf:{code}", 86400, fetch)


def imf_economics(code: str) -> dict:
    indicators = {}
    for key, (imf_code, scale) in IMF_INDICATORS.items():
        try:
            indicators[key] = imf_indicator(imf_code, scale).get(code, [])[-27:]
        except Exception:  # noqa: BLE001
            indicators[key] = []
    return indicators


def economics(ne_code: str) -> dict:
    indicators = imf_economics(IMF_CODES.get(ne_code, ne_code))
    if indicators["gdp"]:
        return {"iso3": ne_code, "source": "IMF WEO · latest years are estimates", "indicators": indicators}
    return {"iso3": ne_code, "source": "World Bank", "indicators": world_bank_economics(WB_CODES.get(ne_code, ne_code))}


def world_bank_economics(iso3: str) -> dict:
    def fetch(code):
        url = (f"https://api.worldbank.org/v2/country/{iso3}/indicator/{code}"
               f"?format=json&date=2000:2030&per_page=60")
        payload = json.loads(http_get(url, timeout=8, retries=0))
        rows = payload[1] if len(payload) > 1 and payload[1] else []
        return sorted(
            ({"year": int(r["date"]), "value": r["value"]} for r in rows if r["value"] is not None),
            key=lambda r: r["year"],
        )

    def indicator(key_code):
        key, code = key_code
        try:
            # Failures raise before reaching the cache, so they are retried next time.
            return key, cache.get(f"wb:{iso3}:{code}", 86400, lambda: fetch(code))
        except Exception:  # noqa: BLE001
            return key, []

    # Only the headline series: this is a slow fallback for the handful of
    # territories the IMF doesn't cover.
    wanted = {k: WB_INDICATORS[k] for k in ("gdp", "population")}
    return {key: [] for key in WB_INDICATORS} | dict(wb_pool.map(indicator, wanted.items()))


def policy_rates() -> dict:
    """Latest central bank policy rates from the BIS, keyed by BIS area code."""
    start = f"{time.gmtime().tm_year - 3}-01-01"
    raw = http_get(
        f"https://stats.bis.org/api/v1/data/WS_CBPOL/D.?startPeriod={start}&format=csv&detail=dataonly",
        timeout=60,
    ).decode("utf-8", errors="replace")
    by_area: dict[str, list[tuple[str, float]]] = {}
    for line in raw.splitlines()[1:]:
        parts = line.split(",")
        if len(parts) < 4 or not parts[3]:
            continue
        try:
            value = float(parts[3])
        except ValueError:
            continue
        if math.isfinite(value):
            by_area.setdefault(parts[1], []).append((parts[2], value))

    out = {}
    for area, obs in by_area.items():
        obs.sort()
        as_of, rate = obs[-1]
        changed, previous = None, None
        for i in range(len(obs) - 1, 0, -1):
            if obs[i][1] != obs[i - 1][1]:
                changed, previous = obs[i][0], obs[i - 1][1]
                break
        monthly: dict[str, float] = {}
        for day, value in obs:
            monthly[day[:7]] = value
        out[area] = {
            "rate": rate,
            "as_of": as_of,
            "changed": changed,
            "previous": previous,
            "since": obs[0][0],
            "history": [{"month": m, "rate": v} for m, v in monthly.items()],
        }
    return {"source": "BIS central bank policy rates", "areas": out}


def places(query: str) -> dict:
    """Cities matching a name, from the Open-Meteo geocoder (GeoNames)."""
    url = "https://geocoding-api.open-meteo.com/v1/search?" + urllib.parse.urlencode({
        "name": query,
        "count": 6,
        "language": "en",
        "format": "json",
    })
    data = json.loads(http_get(url, timeout=8, retries=1))
    found = []
    for item in data.get("results") or []:
        lat, lng = item.get("latitude"), item.get("longitude")
        name = (item.get("name") or "").strip()
        if not name or lat is None or lng is None:
            continue
        found.append({
            "name": name,
            "country": item.get("country") or "",
            "country_code": (item.get("country_code") or "").upper(),
            "admin": item.get("admin1") or "",
            "lat": lat,
            "lng": lng,
            "population": item.get("population") or 0,
        })
    return {"places": found}


def addresses(query: str) -> dict:
    """Streets and house numbers from Photon (OpenStreetMap)."""
    url = "https://photon.komoot.io/api/?" + urllib.parse.urlencode({"q": query, "limit": 6, "lang": "en"})
    data = json.loads(http_get(url, timeout=8, retries=1))
    found = []
    seen = set()
    for feature in data.get("features") or []:
        props = feature.get("properties") or {}
        coords = (feature.get("geometry") or {}).get("coordinates") or []
        if len(coords) < 2:
            continue
        lng, lat = coords[0], coords[1]
        number = str(props.get("housenumber") or "").strip()
        street = (props.get("street") or "").strip()
        name = (props.get("name") or "").strip()
        # Cities already come from the place search.
        if props.get("osm_key") in ("place", "boundary") and not number:
            continue
        if number and street:
            title = f"{number} {street}"
            level = "address"
        elif street:
            title = street
            level = "street"
        elif name:
            title = name
            level = "address"
        else:
            continue
        key = (title.lower(), round(lat, 4), round(lng, 4))
        if key in seen:
            continue
        seen.add(key)
        city = props.get("city") or props.get("town") or props.get("village") or props.get("district") or ""
        found.append({
            "name": title,
            "detail": name if name and name.lower() not in title.lower() else "",
            "city": city,
            "admin": props.get("state") or "",
            "country": props.get("country") or "",
            "country_code": (props.get("countrycode") or "").upper(),
            "lat": lat,
            "lng": lng,
            "level": level,
            "osm_key": props.get("osm_key") or "",
            "osm_value": props.get("osm_value") or "",
        })
    return {"addresses": found}


_PLACE_WORDS = {
    "should", "i", "we", "you", "go", "going", "to", "the", "a", "an", "right", "now",
    "what", "whats", "what's", "how", "is", "are", "there", "traffic", "like", "weather",
    "currently", "please", "can", "could", "would", "eat", "eating", "at", "visit",
    "around", "near", "me", "here", "this", "get", "drive", "driving", "from", "and",
    "or", "of", "in", "on", "for", "my", "our", "it", "its", "be", "do", "does", "about",
}

EXTRACT_SYSTEM = """You pick the real-world place a map user is asking about.
Reply with JSON only, no markdown: {"place": "<name a geocoder can find>", "use_here": false}
If they name a venue, street, or neighborhood, put that in place and add the city when you know it.
Example: Eaton Centre -> "Eaton Centre, Toronto".
use_here is true only when they mean the spot already on the map and name nothing new.
If a previous place is given and this question names no new place, repeat that place.
If there is no place, use an empty string."""

ASK_SYSTEM = """You are the desk at World Ontology. Someone is looking at a live map and asking a practical question.
Use ONLY the live snapshot. Do not invent speeds, delays, temperatures, or incidents.
Answer in 2 to 4 short sentences, plain text, no headings and no bullet marks.
Answer the question they actually asked.
If they only typed a place name, give a quick live read of it: the weather, then road traffic and any incident worth knowing. No go or wait verdict.
Only when they ask whether to go, leave, or drive, start with go, wait, or it depends, and the reason. Then say how the nearest road compares with normal, mention an incident only if it would actually slow them, and mention the weather only when it changes the decision.
If they ask about weather, lead with the weather.
The speeds are for the nearest measured road segment, not a door-to-door trip. If a part of the snapshot is missing, say you can't see that."""


def guess_place(question: str) -> str:
    """Pull a geocodable name out of a question when no model is available."""
    text = re.split(r"[?\n.]", question, maxsplit=1)[0]
    text = re.sub(r"[^\w\s,'.&-]", " ", text)
    words = [word for word in text.split() if word.lower() not in _PLACE_WORDS]
    return " ".join(words).strip(" ,")


def _place_score(hit: dict) -> int:
    text = f"{hit.get('name', '')} {hit.get('detail', '')}".lower()
    score = 0
    if re.search(r"level\s*\d+", text):
        score -= 8
    if any(word in text for word in ("shipping", "receiving", "bicycle", "bus stop", "loading", "parking")):
        score -= 4
    if hit.get("osm_value") in ("mall", "marketplace", "department_store"):
        score += 6
    if hit.get("osm_key") == "highway" and hit.get("osm_value") == "footway":
        score -= 3
    if hit.get("detail"):
        score += 1
    return score


def _city_hit(city: dict) -> dict:
    return {
        "name": city["name"], "detail": "", "city": city.get("admin") or "",
        "country": city.get("country") or "", "country_code": city.get("country_code") or "",
        "lat": city["lat"], "lng": city["lng"], "level": "city",
    }


def _exact_city(query: str) -> dict | None:
    """"Seoul" or "Seoul, South Korea" is the city, not a building in it."""
    head, _, rest = query.partition(",")
    head, rest = head.strip().casefold(), rest.strip().casefold()
    if not head or re.search(r"\d", head):
        return None
    for city in places(head)["places"][:5]:
        if city["name"].casefold() != head:
            continue
        if rest and rest not in {(city.get("country") or "").casefold(), (city.get("admin") or "").casefold()}:
            continue
        return city
    return None


def locate(query: str) -> dict | None:
    city = _exact_city(query)
    if city:
        return _city_hit(city)
    found = addresses(query)["addresses"]
    # "Eaton Centre" by itself comes back as indoor footways. Search again
    # with the city those footways sit in, which surfaces the actual building.
    if found and all(re.search(r"level\s*\d+", f"{hit.get('name', '')}", re.I) for hit in found):
        base = re.sub(r"\blevel\s*\d+\b", "", found[0]["name"], flags=re.I).strip()
        city = found[0].get("city") or ""
        found = addresses(f"{base} {city}".strip())["addresses"] or found
    if found:
        return max(found, key=_place_score)
    cities = places(query)["places"]
    return _city_hit(cities[0]) if cities else None


def _json_object(text: str) -> dict:
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end < start:
        return {}
    try:
        value = json.loads(text[start:end + 1])
    except ValueError:
        return {}
    return value if isinstance(value, dict) else {}


def parse_area(raw) -> tuple | None:
    """A dragged rectangle as (west, south, east, north), capped so it stays local."""
    if not isinstance(raw, dict):
        return None
    try:
        west, south, east, north = (float(raw[name]) for name in ("west", "south", "east", "north"))
    except (KeyError, TypeError, ValueError):
        return None
    if not all(math.isfinite(v) for v in (west, south, east, north)):
        return None
    if west >= east or south >= north or north - south > 40 or east - west > 40:
        return None
    mid_lat, mid_lng = (south + north) / 2, (west + east) / 2
    half_lat = min((north - south) / 2, 0.6)
    half_lng = min((east - west) / 2, 0.6)
    return (mid_lng - half_lng, mid_lat - half_lat, mid_lng + half_lng, mid_lat + half_lat)


def area_name(lat: float, lon: float) -> str:
    """Neighborhood and city under a point, for labeling a drawn rectangle."""
    def fetch():
        url = "https://photon.komoot.io/reverse?" + urllib.parse.urlencode({"lat": f"{lat:.4f}", "lon": f"{lon:.4f}", "lang": "en"})
        data = json.loads(http_get(url, timeout=8, retries=0))
        props = ((data.get("features") or [{}])[0].get("properties") or {})
        local = props.get("district") or props.get("locality") or props.get("name") or ""
        city = props.get("city") or props.get("town") or props.get("state") or ""
        country = props.get("country") or ""
        bits = []
        for part in (local, city, country):
            if part and part not in bits:
                bits.append(part)
        return ", ".join(bits[:3])

    try:
        return cache.get(f"rev:{lat:.2f},{lon:.2f}", 6 * 3600, fetch)
    except Exception:  # noqa: BLE001 - a missing label just falls back to "the area you selected"
        return ""


def resolve_place(question: str, previous: str) -> tuple[str, bool]:
    """Return (place query, use the map center)."""
    if ai.provider():
        try:
            raw = ai.complete(
                EXTRACT_SYSTEM,
                f"Previous place: {previous or 'none'}\nQuestion: {question}",
                120,
            )
            data = _json_object(raw)
            place = str(data.get("place") or "").strip()
            if data.get("use_here") and not place:
                return "", True
            if place:
                return place[:120], False
        except ai.AIError:
            pass
    guessed = guess_place(question)
    if guessed:
        return guessed, False
    if previous:
        return previous, False
    return "", True


def place_label(hit: dict) -> str:
    bits = [hit.get("detail") or hit.get("name") or ""]
    for part in (hit.get("city"), hit.get("country")):
        if part and part not in bits:
            bits.append(part)
    return ", ".join(bit for bit in bits if bit)


def describe_snapshot(label: str, snap: dict, area: bool = False) -> str:
    lines = [f"Place: {label}"]
    if area:
        lines.append("The user dragged a rectangle on the map. The road speed is the middle of that rectangle. The incidents are inside it.")
    traffic = snap["traffic"]
    if traffic.get("available") and traffic.get("usual_kmh"):
        lines.append(
            "Nearest road: "
            f"{traffic['current_kmh']} km/h now, {traffic['usual_kmh']} km/h when clear, "
            f"speed ratio {traffic.get('speed_ratio')}, "
            f"segment travel {traffic.get('travel_seconds')}s vs usual {traffic.get('usual_seconds')}s, "
            f"closed={traffic.get('closed')}."
        )
    else:
        lines.append("Nearest road: no live traffic here. The traffic provider does not cover every country, so say that plainly instead of hedging.")
    if snap["incidents"]:
        lines.append("Nearby incidents:")
        for inc in snap["incidents"]:
            where = f" from {inc['from']} to {inc['to']}" if inc.get("from") else ""
            delay = f", delay {inc['delay_seconds']}s" if inc.get("delay_seconds") else ""
            lines.append(f"- {inc['what']}{where}{delay}")
    else:
        lines.append("Nearby incidents: none reported in the surrounding few blocks.")
    weather = snap["weather"]
    if weather.get("available"):
        lines.append(
            f"Weather: {weather['summary']}, {weather['temp_c']}°C, "
            f"precipitation {weather.get('precipitation_mm')} mm, wind {weather.get('wind_kmh')} km/h."
        )
    else:
        lines.append("Weather: unavailable.")
    return "\n".join(lines)


def factual_answer(label: str, snap: dict, area: bool = False) -> str:
    """A direct answer from the numbers, used when no model key is set."""
    parts = []
    traffic = snap["traffic"]
    ratio = traffic.get("speed_ratio")
    where = "In " + label if area else "At " + label
    if traffic.get("closed"):
        parts.append(f"The road in the middle of {label} is closed." if area else f"The road beside {label} is closed.")
    elif traffic.get("available") and traffic.get("current_kmh") is not None and traffic.get("usual_kmh"):
        if ratio is None or ratio >= 0.85:
            pace = "moving about as usual"
        elif ratio >= 0.6:
            pace = "slower than usual"
        else:
            pace = "much slower than usual"
        parts.append(
            f"{where}, the nearest road is {pace}: "
            f"{traffic['current_kmh']:.0f} km/h, where {traffic['usual_kmh']:.0f} km/h is normal."
        )
    else:
        parts.append(f"I can't see live traffic for {label}.")
    incident = (snap["incidents"] or [None])[0]
    if incident:
        where = f" between {incident['from']} and {incident['to']}" if incident.get("from") else ""
        parts.append(f"Nearby: {incident['what']}{where}.")
    weather = snap["weather"]
    if weather.get("available"):
        parts.append(f"It's {weather['summary']} and {weather['temp_c']:.0f}°C.")
    return " ".join(parts)


BRIEFING_TTL = 1200
briefings: dict[str, tuple[float, str]] = {}


class Handler(SimpleHTTPRequestHandler):
    # Browsers refuse ES modules with the wrong MIME type, and Windows' registry
    # can report odd values for these extensions.
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".mjs": "text/javascript",
        ".css": "text/css",
        ".json": "application/json",
        ".geojson": "application/geo+json",
    }

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(PUBLIC), **kwargs)

    def end_headers(self):
        if not self.path.startswith("/api/"):
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def log_message(self, fmt, *args):
        if "/api/" in (str(args[0]) if args else ""):
            super().log_message(fmt, *args)

    def send_json(self, data, status=200):
        body = json.dumps(data).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def send_tile(self, body: bytes | None):
        if not body:
            self.send_response(204 if body == b"" else 404)
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Type", "application/vnd.mapbox-vector-tile")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", f"max-age={live_layers.TILE_TTL}")
        self.end_headers()
        self.wfile.write(body)

    def live_layer(self, path: str, qs):
        num = lambda name, default=None: float((qs.get(name) or [default])[0])  # noqa: E731
        if path == "/api/layers":
            return self.send_json(live_layers.status())
        if path.startswith("/api/tiles/"):
            parts = path.split("/")[3:]
            if len(parts) != 4 or not all(p.isdigit() for p in parts[1:]):
                return self.send_json({"error": "bad tile path"}, 400)
            kind, z, x, y = parts[0], *map(int, parts[1:])
            return self.send_tile(live_layers.tomtom_tile(kind, z, x, y))
        if path == "/api/flights":
            return self.send_json(live_layers.flights(num("lat"), num("lon"), num("r", 150)))
        if path == "/api/ships":
            west, south, east, north = map(float, (qs.get("bbox") or ["-180,-90,180,90"])[0].split(","))
            return self.send_json(live_layers.ships.query(west, south, east, north))
        if path == "/api/quakes":
            return self.send_json(live_layers.quakes())
        return self.send_json({"error": "not found"}, 404)

    def stream_summary(self, qs):
        query = (qs.get("country") or [""])[0].strip()
        name = (qs.get("name") or [query])[0].strip()
        iso3 = re.sub(r"[^A-Z]", "", (qs.get("iso3") or [""])[0].upper())[:3]
        refresh = (qs.get("refresh") or [""])[0] == "1"
        if not query:
            return self.send_json({"error": "country is required"}, 400)

        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()

        # Event names avoid "error", which EventSource reserves for transport errors.
        def send(event, data):
            self.wfile.write(f"event: {event}\ndata: {json.dumps(data)}\n\n".encode())
            self.wfile.flush()

        try:
            config = ai.provider()
            if not config:
                return send("fail", {"code": "no_key"})
            send("meta", {"provider": config[0], "model": config[1]})

            hit = briefings.get(query)
            if hit and not refresh and time.time() - hit[0] < BRIEFING_TTL:
                send("chunk", {"text": hit[1]})
                return send("done", {"generated": hit[0], "cached": True})

            news = cache.get(f"news:{query}", 600, lambda: country_news(query))
            econ = economics(iso3) if len(iso3) == 3 else {}
            parts = []
            try:
                for text in ai.stream_briefing(name, news, econ):
                    parts.append(text)
                    send("chunk", {"text": text})
            except ai.AIError as err:
                return send("fail", {"code": "provider", "message": str(err)})
            now = time.time()
            briefings[query] = (now, "".join(parts))
            send("done", {"generated": now, "cached": False})
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass  # the user clicked another country mid-stream
        except Exception as err:  # noqa: BLE001 - headers are already sent
            try:
                send("fail", {"code": "server", "message": str(err)})
            except OSError:
                pass

    def stream_ask(self, payload: dict):
        question = re.sub(r"\s+", " ", str(payload.get("q") or "")).strip()[:400]
        if len(question) < 2:
            return self.send_json({"error": "question is required"}, 400)
        previous = re.sub(r"\s+", " ", str(payload.get("place") or "")).strip()[:120]
        history = []
        for turn in (payload.get("history") or [])[-6:]:
            if not isinstance(turn, dict):
                continue
            role = turn.get("role")
            content = re.sub(r"\s+", " ", str(turn.get("content") or "")).strip()[:600]
            if role in ("user", "assistant") and content:
                history.append((role, content))

        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()

        def send(event, data):
            self.wfile.write(f"event: {event}\ndata: {json.dumps(data)}\n\n".encode())
            self.wfile.flush()

        try:
            area = parse_area(payload.get("area"))
            query, use_here = resolve_place(question, previous)
            use_area = bool(area) and (use_here or not query)
            hit = None if use_area or use_here or not query else locate(query)
            center = payload.get("center") if isinstance(payload.get("center"), dict) else {}
            try:
                clat, clng = float(center.get("lat")), float(center.get("lng"))
                has_center = math.isfinite(clat) and math.isfinite(clng)
            except (TypeError, ValueError):
                has_center = False
            if use_area:
                west, south, east, north = area
                lat, lng = (south + north) / 2, (west + east) / 2
                named = area_name(lat, lng)
                label = f"the area around {named}" if named else "the area you selected"
                send("place", {"label": label, "keep": True, "layers": ["traffic", "incidents"]})
            elif hit:
                lat, lng = hit["lat"], hit["lng"]
                label = place_label(hit)
                zoom = {"city": 12.5, "street": 16, "address": 16.6}.get(hit.get("level"), 15.5)
                send("place", {
                    "label": label, "lat": lat, "lng": lng, "zoom": zoom,
                    "layers": ["traffic", "incidents"], "clearArea": True,
                })
            elif has_center:
                lat, lng = clat, clng
                label = previous or "the area on the map"
            else:
                return send("fail", {"message": "I couldn't tell which place you mean. Name a mall, street, or city."})

            snap = live_layers.place_snapshot(lat, lng, area if use_area else None)
            context = describe_snapshot(label, snap, use_area)
            if history:
                context += "\n\nRecent conversation:\n" + "\n".join(f"{role}: {text}" for role, text in history)
            context += f"\n\nQuestion: {question}"

            if not ai.provider():
                text = factual_answer(label, snap, use_area)
                text += " Add an Anthropic, OpenAI, or Gemini key to .env for a direct go-or-wait recommendation."
                send("chunk", {"text": text})
                return send("done", {"label": label})

            parts = []
            try:
                for text in ai.stream_text(ASK_SYSTEM, context, 900):
                    parts.append(text)
                    send("chunk", {"text": text})
            except ai.AIError as err:
                return send("fail", {"message": str(err)})
            if not "".join(parts).strip():
                send("chunk", {"text": factual_answer(label, snap, use_area)})
            send("done", {"label": label})
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass
        except Exception as err:  # noqa: BLE001 - headers are already sent
            try:
                send("fail", {"message": str(err)})
            except OSError:
                pass

    def do_POST(self):
        url = urllib.parse.urlparse(self.path)
        if url.path != "/api/ask":
            return self.send_json({"error": "not found"}, 404)
        length = int(self.headers.get("Content-Length") or 0)
        if length > 20_000:
            return self.send_json({"error": "too large"}, 413)
        try:
            payload = json.loads(self.rfile.read(length) or b"{}")
        except ValueError:
            return self.send_json({"error": "bad json"}, 400)
        if not isinstance(payload, dict):
            return self.send_json({"error": "bad json"}, 400)
        return self.stream_ask(payload)

    def do_GET(self):
        url = urllib.parse.urlparse(self.path)
        if not url.path.startswith("/api/"):
            return super().do_GET()
        qs = urllib.parse.parse_qs(url.query)
        try:
            if url.path == "/api/live":
                return self.send_json(cache.get("live", 60, live_feed))
            if url.path == "/api/news":
                name = (qs.get("country") or [""])[0].strip()
                if not name:
                    return self.send_json({"error": "country is required"}, 400)
                return self.send_json(cache.get(f"news:{name}", 600, lambda: country_news(name)))
            if url.path == "/api/econ":
                iso3 = re.sub(r"[^A-Z]", "", (qs.get("iso3") or [""])[0].upper())[:3]
                if len(iso3) != 3:
                    return self.send_json({"error": "iso3 is required"}, 400)
                return self.send_json(economics(iso3))
            if url.path == "/api/rates":
                return self.send_json(cache.get("rates", 6 * 3600, policy_rates))
            if url.path == "/api/summary":
                return self.stream_summary(qs)
            if url.path == "/api/places":
                query = re.sub(r"\s+", " ", (qs.get("q") or [""])[0]).strip()
                if not 2 <= len(query) <= 80:
                    return self.send_json({"places": []})
                return self.send_json(cache.get(f"places:{query.casefold()}", 6 * 3600, lambda: places(query)))
            if url.path == "/api/addresses":
                query = re.sub(r"\s+", " ", (qs.get("q") or [""])[0]).strip()
                if not 3 <= len(query) <= 120:
                    return self.send_json({"addresses": []})
                return self.send_json(cache.get(f"addr:{query.casefold()}", 6 * 3600, lambda: addresses(query)))
            return self.live_layer(url.path, qs)
        except Exception as err:  # noqa: BLE001
            return self.send_json({"error": str(err)}, 502)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--host", default="127.0.0.1")
    args = parser.parse_args()
    ai.load_dotenv(ROOT / ".env")
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    # Warm the IMF and live-news caches so the first clicks are instant.
    threading.Thread(target=lambda: (imf_economics("USA"), cache.get("live", 60, live_feed)), daemon=True).start()
    config = ai.provider()
    print(f"World Ontology running at http://{args.host}:{args.port}")
    print(f"AI briefings: {config[0]} / {config[1]}" if config else "AI briefings: off (add a key to .env)")
    layer_status = live_layers.status()
    print(f"Traffic + incidents: {'on' if layer_status['traffic']['ready'] else 'off (add TOMTOM_API_KEY to .env)'}")
    print(f"Ships: {'on' if layer_status['ships']['ready'] else 'off (add AISSTREAM_API_KEY to .env)'}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
