"""What tells one screen of the game from the others (``agent/shared``), on what each of them says and where, or drawn."""

import cv2
import numpy as np
import pytest

from maapetit.agent.navigation import map_session
from maapetit.agent.shared import dialogue
from maapetit.agent.shared.dialogue import shows_dialogue
from maapetit.agent.shared.reward_page import shows_reward

from tests._reads import Says

PICTURE = np.zeros((720, 1280, 3), np.uint8)
PLAIN, TALL, WIDE = (1.0, 1.0), (1.0, 0.9), (1280 / 1720, 1.0)
SHAPES = [PLAIN, TALL, WIDE]


def window(panel: np.ndarray, scales: tuple[float, float]) -> np.ndarray:
    """A panel that is drawn on 1280x720 as another window shows it: as large, in the middle and at the foot."""
    width, height = round(1280 / scales[0]), round(720 / scales[1])
    left = (width - 1280) // 2
    whole = cv2.copyMakeBorder(panel, height - 720, 0, left, width - 1280 - left, cv2.BORDER_REPLICATE)
    return cv2.resize(whole, (1280, 720), interpolation=cv2.INTER_AREA)


# ── 获得物品 ────────────────────────────────────────────────────────────
@pytest.mark.parametrize("scales", SHAPES)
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


# ── a dialogue ──────────────────────────────────────────────────────────
CREAM = (212, 234, 236)


def paste(picture: np.ndarray, template: tuple[str, np.ndarray, np.ndarray] | None, x: int, y: int) -> None:
    assert template is not None
    _, colours, shape = template
    height, width = shape.shape[:2]
    part = picture[y:y + height, x:x + width]
    covers = shape[:, :, None] / 255.0
    part[:] = np.clip(colours * covers + part * (1 - covers), 0, 255)


def bubble(*waits_for: str) -> np.ndarray:
    """Somebody says something, over grass."""
    picture = np.full((720, 1280, 3), (60, 90, 70), np.uint8)
    picture[520:685, 350:938] = CREAM
    picture[570:595, 420:760] = (55, 65, 80)
    looks = dialogue.DialogueDetector()
    paste(picture, looks._quote_template, dialogue.QUOTE_ROI[0] + 16, dialogue.QUOTE_ROI[1] + 10)
    if "a key" in waits_for:
        paste(picture, looks._arrow_templates[0], dialogue.ARROW_ROI[0] + 14, dialogue.ARROW_ROI[1] + 11)
    if "its end" in waits_for:
        for x in (616, 636, 656):
            picture[672:682, x:x + 10] = (90, 190, 235)
    if "an answer" in waits_for:
        picture[320:356, 920:1120] = (42, 46, 53)
        picture[330:344, 950:1030] = (235, 235, 235)
    if "nothing, it closes" in waits_for:  # the prompt of the world is back before the bubble has gone
        prompt = looks._interact_f_template
        assert prompt is not None
        x, y = dialogue.DIALOGUE_INTERACT_F_ROI[0] + 10, dialogue.DIALOGUE_INTERACT_F_ROI[1] + 20
        picture[y:y + prompt.shape[0], x:x + prompt.shape[1]] = prompt
    return picture


def ground(colour: tuple[int, int, int], *, text: bool = False) -> np.ndarray:
    picture = np.full((720, 1280, 3), colour, np.uint8)
    if text:
        picture[570:595, 420:760] = (55, 65, 80)
    return picture


NO_DIALOGUE = {
    "snow": ground((255, 255, 255)), "bright sand": ground((185, 228, 242)), "a cream page": ground(CREAM),
    "a cream page with text": ground(CREAM, text=True), "one that closes": bubble("nothing, it closes"),
}


@pytest.mark.parametrize("scales", SHAPES)
@pytest.mark.parametrize("waits_for", ["nothing yet", "a key", "its end", "an answer"])
def test_a_dialogue_is_open_whatever_it_waits_for(waits_for, scales):
    assert shows_dialogue(window(bubble(waits_for), scales), scales)


@pytest.mark.parametrize("scales", SHAPES)
@pytest.mark.parametrize("shown", NO_DIALOGUE)
def test_a_bright_ground_is_no_dialogue(shown, scales):
    assert not shows_dialogue(window(NO_DIALOGUE[shown], scales), scales)


class World:
    """A game that shows one picture and opens its map for M."""

    stopped = False

    def __init__(self, picture: np.ndarray):
        self.picture, self.keys = picture, []

    def capture(self) -> np.ndarray:
        return self.picture

    def press_key(self, key, **_) -> None:
        self.keys.append(key)

    def open_map(self) -> bool:
        return map_session.open_map(self, is_map_open_fn=lambda *_: map_session.VK_M in self.keys)


@pytest.mark.parametrize("shown", ["snow", "bright sand"])
def test_the_map_opens_on_a_bright_ground(shown):
    assert World(NO_DIALOGUE[shown]).open_map()


def test_the_map_stays_shut_while_somebody_talks():
    game = World(bubble("an answer"))
    assert not game.open_map() and game.keys == []
