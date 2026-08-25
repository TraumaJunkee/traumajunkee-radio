from __future__ import annotations

from typing import Sequence

from .models import Station


def station_menu_order(
    stations: Sequence[Station],
    *,
    now_playing_id: str | None = None,
) -> list[Station]:
    """Order stations the way the interactive menu presents them.

    The controlled station comes first, then the most recently played, then stations that
    have never been played, alphabetically. Timestamps are fixed-width UTC strings, so
    comparing them as text sorts them chronologically.
    """
    played = sorted(
        (station for station in stations if station.last_played_at),
        key=lambda station: station.name.casefold(),
    )
    played.sort(key=lambda station: station.last_played_at or "", reverse=True)
    never_played = sorted(
        (station for station in stations if not station.last_played_at),
        key=lambda station: station.name.casefold(),
    )
    ordered = played + never_played
    if now_playing_id is not None:
        ordered.sort(key=lambda station: station.youtube_id != now_playing_id)
    return ordered
