# World Ontology

Developing a world ontology as a personal learning tool to better understand the global economy, geopolitics, and the
relationships between real-world systems. Click a country (or zoom into it) to see its
latest headlines by section, its economy, its central bank's policy rate, and
which other countries it is connected to in this week's news. Keep zooming and
the globe turns into a street map, down to individual buildings and house
numbers.

<img width="1392" height="907" alt="image" src="https://github.com/user-attachments/assets/f9dadc94-780b-4a95-aadd-e6b96359c762" />


## Run it

Requires Python 3.9+ and nothing else.

```
python server.py
```

Then open http://localhost:8000.

### Turn on AI briefings (optional)

Copy `.env.example` to `.env`, paste in one API key (Anthropic, OpenAI or
Gemini), and restart the server. The terminal prints which provider and model
it's using. `.env` is git-ignored. Without a key everything else still works and
the briefing box explains how to enable it.

### Turn on traffic and ships (optional)

Flights, rain radar and earthquakes work without any key. Two layers need free
keys, added to the same `.env`:

- `TOMTOM_API_KEY` for **Traffic** and **Incidents**: sign up at
  [developer.tomtom.com](https://developer.tomtom.com), and a key is created
  for you. The free tier covers a generous number of map tiles per day.
- `AISSTREAM_API_KEY` for **Ships**: sign in with GitHub at
  [aisstream.io](https://aisstream.io) and create a key.

Keys stay on the server; the browser only talks to `/api/...`.

## What's in it

- **Live globe**: every minute the server pulls Google News headlines (topic
  feeds plus searches limited to the last 2 hours) and matches each one to the
  countries it mentions. Countries with news from the last 2 hours ripple
  softly in red; the newer the story, the brighter the ripple. When a brand-new
  story arrives, its country gets one brief pulse and the headline pops up in a
  red bubble.
- **Zoom from planet to street**: the map is MapLibre GL in globe mode over
  OpenStreetMap vector tiles. Roads appear around zoom 5. From about zoom 15
  the drawing gives way to an aerial photo of the real streets and buildings,
  with street names and house numbers still on top.
- **Central banks**: 185 central banks pinned at their headquarters (153 at the
  exact building, the rest at city level), each marked with a bank badge so it
  stands apart from city labels. Banks with rate data get a cream badge and a
  label like "Interest rate 3.75–4.00% ▲" (▲ raised / ▼ cut in the last six
  months); the rest are gray. Click one for a plain-language popup or fly down
  to its building. Euro area members show the ECB's rate.
- **Layers** (bottom center, or press `L`): one switch per live layer. Your
  choices are remembered. Layers only draw once you're zoomed in far enough to
  be useful, so the globe stays calm. The pill shows which layers are on
  (dimmed while you're zoomed out too far for them).
  - *Traffic*: road speed compared with free flow (green, yellow, orange, red), from
    zoom 6. TomTom covers about 84 countries.
  - *Incidents*: accidents, closures, roadworks and jams with their delay, from
    zoom 9.
  - *Flights*: live aircraft within 250 nm of the map center, refreshed every
    8 seconds and animated between updates, from zoom 4.5.
  - *Ships*: AIS positions streamed live. The stream starts when you turn the
    layer on, so ships fill in over the first few minutes. From zoom 4.
  - *Rain radar*: the latest global radar image, refreshed every 5 minutes.
    It is sharp to about city scale.
  - *Earthquakes*: magnitude 2.5+ in the past 24 hours, sized by magnitude and
    faded by age. Click one for the USGS page.
  - *News ripples* and *Central banks* can be hidden too.
- **Live wire** (bottom left, collapsible): the 5 newest headlines, newest first.
- **Ask** (bottom center, drag the handle to move it): a question such as
  "Should I go to Eaton Centre right now?" flies to that place, turns traffic
  on, and answers from the live road speed, nearby incidents, and the weather.
  Press Area and drag a rectangle on the map to ask about that patch instead.
  With an AI key in `.env` the answer is a short recommendation. Without one,
  you still get the live numbers.
- **Search**: a country frames the whole country. A city flies straight to that
  city. An address, such as "1600 Pennsylvania Avenue", flies down to the
  building. A city or address also opens that country's panel.
- **Country panel**: click a country, search for it, or zoom in close and it
  opens automatically.
  - *AI briefing*: a short summary of what's going on, streamed in as it's
    written. It is generated from the country's headlines from the past 7 days
    plus its economic figures, and covers the big picture, theme-by-theme
    notes (politics, economy, security, real estate, connections) and one thing
    to watch. Briefings are cached for 20 minutes; ↻ regenerates.
  - *Economy*: GDP this year vs last year, a 15-year GDP sparkline, real growth,
    GDP per capita, inflation, unemployment and population. The source is the
    IMF World Economic Outlook, which includes current-year estimates. Countries
    the IMF doesn't cover fall back to the World Bank.
  - *Central bank*: policy rate, the last move (size, date, previous level), a
    3-year history, and a button that flies to the bank's building.
  - *Connections*: countries mentioned alongside this one in this week's
    headlines, drawn as thin static arcs weighted by frequency. Hover a
    connection (in the panel or on the globe) to highlight it in red.
  - *Latest news*: past 7 days in Politics, Economy, Real estate, Business,
    Security and Tech.

## Data sources

| What | Source |
| --- | --- |
| Headlines | Google News RSS |
| GDP, inflation, unemployment, population | IMF DataMapper (World Bank fallback) |
| Policy rates | BIS central bank policy rates (`WS_CBPOL`, daily, ~39 rate areas) |
| Central bank locations | Wikidata (`P1304` central bank, HQ coordinates) |
| Basemap | OpenStreetMap via OpenFreeMap tiles (no API key) |
| Neighborhood aerial photos | Esri World Imagery, faded in only at street scale |
| Country shapes for tint and selection | Natural Earth 1:110m |
| City search | Open-Meteo geocoding (GeoNames, no key) |
| Address search | Photon, from OpenStreetMap (no key) |
| Traffic flow and incidents | TomTom Orbis Traffic vector tiles (key) |
| Flights | adsb.lol (ODbL, no key) |
| Ships | aisstream.io AIS WebSocket (key) |
| Rain radar | RainViewer (no key) |
| Earthquakes | USGS real-time GeoJSON feed (no key) |

BIS covers the major economies; banks outside it show their location without a
rate. To refresh the central bank list from Wikidata:

```
python scripts/build_central_banks.py
```

## How it's built

```
server.py                      stdlib HTTP server: static files + /api/live, /api/news, /api/econ, /api/rates, /api/summary, /api/places, /api/addresses, /api/ask
live_layers.py                 traffic tile proxy, flights, quakes, and a background AIS ship tracker (stdlib WebSocket client)
ai.py                          prompt + streaming clients for Anthropic, OpenAI and Gemini
scripts/build_central_banks.py builds public/data/central_banks.json from Wikidata
public/index.html              layout
public/styles.css              look and feel (bg rgb(250,249,245), black globe, red #e5261b)
public/js/map.js               MapLibre style, globe, markers, ripples, camera moves
public/js/app.js               live layer, panel, central banks
public/js/layers.js            Layers dock and the six live map layers
public/js/countries.js         names, demonyms and capitals used to tag headlines with countries
public/vendor/maplibre/        MapLibre GL JS 6 (ES module build, vendored)
public/data/countries.geojson  Natural Earth 1:110m country shapes
public/data/central_banks.json central bank names, websites and coordinates
```

Country tagging is plain keyword matching. It works well for names, demonyms
and capitals ("Kremlin" counts as Russia), but it can mis-tag a headline now
and then. Add aliases or stop phrases in `countries.js` to tune it.

## Ideas for next steps

- Satellite imagery at street level (needs a keyed provider such as MapTiler or Mapbox).
- Sub-national data, such as GDP for each US state from the BEA API.
- Use the LLM to extract real relationships (trade, sanctions, conflict,
  alliances) between countries for a true ontology graph.
- Store headlines over time (SQLite) to show trends and a time slider.
- Deploy: the server is a single file, so it runs on Fly.io, Render or Railway as-is.
