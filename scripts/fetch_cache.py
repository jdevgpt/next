#!/usr/bin/env python3
"""Guarda en data/ una copia de las noticias (Google News RSS) y de las
páginas de Wikipedia con clasificaciones. La ejecuta GitHub Actions cada
hora; la web la usa como respaldo si no puede leer las fuentes en directo."""
import datetime as dt
import html as htmllib
import re
import email.utils
import json
import os
import sys
import time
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


LPF = "https://www.lapreferente.com/"


def strip(x):
    return htmllib.unescape(re.sub(r"<[^>]+>", " ", x)).replace("\xa0", " ").strip()


def parse_jornada(raw, comp):
    page = raw.decode("cp1252", errors="replace")
    m = re.search(r'<table[^>]*id="panelResultados%s-(\d+)"(.*?)</table>' % comp, page, re.S)
    if not m:
        return None
    n, body = int(m.group(1)), m.group(2)
    d = re.search(r"JORNADA\s+\d+\s*-\s*([\d/]+)", strip(body))
    matches = []
    for row in re.split(r'<tr id="filaPartido"', body)[1:]:
        names = [strip(x) for x in re.findall(r"<span[^>]*>(.*?)</span>", row, re.S)]
        crests = re.findall(r'<img[^>]*src="([^"]*escudo[^"]*)"', row)
        mid = re.search(r'<td(?=[^>]*16%)[^>]*>(.*?)</td>', row, re.S)
        link = re.search(r"window\.location='([^']+)'", row)
        if len(names) < 2:
            continue
        matches.append({
            "home": names[0], "away": names[1],
            "result": re.sub(r"\s+", " ", strip(mid.group(1))) if mid else "",
            "homeCrest": LPF + crests[0] if len(crests) > 0 else "",
            "awayCrest": LPF + crests[1] if len(crests) > 1 else "",
            "link": LPF + link.group(1) if link else "",
        })
    return {"n": n, "date": d.group(1) if d else "", "matches": matches}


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
            time.sleep(1.5)
            try:
                for it in parse_rss(get(gnews(q))):
                    k = it["title"].lower()
                    if k not in seen:
                        seen.add(k)
                        items.append(it)
            except Exception as e:  # noqa
                errors.append(f"news {key}: {e}")
        if sec.get("exclude"):
            rx = re.compile(sec["exclude"], re.I)
            items = [i for i in items if not rx.search(i["title"])]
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

    for key, j in cfg.get("jornadas", {}).items():
        comp = j["comp"]
        try:
            cur = parse_jornada(get(f"{LPF}index.php?comp={comp}"), comp)
            if not cur or not cur["matches"]:
                errors.append(f"jornada {key}: sin partidos")
                continue
            out = {"comp": comp, "fetched": now, "jornadas": {str(cur["n"]): cur}, "current": cur["n"]}
            if cur["n"] > 1:
                prev = parse_jornada(get(f"{LPF}index.php?comp={comp}&jor={cur['n'] - 1}"), comp)
                if prev and prev["matches"]:
                    out["jornadas"][str(prev["n"])] = prev
            write(os.path.join(DATA, "jornadas", key + ".json"), out)
        except Exception as e:  # noqa
            errors.append(f"jornada {key}: {e}")

    if cfg.get("weather"):
        try:
            w = cfg["weather"]
            q = urllib.parse.urlencode({
                "latitude": ",".join(str(c[1]) for c in w), "longitude": ",".join(str(c[2]) for c in w),
                "current": "temperature_2m,weather_code,wind_speed_10m,relative_humidity_2m",
                "daily": "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max",
                "timezone": "Europe/Madrid", "forecast_days": 5})
            data = json.loads(get("https://api.open-meteo.com/v1/forecast?" + q))
            write(os.path.join(DATA, "weather.json"), {"fetched": now, "data": data if isinstance(data, list) else [data]})
        except Exception as e:  # noqa
            errors.append(f"tiempo: {e}")

    write(os.path.join(DATA, "meta.json"), {"updated": now, "errors": errors})
    for e in errors:
        print("AVISO:", e, file=sys.stderr)


if __name__ == "__main__":
    main()
