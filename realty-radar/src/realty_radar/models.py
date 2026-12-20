from __future__ import annotations

from dataclasses import dataclass
from typing import Optional


@dataclass(frozen=True)
class Listing:
    source: str
    external_id: str
    city: str
    category: str
    deal: str
    address: str
    rooms: Optional[int]
    area_sqm: Optional[float]
    floor: Optional[int]
    floors_total: Optional[int]
    building_year: Optional[int]
    price_rub: int

    @property
    def source_key(self) -> tuple[str, str]:
        return self.source, self.external_id
