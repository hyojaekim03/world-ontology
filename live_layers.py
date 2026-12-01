"""Live map layers: traffic and incident tiles, flights, ships and earthquakes.

Everything that needs an API key is fetched here so keys never reach the
browser. Standard library only, including a small WebSocket client for the
AIS ship stream.
"""

from __future__ import annotations

import base64
import gzip
import json
import os
import socket
import ssl
import struct
import threading
import time
import urllib.error
import urllib.request
import zlib
from collections import OrderedDict

USER_AGENT = "Mozilla/5.0 (WorldOntology; personal news globe)"


def _get(url: str, headers: dict | None = None, timeout: float = 12) -> tuple[int, bytes]:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "*/*", **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = resp.read()
            if resp.headers.get("Content-Encoding") == "gzip":
                body = gzip.decompress(body)
            return resp.status, body
    except urllib.error.HTTPError as err:
        return err.code, err.read()


class _Cache:
    """TTL cache with a size bound, shared by request threads."""

    def __init__(self, max_items: int):
        self.max_items = max_items
        self._data: OrderedDict[object, tuple[float, object]] = OrderedDict()
        self._lock = threading.Lock()

    def get(self, key, ttl: float, producer):
        now = time.time()
        with self._lock:
            hit = self._data.get(key)
            if hit and now - hit[0] < ttl:
                return hit[1]
        value = producer()
        with self._lock:
            self._data[key] = (now, value)
            self._data.move_to_end(key)
            while len(self._data) > self.max_items:
                self._data.popitem(last=False)
        return value


_cache = _Cache(6000)


def _env(name: str) -> str:
    return os.environ.get(name, "").strip()


# ---------- TomTom traffic flow and incident tiles ----------

TOMTOM_TILES = {
    "traffic": "https://api.tomtom.com/maps/orbis/traffic/flow/vector/tile/{z}/{x}/{y}?apiVersion=2",
    "incidents": "https://api.tomtom.com/maps/orbis/traffic/incidents/vector/tile/{z}/{x}/{y}?apiVersion=2",
}
# TomTom refreshes traffic about every 30 seconds; one minute keeps us well
# inside the free allowance while everyone viewing a city shares a fetch.
TILE_TTL = 60
tomtom_error: str | None = None


def tomtom_tile(kind: str, z: int, x: int, y: int) -> bytes | None:
    """Vector tile bytes, b"" for an empty tile, or None when unavailable."""
    global tomtom_error
    key = _env("TOMTOM_API_KEY")
    if not key or kind not in TOMTOM_TILES or not (0 <= z <= 22 and 0 <= x < 2**z and 0 <= y < 2**z):
        return None

    def fetch():
        global tomtom_error
        status, body = _get(TOMTOM_TILES[kind].format(z=z, x=x, y=y), {"TomTom-Api-Key": key}, timeout=10)
        if status == 200:
            tomtom_error = None
            return body
        if status in (401, 403):
            tomtom_error = "TomTom rejected the API key"
        elif status == 429:
            tomtom_error = "TomTom's free daily allowance is used up"
        return b""

    return _cache.get(("tile", kind, z, x, y), TILE_TTL, fetch)


_WMO = {
    0: "clear", 1: "mainly clear", 2: "partly cloudy", 3: "overcast",
    45: "foggy", 48: "foggy", 51: "light drizzle", 53: "drizzle", 55: "heavy drizzle",
    61: "light rain", 63: "rain", 65: "heavy rain", 71: "light snow", 73: "snow",
    75: "heavy snow", 80: "rain showers", 81: "rain showers", 82: "heavy rain showers",
    85: "snow showers", 95: "a thunderstorm", 96: "a thunderstorm", 99: "a thunderstorm",
}


def place_snapshot(lat: float, lon: float, bbox: tuple | None = None) -> dict:
    """Traffic, incidents, and weather. bbox is (west, south, east, north)."""
    lat = round(max(-85.0, min(85.0, lat)), 3)
    lon = round(((lon + 180) % 360) - 180, 3)
    box = tuple(round(v, 3) for v in bbox) if bbox else None
    return _cache.get(("snap", lat, lon, box), 60, lambda: {
        "traffic": _traffic_point(lat, lon),
        "incidents": _incidents_near(lat, lon, box),
        "weather": _weather(lat, lon),
    })


