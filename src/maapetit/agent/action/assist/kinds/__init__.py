"""The kinds of help, in the order in which they get to see a picture.

One more is a file beside this one, with a ``Help`` in it (``help.py`` says what that is), and a line in ``KINDS``. A place in the
order is meant where the line says why. Where it says nothing, it is only the order in which they came, and may be changed.

The others are still in ``loop.py``, which asks these in their place between them.
"""
from __future__ import annotations

from maapetit.agent.action.assist.help import Help
from maapetit.agent.action.assist.kinds.jump import Jump
from maapetit.agent.action.assist.kinds.pickup import Pickup
from maapetit.agent.action.assist.kinds.tools import BugNet, Tongs

KINDS: tuple[type[Help], ...] = (Pickup, Jump, Tongs, BugNet)
