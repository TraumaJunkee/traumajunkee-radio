import unittest

from traumajunkee_radio.matching import match_stations
from traumajunkee_radio.models import Station


def station(name: str, youtube_id: str) -> Station:
    return Station.downloaded(
        youtube_id=youtube_id,
        name=name,
        canonical_url=f"https://www.youtube.com/watch?v={youtube_id}",
        audio_filename=f"{youtube_id}.webm",
        source_title=name,
        now="2026-08-18T18:00:00Z",
    )


class MatchingTests(unittest.TestCase):
    def setUp(self) -> None:
        self.lofi = station("Morrowind Lo-Fi", "abcdefghijk")
        self.ambience = station("Morrowind Ambience", "lmnopqrstuv")
        self.claude = station("Claude FM", "123456789ab")
        self.stations = [self.lofi, self.ambience, self.claude]

    def test_exact_case_insensitive_match_wins(self):
        self.assertEqual(
            match_stations(self.stations, "  MORROWIND LO-FI  "),
            [self.lofi],
        )

    def test_partial_query_preserves_all_candidates(self):
        self.assertEqual(
            match_stations(self.stations, "morrowind"),
            [self.lofi, self.ambience],
        )

    def test_all_query_tokens_must_match(self):
        self.assertEqual(match_stations(self.stations, "lofi morrowind"), [self.lofi])

    def test_minor_typo_matches(self):
        self.assertEqual(match_stations(self.stations, "morowind lo-fi"), [self.lofi])

    def test_exact_mode_does_not_fall_back(self):
        self.assertEqual(match_stations(self.stations, "morrowind", exact=True), [])

    def test_blank_or_unrelated_query_returns_no_candidates(self):
        self.assertEqual(match_stations(self.stations, ""), [])
        self.assertEqual(match_stations(self.stations, "jazz"), [])


if __name__ == "__main__":
    unittest.main()
