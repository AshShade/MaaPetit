"""The kinds of help, in the order in which they get to see a picture.

One more is a file beside this one, with a ``Help`` in it (``help.py`` says what that is), and a line in ``KINDS``. A place in the
order is meant where the line says why. Where it says nothing, it is only the order in which they came, and may be changed.

The others are still in ``loop.py``, which asks these in their place between them.
"""
from __future__ import annotations

from maapetit.agent.action.assist.help import Help
from maapetit.agent.action.assist.kinds.claims import Album, Footprints
from maapetit.agent.action.assist.kinds.cutscenes import CookingScenes, CraftingScenes
from maapetit.agent.action.assist.kinds.dialogue import Dialogue
from maapetit.agent.action.assist.kinds.eating import Eating
from maapetit.agent.action.assist.kinds.fishing import Fishing
from maapetit.agent.action.assist.kinds.harvest import HarvestStats
from maapetit.agent.action.assist.kinds.jump import Jump
from maapetit.agent.action.assist.kinds.pickup import Pickup
from maapetit.agent.action.assist.kinds.sprint import Sprint
from maapetit.agent.action.assist.kinds.tools import BugNet, Tongs

KINDS: tuple[type[Help], ...] = (
    Dialogue,      # before all who ask ``assist.talk``: nothing is pressed into an open dialogue
    Sprint,
    Eating,        # before all who ask ``assist.strength``: without strength a tool does nothing (57c3e623b)
    Fishing,       # before those who press or count: when the fish is in, the picture is old (2d4024c3f)
    HarvestStats,
    Pickup,
    Jump,
    Tongs,         # one click for each picture: the first of the two that sees its prompt has it (50b1d1a33)
    BugNet,
    CookingScenes,
    CraftingScenes,
    Footprints,
    Album,
)
