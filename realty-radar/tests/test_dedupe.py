import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from realty_radar.dedupe import compare_listings, find_duplicate_groups
from realty_radar.models import Listing


FIXTURE = ROOT / "tests" / "fixtures" / "sterlitamak_seed.json"


def load_seed() -> list[Listing]:
    records = json.loads(FIXTURE.read_text(encoding="utf-8"))
    return [Listing(**record) for record in records]


class DedupePilotTests(unittest.TestCase):
    def test_seed_contains_two_cross_source_duplicate_pairs(self) -> None:
        listings = load_seed()
        groups = find_duplicate_groups(listings)
        self.assertEqual(len(groups), 2)
        self.assertEqual(sorted(len(group) for group in groups), [2, 2])

    def test_price_difference_does_not_break_duplicate_match(self) -> None:
        listings = load_seed()
        result = compare_listings(listings[0], listings[1])
        self.assertTrue(result.automatic)
        self.assertGreaterEqual(result.score, 0.85)
        self.assertEqual(listings[0].price_rub - listings[1].price_rub, 300_000)

    def test_address_prefix_variants_are_normalized(self) -> None:
        listings = load_seed()
        result = compare_listings(listings[2], listings[3])
        self.assertTrue(result.automatic)

    def test_conflicting_floor_is_not_merged(self) -> None:
        listings = load_seed()
        altered = Listing(**{**listings[1].__dict__, "floor": 5})
        result = compare_listings(listings[0], altered)
        self.assertFalse(result.automatic)
        self.assertIn("floor_conflict", result.reasons)


if __name__ == "__main__":
    unittest.main()