def _traffic_point(lat: float, lon: float) -> dict:
    key = _env("TOMTOM_API_KEY")
    if not key:
        return {"available": False}
    url = "https://api.tomtom.com/traffic/services/4/flowSegmentData/relative/10/json?" + urllib.parse.urlencode({
        "point": f"{lat},{lon}", "unit": "KMPH", "key": key,
    })
    status, body = _get(url, timeout=10)
    if status != 200:
        return {"available": False}
    data = json.loads(body).get("flowSegmentData") or {}
    current, usual = data.get("currentSpeed"), data.get("freeFlowSpeed")
    ratio = round(current / usual, 2) if current is not None and usual else None
    return {
        "available": True,
        "current_kmh": current,
        "usual_kmh": usual,
        "travel_seconds": data.get("currentTravelTime"),
        "usual_seconds": data.get("freeFlowTravelTime"),
        "closed": bool(data.get("roadClosure")),
        "speed_ratio": ratio,
    }


def _incidents_near(lat: float, lon: float, bbox: tuple | None = None) -> list:
    key = _env("TOMTOM_API_KEY")
    if not key:
        return []
    if bbox:
        west, south, east, north = bbox
    else:
        west, south, east, north = lon - 0.02, lat - 0.015, lon + 0.02, lat + 0.015
    url = "https://api.tomtom.com/traffic/services/5/incidentDetails?" + urllib.parse.urlencode({
        "bbox": f"{west},{south},{east},{north}",
        "fields": "{incidents{properties{iconCategory,magnitudeOfDelay,events{description},from,to,delay}}}",
        "language": "en-US",
        "key": key,
    })
    status, body = _get(url, timeout=10)
    if status != 200:
        return []
    found = []
    for inc in json.loads(body).get("incidents") or []:
        props = inc.get("properties") or {}
        what = ", ".join(e.get("description") for e in props.get("events") or [] if e.get("description"))
        if not what:
            continue
        found.append({
            "what": what,
            "from": props.get("from") or "",
            "to": props.get("to") or "",
            "delay_seconds": props.get("delay"),
            "severity": props.get("magnitudeOfDelay") or 0,
        })
    found.sort(key=lambda i: (-(i["severity"] or 0), -(i["delay_seconds"] or 0)))
    return found[:4]


def _weather(lat: float, lon: float) -> dict:
    url = (
        "https://api.open-meteo.com/v1/forecast?"
        + urllib.parse.urlencode({
            "latitude": lat, "longitude": lon,
            "current": "temperature_2m,precipitation,weather_code,wind_speed_10m",
        })
    )
    status, body = _get(url, timeout=10)
    if status != 200:
        return {"available": False}
    current = json.loads(body).get("current") or {}
    code = current.get("weather_code")
    if current.get("temperature_2m") is None:
        return {"available": False}
    return {
        "available": True,
        "temp_c": current.get("temperature_2m"),
        "precipitation_mm": current.get("precipitation"),
        "wind_kmh": current.get("wind_speed_10m"),
        "summary": _WMO.get(code, "mixed conditions"),
    }


# ---------- flights (adsb.lol, open ADS-B data) ----------


def flights(lat: float, lon: float, radius_nm: float) -> dict:
    # Snap the query so nearby viewers share one upstream request.
    lat = max(-85.0, min(85.0, round(lat * 2) / 2))
    lon = ((round(lon * 2) / 2 + 180) % 360) - 180
    radius = int(max(25, min(250, round(radius_nm / 25) * 25)))

    def fetch():
        status, body = _get(f"https://api.adsb.lol/v2/point/{lat}/{lon}/{radius}", timeout=15)
        if status != 200:
            raise RuntimeError(f"adsb.lol returned {status}")
        data = json.loads(body)
        now = data.get("now", time.time() * 1000) / 1000
        out = []
        for ac in data.get("ac") or []:
            if ac.get("lat") is None or ac.get("lon") is None:
                continue
            alt = ac.get("alt_baro")
            out.append({
                "id": ac.get("hex"),
                "cs": (ac.get("flight") or "").strip(),
                "lat": ac["lat"],
                "lon": ac["lon"],
                "trk": ac.get("track") or ac.get("true_heading") or 0,
                "gs": ac.get("gs") or 0,
                "alt": None if alt == "ground" else alt,
                "ground": alt == "ground",
                "vr": ac.get("baro_rate") or 0,
                "type": ac.get("t") or "",
                "reg": ac.get("r") or "",
                # Seconds since this position was measured, for dead reckoning.
                "age": ac.get("seen_pos") or 0,
            })
        return {"time": now, "center": [lon, lat], "radius_nm": radius, "flights": out}

    return _cache.get(("flights", lat, lon, radius), 8, fetch)


