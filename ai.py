"""Streaming country briefings from whichever LLM provider has a key.

Set one of these in the environment or in a `.env` file next to server.py:

    ANTHROPIC_API_KEY=...   (default model: claude-haiku-4-5)
    OPENAI_API_KEY=...      (default model: gpt-5-mini)
    GEMINI_API_KEY=...      (default model: gemini-2.5-flash)

Optional: AI_PROVIDER=anthropic|openai|gemini to choose when several keys are
set, and AI_MODEL=<model id> to override the default model.
"""

from __future__ import annotations

import json
import os
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Iterator

DEFAULT_MODELS = {
    "anthropic": "claude-haiku-4-5",
    "openai": "gpt-5-mini",
    "gemini": "gemini-2.5-flash",
}
KEY_VARS = {
    "anthropic": "ANTHROPIC_API_KEY",
    "openai": "OPENAI_API_KEY",
    "gemini": "GEMINI_API_KEY",
}

SYSTEM_PROMPT = """You are the briefing desk for World Ontology, a live news globe.
Write a crisp, neutral briefing on what is happening in a country right now,
using ONLY the headlines and economic figures provided. Do not invent facts,
names or numbers that are not in the input. If coverage is thin, say so.

Format (plain text, no preamble, about 150-200 words total):
- First line: one or two sentences giving the big picture.
- Then 3-5 lines that each start with a bold theme label, e.g.
  "**Politics:** ...", "**Economy:** ...", "**Security:** ...",
  "**Real estate:** ...", "**Connections:** ..." (how events tie this country
  to others). Skip themes with nothing meaningful in the headlines.
- Last line: "**Watch:** ..." with one thing likely to matter next.
Keep sentences short. No headings, no bullet characters, no links."""


class AIError(Exception):
    pass


def load_dotenv(path: Path) -> None:
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


def provider() -> tuple[str, str, str] | None:
    """Return (provider, model, api_key) for the configured provider, if any."""
    preferred = os.environ.get("AI_PROVIDER", "").lower()
    order = [preferred] if preferred in KEY_VARS else []
    order += [p for p in KEY_VARS if p not in order]
    for name in order:
        key = os.environ.get(KEY_VARS[name])
        if key:
            return name, os.environ.get("AI_MODEL") or DEFAULT_MODELS[name], key
    return None


def build_prompt(country: str, news: dict, econ: dict) -> str:
    now = time.time()
    lines = [f"Country: {country}", "", "Economic snapshot (IMF/World Bank):"]
    labels = {
        "gdp": ("GDP (current US$)", lambda v: f"${v / 1e9:,.1f}B"),
        "gdp_growth": ("Real GDP growth", lambda v: f"{v:.1f}%"),
        "gdp_per_capita": ("GDP per capita", lambda v: f"${v:,.0f}"),
        "inflation": ("Inflation", lambda v: f"{v:.1f}%"),
        "unemployment": ("Unemployment", lambda v: f"{v:.1f}%"),
        "population": ("Population", lambda v: f"{v / 1e6:,.1f}M"),
    }
    for key, (label, fmt) in labels.items():
        series = econ.get("indicators", {}).get(key) or []
        if not series:
            continue
        cur = series[-1]
        text = f"- {label}: {fmt(cur['value'])} ({cur['year']})"
        if key == "gdp" and len(series) > 1:
            prev = series[-2]
            text += f", vs {fmt(prev['value'])} ({prev['year']})"
        lines.append(text)

    lines += ["", "Headlines from the past 7 days (newest first), as [section, age] title (source):"]
    items = []
    for section, section_items in (news.get("sections") or {}).items():
        for item in section_items:
            items.append((item.get("published") or 0, section, item))
    items.sort(key=lambda x: x[0], reverse=True)
    for published, section, item in items[:40]:
        hours = (now - published) / 3600 if published else None
        age = "?" if hours is None else f"{hours:.0f}h" if hours < 48 else f"{hours / 24:.0f}d"
        lines.append(f"- [{section}, {age}] {item['title']} ({item.get('source', '')})")
    if not items:
        lines.append("- (no headlines found)")
    return "\n".join(lines)


def _post_stream(url: str, headers: dict, body: dict):
    req = urllib.request.Request(
        url,
        data=json.dumps(body).encode(),
        headers={"Content-Type": "application/json", **headers},
        method="POST",
    )
    try:
        return urllib.request.urlopen(req, timeout=60)
    except urllib.error.HTTPError as err:
        detail = err.read().decode(errors="replace")
        try:
            detail = json.loads(detail).get("error", {}).get("message", detail)
        except (ValueError, AttributeError):
            pass
        raise AIError(f"{err.code}: {detail[:300]}") from None
    except urllib.error.URLError as err:
        raise AIError(f"could not reach provider: {err.reason}") from None


