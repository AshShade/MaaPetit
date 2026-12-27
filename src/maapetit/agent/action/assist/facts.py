"""What one kind of help says for the others. Whoever says it comes before those who ask, in ``kinds/__init__.py``.

There are two such things, and each has more than two who ask. Before a third one is added, somebody else should agree that no
other way is left: every one of them ties kinds of help together that otherwise know nothing of each other.
"""
from __future__ import annotations

from collections.abc import Callable
import time as wall_time
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from maapetit.agent.action.assist.picture import Picture
    from maapetit.agent.shared.dialogue import DialogueDetector


class Talk:
    """Whether the player is in a dialogue, or was a moment ago: nothing may be pressed into it, nor right after it.

    ``Dialogue`` says so while it helps. When it does not, whoever is about to press something looks himself (``hides``)."""

    def __init__(self, detector: DialogueDetector) -> None:
        self.detector = detector
        self.helped: bool = False  # ``Dialogue`` is on
        self.open: bool = False    # on this picture
        self.seen_at: float = 0.0

    def lately(self, now: float | None = None, within: float = 0.55) -> bool:
        return self.open or (wall_time.monotonic() if now is None else now) - self.seen_at < within

    def hides(self, seen: Picture) -> bool:
        """A look of its own at this picture, when nobody else looks for dialogues. It takes a millisecond, so ask last."""
        if self.helped or not self.detector.ready or self.detector.detect(seen.frame, include_waiting=True) is None:
            return False
        self.seen_at = wall_time.monotonic()
        return True


class Strength:
    """Whether a tool may be used now. Without strength it does nothing, and used during a meal it breaks the meal off.

    ``Eating`` says so while it helps. When it does not, a tool may always be used."""

    def __init__(self) -> None:
        self.blocked: bool = False  # on this picture
        self.eats_first: Callable[[Picture], bool] = lambda _seen: self.blocked  # asked just before a tool is used
