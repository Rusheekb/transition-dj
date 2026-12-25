#!/usr/bin/env python3
"""Build the song catalog used for "what to play next" recommendations.

Source: the TidyTuesday 2020-01-21 "Spotify Songs" dataset
(https://github.com/rfordatascience/tidytuesday/tree/main/data/2020/2020-01-21),
about 28,000 tracks with Spotify's audio features (tempo, key, mode, energy).

Usage:
    python3 scripts/build_catalog.py path/to/spotify_songs.csv

Writes two files, each with one row per song and only the columns the app uses:
  src/data/catalog.json  the most popular tracks of each genre, for recommendations
  src/data/lookup.json   every track, for finding a song's tempo and key by name
"""
import csv
import json
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path

PER_GENRE = 550
OUT = Path(__file__).resolve().parent.parent / "src" / "data" / "catalog.json"
LOOKUP_OUT = OUT.with_name("lookup.json")


def main() -> None:
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    with open(sys.argv[1], newline="", encoding="utf-8") as fh:
        rows = list(csv.DictReader(fh))

    # A track appears once per playlist it was found in. Merge those rows,
    # keeping the genre it was filed under most often.
    by_id = {}
    genres = defaultdict(Counter)
    for r in rows:
        tid = r["track_id"]
        genres[tid][(r["playlist_genre"], r["playlist_subgenre"])] += 1
        if tid not in by_id or int(r["track_popularity"]) > int(by_id[tid]["track_popularity"]):
            by_id[tid] = r

    songs = {}
    for tid, r in by_id.items():
        title = (r["track_name"] or "").strip()
        artist = (r["track_artist"] or "").strip()
        if not title or not artist:
            continue
        try:
            tempo = float(r["tempo"])
            key = int(r["key"])
            mode = int(r["mode"])
            energy = float(r["energy"])
            dance = float(r["danceability"])
            pop = int(r["track_popularity"])
        except ValueError:
            continue
        if not (60 <= tempo <= 210) or not (0 <= key <= 11):
            continue
        genre, sub = genres[tid].most_common(1)[0][0]
        year = (r["track_album_release_date"] or "")[:4]
        # The same recording is often listed under several releases.
        ident = (re.sub(r"\s+", " ", title.lower()), artist.lower())
        row = {
            "title": title, "artist": artist, "bpm": round(tempo, 1), "key": key, "mode": mode,
            "energy": round(energy * 100), "dance": round(dance * 100), "genre": genre, "sub": sub,
            "year": int(year) if year.isdigit() else 0, "pop": pop,
        }
        if ident not in songs or pop > songs[ident]["pop"]:
            songs[ident] = row

    picked = []
    for genre in sorted({s["genre"] for s in songs.values()}):
        pool = sorted((s for s in songs.values() if s["genre"] == genre), key=lambda s: -s["pop"])
        picked.extend(pool[:PER_GENRE])
    picked.sort(key=lambda s: (-s["pop"], s["title"]))

    genre_names = sorted({s["genre"] for s in picked})
    sub_names = sorted({s["sub"] for s in picked})
    data = {
        "source": "TidyTuesday 2020-01-21 Spotify Songs (Spotify audio features, collected January 2020)",
        "genres": genre_names,
        "subgenres": sub_names,
        "columns": ["title", "artist", "bpm", "key", "mode", "energy", "dance", "genre", "subgenre", "year", "popularity"],
        "songs": [
            [s["title"], s["artist"], s["bpm"], s["key"], s["mode"], s["energy"], s["dance"],
             genre_names.index(s["genre"]), sub_names.index(s["sub"]), s["year"], s["pop"]]
            for s in picked
        ],
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"{len(picked)} songs → {OUT} ({OUT.stat().st_size / 1024:.0f} KB)")
    print(Counter(s["genre"] for s in picked))

    # Every track, most popular first, so a name search meets the best-known version first.
    everything = sorted(songs.values(), key=lambda s: (-s["pop"], s["title"]))
    lookup = {
        "source": data["source"],
        "columns": ["title", "artist", "bpm", "key", "mode", "energy", "popularity"],
        "songs": [[s["title"], s["artist"], s["bpm"], s["key"], s["mode"], s["energy"], s["pop"]] for s in everything],
    }
    LOOKUP_OUT.write_text(json.dumps(lookup, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"{len(everything)} songs → {LOOKUP_OUT} ({LOOKUP_OUT.stat().st_size / 1024:.0f} KB)")


if __name__ == "__main__":
    main()
