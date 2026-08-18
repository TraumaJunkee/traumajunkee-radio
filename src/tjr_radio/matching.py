from __future__ import annotations

import re
from difflib import SequenceMatcher
from typing import Sequence

from .models import Station


def _words(value: str) -> list[str]:
    return re.findall(r"[0-9a-z]+", value.casefold())


def _normalized(value: str) -> str:
    return " ".join(_words(value))


def match_stations(
    stations: Sequence[Station],
    query: str,
    *,
    exact: bool = False,
) -> list[Station]:
    normalized_query = _normalized(query)
    if not normalized_query:
        return []

    exact_matches = [
        station for station in stations if station.name.strip().casefold() == query.strip().casefold()
    ]
    if exact_matches or exact:
        return exact_matches

    query_words = _words(query)
    compact_query = "".join(query_words)
    partial_matches: list[Station] = []
    for station in stations:
        normalized_name = _normalized(station.name)
        compact_name = normalized_name.replace(" ", "")
        if normalized_query in normalized_name or all(word in compact_name for word in query_words):
            partial_matches.append(station)
    if partial_matches:
        return partial_matches

    typo_matches = []
    for station in stations:
        compact_name = "".join(_words(station.name))
        ratio = SequenceMatcher(None, compact_query, compact_name).ratio()
        if ratio >= 0.72:
            typo_matches.append(station)
    return typo_matches

