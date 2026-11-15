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

### Turn on AI briefings (optional)

Copy `.env.example` to `.env`, paste in one API key (Anthropic, OpenAI or
Gemini), and restart the server. The terminal prints which provider and model
it's using. `.env` is git-ignored. Without a key everything else still works and
the briefing box explains how to enable it.

## What's in the MVP

- **Live globe**: every minute the server pulls Google News headlines (topic
  feeds plus searches limited to the last 2 hours) and matches each one to the
  countries it mentions. Countries with news from the last 2 hours ripple
  softly in red; the newer the story, the brighter the ripple. When a brand-new
  story arrives, its country gets one brief pulse and the headline pops up in a
  red bubble.
- **Live wire** (bottom left, collapsible): the 5 newest headlines, newest first.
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
  - *Connections*: countries mentioned alongside this one in this week's
    headlines, drawn as thin static arcs weighted by frequency. Hover a
    connection (in the panel or on the globe) to highlight it in red.
  - *Latest news*: past 7 days in Politics, Economy, Real estate, Business,
    Security and Tech.

## How it's built

```
server.py              stdlib HTTP server: static files + /api/live, /api/news, /api/econ, /api/summary
ai.py                  prompt + streaming clients for Anthropic, OpenAI and Gemini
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
- Use the LLM to extract real relationships (trade, sanctions, conflict,
  alliances) between countries for a true ontology graph.
- Store headlines over time (SQLite) to show trends and a time slider.
- Deploy: the server is a single file, so it runs on Fly.io, Render or Railway as-is.