# ---------- earthquakes (USGS) ----------


def quakes() -> dict:
    def fetch():
        status, body = _get("https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_day.geojson", timeout=15)
        if status != 200:
            raise RuntimeError(f"USGS returned {status}")
        data = json.loads(body)
        out = []
        for f in data.get("features", []):
            p, coords = f.get("properties", {}), f.get("geometry", {}).get("coordinates") or []
            if len(coords) < 2 or p.get("mag") is None:
                continue
            out.append({
                "id": f.get("id"),
                "mag": p["mag"],
                "place": p.get("place") or "",
                "time": p.get("time"),
                "depth": coords[2] if len(coords) > 2 else None,
                "lng": coords[0],
                "lat": coords[1],
                "url": p.get("url"),
                "tsunami": bool(p.get("tsunami")),
                "alert": p.get("alert"),
            })
        return {"generated": data.get("metadata", {}).get("generated"), "quakes": out}

    return _cache.get("quakes", 120, fetch)


# ---------- ships (aisstream.io over WebSocket) ----------


class WebSocket:
    """Minimal RFC 6455 client: TLS, permessage-deflate on receive, ping/pong."""

    def __init__(self, host: str, path: str, timeout: float = 30):
        raw = socket.create_connection((host, 443), timeout=timeout)
        self.sock = ssl.create_default_context().wrap_socket(raw, server_hostname=host)
        key = base64.b64encode(os.urandom(16)).decode()
        self.sock.sendall((
            f"GET {path} HTTP/1.1\r\nHost: {host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n"
            "Sec-WebSocket-Extensions: permessage-deflate; client_max_window_bits\r\n"
            f"User-Agent: {USER_AGENT}\r\n\r\n"
        ).encode())
        self.rfile = self.sock.makefile("rb")
        status = self.rfile.readline().decode("latin-1").strip()
        if " 101" not in status:
            raise ConnectionError(f"WebSocket handshake failed: {status}")
        headers = {}
        while True:
            line = self.rfile.readline().decode("latin-1").strip()
            if not line:
                break
            name, _, value = line.partition(":")
            headers[name.strip().lower()] = value.strip()
        extensions = headers.get("sec-websocket-extensions", "")
        self.deflate = "permessage-deflate" in extensions
        self.reset_inflater = "server_no_context_takeover" in extensions
        self.inflater = zlib.decompressobj(-zlib.MAX_WBITS)

    def _read(self, n: int) -> bytes:
        data = self.rfile.read(n)
        if len(data) < n:
            raise ConnectionError("WebSocket closed")
        return data

    def _send(self, opcode: int, payload: bytes):
        header = bytearray([0x80 | opcode])
        n = len(payload)
        if n < 126:
            header.append(0x80 | n)
        elif n < 65536:
            header += bytes([0x80 | 126]) + struct.pack(">H", n)
        else:
            header += bytes([0x80 | 127]) + struct.pack(">Q", n)
        mask = os.urandom(4)
        masked = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
        self.sock.sendall(bytes(header) + mask + masked)

    def send_text(self, text: str):
        self._send(0x1, text.encode())

    def recv(self) -> bytes | None:
        """Next complete message, or None when the server closes."""
        parts, compressed = [], False
        while True:
            b0, b1 = self._read(2)
            n = b1 & 0x7F
            if n == 126:
                n = struct.unpack(">H", self._read(2))[0]
            elif n == 127:
                n = struct.unpack(">Q", self._read(8))[0]
            mask = self._read(4) if b1 & 0x80 else None
            payload = self._read(n)
            if mask:
                payload = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
            opcode = b0 & 0x0F
            if opcode == 0x8:
                return None
            if opcode == 0x9:
                self._send(0xA, payload)
                continue
            if opcode == 0xA:
                continue
            if opcode in (0x1, 0x2):
                parts, compressed = [payload], bool(b0 & 0x40)
            else:
                parts.append(payload)
            if b0 & 0x80:
                data = b"".join(parts)
                if compressed:
                    if self.reset_inflater:
                        self.inflater = zlib.decompressobj(-zlib.MAX_WBITS)
                    data = self.inflater.decompress(data + b"\x00\x00\xff\xff")
                return data

    def close(self):
        try:
            self._send(0x8, b"")
        except OSError:
            pass
        self.sock.close()


AIS_TYPES = ["PositionReport", "StandardClassBPositionReport", "ExtendedClassBPositionReport"]
SHIP_MAX_AGE = 45 * 60  # anchored ships report every few minutes; drop the long-silent
AIS_IDLE_STOP = 15 * 60  # close the stream when nobody has looked at ships for a while


