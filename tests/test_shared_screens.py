"""What tells one screen of the game from the others (``agent/shared``), on what each of them says and where."""

import numpy as np
import pytest

from maapetit.agent.shared.reward_page import shows_reward

from tests._reads import Says

PICTURE = np.zeros((720, 1280, 3), np.uint8)
PLAIN, ULTRAWIDE = (1.0, 1.0), (0.744, 1.0)


# ── 获得物品 ────────────────────────────────────────────────────────────
@pytest.mark.parametrize("scales", [PLAIN, (1.0, 0.9), ULTRAWIDE])
@pytest.mark.parametrize("line", [
    ("点击屏幕继续", 640, 658), ("點擊畫面繼續", 640, 658), ("点击 空白处 继续", 640, 625), ("画面をタップして続行", 640, 658),
    ("获得物品", 640, 172), ("恭喜獲得", 640, 172), ("獲得アイテム", 640, 172),
])
def test_the_items_page_is_known_by_its_foot_or_its_top(line, scales):
    assert shows_reward(PICTURE, scales, Says(line).read)


def test_the_cards_of_the_footprints_say_the_same_as_its_top():
    footprints = Says(("足迹手册", 100, 45), ("获得物品", 640, 180), ("领取", 940, 260))
    assert not shows_reward(PICTURE, PLAIN, footprints.read, title=False)
    assert shows_reward(PICTURE, PLAIN, Says(*footprints.lines, ("点击屏幕继续", 640, 658)).read, title=False)


@pytest.mark.parametrize("line", [("点击屏幕继续", 640, 360), ("获得物品", 200, 172), ("获得物品", 640, 400), ("继续制作", 700, 640), ("获得", 640, 172)])
def test_the_same_words_elsewhere_are_not_the_items_page(line):
    assert not shows_reward(PICTURE, PLAIN, Says(line).read)
