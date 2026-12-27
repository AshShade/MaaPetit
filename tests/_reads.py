"""Stand-ins for what reads a picture (``shared.screen_text``).

- ``Says``: a screen by what it says and where.
- ``read_by_words``: for the stand-ins of a ``Runtime`` that only answer ``find_text``. They cannot tell what stands at a place, only
  whether one of the words they are asked for is there. So they are asked for every word that the shared modules look for.
"""
from __future__ import annotations

from collections.abc import Sequence

from maapetit.agent.img_types import Frame, OCRHit
from maapetit.agent.layers.l1.runtime_adapter import RuntimeOps
from maapetit.agent.shared import reward_page

WORDS = (*reward_page.PROMPTS, *reward_page.TITLES)


class Says:
    """``lines``: each text with its middle on the 1280x720 picture."""

    def __init__(self, *lines: tuple[str, int, int]):
        self.lines = lines

    def read(self, image: Frame, roi: tuple[int, int, int, int], *, zoom: float = 1.0, width_scale: float = 1.0,
             min_score: float = 0.75) -> Sequence[OCRHit]:
        x, y, w, h = roi
        return [OCRHit(text, (cx - 30, cy - 8, 60, 16)) for text, cx, cy in self.lines if x <= cx < x + w and y <= cy < y + h]


def read_by_words(monkeypatch) -> None:
    """``RuntimeOps(stand_in).read`` works without its ``ocr``."""
    read = RuntimeOps.read

    def by_words(self, image, roi, **asked):
        if hasattr(self._rt, "ocr"):
            return read(self, image, roi, **asked)
        hits = (self._rt.find_text((word,), roi=roi, frame=image) for word in WORDS)
        return [hit for hit in hits if hit is not None]

    monkeypatch.setattr(RuntimeOps, "read", by_words)