class ShipTracker:
    def __init__(self):
        self.ships: dict[int, list] = {}  # mmsi -> [lat, lon, sog, cog, heading, name, seen]
        self.lock = threading.Lock()
        self.thread: threading.Thread | None = None
        self.last_request = 0.0
        self.status = "off"
        self.confirmed = False
        self.messages = 0

    def _run(self):
        backoff = 5
        while time.time() - self.last_request < AIS_IDLE_STOP:
            key = _env("AISSTREAM_API_KEY")
            if not key:
                self.status = "no_key"
                return
            ws = None
            self.confirmed = False
            try:
                self.status = "connecting"
                ws = WebSocket("stream.aisstream.io", "/v0/stream")
                ws.send_text(json.dumps({
                    "APIKey": key,
                    "BoundingBoxes": [[[-90, -180], [90, 180]]],
                    "FilterMessageTypes": AIS_TYPES,
                }))
                last_prune = time.time()
                while time.time() - self.last_request < AIS_IDLE_STOP:
                    raw = ws.recv()
                    if raw is None:
                        raise ConnectionError("stream closed by server")
                    self._ingest(json.loads(raw))
                    if time.time() - last_prune > 60:
                        self._prune()
                        last_prune = time.time()
                    backoff = 5
                self.status = "idle"
            except Exception as err:  # noqa: BLE001 - reconnect on any stream failure
                # aisstream drops the connection without a message when the key is bad.
                self.status = "rejected" if not self.confirmed else f"error: {err}"
                time.sleep(backoff)
                backoff = min(backoff * 2, 120)
            finally:
                if ws:
                    ws.close()
        self.status = "idle"

    def _ingest(self, msg: dict):
        kind = msg.get("MessageType")
        if kind == "SubscriptionConfirmation":
            self.confirmed = True
            self.status = "live"
            return
        if "error" in msg:
            raise ConnectionError(msg["error"])
        body = (msg.get("Message") or {}).get(kind) or {}
        meta = msg.get("MetaData") or {}
        mmsi = meta.get("MMSI") or body.get("UserID")
        lat = meta.get("Latitude", meta.get("latitude", body.get("Latitude")))
        lon = meta.get("Longitude", meta.get("longitude", body.get("Longitude")))
        if not mmsi or lat is None or lon is None or not (-90 <= lat <= 90 and -180 <= lon <= 180):
            return
        sog = body.get("Sog")
        cog = body.get("Cog")
        heading = body.get("TrueHeading")
        name = (meta.get("ShipName") or "").strip()
        with self.lock:
            self.ships[mmsi] = [
                round(lat, 5), round(lon, 5),
                sog if sog is not None and sog < 102.3 else None,
                cog if cog is not None and cog < 360 else None,
                heading if heading is not None and heading < 360 else None,
                name, time.time(),
            ]
        self.status = "live"
        self.messages += 1

    def _prune(self):
        cutoff = time.time() - SHIP_MAX_AGE
        with self.lock:
            for mmsi in [m for m, s in self.ships.items() if s[6] < cutoff]:
                del self.ships[mmsi]

    def query(self, west: float, south: float, east: float, north: float, limit: int = 3000) -> dict:
        self.last_request = time.time()
        if not _env("AISSTREAM_API_KEY"):
            return {"status": "no_key", "ships": []}
        if not self.thread or not self.thread.is_alive():
            self.thread = threading.Thread(target=self._run, daemon=True)
            self.thread.start()
        wraps = west > east  # viewport crosses the antimeridian
        now = time.time()
        with self.lock:
            found = [
                [mmsi, s[0], s[1], s[2], s[3], s[4], s[5], round(now - s[6])]
                for mmsi, s in self.ships.items()
                if south <= s[0] <= north and ((s[1] >= west or s[1] <= east) if wraps else west <= s[1] <= east)
            ]
            total = len(self.ships)
        # Prefer moving ships, then the freshest reports.
        found.sort(key=lambda s: ((s[3] or 0) < 0.5, s[7]))
        return {"status": self.status, "tracked": total, "in_view": len(found), "ships": found[:limit]}


ships = ShipTracker()


def status() -> dict:
    return {
        "traffic": {"ready": bool(_env("TOMTOM_API_KEY")), "error": tomtom_error},
        "ships": {"ready": bool(_env("AISSTREAM_API_KEY")), "status": ships.status},
    }
