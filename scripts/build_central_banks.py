"""Build public/data/central_banks.json from Wikidata.

Each country's main central bank comes from the Wikidata "central bank"
property (P1304). Coordinates are picked from the most precise source
available, in order:

  1. the bank's own coordinate (P625)                       -> "building"
  2. the coordinate qualifier on its headquarters statement -> "building"
  3. the headquarters item's coordinate, if it isn't a city -> "building"
  4. the headquarters city's coordinate                     -> "city"

Run from the repo root:  python scripts/build_central_banks.py
"""

from __future__ import annotations

import json
import re
import urllib.parse
import urllib.request
from pathlib import Path

OUT = Path(__file__).resolve().parents[1] / "public" / "data" / "central_banks.json"

QUERY = """
SELECT ?iso3 ?iso2 ?bank ?bankLabel ?coord ?hqCoord ?hqLabel ?hqItemCoord ?hqIsCity ?website WHERE {
  ?country wdt:P298 ?iso3 ; wdt:P1304 ?bank .
  OPTIONAL { ?country wdt:P297 ?iso2 }
  FILTER NOT EXISTS { ?country wdt:P576 ?gone }
  FILTER NOT EXISTS { ?bank wdt:P576 ?bankGone }
  OPTIONAL { ?bank wdt:P625 ?coord }
  OPTIONAL { ?bank p:P159 ?hqs . ?hqs ps:P159 ?hq .
             OPTIONAL { ?hqs pq:P625 ?hqCoord }
             OPTIONAL { ?hq wdt:P625 ?hqItemCoord }
             BIND(EXISTS { ?hq wdt:P31/wdt:P279* wd:Q515 } AS ?hqIsCity) }
  OPTIONAL { ?bank wdt:P856 ?website }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
"""

# Euro area members: policy rate is set by the ECB (BIS area "XM").
EURO_AREA = {
    "AUT", "BEL", "BGR", "HRV", "CYP", "EST", "FIN", "FRA", "DEU", "GRC", "IRL",
    "ITA", "LVA", "LTU", "LUX", "MLT", "NLD", "PRT", "SVK", "SVN", "ESP",
}
ECB = {"name": "European Central Bank", "lat": 50.109444, "lng": 8.7025}


def point(value: str | None):
    if not value:
        return None
    m = re.match(r"Point\(([-\d.eE]+) ([-\d.eE]+)\)", value)
    return (float(m.group(2)), float(m.group(1))) if m else None


def main():
    url = "https://query.wikidata.org/sparql?format=json&query=" + urllib.parse.quote(QUERY)
    req = urllib.request.Request(url, headers={"User-Agent": "WorldOntology/0.1 (personal project)"})
    rows = json.load(urllib.request.urlopen(req, timeout=120))["results"]["bindings"]
    get = lambda row, key: row.get(key, {}).get("value")

    best: dict[str, dict] = {}
    for row in rows:
        iso3 = get(row, "iso3")
        name = get(row, "bankLabel")
        if not iso3 or not name or name == "European Central Bank":
            continue
        candidates = [
            (point(get(row, "coord")), "building", 0),
            (point(get(row, "hqCoord")), "building", 1),
            (point(get(row, "hqItemCoord")), "city" if get(row, "hqIsCity") == "true" else "building", 2),
        ]
        for coords, precision, rank in candidates:
            if not coords:
                continue
            score = rank + (10 if precision == "city" else 0)
            if iso3 not in best or score < best[iso3]["_score"]:
                best[iso3] = {
                    "iso3": iso3,
                    "bis": "XM" if iso3 in EURO_AREA else get(row, "iso2"),
                    "name": name,
                    "lat": round(coords[0], 6),
                    "lng": round(coords[1], 6),
                    "precision": precision,
                    "hq": get(row, "hqLabel"),
                    "website": get(row, "website"),
                    "wikidata": get(row, "bank").rsplit("/", 1)[-1],
                    "_score": score,
                }
            break

    banks = []
    for iso3, bank in sorted(best.items()):
        bank.pop("_score")
        if iso3 in EURO_AREA:
            bank["rate_setter"] = ECB["name"]
        banks.append(bank)
    banks.append({
        "iso3": "EUR", "bis": "XM", "name": ECB["name"], "lat": ECB["lat"], "lng": ECB["lng"],
        "precision": "building", "hq": "Frankfurt", "website": "https://www.ecb.europa.eu",
        "wikidata": "Q8901",
    })

    OUT.write_text(json.dumps(banks, ensure_ascii=False, indent=1), encoding="utf-8")
    exact = sum(b["precision"] == "building" for b in banks)
    print(f"wrote {len(banks)} central banks ({exact} building-level) to {OUT}")


if __name__ == "__main__":
    main()
