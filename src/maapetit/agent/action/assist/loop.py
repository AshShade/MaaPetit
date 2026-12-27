"""The resident assist: takes pictures of the game as long as the player plays, and shows each to the kinds of help.

Each kind says how soon it wants to look again (``help.py``), and those who are due at about the same time share a picture:
taking one costs more than looking at it. With the game behind other windows, pictures are taken only for those who can act
there. ``Hands`` says why it does not go about it like a task.
"""
from __future__ import annotations

from collections.abc import Iterable
import time as wall_time
from typing import TYPE_CHECKING

from maapetit.agent import rhythm_vision
from maapetit.agent.action.assist.facts import Strength, Talk
from maapetit.agent.action.assist.hands import Hands
from maapetit.agent.action.assist.help import Gap, Help, Look, Missing
from maapetit.agent.action.assist.kinds import KINDS
from maapetit.agent.action.assist.kinds.harvest import HarvestStats
from maapetit.agent.action.assist.picture import Picture
from maapetit.agent.img_types import Frame, I16Array
from maapetit.agent.navigation.models import GameWindowClosed
from maapetit.agent.scheduling import PeriodicSchedule
from maapetit.agent.shared.dialogue import DialogueDetector
from maapetit.agent.task_control import TaskStopped, active_session

if TYPE_CHECKING:
    from maapetit.agent.action.assist.crafting_vision import CraftingVision
    from maapetit.agent.action.assist.harvest_ledgers import ResidentHarvestCoordinator
    from maapetit.agent.claim_assist import CollectionAssistVision
    from maapetit.agent.cooking.vision import CookingVision
    from maapetit.agent.rhythm_audio_runtime import RhythmAudioRuntime
    from maapetit.agent.rhythm_charts import ChartLibrary
    from maapetit.agent.rhythm_free_press import RhythmFreePress
    from maapetit.agent.rhythm_song_card import SongCardReader
    from maapetit.agent.rhythm_vision import RhythmVision


class View:
    """How the window stands as a turn begins."""

    front = True   # the game is in front
    blind = False  # behind other windows no picture can be taken


class Assist:
    """What the kinds of help see of the loop, and how each of them gets to see a picture."""

    hands: Hands
    view: View
    talk: Talk
    strength: Strength
    harvest: ResidentHarvestCoordinator  # the ledgers of what the player catches
    schedule: PeriodicSchedule
    helps: list[Help]

    def __init__(self, hands: Hands) -> None:
        self.hands, self.view = hands, View()
        self.talk = Talk(DialogueDetector(vertical_scale_fn=lambda: hands.capture_vertical_scale,
                                          horizontal_scale_fn=lambda: hands.capture_horizontal_scale))
        self.strength = Strength()
        self.helps = []

    def _prepare(self, kinds: Iterable[type[Help]]) -> None:
        for kind in kinds:
            try:
                self.helps.append(kind(self))
            except Missing as missing:
                self.hands.log(str(missing))

    def _pace(self) -> None:
        for help in self.helps:
            help.turn()
            self.schedule.intervals[help.name] = help.every

    def _show(self, seen: Picture, due: list[Help]) -> bool:
        """Each kind of help in its order. False when one was busy for a while, and there is nothing left for the others."""
        for help in self.helps:
            if help not in due or self._kept_from(help, seen):
                help.glance(seen)
                if help in due:
                    self._missed(help)
                continue
            came_of_it = help.look(seen)
            self.mark(help, came_of_it is not Look.NOTHING)
            if came_of_it is Look.TOOK_OVER:
                assert help.leaves is not None
                self._say(help.leaves)
                self._catch_up(help)
                return False
        return True

    def _kept_from(self, help: Help, seen: Picture) -> bool:
        if help.hush is not None and self.talk.lately(within=help.hush):
            return True
        return not (help.sees_all or (seen.usable if help.behind is None else seen.reachable))

    def _missed(self, help: Help) -> None:
        help.gap(Gap.MISSED)
        self.mark(help, False)

    def _catch_up(self, busy: Help) -> None:
        """Nobody looks at once for the turns missed meanwhile."""
        now, schedule = wall_time.monotonic(), self.schedule
        schedule.intervals |= {help.name: help.every for help in self.helps}
        for name, at in schedule.next_check.items():
            if name != busy.name and at <= now:
                schedule.checked(name, now)

    def mark(self, help: Help, acted: bool) -> None:
        """When it looks again: after its cooldown when it acted, and at its next turn otherwise."""
        self.schedule.intervals[help.name], self.schedule.cooldowns[help.name] = help.every, help.cooldown
        self.schedule.checked(help.name, wall_time.monotonic(), acted=acted)

    def _say(self, why: Gap) -> None:
        for help in self.helps:
            help.gap(why)


