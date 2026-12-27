"""What a kind of help is.

The loop (``loop.py``) takes the pictures, paces, stops, and shows each picture to the kinds of help in their order. It knows
none of them by name. One more kind is one more file in ``kinds/`` with a ``Help`` in it, and a line in ``kinds/__init__.py``.
The shortest to start from is ``kinds/jump.py``.
"""
from __future__ import annotations

from abc import ABC, abstractmethod
from enum import Enum
from typing import TYPE_CHECKING, ClassVar

if TYPE_CHECKING:
    from maapetit.agent.action.assist.hands import Hands
    from maapetit.agent.action.assist.loop import Assist
    from maapetit.agent.action.assist.picture import Picture


class Look(Enum):
    """What came of looking at a picture."""

    NOTHING = 0
    ACTED = 1      # it sent something, and looks again after its ``cooldown``. Those after it still get this picture
    TOOK_OVER = 2  # it was busy for a while, so the picture is old: nobody after it gets it, and all are told what it ``leaves``


class Gap(Enum):
    """Why the pictures before and after do not belong together. Whoever counts something over several pictures in a row begins
    again (``Help.gap``)."""

    MINIMIZED = 0
    UNFOCUSED = 1  # said on every turn while the game is not in front
    NOT_TAKEN = 2  # somebody was due, and no picture was taken, for nobody could have acted
    FAILED = 3     # the picture could not be taken
    MISSED = 4     # it was due and did not get to see a picture: there was none, or it was kept from it
    SONG = 5       # a rhythm challenge was played
    REEL = 6       # a fish was reeled in
    CLAIM = 7      # rewards were claimed page by page


class Missing(Exception):
    """This help cannot be given, and what the player is told about it."""


class Help(ABC):
    """One kind of help. It keeps its own state, and says of itself when it wants to look.

    What it needs to know of another one it asks of ``assist.talk`` (is a dialogue open?) and ``assist.strength`` (may a tool be
    used now?), never of the other help. What it sends goes through ``assist.hands``."""

    name: ClassVar[str]                     # of its turn in the schedule, and in the statistics
    switch: ClassVar[str]                   # the node that says whether the player wants it
    by_default: ClassVar[bool] = False
    counts: ClassVar[tuple[str, ...]] = ()  # the attributes that count what it did, for the statistics
    # Seconds until its next look: with the game in front; behind other windows, where pictures can still be taken; and otherwise.
    front: ClassVar[float]
    behind: ClassVar[float | None] = None   # None: it never acts there, and no picture is taken for it
    away: ClassVar[float] = 1.0
    # Which pictures are kept from it. Whoever says nothing here cannot press anything into another window, nor into a dialogue as
    # long as auto-dialogue looks for one. With that off nobody does: whoever presses something asks ``talk.hides`` before.
    hush: ClassVar[float | None] = 0.55     # those with a dialogue open, and for so long after one. None: it asks ``talk`` itself
    sees_all: ClassVar[bool] = False        # True: it also sees those on which nothing it sends would reach the game
    leaves: ClassVar[Gap | None] = None     # after ``Look.TOOK_OVER``

    assist: Assist
    hands: Hands
    said: str                               # in the line that tells the player what is on
    cooldown: float                         # seconds until its next look after it acted. It may be another one each time
    every: float                            # and otherwise, as things stand now

    def __init__(self, assist: Assist) -> None:
        """Raises ``Missing`` when it cannot help, for instance without its pictures."""
        self.assist, self.hands = assist, assist.hands
        self.every = self.front

    def turn(self) -> None:
        """Before each turn: says in ``every`` how soon to look again."""
        view = self.assist.view
        self.every = self.front if view.front else self.away if view.blind or self.behind is None else self.behind

    def worth_a_picture(self) -> bool:
        """It is due. False when it can tell without a picture that there is nothing to do."""
        return True

    @abstractmethod
    def look(self, seen: Picture) -> Look:
        """It is due."""

    def glance(self, seen: Picture) -> None:
        """A picture was taken, but it is not due, or kept from it."""

    def gap(self, why: Gap) -> None:
        """What comes next does not follow on what was seen before."""

    def counted(self) -> dict[str, float]:
        return {name: getattr(self, name) for name in self.counts}

    def tell(self, count: int, every: int, text: str) -> None:
        """A line for the log at the first time and at every so many."""
        if count == 1 or count % every == 0:
            self.hands.log(text, detail=True)
