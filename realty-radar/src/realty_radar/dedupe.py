from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Iterable

from .models import Listing


# Street-type words are removed so "ул. Артёма" and "улица Артема"
# normalize to the same address. House number and street name remain.
_ADDRESS_PREFIXES = re.compile(
    r"\b(улица|ул|проспект|пр-т|пр|бульвар|бул|шоссе|пер|переулок|"
    r"проезд|площадь|пл|набережная|наб)\b",
    re.IGNORECASE,
)
_NON_ADDRESS = re.compile(r"[^a-zа-я0-9]+", re.IGNORECASE)


def normalize_text(value: str) -> str:
    value = value.casefold().replace("ё", "е")
    value = _ADDRESS_PREFIXES.sub(" ", value)
    return " ".join(_NON_ADDRESS.sub(" ", value).split())


def normalize_address(value: str) -> str:
    return normalize_text(value)


@dataclass(frozen=True)
class MatchResult:
    score: float
    reasons: tuple[str, ...]
    automatic: bool


def compare_listings(left: Listing, right: Listing, threshold: float = 0.85) -> MatchResult:
    if normalize_text(left.city) != normalize_text(right.city):
        return MatchResult(0.0, ("different_city",), False)
    if left.category != right.category or left.deal != right.deal:
        return MatchResult(0.0, ("different_category_or_deal",), False)

    left_address = normalize_address(left.address)
    right_address = normalize_address(right.address)
    if not left_address or not right_address or left_address != right_address:
        return MatchResult(0.0, ("address_not_exact",), False)

    score = 0.40
    reasons = ["same_normalized_address"]

    if left.rooms is not None and right.rooms is not None:
        if left.rooms != right.rooms:
            return MatchResult(0.0, ("room_count_conflict",), False)
        score += 0.10
        reasons.append("same_room_count")

    if left.area_sqm is not None and right.area_sqm is not None:
        if abs(left.area_sqm - right.area_sqm) > 0.3:
            return MatchResult(0.0, ("area_conflict",), False)
        score += 0.25
        reasons.append("area_within_0_3_sqm")

    if left.floor is not None and right.floor is not None:
        if left.floor != right.floor:
            return MatchResult(0.0, ("floor_conflict",), False)
        score += 0.10
        reasons.append("same_floor")

    if left.floors_total is not None and right.floors_total is not None:
        if left.floors_total != right.floors_total:
            return MatchResult(0.0, ("building_height_conflict",), False)
        score += 0.05
        reasons.append("same_building_height")

    if left.building_year is not None and right.building_year is not None:
        if left.building_year != right.building_year:
            return MatchResult(0.0, ("building_year_conflict",), False)
        score += 0.05
        reasons.append("same_building_year")

    # Price is deliberately excluded: it changes across marketplaces and over time.
    score = min(score, 1.0)
    return MatchResult(score, tuple(reasons), score >= threshold)


def find_duplicate_groups(
    listings: Iterable[Listing], threshold: float = 0.85
) -> list[list[Listing]]:
    items = list(listings)
    parent = list(range(len(items)))

    def find(index: int) -> int:
        while parent[index] != index:
            parent[index] = parent[parent[index]]
            index = parent[index]
        return index

    def union(a: int, b: int) -> None:
        root_a, root_b = find(a), find(b)
        if root_a != root_b:
            parent[root_b] = root_a

    for i, left in enumerate(items):
        for j in range(i + 1, len(items)):
            result = compare_listings(left, items[j], threshold)
            if result.automatic:
                union(i, j)

    groups: dict[int, list[Listing]] = {}
    for index, listing in enumerate(items):
        groups.setdefault(find(index), []).append(listing)

    return [group for group in groups.values() if len(group) > 1]
