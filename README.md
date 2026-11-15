# World Ontology

A slowly spinning black globe on a warm paper background that lights up red as
news breaks around the world. Click a country (or zoom into it) to see its
latest headlines by section, its economy, and which other countries it is
connected to in this week's news.

## Run it

Requires Python 3.9+ and nothing else.

```
python server.py
```

Then open http://localhost:8000.

## What's in the MVP

- **Live globe**: every minute the server pulls Google News world, business,
  nation and tech headlines. Each headline is matched to the countries it
  mentions and dripped onto the globe one at a time. A matched country glows
  red, a ring ripples out, and the headline pops up in a red bubble. Headlines
  that mention two or more countries draw a short-lived red arc between them.
- **Live wire** (bottom left): the latest matched headlines with country tags.
- **Country panel**: click a country, search for it, or zoom in close and it
  opens automatically.
  - *Economy*: GDP this year vs last year, a 15-year GDP sparkline, real growth,
    GDP per capita, inflation, unemployment and population. The source is the
    IMF World Economic Outlook, which includes current-year estimates. Countries
    the IMF doesn't cover fall back to the World Bank.
  - *Connections*: countries mentioned alongside this one in this week's
    headlines, drawn as arcs on the globe and weighted by frequency.
  - *Latest news*: past 7 days in Politics, Economy, Real estate, Business,
    Security and Tech.

## How it's built

```
server.py              stdlib HTTP server: static files + /api/live, /api/news, /api/econ (cached)
public/index.html      layout
public/styles.css      look and feel (bg rgb(250,249,245), black globe, red #e5261b)
public/js/app.js       globe (globe.gl via CDN), live layer, panel
public/js/countries.js names, demonyms and capitals used to tag headlines with countries
public/data/countries.geojson   Natural Earth 1:110m country shapes
```

Country tagging is plain keyword matching. It works well for names, demonyms
and capitals ("Kremlin" counts as Russia), but it can mis-tag a headline now
and then. Add aliases or stop phrases in `countries.js` to tune it.

## Ideas for next steps

- Sub-national data, such as GDP for each US state from the BEA API.
- An LLM pass to summarize each section and extract real relationships
  (trade, sanctions, conflict, alliances) for a true ontology graph.
- Store headlines over time (SQLite) to show trends and a time slider.
- Deploy: the server is a single file, so it runs on Fly.io, Render or Railway as-is.
