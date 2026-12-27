"""The resident assist: takes pictures of the game as long as the player plays, and shows each to the kinds of help.

Each kind says how soon it wants to look again (``help.py``), and those who are due at about the same time share a picture:
taking one costs more than looking at it. With the game behind other windows, pictures are taken only for those who can act
there. ``Hands`` says why it does not go about it like a task.
"""
from __future__ import annotations

from collections.abc import Callable, Collection, Iterable
import time as wall_time
from typing import TYPE_CHECKING

from maapetit.agent import rhythm_vision
from maapetit.agent.action.assist.facts import Strength, Talk
from maapetit.agent.action.assist.hands import Hands
from maapetit.agent.action.assist.help import Gap, Help, Look, Missing
from maapetit.agent.action.assist.kinds import KINDS
from maapetit.agent.action.assist.kinds.harvest import HarvestStats
from maapetit.agent.action.assist.picture import Picture
from maapetit.agent.img_types import Frame
from maapetit.agent.navigation.models import GameWindowClosed
from maapetit.agent.scheduling import PeriodicSchedule
from maapetit.agent.shared.dialogue import DialogueDetector
from maapetit.agent.task_control import TaskStopped, active_session

if TYPE_CHECKING:
    from maapetit.agent.action.assist.harvest_ledgers import ResidentHarvestCoordinator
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
        self._shared: dict[type, object] = {}

    def shared[T](self, what: type[T], make: Callable[[], T]) -> T:
        """One for all who ask for it: what kinds of help in the same file have in common."""
        there = self._shared.get(what)
        if not isinstance(there, what):
            there = self._shared[what] = make()
        return there

    def _prepare(self, kinds: Iterable[type[Help]]) -> None:
        lacks: list[str] = []
        for kind in kinds:
            try:
                self.helps.append(kind(self))
            except Missing as missing:
                lacks.append(str(missing))
        for text in dict.fromkeys(lacks):  # two can lack the same picture
            self.hands.log(text)

    def _pace(self) -> None:
        for help in self.helps:
            help.turn()
            self.schedule.intervals[help.name] = help.every

    def _show(self, seen: Picture, due: Collection[str]) -> bool:
        """Each kind of help in its order. False when one was busy for a while, and there is nothing left for the others."""
        for help in self.helps:
            if help.name not in due or self._kept_from(help, seen):
                help.glance(seen)
                if help.name in due:
                    self._missed(help)
                continue
            came_of_it = help.look(seen)
            self.mark(help, came_of_it is not Look.NOTHING)
            if came_of_it is Look.TOOK_OVER:
                assert help.leaves is not None
                self._say(help.leaves)
                self._catch_up(help, due)
                return False
        return True

    def _kept_from(self, help: Help, seen: Picture) -> bool:
        if help.hush is not None and self.talk.lately(within=help.hush):
            return True
        return not (help.sees_all or (seen.usable if help.behind is None else seen.reachable))

    def _missed(self, help: Help) -> None:
        help.gap(Gap.MISSED)
        self.mark(help, False)

    def _catch_up(self, busy: Help, due: Collection[str]) -> None:
        """Nobody looks at once for the turns missed meanwhile. After a reel that goes for all, else for those that were due."""
        now, schedule = wall_time.monotonic(), self.schedule
        schedule.intervals |= {help.name: help.every for help in self.helps}
        for name, at in schedule.next_check.items():
            if name != busy.name and (at <= now if busy.leaves is Gap.REEL else name in due):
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

    def __init__(self, context):
        super().__init__(context)
        self.assist: Assist = Assist(self)
        self._rhythm_vision: RhythmVision | None = None
        self._rhythm_charts: ChartLibrary | None = None
        self._rhythm_song_card: SongCardReader | None = None
        self._rhythm_free_press: RhythmFreePress | None = None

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
        fertilizer_on = self.switched_on("MaaPetit_Assist_FertilizerReminder", False)
        if not (rhythm_on or fertilizer_on or wanted):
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
        from maapetit.agent.action.assist.harvest_ledgers import ResidentHarvestCoordinator

        harvest_coord = assist.harvest = ResidentHarvestCoordinator(
            harvest_stats_on=HarvestStats in wanted,
            log_fn=lambda msg: self.log(msg, detail=True),
        )
        if not (rhythm_on or fertilizer_on or assist.helps):
            return False

        adapter = self._foreground_input()
        enabled_desc: list[str] = []
        if rhythm_on:
            rhythm_mode = "音频识别动作（不可用时改用视觉）" if rhythm_audio_on else "视觉识别动作"
            enabled_desc.append(f"自动节奏挑战（阿莱舞台对局中{rhythm_mode}并按节拍按键）")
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
        assist_started = wall_time.monotonic()
        bg_capable_names = {"rhythm", *(help.name for help in assist.helps if help.behind is not None)}

        def _loop() -> bool:
            nonlocal rhythm_runs, rhythm_rounds, rhythm_notes, rhythm_failures, rhythm_bar_sum, rhythm_bar_n, rhythm_reports

            while not self.stopped:
                if not adapter.window_alive():
                    raise GameWindowClosed("连接的游戏窗口已经关闭。")
                if adapter.minimized():
                    assist._say(Gap.MINIMIZED)
                    if fertilizer:
                        fertilizer.reset()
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
                    if "rhythm" in due:
                        schedule.checked("rhythm", wall_time.monotonic(), acted=False)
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

                assist._show(seen, due)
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
                    "rhythm_runs": rhythm_runs,
                    "rhythm_rounds": rhythm_rounds,
                    "rhythm_notes": rhythm_notes,
                    "rhythm_failures": rhythm_failures,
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