class Exploration(Hands):
    """The loop, and all kinds of help that have no file of their own in ``kinds/`` yet."""

    COALESCE_WINDOW = 0.035
    RHYTHM_INTERVAL = 0.10
    RHYTHM_COOLDOWN = 2.0
    COOKING_INTERVAL = 0.20
    COOKING_MENU_INTERVAL = 0.10
    COOKING_ARMED_INTERVAL = 0.05
    COOKING_COOLDOWN = 0.40
    COOKING_SKIP_COOLDOWN = 0.18
    COOKING_STAGE2_COOLDOWN = 0.10
    COOKING_STAGE2_BG_COOLDOWN = 0.25
    COOKING_MENU_ARM_WINDOW = 8.0
    COOKING_POST_SKIP_WINDOW = 10.0
    CRAFTING_INTERVAL = 0.20
    CRAFTING_MENU_INTERVAL = 0.10
    CRAFTING_ARMED_INTERVAL = 0.08
    CRAFTING_COOLDOWN = 0.40
    CRAFTING_SKIP_COOLDOWN = 0.18
    CRAFTING_MENU_ARM_WINDOW = 10.0
    CRAFTING_POST_SKIP_WINDOW = 8.0
    FOOTPRINTS_INTERVAL = 0.60
    FOOTPRINTS_COOLDOWN = 1.60
    ENCYCLOPEDIA_INTERVAL = 0.60
    ENCYCLOPEDIA_COOLDOWN = 1.60

    def __init__(self, context):
        super().__init__(context)
        self.assist: Assist = Assist(self)
        self._rhythm_vision: RhythmVision | None = None
        self._rhythm_charts: ChartLibrary | None = None
        self._rhythm_song_card: SongCardReader | None = None
        self._rhythm_free_press: RhythmFreePress | None = None
        self._cooking_vision: CookingVision | None = None
        self._crafting_vision: CraftingVision | None = None
        self._collection_vision: CollectionAssistVision | None = None

    def _open_rhythm_audio(self) -> RhythmAudioRuntime | None:
        """Start the game audio capture for audio rhythm charts; ``None`` means use vision."""
        try:
            from maapetit.agent.game_audio import window_process_id
            from maapetit.agent.navigation.controller import is_win32_controller_info
            from maapetit.agent.rhythm_audio_runtime import RhythmAudioRuntime

            info = self.controller.info
            # Record only the game when its window is known; otherwise the playback device.
            pid = window_process_id(info["hwnd"]) if is_win32_controller_info(info) else None
            runtime = RhythmAudioRuntime(pid, charts=self._rhythm_charts)
            started = runtime.start(lambda: self.stopped)
        except TaskStopped:
            raise
        except Exception as exc:
            self.log(f"节奏挑战：音频采集初始化失败（{exc}），本次使用视觉识别。")
            return None
        if not started:
            runtime.stop()
            if not self.stopped:
                self.log(f"节奏挑战：音频采集不可用（{runtime.error or '未知错误'}），本次使用视觉识别。")
            return None
        source = "游戏进程" if runtime.capture.source == "process" else "系统播放设备"
        self.log(f"节奏挑战：音频识别已启用（采集{source}的声音）。", detail=True)
        return runtime

    def _load_rhythm_charts(self) -> ChartLibrary | None:
        """The pre-encoded chart library both recognition modes align to; ``None`` when it
        cannot be read (vision then replays the poses it parsed)."""
        try:
            from maapetit.agent.rhythm_charts import load_library

            return load_library()
        except TaskStopped:
            raise
        except Exception as exc:
            self.log(f"节奏挑战：谱面库读取失败（{exc}），视觉识别按识别到的动作回放。")
            return None

    def _open_rhythm_song_card(self, charts: ChartLibrary) -> SongCardReader | None:
        """The reader of the song card shown before each song; ``None`` means every chart."""
        try:
            from maapetit.agent.rhythm_song_card import SongCardReader

            reader = SongCardReader(
                charts,
                vertical_scale_fn=lambda: self.capture_vertical_scale,
                horizontal_scale_fn=lambda: self.capture_horizontal_scale,
            )
        except TaskStopped:
            raise
        except Exception as exc:
            self.log(f"节奏挑战：曲目识别初始化失败（{exc}），将按全部谱面识别。")
            return None
        if not reader.ready:
            self.log("缺少节奏挑战曲目模板（resource/image/rhythm/song_card_header.png），将按全部谱面识别。")
            return None
        return reader

    def _read_rhythm_song_card(self, frame: Frame, frame_ts: float, audio: RhythmAudioRuntime | None) -> None:
        """Read the song card if this frame shows it or (with audio) its sound was just heard."""
        reader = self._rhythm_song_card
        if reader is None:
            return
        try:
            cue = audio.song_card_cue() if audio is not None else None
            if cue is not None:
                reader.note_cue(cue)
            card = reader.poll(frame, frame_ts, self.ocr)
        except TaskStopped:
            raise
        except Exception as exc:
            self._rhythm_song_card = None
            self.log(f"节奏挑战：曲目识别出错（{exc}），之后按全部谱面识别。")
            return
        if card is not None:
            self.log(f"节奏挑战：读到本场曲目「{card.label}」。", detail=True)

    def _rhythm_free_press_poll(self, frame: Frame, frame_ts: float, adapter) -> None:
        """Heartbeat during the pre-start free-press phase.

        While the stage shows the key-hint pills (only before a song starts), tap a
        random A/W/D key at a random interval so the user can see auto-rhythm is active.
        A tap never sets ``rhythm_acted``: that would apply ``RHYTHM_COOLDOWN`` and delay
        the next banner check (and the next tap).
        """
        fp = self._rhythm_free_press
        vision = self._rhythm_vision
        if fp is None or vision is None:
            return
        hit = vision.detect_free_press(frame)
        was_active = fp.active
        active = fp.observe(hit, frame_ts)
        if active != was_active:
            self.log(
                "节奏挑战：已进入自由按键阶段，自动试按提示生效中。"
                if active
                else "节奏挑战：已离开自由按键阶段。",
                detail=True,
            )
        # The 1.5 s exit window only debounces the phase state: never tap on a frame
        # whose hints are already gone (song start, leaving the stage, chat box, ...).
        if not hit or not active or not fp.due(frame_ts):
            return
        if self.stopped or not adapter.foreground():
            return
        session = active_session()
        if session is not None and session.stopped(fresh=True):
            return

        key = fp.pick_key()
        ok = rhythm_vision.tap_rhythm_key(
            key,
            controller=self.controller,
            adapter=adapter,
            now_fn=wall_time.perf_counter,
            sleep_fn=self.pause,
            is_stopped=lambda: self.stopped,
            allow_background=False,
        )
        fp.mark_tapped(frame_ts, key)
        if ok:
            self.log(f"节奏挑战：自由按键阶段试按 {key}，提示自动节奏已生效。", detail=True)

    def run_assist(self) -> bool:
        assist, talk = self.assist, self.assist.talk
        wanted = [kind for kind in KINDS if self.switched_on(kind.switch, kind.by_default)]
        rhythm_on = self.switched_on("MaaPetit_Assist_Rhythm", False)
        rhythm_audio_on = rhythm_on and self.switched_on("MaaPetit_Assist_Rhythm_Audio", True)
        rhythm_free_press_on = rhythm_on and self.switched_on("MaaPetit_Assist_Rhythm_FreePress", False)
        cooking_on = self.switched_on("MaaPetit_Assist_Cooking", False)
        crafting_on = self.switched_on("MaaPetit_Assist_Crafting", False)
        footprints_on = self.switched_on("MaaPetit_Assist_Footprints", False)
        encyclopedia_on = self.switched_on("MaaPetit_Assist_Encyclopedia", False)
        fertilizer_on = self.switched_on("MaaPetit_Assist_FertilizerReminder", False)
        if not any((
            rhythm_on,
            cooking_on,
            crafting_on,
            footprints_on,
            encyclopedia_on,
            fertilizer_on,
            wanted,
        )):
            self.log("未开启任何辅助功能，常驻助手已退出。")
            return True
        assist._prepare(wanted)
        if rhythm_on:
            from maapetit.agent.rhythm_free_press import RhythmFreePress
            from maapetit.agent.rhythm_vision import RhythmVision, run_rhythm_session
            self._rhythm_vision = RhythmVision(
                vertical_scale_fn=lambda: self.capture_vertical_scale,
                horizontal_scale_fn=lambda: self.capture_horizontal_scale,
            )
            if not self._rhythm_vision.ready:
                self.log("缺少节奏挑战识别模板（resource/image/rhythm/），自动节奏挑战将跳过。")
                rhythm_on = False
            else:
                self._rhythm_charts = self._load_rhythm_charts()
                if self._rhythm_charts is not None:
                    self._rhythm_song_card = self._open_rhythm_song_card(self._rhythm_charts)
                if rhythm_free_press_on:
                    self._rhythm_free_press = RhythmFreePress()
                    if not self._rhythm_vision.free_press_ready:
                        self.log(
                            "缺少节奏挑战自由按键提示模板（resource/image/rhythm/free_press_w.png），"
                            "自由按键阶段试按提示将跳过。",
                            detail=True,
                        )
        else:
            run_rhythm_session = None
        cook_ctrl = None
        cook_continue_pt = (590, 660)
        if cooking_on:
            from maapetit.agent.cooking.after_start import SAFE_CONTINUE_CLICK, CookingSkipController
            from maapetit.agent.cooking.vision import CookingVision
            cook_continue_pt = SAFE_CONTINUE_CLICK
            self._cooking_vision = CookingVision(
                horizontal_scale_fn=lambda: self.capture_horizontal_scale,
                vertical_scale_fn=lambda: self.capture_vertical_scale,
            )
            if not self._cooking_vision.ready:
                self.log("缺少辅助做菜识别模板（resource/image/cooking/cook_*.png），辅助做菜将跳过。")
                cooking_on = False
            else:
                cook_ctrl = CookingSkipController(
                    self._cooking_vision,
                    require_menu_gate=True,
                    cook_menu_arm_window=self.COOKING_MENU_ARM_WINDOW,
                    post_skip_window=self.COOKING_POST_SKIP_WINDOW,
                    skip_cooldown=self.COOKING_SKIP_COOLDOWN,
                    stage2_cooldown=self.COOKING_STAGE2_COOLDOWN,
                    stage2_bg_cooldown=self.COOKING_STAGE2_BG_COOLDOWN,
                    reward_cooldown=self.COOKING_COOLDOWN,
                )
        craft_ctrl = None
        if crafting_on:
            from maapetit.agent.action.assist.crafting_vision import CraftingSkipController, CraftingVision
            self._crafting_vision = CraftingVision(
                skip_vision=self._cooking_vision,
                horizontal_scale_fn=lambda: self.capture_horizontal_scale,
            )
            if not self._crafting_vision.ready:
                self.log("缺少辅助制作识别模板（resource/image/exploration/craft_*.png），辅助制作将跳过。")
                crafting_on = False
            else:
                craft_ctrl = CraftingSkipController(
                    self._crafting_vision,
                    require_menu_gate=True,
                    craft_menu_arm_window=self.CRAFTING_MENU_ARM_WINDOW,
                    post_skip_window=self.CRAFTING_POST_SKIP_WINDOW,
                    skip_cooldown=self.CRAFTING_SKIP_COOLDOWN,
                    continue_cooldown=self.CRAFTING_COOLDOWN,
                )
        claim_helpers = None
        if footprints_on or encyclopedia_on:
            from maapetit.agent import claim_assist as claim_helpers
            self._collection_vision = claim_helpers.CollectionAssistVision(
                horizontal_scale_fn=lambda: self.capture_horizontal_scale
            )
            if not self._collection_vision.ready:
                self.log("缺少橙色礼物角标模板（resource/image/ui/gift_badge.png），足迹手册/万象收藏自动领取将跳过。")
                footprints_on = False
                encyclopedia_on = False
        from maapetit.agent.action.assist.harvest_ledgers import ResidentHarvestCoordinator

        harvest_coord = assist.harvest = ResidentHarvestCoordinator(
            harvest_stats_on=HarvestStats in wanted,
            log_fn=lambda msg: self.log(msg, detail=True),
        )
        if not any((
            rhythm_on,
            cooking_on,
            crafting_on,
            footprints_on,
            encyclopedia_on,
            fertilizer_on,
            assist.helps,
        )):
            return False

        adapter = self._foreground_input()
        enabled_desc: list[str] = []
        if rhythm_on:
            rhythm_mode = "音频识别动作（不可用时改用视觉）" if rhythm_audio_on else "视觉识别动作"
            enabled_desc.append(f"自动节奏挑战（阿莱舞台对局中{rhythm_mode}并按节拍按键）")
        if cooking_on:
            enabled_desc.append("辅助做菜（过场按 Esc 跳过，展示与获得物品页点击安全空白处并自动归位鼠标，防误按 Esc 退界面）")
        if crafting_on:
            enabled_desc.append("辅助制作（识别手工制作页后按 Esc 跳过制作动画并点击「继续制作」回到列表，不误伤其他过场）")
        if footprints_on:
            enabled_desc.append("足迹手册自动领取（打开足迹手册时自动领取常驻与每日绕圈奖励）")
        if encyclopedia_on:
            enabled_desc.append("万象收藏自动领取（打开万象收藏或子页时自动领取橙色礼物角标奖励）")
        fertilizer = None
        if fertilizer_on:
            from maapetit.agent.action.assist.kinds.fertilizer import FertilizerWatcher
            fertilizer = FertilizerWatcher(self)
            enabled_desc.append("配肥提醒")
        enabled_desc.extend(help.said for help in assist.helps)
        self.log(f"常驻辅助已启动：{'、'.join(enabled_desc)}。")

        session = active_session()
        now = wall_time.monotonic()
        intervals: dict[str, float] = {}
        cooldowns: dict[str, float] = {}
        if rhythm_on:
            intervals["rhythm"] = self.RHYTHM_INTERVAL
            cooldowns["rhythm"] = self.RHYTHM_COOLDOWN
        if cooking_on:
            intervals["cooking"] = self.COOKING_INTERVAL
            cooldowns["cooking"] = self.COOKING_COOLDOWN
        if crafting_on:
            intervals["crafting"] = self.CRAFTING_INTERVAL
            cooldowns["crafting"] = self.CRAFTING_COOLDOWN
        if footprints_on:
            intervals["footprints"] = self.FOOTPRINTS_INTERVAL
            cooldowns["footprints"] = self.FOOTPRINTS_COOLDOWN
        if encyclopedia_on:
            intervals["encyclopedia"] = self.ENCYCLOPEDIA_INTERVAL
            cooldowns["encyclopedia"] = self.ENCYCLOPEDIA_COOLDOWN
        if fertilizer:
            intervals["fertilizer"] = fertilizer.interval
            cooldowns["fertilizer"] = fertilizer.interval
        for help in assist.helps:
            intervals[help.name], cooldowns[help.name] = help.every, help.cooldown
        schedule = assist.schedule = PeriodicSchedule(intervals, cooldowns, now=now)

        rhythm_runs = 0
        rhythm_rounds = 0
        rhythm_notes = 0
        rhythm_failures = 0
        rhythm_bar_sum = 0.0
        rhythm_bar_n = 0
        # Failure reports of rhythm sessions sent this run (``rhythm_report.EVENTS_PER_RUN``).
        rhythm_reports = 0
        # Opened when the loop starts so the finally below always stops it.
        rhythm_audio: RhythmAudioRuntime | None = None
        cooking_clicks = 0
        crafting_clicks = 0
        footprints_claims = 0
        encyclopedia_claims = 0
        assist_started = wall_time.monotonic()
        fp_reject_sig: I16Array | None = None
        fp_stalled_sig: I16Array | None = None
        enc_reject_sig: I16Array | None = None
        enc_stalled_sig: I16Array | None = None
        bg_capable_names = {"rhythm", "cooking", "crafting", *(help.name for help in assist.helps if help.behind is not None)}

        def _loop() -> bool:
            nonlocal rhythm_runs, cooking_clicks, crafting_clicks
            nonlocal rhythm_rounds, rhythm_notes, rhythm_failures, rhythm_bar_sum, rhythm_bar_n, rhythm_reports
            nonlocal footprints_claims, encyclopedia_claims
            nonlocal fp_reject_sig, fp_stalled_sig, enc_reject_sig, enc_stalled_sig

            while not self.stopped:
                if not adapter.window_alive():
                    raise GameWindowClosed("连接的游戏窗口已经关闭。")
                if adapter.minimized():
                    assist._say(Gap.MINIMIZED)
                    if fertilizer:
                        fertilizer.reset()
                    if cook_ctrl is not None:
                        cook_ctrl.reset()
                    if craft_ctrl is not None:
                        craft_ctrl.reset()
                    if not self.pause(0.25):
                        break
                    continue

                foreground = adapter.foreground()
                if fertilizer and not foreground:
                    fertilizer.reset()
                    schedule.intervals["fertilizer"] = 1.0
                can_bg_capture = not adapter.capture_requires_foreground
                assist.view.front, assist.view.blind = foreground, not can_bg_capture
                if not foreground:
                    assist._say(Gap.UNFOCUSED)
                now = wall_time.monotonic()
                harvest_coord.retry_activity(now)
                if rhythm_on:
                    schedule.intervals["rhythm"] = (
                        self.RHYTHM_INTERVAL if foreground else (0.40 if can_bg_capture else 1.00)
                    )
                if cooking_on:
                    if cook_ctrl is not None and cook_ctrl.active:
                        cook_fg_interval = self.COOKING_ARMED_INTERVAL
                    elif cook_ctrl is not None and cook_ctrl.is_menu_armed(now):
                        cook_fg_interval = self.COOKING_MENU_INTERVAL
                    else:
                        cook_fg_interval = self.COOKING_INTERVAL
                    schedule.intervals["cooking"] = (
                        cook_fg_interval if foreground else (0.50 if can_bg_capture else 1.00)
                    )
                if crafting_on:
                    if craft_ctrl is not None and craft_ctrl.active:
                        craft_fg_interval = self.CRAFTING_ARMED_INTERVAL
                    elif craft_ctrl is not None and craft_ctrl.is_menu_armed(now):
                        craft_fg_interval = self.CRAFTING_MENU_INTERVAL
                    else:
                        craft_fg_interval = self.CRAFTING_INTERVAL
                    schedule.intervals["crafting"] = (
                        craft_fg_interval if foreground else (0.50 if can_bg_capture else 1.00)
                    )
                if footprints_on:
                    schedule.intervals["footprints"] = self.FOOTPRINTS_INTERVAL if foreground else 1.00
                if encyclopedia_on:
                    schedule.intervals["encyclopedia"] = self.ENCYCLOPEDIA_INTERVAL if foreground else 1.00
                assist._pace()
                due = schedule.due(now, coalesce_window=self.COALESCE_WINDOW)
                for help in assist.helps:
                    if help.name in due and not help.worth_a_picture():
                        schedule.checked(help.name, now)
                        due.remove(help.name)
                if not due:
                    wait_for = max(0.02, schedule.deadline() - now)
                    if not self.pause(min(wait_for, 0.12)):
                        break
                    continue

                # Skip screencap completely when unfocused if no due feature can act in background.
                if not foreground and (
                    adapter.capture_requires_foreground
                    or not any(name in bg_capable_names for name in due)
                ):
                    now_skip = wall_time.monotonic()
                    for name in due:
                        schedule.checked(name, now_skip, acted=False)
                    assist._say(Gap.NOT_TAKEN)
                    continue

                capture_started = wall_time.monotonic()
                frame = self.take_picture()
                # The rhythm session clock: the clock of the game audio blocks, at 0.1 ms or
                # better (``time.monotonic`` moves in 15.6 ms steps on Windows).
                frame_ts = wall_time.perf_counter()
                if fertilizer and ("fertilizer" in due or fertilizer.sampler is not None):
                    if frame is None or not foreground or not adapter.foreground():
                        fertilizer.reset()
                    else:
                        fertilizer.observe(frame, capture_started)
                    schedule.intervals["fertilizer"] = fertilizer.interval
                    if "fertilizer" in due:
                        schedule.checked("fertilizer", wall_time.monotonic())
                if frame is None:
                    # Nobody gets to see a picture that could not be taken.
                    assist._say(Gap.FAILED)
                    for help in assist.helps:
                        if help.name in due:
                            assist._missed(help)
                    for name in {"rhythm", "cooking", "crafting", "footprints", "encyclopedia"}.intersection(due):
                        schedule.checked(name, wall_time.monotonic(), acted=False)
                    continue
                talk.open = False
                seen = Picture(self, frame)

                if "rhythm" in due and self._rhythm_vision is not None and run_rhythm_session is not None:
                    rhythm_acted = False
                    can_rhythm_now = adapter.foreground() or (
                        not adapter.capture_requires_foreground and adapter.capturable()
                    )
                    if frame is not None and can_rhythm_now and not self.stopped:
                        self._read_rhythm_song_card(frame, frame_ts, rhythm_audio)
                        b_hit = self._rhythm_vision.detect_banner(frame)
                        if b_hit is not None:
                            if self._rhythm_free_press is not None:
                                self._rhythm_free_press.reset()
                            rhythm_acted = True
                            rhythm_runs += 1
                            # Log locally without blocking RPC so Round 1's t_listen stays exact.
                            self.log(
                                f"检测到阿莱舞台「节奏挑战」（{b_hit.phase}），开始第 {rhythm_runs} 场自动接管。",
                                detail=True,
                            )
                            rhythm_t0 = wall_time.monotonic()
                            song_card = self._rhythm_song_card
                            result = run_rhythm_session(
                                adapter,
                                self.controller,
                                self._rhythm_vision,
                                capture_frame=self.take_picture,
                                sleep_fn=self.pause,
                                is_stopped=lambda: self.stopped,
                                now_fn=wall_time.perf_counter,
                                initial_phase=b_hit.phase,
                                initial_frame=frame,
                                initial_ts=frame_ts,
                                audio=rhythm_audio,
                                log_fn=lambda msg: self.log(msg, detail=True),
                                song=song_card.take(frame_ts) if song_card is not None else None,
                                charts=self._rhythm_charts,
                            )
                            rhythm_dur = round(max(0.0, wall_time.monotonic() - rhythm_t0), 1)
                            rhythm_rounds += int(result.rounds)
                            rhythm_notes += int(result.notes_played)
                            if str(result.outcome) != "completed":
                                rhythm_failures += 1
                            if float(result.avg_bar_sec) > 0.0:
                                rhythm_bar_sum += float(result.avg_bar_sec)
                                rhythm_bar_n += 1
                            try:
                                from maapetit.agent.rhythm_report import EVENTS_PER_RUN
                                from maapetit.agent.telemetry import emit_event, get_perf_summary

                                # Only a session that went wrong reports (``rhythm_report``), and
                                # only a few per run, so a song that keeps failing leaves the
                                # day's events to the other tasks.
                                report = getattr(result, "report", None)
                                r_payload = None
                                if report is not None and rhythm_reports < EVENTS_PER_RUN:
                                    r_payload = report.event(
                                        outcome=str(result.outcome),
                                        rounds=int(result.rounds),
                                        notes_played=int(result.notes_played),
                                        avg_bar_sec=float(result.avg_bar_sec),
                                        duration_s=rhythm_dur,
                                    )
                                if r_payload is not None:
                                    perf = get_perf_summary()
                                    if "capture_ms_p50" in perf:
                                        r_payload["capture_ms_p50"] = perf["capture_ms_p50"]
                                        r_payload["capture_ms_p95"] = perf["capture_ms_p95"]
                                    if emit_event("rhythm_session", r_payload):
                                        rhythm_reports += 1
                            except Exception:
                                pass
                            bar_note = f"，平均小节 {result.avg_bar_sec:.2f}s" if result.avg_bar_sec > 0 else ""
                            self.log(
                                f"自动节奏挑战第 {rhythm_runs} 场结束（状态：{result.outcome}，完成 {result.rounds} 轮，按键 {result.notes_played} 次{bar_note}）。"
                            )
                            now_r = wall_time.monotonic()
                            assist._say(Gap.SONG)
                            for name in due:
                                schedule.checked(name, now_r, acted=(name == "rhythm"))
                            continue
                        else:
                            self._rhythm_free_press_poll(frame, frame_ts, adapter)
                    schedule.checked("rhythm", wall_time.monotonic(), acted=rhythm_acted)

                if not assist._show(seen, [help for help in assist.helps if help.name in due]):
                    continue

                if "cooking" in due and cook_ctrl is not None:
                    cook_acted = False
                    can_cook_now = adapter.foreground() or (
                        not adapter.capture_requires_foreground and adapter.capturable()
                    )
                    if frame is not None and can_cook_now and not self.stopped:
                        is_fg = adapter.foreground()
                        decision = cook_ctrl.step(
                            frame,
                            wall_time.monotonic(),
                            tab_visible=(seen.tab_visible is True),
                            foreground=is_fg,
                            dialogue_active=talk.open,
                        )
                        if decision.action == "esc" and not self.stopped and adapter.window_alive():
                            if decision.kind == "skip":
                                cook_acted = self.escape(is_fg)
                            else:
                                cook_acted = self.click_and_give_back_the_cursor(
                                    cook_continue_pt,
                                    is_fg,
                                    seconds=0.04,
                                )
                            if cook_acted:
                                cooking_clicks += 1
                                now_done = wall_time.monotonic()
                                cook_ctrl.on_acted(decision, now_done)
                                schedule.cooldowns["cooking"] = decision.cooldown
                                if cooking_clicks == 1 or cooking_clicks % 10 == 0:
                                    stage_labels = {
                                        "skip": "按 Esc 跳过烹饪过场",
                                        "stage2": "点击安全空白处加速第二阶段结算展示",
                                        "reward": "点击安全空白处关闭获得物品页",
                                    }
                                    stage = stage_labels.get(decision.kind, decision.kind)
                                    self.log(
                                        f"辅助做菜已触发 {cooking_clicks} 次（最近状态：{stage}，score={decision.primary_score:.2f}/{decision.secondary_score:.2f}）。",
                                        detail=True,
                                    )
                    schedule.checked("cooking", wall_time.monotonic(), acted=cook_acted)

                if "crafting" in due and craft_ctrl is not None:
                    craft_acted = False
                    can_craft_now = adapter.foreground() or (
                        not adapter.capture_requires_foreground and adapter.capturable()
                    )
                    if frame is not None and can_craft_now and not self.stopped:
                        is_fg = adapter.foreground()
                        decision = craft_ctrl.step(
                            frame,
                            wall_time.monotonic(),
                            tab_visible=(seen.tab_visible is True),
                            dialogue_active=talk.open,
                        )
                        if decision.action != "none" and not self.stopped and adapter.window_alive():
                            if decision.action == "esc":
                                craft_acted = self.escape(is_fg)
                            elif decision.action == "click" and decision.click_point is not None:
                                # Bounded UI button (`继续制作`): avoid instant SetCursorPos snap-back
                                # right after LBUTTONUP, which makes Unity EventSystem cancel OnPointerClick
                                # as a pointer-exit drag-out.
                                craft_acted = self.click_at(
                                    decision.click_point,
                                    is_fg,
                                    seconds=0.06,
                                )
                            if craft_acted:
                                crafting_clicks += 1
                                now_done = wall_time.monotonic()
                                craft_ctrl.on_acted(decision, now_done)
                                schedule.cooldowns["crafting"] = decision.cooldown
                                if crafting_clicks == 1 or crafting_clicks % 10 == 0:
                                    stage_labels = {
                                        "skip": "按 Esc 跳过制作动画",
                                        "continue": "点击「继续制作」返回图桌列表",
                                    }
                                    stage = stage_labels.get(decision.kind, decision.kind)
                                    self.log(
                                        f"辅助制作已触发 {crafting_clicks} 次（最近状态：{stage}，score={decision.primary_score:.2f}/{decision.secondary_score:.2f}）。",
                                        detail=True,
                                    )
                    schedule.checked("crafting", wall_time.monotonic(), acted=craft_acted)

                # Share one orange gift-badge scan across Footprints & Omnidex (only when Tab HUD is hidden).
                ui_claim_due = (
                    self._collection_vision is not None
                    and claim_helpers is not None
                    and ("footprints" in due or "encyclopedia" in due)
                )
                shared_badges: list[tuple[int, int]] | None = None
                if (
                    ui_claim_due
                    and not talk.open
                    and frame is not None
                    and adapter.foreground()
                    and not self.stopped
                    and seen.tab_visible is not True
                ):
                    shared_badges = self._collection_vision.scan_gift_badges(frame)
                elif ui_claim_due and seen.tab_visible is True:
                    # Back in 3D world -> reset per-visit reject/stall latches cleanly.
                    fp_reject_sig = None
                    fp_stalled_sig = None
                    enc_reject_sig = None
                    enc_stalled_sig = None

                if "footprints" in due and self._collection_vision is not None and claim_helpers is not None:
                    fp_acted = False
                    if (
                        shared_badges is not None
                        and frame is not None
                        and adapter.foreground()
                        and not self.stopped
                        and self._collection_vision.has_footprints_cue(
                            frame,
                            badges=shared_badges,
                            horizontal_scale=self.capture_horizontal_scale,
                        )
                    ):
                        hdr_sig = self._collection_vision.header_signature(
                            frame, claim_helpers.FOOTPRINTS_HEADER_ROI
                        )
                        body_sig = self._collection_vision.header_signature(
                            frame, (40, 68, 1200, 632)
                        )
                        is_rejected = (
                            fp_reject_sig is not None
                            and not self._collection_vision.sig_changed(fp_reject_sig, hdr_sig)
                        )
                        is_stalled = (
                            fp_stalled_sig is not None
                            and not self._collection_vision.sig_changed(fp_stalled_sig, body_sig)
                        )
                        if not is_rejected and not is_stalled:
                            on_fp = (
                                self.find_text(
                                    claim_helpers.FOOTPRINTS_HEADER_KEYWORDS,
                                    roi=claim_helpers.FOOTPRINTS_HEADER_ROI,
                                    frame=frame,
                                )
                                is not None
                            )
                            if not on_fp:
                                fp_reject_sig = hdr_sig
                            else:
                                fp_reject_sig = None
                                fp_aborted = False

                                def _fp_stopped() -> bool:
                                    nonlocal fp_aborted
                                    if self.stopped or not adapter.foreground():
                                        fp_aborted = True
                                        return True
                                    return False

                                perm_got, daily_got = claim_helpers.claim_footprints_current_page(
                                    self,
                                    self._collection_vision.badge_template,
                                    resident_mode=True,
                                    capture_fn=self.take_picture,
                                    click_fn=self.page_click,
                                    scroll_fn=self.page_scroll,
                                    swipe_fn=self.page_swipe,
                                    sleep_fn=self.pause,
                                    now_fn=wall_time.monotonic,
                                    is_stopped=_fp_stopped,
                                )
                                total_fp = perm_got + daily_got
                                if total_fp > 0:
                                    fp_acted = True
                                    fp_stalled_sig = None
                                    footprints_claims += total_fp
                                    detail_part = (
                                        f"（常驻 {perm_got} 项，每日绕圈 {daily_got} 次）"
                                        if daily_got > 0
                                        else ""
                                    )
                                    self.log(
                                        f"常驻足迹手册自动领取完成：本次领取 {total_fp} 项{detail_part}（累计 {footprints_claims} 项）。",
                                        detail=True,
                                    )
                                else:
                                    if not fp_aborted and not _fp_stopped():
                                        fp_stalled_sig = body_sig
                    schedule.checked("footprints", wall_time.monotonic(), acted=fp_acted)
                    if fp_acted:
                        now_fp = wall_time.monotonic()
                        for name in due:
                            if name != "footprints":
                                schedule.checked(name, now_fp, acted=False)
                        assist._say(Gap.CLAIM)
                        continue

                if "encyclopedia" in due and self._collection_vision is not None and claim_helpers is not None:
                    enc_acted = False
                    if (
                        shared_badges is not None
                        and frame is not None
                        and adapter.foreground()
                        and not self.stopped
                        and self._collection_vision.has_encyclopedia_cue(frame, badges=shared_badges)
                    ):
                        hdr_sig = self._collection_vision.header_signature(
                            frame, (20, 15, 270, 75)
                        )
                        body_sig = self._collection_vision.header_signature(
                            frame, claim_helpers.BADGE_SCAN_ROI
                        )
                        is_rejected = (
                            enc_reject_sig is not None
                            and not self._collection_vision.sig_changed(enc_reject_sig, hdr_sig)
                        )
                        is_stalled = (
                            enc_stalled_sig is not None
                            and not self._collection_vision.sig_changed(enc_stalled_sig, body_sig)
                        )
                        if not is_rejected and not is_stalled:
                            in_main = claim_helpers.is_encyclopedia_main_header(self, frame)
                            in_value_page = (
                                not in_main
                                and claim_helpers.is_encyclopedia_value_header(self, frame)
                            )
                            in_category = (
                                not in_main
                                and not in_value_page
                                and self.find_text(
                                    claim_helpers.ENCYCLOPEDIA_CATEGORY_KEYWORDS,
                                    roi=claim_helpers.ENCYCLOPEDIA_CATEGORY_HEADER_ROI,
                                    frame=frame,
                                )
                                is not None
                                and (
                                    claim_helpers.is_encyclopedia_bar_expanded(
                                        frame, self.capture_horizontal_scale
                                    )
                                    or self.find_text(
                                        "收集度",
                                        roi=claim_helpers.ENCYCLOPEDIA_CAPSULE_ROI,
                                        frame=frame,
                                    )
                                    is not None
                                )
                            )
                            if not in_main and not in_value_page and not in_category:
                                enc_reject_sig = hdr_sig
                            else:
                                enc_reject_sig = None
                                enc_aborted = False

                                def _enc_stopped() -> bool:
                                    nonlocal enc_aborted
                                    if self.stopped or not adapter.foreground():
                                        enc_aborted = True
                                        return True
                                    return False

                                if in_main:
                                    got = claim_helpers.claim_encyclopedia_main_page(
                                        self,
                                        self._collection_vision.badge_template,
                                        resident_mode=True,
                                        capture_fn=self.take_picture,
                                        click_fn=self.page_click,
                                        scroll_fn=self.page_scroll,
                                        swipe_fn=self.page_swipe,
                                        press_key_fn=self.page_key,
                                        sleep_fn=self.pause,
                                        now_fn=wall_time.monotonic,
                                        is_stopped=_enc_stopped,
                                    )
                                elif in_value_page:
                                    got = claim_helpers.claim_encyclopedia_collection_value_page(
                                        self,
                                        self._collection_vision.badge_template,
                                        return_to_main=False,
                                        capture_fn=self.take_picture,
                                        click_fn=self.page_click,
                                        press_key_fn=self.page_key,
                                        sleep_fn=self.pause,
                                        now_fn=wall_time.monotonic,
                                        is_stopped=_enc_stopped,
                                    )
                                else:
                                    got = claim_helpers.claim_encyclopedia_category_page(
                                        self,
                                        self._collection_vision.badge_template,
                                        return_to_main=False,
                                        capture_fn=self.take_picture,
                                        click_fn=self.page_click,
                                        scroll_fn=self.page_scroll,
                                        swipe_fn=self.page_swipe,
                                        press_key_fn=self.page_key,
                                        sleep_fn=self.pause,
                                        is_stopped=_enc_stopped,
                                    )
                                if got > 0:
                                    enc_acted = True
                                    enc_stalled_sig = None
                                    encyclopedia_claims += got
                                    self.log(
                                        f"常驻万象收藏自动领取完成：本次领取 {got} 项收藏奖励（累计 {encyclopedia_claims} 项）。",
                                        detail=True,
                                    )
                                else:
                                    if not enc_aborted and not _enc_stopped():
                                        post_frame = self.take_picture()
                                        enc_stalled_sig = (
                                            self._collection_vision.header_signature(
                                                post_frame, claim_helpers.BADGE_SCAN_ROI
                                            )
                                            if post_frame is not None
                                            else body_sig
                                        )
                    schedule.checked("encyclopedia", wall_time.monotonic(), acted=enc_acted)
            return True

        try:
            if rhythm_on and rhythm_audio_on:
                rhythm_audio = self._open_rhythm_audio()
            if session is not None:
                with session.coalesce_stop_queries(0.2), session.background_observation():
                    return _loop()
            return _loop()
        except GameWindowClosed:
            self.log("游戏窗口已关闭，自动对话已暂停等待重连。")
            return True
        finally:
            if rhythm_audio is not None:
                try:
                    rhythm_audio.stop()
                except Exception:
                    pass   # the keys below are released all the same
            if fertilizer:
                fertilizer.reset()
            harvest_coord.finish_all()
            try:
                from maapetit.agent.telemetry import emit_event, record_task_metrics

                assist_dur = round(max(0.0, wall_time.monotonic() - assist_started), 1)
                assist_counts = {
                    "shore_catches": harvest_coord.shore_catches,
                    "insect_catches": harvest_coord.insect_catches,
                    "cooking_clicks": cooking_clicks,
                    "crafting_clicks": crafting_clicks,
                    "rhythm_runs": rhythm_runs,
                    "rhythm_rounds": rhythm_rounds,
                    "rhythm_notes": rhythm_notes,
                    "rhythm_failures": rhythm_failures,
                    "footprints_claims": footprints_claims,
                    "encyclopedia_claims": encyclopedia_claims,
                    **{name: 0 for kind in KINDS for name in kind.counts},
                }
                for help in assist.helps:
                    assist_counts.update(help.counted())
                if rhythm_bar_n > 0:
                    assist_counts["rhythm_avg_bar_sec"] = round(rhythm_bar_sum / rhythm_bar_n, 3)
                record_task_metrics(**assist_counts)
                if assist_dur >= 10.0:
                    emit_event(
                        "assist_summary",
                        {
                            "duration_s": assist_dur,
                            "enabled": sorted(intervals.keys()),
                            **assist_counts,
                        },
                    )
            except Exception:
                pass
            try:
                adapter.release()
            except Exception:
                pass
