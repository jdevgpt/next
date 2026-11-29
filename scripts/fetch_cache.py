#!/usr/bin/env python3
"""Guarda en data/ una copia de las noticias (Google News RSS) y de las
páginas de Wikipedia con clasificaciones. La ejecuta GitHub Actions cada
hora; la web la usa como respaldo si no puede leer las fuentes en directo."""
import datetime as dt
import email.utils
import json
import os
import sys
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
UA = "NEXT-news-cache/1.0 (https://github.com/jdevgpt/next)"


def season():
    now = dt.datetime.utcnow()
    y = now.year if now.month >= 7 else now.year - 1
    return f"{y}–{str(y + 1)[-2:]}"


def get(url):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=40) as r:
        return r.read()


def gnews(q):
    return ("https://news.google.com/rss/search?q=" + urllib.parse.quote(q)
            + "&hl=es&gl=ES&ceid=ES:es")


def parse_rss(raw):
    items = []
    root = ET.fromstring(raw)
    for it in root.iter("item"):
        title = (it.findtext("title") or "").strip()
        src_el = it.find("source")
        source = (src_el.text or "").strip() if src_el is not None else ""
        source_url = src_el.get("url", "") if src_el is not None else ""
        if source and title.endswith(" - " + source):
            title = title[: -(len(source) + 3)]
        date = it.findtext("pubDate") or ""
        try:
            iso = email.utils.parsedate_to_datetime(date).astimezone(dt.timezone.utc).isoformat()
        except Exception:
            iso = ""
        items.append({"title": title, "link": (it.findtext("link") or "").strip(),
                      "source": source, "sourceUrl": source_url, "date": iso})
    return items


def write(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))


def main():
    cfg = json.load(open(os.path.join(ROOT, "feeds.json"), encoding="utf-8"))
    now = dt.datetime.now(dt.timezone.utc).isoformat()
    errors = []

    for key, sec in cfg["news"].items():
        seen, items = set(), []
        for q in sec["queries"]:
            try:
                for it in parse_rss(get(gnews(q))):
                    k = it["title"].lower()
                    if k not in seen:
                        seen.add(k)
                        items.append(it)
            except Exception as e:  # noqa
                errors.append(f"news {key}: {e}")
        items.sort(key=lambda i: i["date"], reverse=True)
        if items:
            write(os.path.join(DATA, "news", key + ".json"), {"updated": now, "items": items[:60]})

    for key, w in cfg["wiki"].items():
        title = w["page"].replace("{season}", season())
        path = os.path.join(DATA, "wiki", key + ".json")
        api = "https://en.wikipedia.org/w/api.php?"
        try:
            info = json.loads(get(api + urllib.parse.urlencode({
                "action": "query", "prop": "revisions", "rvprop": "ids", "titles": title,
                "redirects": 1, "format": "json", "formatversion": 2})))
            page = info["query"]["pages"][0]
            revid = page.get("revisions", [{}])[0].get("revid")
            if not revid:
                errors.append(f"wiki {key}: no existe {title}")
                continue
            old = None
            if os.path.exists(path):
                old = json.load(open(path, encoding="utf-8")).get("revid")
            if old == revid:
                continue
            parsed = json.loads(get(api + urllib.parse.urlencode({
                "action": "parse", "page": title, "prop": "text|revid", "redirects": 1,
                "disableeditsection": 1, "disablelimitreport": 1,
                "format": "json", "formatversion": 2})))["parse"]
            write(path, {"title": parsed["title"], "revid": parsed["revid"],
                         "fetched": now, "html": parsed["text"]})
        except Exception as e:  # noqa
            errors.append(f"wiki {key}: {e}")

    write(os.path.join(DATA, "meta.json"), {"updated": now, "errors": errors})
    for e in errors:
        print("AVISO:", e, file=sys.stderr)


if __name__ == "__main__":
    main()