def _sse_data(resp) -> Iterator[dict]:
    for raw in resp:
        line = raw.decode("utf-8", errors="replace").strip()
        if not line.startswith("data:"):
            continue
        data = line[5:].strip()
        if data == "[DONE]":
            return
        try:
            yield json.loads(data)
        except ValueError:
            continue


def stream_text(system: str, prompt: str, max_tokens: int = 700) -> Iterator[str]:
    """Yield a completion chunk by chunk from the configured provider."""
    config = provider()
    if not config:
        raise AIError("no_key")
    name, model, key = config

    if name == "anthropic":
        resp = _post_stream(
            "https://api.anthropic.com/v1/messages",
            {"x-api-key": key, "anthropic-version": "2023-06-01"},
            {
                "model": model,
                "max_tokens": max_tokens,
                "stream": True,
                "system": system,
                "messages": [{"role": "user", "content": prompt}],
            },
        )
        with resp:
            for event in _sse_data(resp):
                if event.get("type") == "content_block_delta":
                    text = event.get("delta", {}).get("text")
                    if text:
                        yield text
                elif event.get("type") == "error":
                    raise AIError(event.get("error", {}).get("message", "provider error"))

    elif name == "openai":
        resp = _post_stream(
            "https://api.openai.com/v1/chat/completions",
            {"Authorization": f"Bearer {key}"},
            {
                "model": model,
                "stream": True,
                "reasoning_effort": "low",
                "max_completion_tokens": max(max_tokens, 800),
                "messages": [
                    {"role": "system", "content": system},
                    {"role": "user", "content": prompt},
                ],
            },
        )
        with resp:
            for event in _sse_data(resp):
                for choice in event.get("choices", []):
                    text = (choice.get("delta") or {}).get("content")
                    if text:
                        yield text

    elif name == "gemini":
        resp = _post_stream(
            f"https://generativelanguage.googleapis.com/v1beta/models/{model}:streamGenerateContent?alt=sse",
            {"x-goog-api-key": key},
            {
                "systemInstruction": {"parts": [{"text": system}]},
                "contents": [{"role": "user", "parts": [{"text": prompt}]}],
                "generationConfig": {"maxOutputTokens": max_tokens},
            },
        )
        with resp:
            for event in _sse_data(resp):
                for cand in event.get("candidates", []):
                    for part in (cand.get("content") or {}).get("parts", []):
                        if part.get("text"):
                            yield part["text"]


def complete(system: str, prompt: str, max_tokens: int = 200) -> str:
    """One non-streaming completion. Used to pick a place out of a question."""
    config = provider()
    if not config:
        raise AIError("no_key")
    name, model, key = config

    if name == "anthropic":
        resp = _post_stream(
            "https://api.anthropic.com/v1/messages",
            {"x-api-key": key, "anthropic-version": "2023-06-01"},
            {
                "model": model,
                "max_tokens": max_tokens,
                "system": system,
                "messages": [{"role": "user", "content": prompt}],
            },
        )
        with resp:
            data = json.load(resp)
        return "".join(part.get("text", "") for part in data.get("content") or [])

    if name == "openai":
        resp = _post_stream(
            "https://api.openai.com/v1/chat/completions",
            {"Authorization": f"Bearer {key}"},
            {
                "model": model,
                "reasoning_effort": "low",
                "max_completion_tokens": max(max_tokens, 800),
                "messages": [
                    {"role": "system", "content": system},
                    {"role": "user", "content": prompt},
                ],
            },
        )
        with resp:
            data = json.load(resp)
        return (data.get("choices") or [{}])[0].get("message", {}).get("content") or ""

    resp = _post_stream(
        f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
        {"x-goog-api-key": key},
        {
            "systemInstruction": {"parts": [{"text": system}]},
            "contents": [{"role": "user", "parts": [{"text": prompt}]}],
            "generationConfig": {"maxOutputTokens": max_tokens},
        },
    )
    with resp:
        data = json.load(resp)
    texts = []
    for cand in data.get("candidates") or []:
        for part in (cand.get("content") or {}).get("parts") or []:
            if part.get("text"):
                texts.append(part["text"])
    return "".join(texts)


def stream_briefing(country: str, news: dict, econ: dict) -> Iterator[str]:
    """Yield the briefing text chunk by chunk."""
    return stream_text(SYSTEM_PROMPT, build_prompt(country, news, econ), 700)
