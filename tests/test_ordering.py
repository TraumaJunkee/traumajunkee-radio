import unittest

from traumajunkee_radio.models import Station
from traumajunkee_radio.ordering import station_menu_order


def station(name: str, youtube_id: str, *, last_played_at: str | None = None) -> Station:
    saved = Station.downloaded(
        youtube_id=youtube_id,
        name=name,
        canonical_url=f"https://www.youtube.com/watch?v={youtube_id}",
        audio_filename=f"{youtube_id}.webm",
        source_title=name,
        now="2026-08-18T17:00:00Z",
    )
    if last_played_at is None:
        return saved
    return saved.with_last_played(now=last_played_at)


class OrderingTests(unittest.TestCase):
    def setUp(self):
        self.old = station("Oblivion Lo-Fi", "aaaaaaaaaaa", last_played_at="2026-08-19T09:00:00Z")
        self.recent = station("Morrowind Lo-Fi", "bbbbbbbbbbb", last_played_at="2026-08-21T09:00:00Z")
        self.middle = station("Undertale Lo-Fi", "ccccccccccc", last_played_at="2026-08-20T09:00:00Z")
        self.never = station("Zelda Radio", "ddddddddddd")
        self.also_never = station("Claude FM", "eeeeeeeeeee")

    def names(self, ordered):
        return [item.name for item in ordered]

    def test_most_recently_played_comes_first(self):
        ordered = station_menu_order([self.old, self.recent, self.middle])
        self.assertEqual(
            self.names(ordered),
            ["Morrowind Lo-Fi", "Undertale Lo-Fi", "Oblivion Lo-Fi"],
        )

    def test_never_played_sink_below_played_and_sort_alphabetically(self):
        ordered = station_menu_order([self.never, self.old, self.also_never, self.recent])
        self.assertEqual(
            self.names(ordered),
            ["Morrowind Lo-Fi", "Oblivion Lo-Fi", "Claude FM", "Zelda Radio"],
        )

    def test_controlled_station_floats_to_the_top(self):
        ordered = station_menu_order(
            [self.old, self.recent, self.middle],
            now_playing_id=self.old.youtube_id,
        )
        self.assertEqual(
            self.names(ordered),
            ["Oblivion Lo-Fi", "Morrowind Lo-Fi", "Undertale Lo-Fi"],
        )

    def test_a_never_played_station_can_still_be_the_controlled_one(self):
        ordered = station_menu_order(
            [self.recent, self.never],
            now_playing_id=self.never.youtube_id,
        )
        self.assertEqual(self.names(ordered), ["Zelda Radio", "Morrowind Lo-Fi"])

    def test_equal_timestamps_fall_back_to_name_order(self):
        first = station("Beta Radio", "fffffffffff", last_played_at="2026-08-21T09:00:00Z")
        second = station("Alpha Radio", "ggggggggggg", last_played_at="2026-08-21T09:00:00Z")
        ordered = station_menu_order([first, second])
        self.assertEqual(self.names(ordered), ["Alpha Radio", "Beta Radio"])

    def test_empty_library_orders_to_nothing(self):
        self.assertEqual(station_menu_order([]), [])

    def test_ordering_does_not_mutate_the_input(self):
        stations = [self.old, self.recent]
        station_menu_order(stations, now_playing_id=self.recent.youtube_id)
        self.assertEqual(self.names(stations), ["Oblivion Lo-Fi", "Morrowind Lo-Fi"])


if __name__ == "__main__":
    unittest.main()
