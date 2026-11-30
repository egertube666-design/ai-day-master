import JSZip from 'jszip';
import { CalibratedDNA, PhysicsConfig, SerializedModel } from '../sim/types';

function buildPythonLifeEnv(): string {
  return `"""
Chronos Twin — Vectorized Python RL Environment (1:1 mirror of src/sim/lifeEnv.ts)
Supports high-throughput multi-environment rollouts on CPU/GPU for MaskablePPO.
"""
from __future__ import annotations
import json
import math
import random
from dataclasses import dataclass, field
from typing import Dict, List, Tuple
import numpy as np

OBS_DIM = 30
NUM_ACTIONS = 10
TICKS_PER_DAY = 96

# Action IDs
SLEEP = 0
WORK_DEEP = 1
WORK_SHALLOW = 2
PRACTICE_DEEP = 3
PULSE_WORK = 4
PULSE_CHORES = 5
CHORES = 6
CLEAN_REST = 7
CHEAP_DOPAMINE = 8
DHYANA = 9

ACTION_TO_CAT = {
    SLEEP: "SLEEP",
    WORK_DEEP: "WORK_DEEP",
    WORK_SHALLOW: "WORK_SHALLOW",
    PULSE_WORK: "WORK_SHALLOW",
    PRACTICE_DEEP: "PRACTICE",
    CHORES: "CHORES",
    PULSE_CHORES: "CHORES",
    CLEAN_REST: "CLEAN_REST",
    CHEAP_DOPAMINE: "CHEAP_DOPAMINE",
    DHYANA: "PRACTICE",
}

def clamp(v: float, lo: float, hi: float) -> float:
    return lo if v < lo else (hi if v > hi else v)


class LifeTwinEnv:
    def __init__(self, config: Dict, dna: Dict, seed: int = 42):
        self.cfg = config
        self.dna = dna
        self.rng = random.Random(seed)
        self.reset()

    def _compute_daily_cap(self) -> float:
        base = self.cfg["baseWillpowerCap"] - self.dopamine_habit * 11.0 + self.habit * self.cfg["habitWillpowerBonus"]
        sleep_f = clamp(self.sleep_last_night / 7.5, 0.35, 1.05)
        burnout_f = 0.55 if self.burnout >= 70 else 1.0 - (self.burnout / 100.0) * 0.25
        macro_n = clamp(self.macro_will / 100.0, 0.0, 1.0)
        macro_f = clamp(0.28 + macro_n * 0.40, 0.28, 0.48) if self.cns_coma else clamp(0.36 + macro_n * 0.64, 0.36, 1.0)
        return clamp(base * sleep_f * burnout_f * macro_f, 8.0, 95.0)

    def _compute_mood_ceiling(self) -> float:
        mastery = clamp(self.total_practice / max(500.0, float(self.cfg["goalHours"])), 0.0, 1.0)
        return clamp(56.0 + self.habit * 24.0 + mastery * 20.0 - self.dopamine_habit * 12.0, 42.0, 100.0)

    def _compute_baseline_mood(self) -> float:
        return clamp(40.0 + self.habit * 16.0 - self.dopamine_habit * 8.0 - (6.0 if self.cns_coma else 0.0), 26.0, 62.0)

    def reset(self, randomize_regime: bool = True) -> np.ndarray:
        self.day = 1
        wake_base = (self.rng.random() * 24.0) if randomize_regime else ((float(self.dna.get("preferredSleepStartHour", 4)) + float(self.dna.get("avgSleepHours", 9.1))) % 24.0)
        init_awake = (self.rng.random() * 14.0) if randomize_regime else 0.0
        start_h = (wake_base + init_awake + 24.0) % 24.0
        self.tick = int(round(start_h * 4.0)) % TICKS_PER_DAY
        roll = self.rng.random() if randomize_regime else 0.0
        base_dopa = float(self.dna.get("initialDopamineHabit", 0.88))
        habit_full = max(100.0, float(self.cfg.get("habitFullHours", 1700.0)))
        if roll < 0.3:
            self.habit = (0.02 + self.rng.random() * 0.12) if randomize_regime else clamp(34.82 / habit_full, 0.0, 1.0)
            self.dopamine_habit = clamp(max(0.60, base_dopa - 0.14 + self.rng.random() * 0.18), 0.0, 0.95) if randomize_regime else base_dopa
            self.macro_will = (8.0 + self.rng.random() * 14.0) if randomize_regime else 12.0
        elif roll < 0.55:
            self.habit = 0.08 + self.rng.random() * 0.20
            self.dopamine_habit = 0.38 + self.rng.random() * 0.42
            self.macro_will = 45.0 + self.rng.random() * 30.0
        elif roll < 0.8:
            self.habit = 0.28 + self.rng.random() * 0.32
            self.dopamine_habit = 0.15 + self.rng.random() * 0.30
            self.macro_will = 70.0 + self.rng.random() * 30.0
        else:
            self.habit = 0.60 + self.rng.random() * 0.32
            self.dopamine_habit = self.rng.random() * 0.16
            self.macro_will = 78.0 + self.rng.random() * 22.0

        self.energy = 92.0
        self.satiety = ((62.0 + self.rng.random() * 14.0) if init_awake < 1.2 else (32.0 + self.rng.random() * 52.0)) if randomize_regime else 68.0
        self.digestion_buf = 0.0
        self.digestion_delay = 0
        self.hours_awake = init_awake
        self.ticks_since_wake = int(round(init_awake * 4.0))
        self.sleep_debt = (self.rng.random() * 4.5) if (randomize_regime and self.rng.random() < 0.35) else 0.0
        self.rolling_sleep = clamp(float(self.dna.get("avgSleepHours", 9.1)) - self.sleep_debt * 0.4 + ((self.rng.random() - 0.5) * 1.2 if randomize_regime else 0.0), 6.0, 10.2)
        self.rolling_clean_ratio = clamp(self.habit * 0.6 + (1.0 - self.dopamine_habit) * 0.35 + ((self.rng.random() - 0.5) * 0.3 if randomize_regime else 0.0), 0.05, 1.0)
        self.awake_hours_today = 0.0
        self.meals_today = 0
        self.cns_coma = self.macro_will < self.cfg["comaEnterThreshold"]
        self.burnout = 42.0 if self.cns_coma else 8.0
        self.sleep_last_night = float(self.dna.get("avgSleepHours", 9.1))
        self.sleep_block = 0.0
        self.daily_cap = self._compute_daily_cap()
        self.daily_will = self.daily_cap
        self.resistance = 10.0
        self.craving = clamp(8.0 + self.dopamine_habit * 30.0, 8.0, 55.0)
        self.total_practice = max(34.82, self.habit * habit_full) if randomize_regime else 34.82
        self.mood = (10.0 + self.rng.random() * 18.0) if (randomize_regime and self.rng.random() < 0.25) else self._compute_baseline_mood()
        self.pulse_freshness = 1.0
        self.work_today = 0.0
        self.practice_today = 0.0
        self.dhyana_today = 0.0
        self.dhyana_breakthrough_ticks = 0
        self.chores_today = 0.0
        self.dopamine_today = 0.0
        self.obligation_debt = 0.0
        self.chores_debt = 0.0
        self.streak_days = 0
        self.streak_shields = 1
        self.last_action = SLEEP
        self.consec = 0
        self.pulse_warmup = 0
        self.break_type = "NONE"
        self.break_ticks = 0
        self.breaks_today = 0
        self.overdraft_today = 0.0
        self.sleep_ticks_today = 0
        return self.observe()

    def action_mask(self) -> np.ndarray:
        mask = np.ones(NUM_ACTIONS, dtype=np.bool_)
        if not self.cfg.get("enablePulseActions", True):
            mask[PULSE_WORK] = False
            mask[PULSE_CHORES] = False
        if self.break_ticks > 0:
            mask[:] = False
            if self.break_type == "EXTREME":
                mask[CLEAN_REST] = True
                mask[CHORES] = self.satiety <= 50.0
                mask[SLEEP] = self.energy < 80.0
            else:
                mask[CHEAP_DOPAMINE] = True
            return mask

        target_sleep = clamp(float(self.dna.get("avgSleepHours", 9.1)), 7.5, 9.75)
        debt_adj = clamp(self.sleep_debt * 0.35, 0.0, 1.0)
        min_sleep_core = clamp(target_sleep - 0.1 + debt_adj * 0.3, 7.5, 9.75)
        max_sleep_block = clamp(target_sleep + 0.65 + debt_adj * 0.6, 8.75, 10.5)
        ideal_awake = clamp(24.0 - target_sleep - debt_adj * 0.5, 12.5, 16.5)
        min_awake_for_sleep = clamp(ideal_awake - 1.15, 11.5, 14.25)
        max_awake_soft = clamp(ideal_awake + 0.65, 14.5, 16.25)
        max_awake_hard = 17.0
        in_sleep_block = self.last_action == SLEEP and self.sleep_block > 0.0
        in_meal_block = self.last_action in (CHORES, PULSE_CHORES)
        in_dhyana_min = self.last_action == DHYANA and self.consec < 2 and self.dhyana_today < 0.5 - 0.001

        if in_sleep_block and self.sleep_block < min_sleep_core:
            mask[:] = False
            mask[SLEEP] = True
            return mask
        if in_meal_block and self.consec < 2 and self.satiety < 88.0:
            mask[:] = False
            mask[CHORES] = True
            if self.cfg.get("enablePulseActions", True):
                mask[PULSE_CHORES] = True
            return mask
        if in_dhyana_min and self.satiety > 18.0 and self.energy > 6.0:
            mask[:] = False
            mask[DHYANA] = True
            return mask
        if (not in_sleep_block) and self.satiety <= 18.0:
            mask[:] = False
            mask[CHORES] = True
            if self.cfg.get("enablePulseActions", True):
                mask[PULSE_CHORES] = True
            return mask
        if (not in_sleep_block) and (
            self.energy <= 6.0 or self.hours_awake >= max_awake_hard or (self.hours_awake >= max_awake_soft and self.energy <= 52.0)
        ):
            mask[:] = False
            mask[SLEEP] = True
            return mask
        if in_sleep_block:
            if self.sleep_block >= max_sleep_block:
                mask[SLEEP] = False
        else:
            can_sleep = (
                self.hours_awake >= min_awake_for_sleep
                or (self.hours_awake >= 9.5 and (self.energy <= 22.0 or self.mood < 18.0) and (self.sleep_ticks_today * 0.25) < 10.0)
                or self.energy <= 10.0
            )
            if not can_sleep:
                mask[SLEEP] = False

        if self.satiety > 50.0:
            mask[CHORES] = False
            mask[PULSE_CHORES] = False
        if in_meal_block and self.consec >= 2:
            mask[CHORES] = False
            mask[PULSE_CHORES] = False
        if self.work_today >= self.cfg["dailyWorkTargetHours"] - 0.001:
            mask[WORK_DEEP] = False
            mask[WORK_SHALLOW] = False
            mask[PULSE_WORK] = False
        if self.cns_coma and self.overdraft_today >= 3.5 and self.daily_will <= self.daily_cap * 0.32:
            mask[PRACTICE_DEEP] = False
        is_sleepy_dhyana = (not in_sleep_block) and (self.energy <= 40.0 or self.hours_awake >= max(10.5, min_awake_for_sleep - 1.5))
        cont_dhyana = self.last_action == DHYANA and self.dhyana_today < 1.0 - 0.001
        if self.dhyana_today >= 1.0 - 0.001 or ((not is_sleepy_dhyana) and (not cont_dhyana)):
            mask[DHYANA] = False
        if not mask.any():
            mask[CLEAN_REST] = True
        return mask

    def _wake_rel_vuln(self) -> float:
        csv_wake = (float(self.dna.get("preferredSleepStartHour", 4)) + float(self.dna.get("avgSleepHours", 9.1))) % 24.0
        mapped_h = int((csv_wake + max(0.0, self.hours_awake)) % 24.0) % 24
        return float(self.dna["vulnerabilityByHour"][mapped_h])

    def observe(self) -> np.ndarray:
        target_sleep = clamp(float(self.dna.get("avgSleepHours", 9.1)), 7.5, 9.75)
        ideal_awake = clamp(24.0 - target_sleep, 13.0, 16.5)
        in_sleep = self.last_action == SLEEP and self.sleep_block > 0.0
        bio_frac = (0.62 + 0.38 * clamp(self.sleep_block / target_sleep, 0.0, 1.0)) if in_sleep else (0.62 * clamp(self.hours_awake / ideal_awake, 0.0, 1.25))
        ang = bio_frac * math.tau
        vuln = self._wake_rel_vuln()
        return np.array([
            math.sin(ang),
            math.cos(ang),
            self.energy / 100.0,
            self.daily_will / 100.0,
            self.daily_cap / 100.0,
            self.macro_will / 100.0,
            1.0 if self.cns_coma else 0.0,
            self.resistance / 100.0,
            self.craving / 100.0,
            self.habit,
            self.burnout / 100.0,
            self.pulse_freshness,
            clamp(self.work_today / max(0.5, self.cfg["dailyWorkTargetHours"]), 0.0, 1.5) / 1.5,
            clamp(self.practice_today / 4.0, 0.0, 1.5) / 1.5,
            clamp(self.chores_today / max(0.5, self.cfg["dailyChoresTargetHours"]), 0.0, 1.5) / 1.5,
            clamp(self.sleep_last_night / 10.0, 0.0, 1.2) / 1.2,
            self.obligation_debt / 100.0,
            self.chores_debt / 100.0,
            clamp(self.consec / 12.0, 0.0, 1.0),
            (vuln - 0.5) / 1.5,
            1.0 if self.pulse_warmup > 0 else 0.0,
            1.0 if self.break_ticks > 0 else 0.0,
            self.dopamine_habit,
            self.mood / 100.0,
            self.satiety / 100.0,
            clamp(self.hours_awake / 18.0, 0.0, 1.0),
            clamp(self.ticks_since_wake / 64.0, 0.0, 1.0),
            clamp(self.sleep_debt / 8.0, 0.0, 1.0),
            clamp(self.rolling_sleep / 10.0, 0.0, 1.2) / 1.2,
            clamp(self.rolling_clean_ratio, 0.0, 1.0),
        ], dtype=np.float32)

    def _drain_will(self, cost: float) -> float:
        if cost <= 0.0:
            return 0.0
        if self.daily_will >= cost:
            self.daily_will -= cost
            return 0.0
        excess = cost - self.daily_will
        self.daily_will = 0.0
        macro_cost = excess * self.cfg["overdraftMultiplier"] * 0.42
        self.macro_will = clamp(self.macro_will - macro_cost, 0.0, 100.0)
        self.burnout = clamp(self.burnout + excess * 0.35, 0.0, 100.0)
        self.overdraft_today += excess
        if self.macro_will < self.cfg["comaEnterThreshold"]:
            self.cns_coma = True
        return excess

    def _focus_eff(self, action: int) -> float:
        sleep_m = (
            0.25 + (self.sleep_last_night / 5.0) * 0.2
            if self.sleep_last_night < 5.0
            else clamp(0.45 + ((self.sleep_last_night - 5.0) / 2.8) * 0.55, 0.45, 1.05)
        )
        energy_m = 0.4 if self.energy < 20.0 else clamp(0.55 + (self.energy / 100.0) * 0.5, 0.55, 1.05)
        block_m = 1.0
        if action in (PRACTICE_DEEP, WORK_DEEP):
            slot = (self.consec + 1) if self.last_action == action else 1
            if slot == 1:
                block_m = self.cfg["startupFrictionEfficiency"]
                if action == PRACTICE_DEEP and self.pulse_warmup > 0:
                    block_m = min(1.0, block_m + 0.22)
            elif 2 <= slot <= 4:
                block_m = self.cfg["flowPeakEfficiency"]
            elif slot > 6:
                block_m = 0.72
        sat_m = 1.0
        if action == PRACTICE_DEEP:
            sweet = clamp(1.1 + self.habit * 2.5 - self.dopamine_habit * 0.55, 0.55, 3.7)
            if self.practice_today > sweet:
                sat_m = clamp(1.0 - (self.practice_today - sweet) * 0.42, 0.22, 1.0)
        debt_m = 1.0
        if action in (PRACTICE_DEEP, PULSE_WORK, PULSE_CHORES) and self.obligation_debt > 55.0:
            debt_m = clamp(1.0 - (self.obligation_debt - 55.0) / 55.0, 0.2, 1.0)
        mood_m = 1.0
        if action == PRACTICE_DEEP and self.mood < 30.0:
            mood_m = clamp(0.42 + (self.mood / 30.0) * 0.58, 0.42, 1.0)
        elif action == PRACTICE_DEEP and self.mood > 60.0:
            mood_m = clamp(1.0 + ((self.mood - 60.0) / 40.0) * 0.12, 1.0, 1.12)
        hunger_m = clamp(0.7 + (self.satiety / 20.0) * 0.3, 0.7, 1.0) if self.satiety < 20.0 else 1.0
        return clamp(sleep_m * energy_m * block_m * sat_m * debt_m * mood_m * hunger_m, 0.15, 1.25)

    def step(self, action: int) -> Tuple[np.ndarray, float, bool, Dict]:
        vuln = self._wake_rel_vuln()
        eff_action = int(action)
        break_trig = "NONE"
        in_break = self.break_ticks > 0

        if in_break:
            if self.break_type == "EXTREME":
                if eff_action not in (CLEAN_REST, CHORES, SLEEP):
                    eff_action = SLEEP if self.energy < 35.0 else CLEAN_REST
            else:
                eff_action = CHEAP_DOPAMINE
            self.break_ticks = max(0, self.break_ticks - 1)
            if self.break_ticks == 0:
                self.break_type = "NONE"
        elif eff_action in (PRACTICE_DEEP, WORK_DEEP, WORK_SHALLOW):
            mood_pen = (32.0 - self.mood) * 0.65 if self.mood < 32.0 else 0.0
            mood_buf = (self.mood - 48.0) * 0.18 if self.mood > 48.0 else 0.0
            pressure = self.resistance * 0.58 + self.craving * 0.48 + self.burnout * 0.22 + mood_pen
            buf = self.daily_will * 0.82 + (0.0 if self.cns_coma else self.macro_will * 0.16) + mood_buf
            stab = clamp(50.0 + buf - pressure, 0.0, 100.0)
            if self.burnout >= 72.0 and self.obligation_debt >= 45.0 and stab < 22.0 and self.rng.random() < 0.35:
                break_trig = "EXTREME"
                self.break_type = "EXTREME"
                self.break_ticks = max(8, TICKS_PER_DAY - self.tick - 1)
                eff_action = CLEAN_REST
                self.breaks_today += 1
                in_break = True
            elif stab < 25.0:
                p = clamp(((25.0 - stab) / 25.0) * 0.42 * vuln, 0.05, 0.78)
                if self.rng.random() < p:
                    break_trig = "MAJOR"
                    self.break_type = "MAJOR"
                    bp = self.dna["bingeProfileTicks"]
                    base = bp["morning"] if self.hours_awake < 4.0 else (bp["day"] if self.hours_awake < 11.0 else bp["night"])
                    self.break_ticks = int(clamp(base + round((self.rng.random() - 0.5) * 4), 5, 16))
                    eff_action = CHEAP_DOPAMINE
                    self.breaks_today += 1
                    in_break = True
            elif stab < 42.0:
                p = clamp(((42.0 - stab) / 42.0) * 0.24 * vuln, 0.02, 0.40)
                if self.rng.random() < p:
                    break_trig = "MINOR"
                    self.break_type = "MINOR"
                    self.break_ticks = 2 + int(self.rng.random() * 3)
                    eff_action = CHEAP_DOPAMINE
                    self.breaks_today += 1
                    in_break = True

        is_switch = eff_action != self.last_action
        prev_cat = ACTION_TO_CAT[self.last_action]
        next_cat = ACTION_TO_CAT[eff_action]
        trans_m = self.dna["transitionFriction"].get(prev_cat, {}).get(next_cat, 1.0) if is_switch else 1.0
        focus_eff = self._focus_eff(eff_action)
        max_ease = max(1.0, float(self.cfg.get("maxPracticeEaseFactor", 3.0)))
        practice_ease = 1.0 + clamp(self.habit, 0.0, 1.0) * (max_ease - 1.0)
        habit_disc = 1.0 / practice_ease
        dopa_drag = 1.0 + self.dopamine_habit * 0.55
        mood_drag = (1.0 + ((30.0 - self.mood) / 30.0) * 0.70) if self.mood < 30.0 else 1.0
        mood_ceil = self._compute_mood_ceiling()
        base_mood = self._compute_baseline_mood()
        sleep_stress = 2.1 if self.sleep_last_night < 5.5 else (1.35 if self.sleep_last_night < 7.0 else 1.0)
        if eff_action not in (SLEEP, CHEAP_DOPAMINE) and self.dopamine_habit > 0.02:
            self.craving = clamp(self.craving + self.dopamine_habit * 0.85 * vuln, 0.0, 100.0)
        if eff_action != SLEEP and not in_break:
            dip_p = 0.004 + (self.burnout / 100.0) * 0.008 + (self.obligation_debt / 100.0) * 0.006
            if self.rng.random() < dip_p:
                self.mood = clamp(self.mood - (12.0 + self.rng.random() * 14.0), 5.0, mood_ceil)

        self.consec = (self.consec + 1) if not is_switch else 1
        if self.pulse_warmup > 0 and eff_action != PULSE_WORK:
            self.pulse_warmup -= 1
        if self.dhyana_breakthrough_ticks > 0 and eff_action != DHYANA:
            self.dhyana_breakthrough_ticks -= 1
        if eff_action not in (PULSE_WORK, PULSE_CHORES):
            self.pulse_freshness = clamp(self.pulse_freshness + self.cfg["pulseHabituationRecover"], 0.15, 1.0)

        practice_g = 0.0
        work_g = 0.0
        reward = 0.0

        prev_sat = self.satiety
        meal_gap = clamp(float(self.dna.get("medianMealGapHours", 4.17)), 2.5, 6.5)
        awake_sat_decay = 50.0 / (meal_gap * 4.0)
        if self.digestion_delay > 0:
            self.digestion_delay -= 1
        elif self.digestion_buf > 0.0:
            rate = 1.5 if eff_action == SLEEP else 2.8
            rel = min(self.digestion_buf, rate)
            self.digestion_buf = max(0.0, self.digestion_buf - rel)
            self.energy = clamp(self.energy + rel, 0.0, 100.0)
            if self.mood < base_mood:
                self.mood = clamp(self.mood + 0.35, 5.0, mood_ceil)

        if eff_action == SLEEP:
            self.satiety = clamp(self.satiety - 0.18, 54.0, 100.0)
        elif eff_action not in (CHORES, PULSE_CHORES):
            self.satiety = clamp(self.satiety - awake_sat_decay, 0.0, 100.0)

        if self.satiety < 28.0 and eff_action not in (SLEEP, CHORES, PULSE_CHORES):
            self.resistance = clamp(self.resistance + 1.5, 0.0, 100.0)
            self.mood = clamp(self.mood - 0.5, 5.0, mood_ceil)
            reward -= 0.45

        if eff_action == SLEEP:
            homeo = 1.15 if (self.hours_awake >= 11.5 or self.sleep_block > 0.0) else 0.85
            target_sleep = clamp(float(self.dna.get("avgSleepHours", 9.1)), 7.5, 9.75) + clamp(self.sleep_debt * 0.2, 0.0, 0.6)
            over = 0.30 if self.sleep_block > target_sleep + 0.5 else 1.0
            self.energy = clamp(self.energy + 2.35 * homeo * over, 0.0, 100.0)
            self.resistance = clamp(self.resistance - 2.6, 0.0, 100.0)
            self.craving = clamp(self.craving - 1.4, 0.0, 100.0)
            if self.mood < base_mood:
                self.mood = min(base_mood, self.mood + 2.4)
            self.sleep_block += 0.25
            self.sleep_ticks_today += 1
            self.hours_awake = 0.0
            self.ticks_since_wake = 0
            if self.sleep_block <= target_sleep + 0.15:
                reward += 0.16
            else:
                reward -= 0.22
        elif eff_action == WORK_DEEP:
            self.energy = clamp(self.energy - 1.95, 0.0, 100.0)
            cost = (3.5 * trans_m if is_switch else 2.1) * (1.35 if self.cns_coma else 1.0)
            od = self._drain_will(cost)
            run_f = 1.0 + max(0, self.consec - 3) * 0.24
            self.resistance = clamp(self.resistance + 3.1 * run_f * sleep_stress * vuln, 0.0, 100.0)
            self.craving = clamp(self.craving + 1.3 * vuln, 0.0, 100.0)
            rem_w = max(0.0, self.cfg["dailyWorkTargetHours"] - self.work_today)
            work_g = min(0.25 * focus_eff, rem_w)
            self.work_today = min(self.cfg["dailyWorkTargetHours"], self.work_today + work_g)
            reward += work_g * 5.0 - od * 0.16
        elif eff_action == WORK_SHALLOW:
            self.energy = clamp(self.energy - 1.15, 0.0, 100.0)
            cost = (1.05 * trans_m if is_switch else 0.52) * (1.1 if self.cns_coma else 1.0)
            od = self._drain_will(cost)
            self.resistance = clamp(self.resistance + 1.85 * sleep_stress * vuln, 0.0, 100.0)
            self.craving = clamp(self.craving + 1.1 * vuln, 0.0, 100.0)
            rem_w = max(0.0, self.cfg["dailyWorkTargetHours"] - self.work_today)
            work_g = min(0.25 * 0.85 * clamp(focus_eff + 0.1, 0.3, 1.05), rem_w)
            self.work_today = min(self.cfg["dailyWorkTargetHours"], self.work_today + work_g)
            reward += work_g * 4.7 - od * 0.16
        elif eff_action == PRACTICE_DEEP:
            self.energy = clamp(self.energy - 1.5, 0.0, 100.0)
            warm = (1.0 - self.cfg["pulseWarmupDiscount"]) if self.pulse_warmup > 0 else 1.0
            sweet = clamp(1.1 + self.habit * 2.5 - self.dopamine_habit * 0.55, 0.55, 3.7)
            sat_load = 1.0 + max(0.0, self.practice_today - sweet) * 1.45
            cost = (5.6 * trans_m * warm if is_switch else 3.8) * habit_disc * dopa_drag * mood_drag * sat_load
            od = self._drain_will(cost)
            sp = 1.18 ** min(10, self.consec)
            self.resistance = clamp(self.resistance + 3.9 * sp * habit_disc * dopa_drag * mood_drag * sat_load * sleep_stress * vuln * warm, 0.0, 100.0)
            self.craving = clamp(self.craving + 1.9 * habit_disc * dopa_drag * sat_load * vuln, 0.0, 100.0)
            if od > 0.0 or self.mood < 25.0:
                self.mood = clamp(self.mood - (od * 0.45 + 0.8), 5.0, mood_ceil)
            elif self.habit > 0.45 and self.dopamine_habit < 0.25:
                self.mood = clamp(self.mood + 0.45 * self.habit, 5.0, mood_ceil)
            practice_g = 0.25 * focus_eff
            self.practice_today += practice_g
            self.total_practice += practice_g
            reward += practice_g * 6.5 - od * (0.65 if self.cns_coma else 0.28)
        elif eff_action == PULSE_WORK:
            self.energy = clamp(self.energy - 1.65, 0.0, 100.0)
            p_drag = 1.0 + self.dopamine_habit * 0.22
            p_ease = 1.0 + clamp(self.habit, 0.0, 1.0) * 0.35
            cost = (((1.45 * trans_m if is_switch else 0.72) * self.cfg["pulseWillCostFactor"]) / p_ease + 0.20) * p_drag
            od = self._drain_will(cost)
            hab_s = 2.1 if self.pulse_freshness < 0.35 else 1.0
            self.resistance = clamp(self.resistance + (1.55 * hab_s * p_drag * sleep_stress * vuln) / p_ease, 0.0, 100.0)
            self.craving = clamp(self.craving + 1.05 * vuln, 0.0, 100.0)
            rem_w = max(0.0, self.cfg["dailyWorkTargetHours"] - self.work_today)
            raw_w = 0.25 * self.cfg["pulseWorkRate"] * clamp(focus_eff + 0.1, 0.35, 1.05)
            work_g = min(raw_w, rem_w)
            w_ratio = (work_g / raw_w) if raw_w > 0.0001 else 0.0
            detox_f = 0.7 + 0.3 * (1.0 - self.dopamine_habit)
            practice_g = 0.25 * self.cfg["pulsePracticeRate"] * self.pulse_freshness * detox_f * clamp(focus_eff + 0.15, 0.35, 1.1) * w_ratio
            self.work_today = min(self.cfg["dailyWorkTargetHours"], self.work_today + work_g)
            self.practice_today += practice_g
            self.total_practice += practice_g
            self.pulse_freshness = clamp(self.pulse_freshness - self.cfg["pulseHabituationDecay"], 0.15, 1.0)
            if work_g > 0.001:
                self.pulse_warmup = 3
            reward += work_g * 4.6 + practice_g * 6.4 - od * 0.20
        elif eff_action == PULSE_CHORES:
            self.energy = clamp(self.energy - 0.65, 0.0, 100.0)
            od = self._drain_will(0.95)
            self.resistance = clamp(self.resistance + 0.65, 0.0, 100.0)
            self.craving = clamp(self.craving - 0.4, 0.0, 100.0)
            self.satiety = clamp(self.satiety + 32.0, 0.0, 100.0)
            self.digestion_buf = clamp(self.digestion_buf + 5.0, 0.0, 16.0)
            if is_switch:
                self.digestion_delay = 1
                self.meals_today += 1
            ch_g = 0.25 * 0.9
            practice_g = 0.25 * 0.22 * self.pulse_freshness
            self.chores_today += ch_g
            self.practice_today += practice_g
            self.total_practice += practice_g
            self.pulse_freshness = clamp(self.pulse_freshness - self.cfg["pulseHabituationDecay"] * 0.85, 0.15, 1.0)
            self.pulse_warmup = max(self.pulse_warmup, 2)
            if prev_sat <= 55.0:
                reward += 1.0 if prev_sat < 35.0 else 0.70
            reward += (ch_g * 2.4 if self.chores_today <= self.cfg["dailyChoresTargetHours"] + 0.5 else 0.0) + practice_g * 6.0 - od * 0.16
        elif eff_action == CHORES:
            self.energy = clamp(self.energy - 0.45, 0.0, 100.0)
            self.resistance = clamp(self.resistance - 2.8, 0.0, 100.0)
            self.craving = clamp(self.craving - 1.5, 0.0, 100.0)
            self.mood = clamp(self.mood + 1.0, 5.0, mood_ceil)
            self.chores_debt = clamp(self.chores_debt - 6.0, 0.0, 100.0)
            self.satiety = clamp(self.satiety + 38.0, 0.0, 100.0)
            self.digestion_buf = clamp(self.digestion_buf + 6.5, 0.0, 18.0)
            if is_switch:
                self.digestion_delay = 1
                self.meals_today += 1
            self.chores_today += 0.25
            if prev_sat <= 55.0:
                reward += 1.25 if prev_sat < 35.0 else 0.85
            if self.chores_today <= self.cfg["dailyChoresTargetHours"] + 0.5:
                reward += 0.25 * 2.6
            elif prev_sat > 55.0:
                reward -= 0.15
        elif eff_action == CLEAN_REST:
            self.energy = clamp(self.energy - 0.85, 0.0, 100.0)
            debt_b = 0.45 if self.obligation_debt > 50.0 else 1.0
            rest_ceil = self.daily_cap * 0.30
            if self.daily_will < rest_ceil:
                self.daily_will = min(rest_ceil, self.daily_will + 0.45 * debt_b)
            self.resistance = clamp(self.resistance - 11.0, 0.0, 100.0)
            self.craving = clamp(self.craving - 6.4, 0.0, 100.0)
            self.burnout = clamp(self.burnout - 1.1, 0.0, 100.0)
            self.macro_will = clamp(self.macro_will + 0.35 * debt_b, 0.0, 100.0)
            self.mood = clamp(self.mood + (1.5 if self.mood < base_mood else 0.45) * debt_b, 5.0, mood_ceil)
            if self.cns_coma and self.macro_will >= self.cfg["comaExitThreshold"]:
                self.cns_coma = False
            reward += 0.06
        elif eff_action == CHEAP_DOPAMINE:
            self.energy = clamp(self.energy - 0.95, 0.0, 100.0)
            self.dopamine_today += 0.25
            self.resistance = clamp(self.resistance - 4.0, 0.0, 100.0)
            self.mood = clamp(self.mood - 1.2, 0.0, mood_ceil)
            self.craving = clamp(self.craving + (self.cfg["firstChipCravingSpike"] * 0.75 if is_switch else 4.5), 0.0, 100.0)
            if not in_break and self.rng.random() < 0.28 * vuln:
                self.break_type = "MINOR"
                self.break_ticks = 2 + int(self.rng.random() * 3)
                self.breaks_today += 1
            reward -= 0.45
        elif eff_action == DHYANA:
            self.dhyana_today += 0.25
            practice_g = 0.25 * 0.35
            self.practice_today += practice_g
            self.total_practice += practice_g
            d_min = clamp(float(self.cfg.get("dailyDhyanaTargetHours", 0.5)), 0.5, 1.0)
            if self.dhyana_today <= d_min + 0.001:
                reward += 0.25 * 5.2 + practice_g * 4.0
            elif self.dhyana_today <= 1.0 + 0.001:
                reward += 0.25 * 2.4 + practice_g * 3.5

        if practice_g > 0.0:
            habit_full = max(100.0, float(self.cfg.get("habitFullHours", 1700.0)))
            mastery_ceil = clamp(max(0.0, self.total_practice) / habit_full, 0.0, 1.0)
            base_delta = practice_g / habit_full
            dopa_mod = 1.0 - self.dopamine_habit * 0.15
            rust_w = (mastery_ceil - self.habit) * 0.04 * clamp(practice_g / 0.25, 0.1, 1.5) if self.habit < mastery_ceil else 0.0
            upper_b = max(self.habit, mastery_ceil)
            self.habit = clamp(min(upper_b, self.habit + base_delta * dopa_mod + rust_w), 0.0, 1.0)

        if break_trig == "MINOR": reward -= 1.6
        elif break_trig == "MAJOR": reward -= 4.2
        elif break_trig == "EXTREME": reward -= 8.0

        if eff_action != SLEEP:
            self.hours_awake = clamp(self.hours_awake + 0.25, 0.0, 30.0)
            self.ticks_since_wake += 1
            self.awake_hours_today += 0.25
            if self.sleep_block > 0.0:
                finished = self.sleep_block
                target_sl = clamp(float(self.dna.get("avgSleepHours", 9.1)), 7.5, 9.75)
                self.sleep_block = 0.0
                self.ticks_since_wake = 1
                if finished >= 2.5:
                    self.sleep_last_night = finished
                    self.rolling_sleep = clamp(self.rolling_sleep * 0.78 + finished * 0.22, 4.0, 12.0)
                    self.sleep_debt = clamp(self.sleep_debt * 0.72 + (target_sl - finished), 0.0, 10.0)
                if finished >= 6.5:
                    if finished >= 7.0 and self.overdraft_today < 5.0:
                        calm_f = clamp(1.0 - self.overdraft_today / 5.0, 0.2, 1.0)
                        prev_mw = self.macro_will
                        heal = (6.2 if self.cns_coma else 5.0) * calm_f
                        self.macro_will = clamp(self.macro_will + heal, 0.0, 100.0)
                        self.burnout = clamp(self.burnout - 5.5 * calm_f, 0.0, 100.0)
                        if self.cns_coma:
                            reward += (self.macro_will - prev_mw) * 0.55
                    elif self.overdraft_today > 5.0:
                        reward -= self.overdraft_today * (0.45 if self.cns_coma else 0.25)
                    if self.macro_will < self.cfg["comaEnterThreshold"]:
                        self.cns_coma = True
                    elif self.cns_coma and self.macro_will >= self.cfg["comaExitThreshold"]:
                        self.cns_coma = False
                        reward += 8.0
                    self.overdraft_today = 0.0
                    self.daily_cap = self._compute_daily_cap()
                    self.daily_will = self.daily_cap
                    self.resistance = clamp(self.resistance * 0.25, 0.0, 100.0)
                    self.craving = clamp(self.craving * 0.45 + 6.0 + self.dopamine_habit * 28.0 + (14.0 if self.cns_coma else 0.0), 0.0, 100.0)
                    w_bm = self._compute_baseline_mood()
                    w_mc = self._compute_mood_ceiling()
                    self.mood = clamp(self.mood * 0.25 + w_bm * 0.75 + (1.5 if self.breaks_today == 0 else -2.5), 10.0, w_mc)
                    self.satiety = clamp(max(self.satiety, 67.0), 65.0, 71.0)

        self.last_action = eff_action
        self.tick += 1
        day_ended = False
        work_hit = False

        if self.tick >= TICKS_PER_DAY:
            day_ended = True
            was_day_one = self.day == 1
            day_awake_span = self.awake_hours_today
            self.tick = 0
            self.day += 1
            if (not was_day_one) and self.hours_awake >= 22.0 and self.sleep_ticks_today == 0 and eff_action != SLEEP:
                self.sleep_last_night = 0.0
                self.sleep_debt = clamp(self.sleep_debt + 6.0, 0.0, 10.0)
                self.rolling_sleep = clamp(self.rolling_sleep * 0.78, 3.0, 12.0)
            self.sleep_ticks_today = 0

            d1_scale = clamp(day_awake_span / 11.0, 0.0, 1.0) if was_day_one else 1.0
            eff_work_t = self.cfg["dailyWorkTargetHours"] * d1_scale
            w_short = max(0.0, eff_work_t - self.work_today)
            if w_short > 0.15:
                self.obligation_debt = clamp(self.obligation_debt + w_short * 18.0, 0.0, 100.0)
                reward -= w_short * 4.0
            elif (not was_day_one) or d1_scale >= 0.5:
                work_hit = True
                self.obligation_debt = clamp(self.obligation_debt - 22.0, 0.0, 100.0)
                reward += 3.5 * d1_scale

            eff_chores_t = min(self.cfg["dailyChoresTargetHours"] * d1_scale, 1.0) if was_day_one else self.cfg["dailyChoresTargetHours"]
            c_short = max(0.0, eff_chores_t - self.chores_today)
            if c_short > 0.35:
                self.chores_debt = clamp(self.chores_debt + c_short * 15.0, 0.0, 100.0)
                reward -= c_short * 1.6
            elif (not was_day_one) or d1_scale >= 0.5:
                self.chores_debt = clamp(self.chores_debt - 18.0, 0.0, 100.0)
                reward += 1.0 * d1_scale

            min_sl = clamp(self.dna.get("avgSleepHours", 9.1) - 0.85, 7.25, 8.5)
            max_sl = clamp(self.dna.get("avgSleepHours", 9.1) + 0.85, 9.0, 10.5)
            if self.sleep_last_night < min_sl:
                self.burnout = clamp(self.burnout + (min_sl - self.sleep_last_night) * 4.5, 0.0, 100.0)
                reward -= (min_sl - self.sleep_last_night) * 2.3
            elif min_sl + 0.25 <= self.sleep_last_night <= max_sl:
                reward += 2.5

            norm = 0.4 if self.cns_coma else clamp(0.65 + self.habit * 1.8 - self.dopamine_habit * 0.25, 0.45, 2.5)
            habit_full = max(100.0, float(self.cfg.get("habitFullHours", 1700.0)))
            mastery_ceil = clamp(max(0.0, self.total_practice) / habit_full, 0.0, 1.0)
            if self.practice_today >= norm:
                self.streak_days += 1
                if self.streak_days % 7 == 0 and self.streak_shields < 3:
                    self.streak_shields += 1
                reward += 2.2 + min(2.5, self.streak_days * 0.12)
            elif self.practice_today >= 0.30 and self.streak_shields > 0:
                self.streak_shields -= 1
            else:
                self.streak_days = 0
                if self.practice_today < 0.15:
                    decay = 1.0 - (0.5 ** (1.0 / max(14.0, self.cfg["habitHalfLifeDays"] * 3.0)))
                    self.habit = clamp(max(mastery_ceil * 0.75, self.habit * (1.0 - decay)), 0.0, 1.0)

            if self.dopamine_today <= 0.01:
                prev_d = self.dopamine_habit
                self.dopamine_habit = clamp(self.dopamine_habit - 0.024, 0.0, 1.0)
                if prev_d > 0.05:
                    reward += prev_d * 2.2
            elif self.dopamine_today <= 0.75:
                self.dopamine_habit = clamp(self.dopamine_habit - 0.008, 0.0, 1.0)
            else:
                self.dopamine_habit = clamp(self.dopamine_habit + (self.dopamine_today - 0.75) * 0.022, 0.0, 1.0)
                reward -= (self.dopamine_today - 0.75) * 0.8

            if self.macro_will < self.cfg["comaEnterThreshold"]:
                self.cns_coma = True
                reward -= 5.0
            elif self.cns_coma and self.macro_will >= self.cfg["comaExitThreshold"]:
                self.cns_coma = False
                reward += 8.0

            self.daily_cap = self._compute_daily_cap()
            self.daily_will = min(self.daily_will, self.daily_cap)
            if self.sleep_last_night < 7.0:
                next_mc = self._compute_mood_ceiling()
                self.mood = clamp(self.mood - (7.0 - self.sleep_last_night) * 4.0, 8.0, next_mc)
            clean_day = 1.0 if (self.breaks_today == 0 and self.dopamine_today <= 0.25 and self.overdraft_today <= 2.5) else 0.0
            self.rolling_clean_ratio = clamp(self.rolling_clean_ratio * 0.78 + clean_day * 0.22, 0.0, 1.0)
            self.work_today = 0.0
            self.practice_today = 0.0
            self.chores_today = 0.0
            self.dopamine_today = 0.0
            self.awake_hours_today = 0.0
            self.meals_today = 0
            self.breaks_today = 0

        done = self.total_practice >= self.cfg["goalHours"]
        return self.observe(), reward, done, {
            "practice_gained": practice_g,
            "work_gained": work_g,
            "break_triggered": break_trig != "NONE",
            "day_ended": day_ended,
            "work_hit": work_hit,
        }
`;
}

function buildPythonTrainer(): string {
  return `"""
Chronos Twin — Local PC MaskablePPO Trainer (PyTorch)
Trains a genuine Actor-Critic MLP across parallel vectorized digital twins and exports
trained_policy.json directly importable back into the Chronos Twin web app.
"""
from __future__ import annotations
import argparse
import datetime
import json
import time
from typing import Dict, List
import numpy as np
import torch
import torch.nn as nn
import torch.optim as optim

from life_env import LifeTwinEnv, OBS_DIM, NUM_ACTIONS, TICKS_PER_DAY


class MLP(nn.Module):
    def __init__(self, in_dim: int, hidden_dim: int, out_dim: int, out_std: float = 0.05):
        super().__init__()
        self.fc1 = nn.Linear(in_dim, hidden_dim)
        self.fc2 = nn.Linear(hidden_dim, hidden_dim)
        self.out = nn.Linear(hidden_dim, out_dim)
        for layer, gain in [(self.fc1, np.sqrt(2)), (self.fc2, np.sqrt(2)), (self.out, out_std)]:
            nn.init.orthogonal_(layer.weight, gain=gain)
            nn.init.zeros_(layer.bias)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        h = torch.tanh(self.fc1(x))
        h = torch.tanh(self.fc2(h))
        return self.out(h)

    def to_portable_dict(self) -> Dict:
        def flat(t: torch.Tensor) -> List[float]:
            return [round(float(v), 5) for v in t.detach().cpu().numpy().reshape(-1)]
        return {
            "inputDim": self.fc1.in_features,
            "hiddenDim": self.fc1.out_features,
            "outputDim": self.out.out_features,
            "w1": flat(self.fc1.weight),
            "b1": flat(self.fc1.bias),
            "w2": flat(self.fc2.weight),
            "b2": flat(self.fc2.bias),
            "wOut": flat(self.out.weight),
            "bOut": flat(self.out.bias),
        }

    def load_portable_dict(self, d: Dict) -> None:
        with torch.no_grad():
            self.fc1.weight.copy_(torch.tensor(d["w1"], dtype=torch.float32).view_as(self.fc1.weight))
            self.fc1.bias.copy_(torch.tensor(d["b1"], dtype=torch.float32))
            self.fc2.weight.copy_(torch.tensor(d["w2"], dtype=torch.float32).view_as(self.fc2.weight))
            self.fc2.bias.copy_(torch.tensor(d["b2"], dtype=torch.float32))
            self.out.weight.copy_(torch.tensor(d["wOut"], dtype=torch.float32).view_as(self.out.weight))
            self.out.bias.copy_(torch.tensor(d["bOut"], dtype=torch.float32))


def masked_categorical(logits: torch.Tensor, mask: torch.Tensor) -> torch.distributions.Categorical:
    masked_logits = logits.masked_fill(~mask, -1e9)
    return torch.distributions.Categorical(logits=masked_logits)


def train(args: argparse.Namespace) -> None:
    with open(args.config, "r", encoding="utf-8") as f:
        config = json.load(f)
    with open(args.dna, "r", encoding="utf-8") as f:
        dna = json.load(f)

    device = torch.device("cuda" if torch.cuda.is_available() and not args.cpu else "cpu")
    print(f"[Chronos Twin] Training MaskablePPO on {device} | envs={args.envs} | total_steps={args.steps:,} | hidden={args.hidden}")

    actor = MLP(OBS_DIM, args.hidden, NUM_ACTIONS, out_std=0.05).to(device)
    critic = MLP(OBS_DIM, args.hidden, 1, out_std=1.0).to(device)
    start_epoch = 0
    total_trained = 0

    if args.warm_start:
        with open(args.warm_start, "r", encoding="utf-8") as f:
            prev = json.load(f)
        if prev["hiddenDim"] == args.hidden:
            actor.load_portable_dict(prev["actor"])
            critic.load_portable_dict(prev["critic"])
            start_epoch = int(prev.get("epoch", 0))
            total_trained = int(prev.get("totalStepsTrained", 0))
            print(f"[Chronos Twin] Warm-started from {args.warm_start} (epoch={start_epoch})")

    optimizer = optim.Adam(list(actor.parameters()) + list(critic.parameters()), lr=args.lr, eps=1e-5)

    envs = [LifeTwinEnv(config, dna, seed=args.seed + i * 17) for i in range(args.envs)]
    obs = np.stack([e.reset(True) for e in envs])

    steps_per_env = args.rollout
    batch_size = args.envs * steps_per_env
    num_updates = max(1, args.steps // batch_size)
    t_start = time.time()

    last_metrics = {
        "meanReward": 0.0,
        "meanPracticePerDay": 0.0,
        "meanBreaksPerWeek": 0.0,
        "estDaysTo2000h": 1200,
        "workCompletionRate": 0.0,
    }

    for update in range(1, num_updates + 1):
        frac = 1.0 - (update - 1.0) / max(1, num_updates)
        for pg in optimizer.param_groups:
            pg["lr"] = args.lr * (0.25 + 0.75 * frac)

        obs_buf = torch.zeros((steps_per_env, args.envs, OBS_DIM), device=device)
        mask_buf = torch.zeros((steps_per_env, args.envs, NUM_ACTIONS), dtype=torch.bool, device=device)
        act_buf = torch.zeros((steps_per_env, args.envs), dtype=torch.long, device=device)
        logp_buf = torch.zeros((steps_per_env, args.envs), device=device)
        rew_buf = torch.zeros((steps_per_env, args.envs), device=device)
        val_buf = torch.zeros((steps_per_env, args.envs), device=device)
        done_buf = torch.zeros((steps_per_env, args.envs), device=device)

        prac_sum = 0.0
        break_sum = 0
        days_done = 0
        work_hits = 0

        for t in range(steps_per_env):
            masks_np = np.stack([e.action_mask() for e in envs])
            obs_t = torch.from_numpy(obs).to(device)
            mask_t = torch.from_numpy(masks_np).to(device)

            with torch.no_grad():
                logits = actor(obs_t)
                dist = masked_categorical(logits, mask_t)
                acts = dist.sample()
                logp = dist.log_prob(acts)
                vals = critic(obs_t).squeeze(-1)

            obs_buf[t] = obs_t
            mask_buf[t] = mask_t
            act_buf[t] = acts
            logp_buf[t] = logp
            val_buf[t] = vals

            acts_cpu = acts.cpu().numpy()
            next_obs_list = []
            rews = np.zeros(args.envs, dtype=np.float32)
            dones = np.zeros(args.envs, dtype=np.float32)

            for i, env in enumerate(envs):
                n_obs, r, d, info = env.step(int(acts_cpu[i]))
                rews[i] = r
                dones[i] = 1.0 if d else 0.0
                prac_sum += info["practice_gained"]
                if info["break_triggered"]:
                    break_sum += 1
                if info["day_ended"]:
                    days_done += 1
                    if info["work_hit"]:
                        work_hits += 1
                if d:
                    n_obs = env.reset(True)
                next_obs_list.append(n_obs)

            obs = np.stack(next_obs_list)
            rew_buf[t] = torch.from_numpy(rews).to(device)
            done_buf[t] = torch.from_numpy(dones).to(device)

        with torch.no_grad():
            next_val = critic(torch.from_numpy(obs).to(device)).squeeze(-1)
            adv = torch.zeros_like(rew_buf)
            last_gae = torch.zeros(args.envs, device=device)
            for t in reversed(range(steps_per_env)):
                next_nonterm = 1.0 - done_buf[t]
                next_v = next_val if t == steps_per_env - 1 else val_buf[t + 1]
                delta = rew_buf[t] + args.gamma * next_v * next_nonterm - val_buf[t]
                last_gae = delta + args.gamma * args.gae_lambda * next_nonterm * last_gae
                adv[t] = last_gae
            returns = adv + val_buf

        b_obs = obs_buf.reshape(-1, OBS_DIM)
        b_mask = mask_buf.reshape(-1, NUM_ACTIONS)
        b_act = act_buf.reshape(-1)
        b_logp = logp_buf.reshape(-1)
        b_adv = adv.reshape(-1)
        b_adv = (b_adv - b_adv.mean()) / (b_adv.std() + 1e-8)
        b_ret = returns.reshape(-1)

        inds = np.arange(batch_size)
        for _ in range(args.ppo_epochs):
            np.random.shuffle(inds)
            for start in range(0, batch_size, args.minibatch):
                mb = inds[start : start + args.minibatch]
                logits = actor(b_obs[mb])
                dist = masked_categorical(logits, b_mask[mb])
                new_logp = dist.log_prob(b_act[mb])
                entropy = dist.entropy().mean()
                ratio = (new_logp - b_logp[mb]).exp()

                pg1 = -b_adv[mb] * ratio
                pg2 = -b_adv[mb] * torch.clamp(ratio, 1.0 - args.clip, 1.0 + args.clip)
                pg_loss = torch.max(pg1, pg2).mean()

                v_pred = critic(b_obs[mb]).squeeze(-1)
                v_loss = 0.5 * ((v_pred - b_ret[mb]) ** 2).mean()

                loss = pg_loss + 0.5 * v_loss - args.ent_coef * entropy
                optimizer.zero_grad()
                loss.backward()
                nn.utils.clip_grad_norm_(list(actor.parameters()) + list(critic.parameters()), 0.5)
                optimizer.step()

        total_trained += batch_size
        days_eq = max(1.0, batch_size / TICKS_PER_DAY)
        prac_day = prac_sum / days_eq
        breaks_wk = (break_sum / days_eq) * 7.0
        work_rate = work_hits / max(1, days_done)
        mean_rew = float(rew_buf.sum().item() / days_eq)
        est_days = int(config["goalHours"] / max(0.25, prac_day * 1.15)) if prac_day > 0.1 else 3650

        last_metrics = {
            "meanReward": round(mean_rew, 2),
            "meanPracticePerDay": round(prac_day, 2),
            "meanBreaksPerWeek": round(breaks_wk, 2),
            "estDaysTo2000h": est_days,
            "workCompletionRate": round(work_rate, 2),
        }

        if update == 1 or update % max(1, num_updates // 12) == 0 or update == num_updates:
            elapsed = time.time() - t_start
            sps = int((update * batch_size) / max(0.1, elapsed))
            print(
                f"Upd {update:4d}/{num_updates} | {sps:6d} steps/s | rew={mean_rew:6.1f} | "
                f"prac/d={prac_day:.2f}h | work={int(work_rate*100):3d}% | breaks/wk={breaks_wk:.1f} | est2k={est_days}d"
            )

    payload = {
        "formatVersion": "chronos-ppo-v1",
        "name": f"PC PyTorch PPO ({total_trained // 1000}k steps)",
        "epoch": start_epoch + num_updates,
        "totalStepsTrained": total_trained,
        "createdAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "obsDim": OBS_DIM,
        "numActions": NUM_ACTIONS,
        "hiddenDim": args.hidden,
        "actor": actor.to_portable_dict(),
        "critic": critic.to_portable_dict(),
        "metrics": last_metrics,
    }
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(payload, f)
    print(f"\\n[DONE] Saved portable neural model to: {args.out}")
    print("Upload this JSON file into Chronos Twin -> 'Физика и ПК' -> 'Импорт модели (.json)'!")


if __name__ == "__main__":
    p = argparse.ArgumentParser(description="Chronos Twin Local PC MaskablePPO Trainer")
    p.add_argument("--config", default="physics_config.json")
    p.add_argument("--dna", default="calibrated_dna.json")
    p.add_argument("--warm-start", default="")
    p.add_argument("--out", default="trained_policy.json")
    p.add_argument("--envs", type=int, default=32)
    p.add_argument("--rollout", type=int, default=256)
    p.add_argument("--steps", type=int, default=1_000_000)
    p.add_argument("--hidden", type=int, default=64)
    p.add_argument("--lr", type=float, default=2.5e-3)
    p.add_argument("--gamma", type=float, default=0.985)
    p.add_argument("--gae-lambda", type=float, default=0.95)
    p.add_argument("--clip", type=float, default=0.2)
    p.add_argument("--ent-coef", type=float, default=0.015)
    p.add_argument("--ppo-epochs", type=int, default=4)
    p.add_argument("--minibatch", type=int, default=256)
    p.add_argument("--seed", type=int, default=42)
    p.add_argument("--cpu", action="store_true")
    train(p.parse_args())
`;
}

function buildWindowsBat(): string {
  return `@echo off
setlocal
title Chronos Twin - Local PC RL Trainer (MaskablePPO)

echo ================================================================
echo   CHRONOS TWIN - LOCAL PC NEURAL RL TRAINER (MaskablePPO)
echo ================================================================
echo.

where python >nul 2>nul
if %errorlevel% neq 0 (
  echo [ERROR] Python 3.10+ not found in PATH. Install Python from python.org first.
  pause
  exit /b 1
)

if not exist ".venv" (
  echo [1/3] Creating virtual environment...
  python -m venv .venv
)

call .venv\\Scripts\\activate.bat

echo [2/3] Checking PyTorch and NumPy...
python -c "import torch, numpy" 2>nul
if %errorlevel% neq 0 (
  pip install --upgrade pip
  pip install torch numpy
)

echo.
echo Select training budget:
echo   [1] Fast Run     - 500,000 steps   (~5,200 virtual days / ~14 years)
echo   [2] Standard Run - 2,000,000 steps (~20,800 virtual days / ~57 years)
echo   [3] Deep Mastery - 8,000,000 steps (~83,300 virtual days / ~228 years)
echo.
set /p CHOICE="Enter 1, 2, or 3 [default 2]: "
if "%CHOICE%"=="" set CHOICE=2

set STEPS=2000000
set HIDDEN=64
if "%CHOICE%"=="1" set STEPS=500000
if "%CHOICE%"=="3" (
  set STEPS=8000000
  set HIDDEN=128
)

echo.
echo [3/3] Starting MaskablePPO training (%STEPS% steps, hidden=%HIDDEN%)...
python train_ppo.py --steps %STEPS% --envs 32 --hidden %HIDDEN% --out trained_policy.json

echo.
echo ================================================================
echo   FINISHED! Upload "trained_policy.json" into Chronos Twin UI
echo   or paste it back into chat for analysis.
echo ================================================================
pause
`;
}

function buildUnixSh(): string {
  return `#!/usr/bin/env bash
set -euo pipefail

echo "=== Chronos Twin - Local PC MaskablePPO Trainer ==="
if [ ! -d ".venv" ]; then
  python3 -m venv .venv
fi
source .venv/bin/activate
python -c "import torch, numpy" 2>/dev/null || pip install torch numpy

STEPS=\${1:-2000000}
HIDDEN=\${2:-64}
python train_ppo.py --steps "$STEPS" --envs 32 --hidden "$HIDDEN" --out trained_policy.json
echo "Done! Import trained_policy.json into Chronos Twin."
`;
}

function buildReadmeEnglish(): string {
  return `# Chronos Twin — Local PC Neural RL Training Pack

Train your digital twin's **MaskablePPO** neural policy locally on your PC CPU or GPU for millions of virtual steps (tens to hundreds of simulated years), then import the resulting \`trained_policy.json\` directly back into the Chronos Twin web app.

## Quick Start (Windows)

1. Extract this ZIP archive to any folder (e.g., \`C:\\ChronosTwinTrainer\`).
2. Double-click \`train_pc.bat\`.
3. Pick a training budget:
   - **1 (Fast)**: 500,000 steps (~14 virtual years)
   - **2 (Standard)**: 2,000,000 steps (~57 virtual years)
   - **3 (Deep Mastery)**: 8,000,000 steps (~228 virtual years, \`128x128\` hidden layers)
4. When finished, drag-and-drop \`trained_policy.json\` into **Chronos Twin -> Физика и ПК -> Импорт модели (.json)**.

## Quick Start (Linux / macOS)

\`\`\`bash
chmod +x train_pc.sh
./train_pc.sh 2000000 64
\`\`\`

## Warm-Start Fine-Tuning

If you tweak \`physics_config.json\` (e.g., change overdraft penalty or 10s/20s pulse parameters), continue training from an existing model without resetting weights:

\`\`\`bash
python train_ppo.py --warm-start current_browser_model.json --steps 500000 --hidden 48 --out trained_policy.json
\`\`\`

## Included Files

- \`train_pc.bat\` / \`train_pc.sh\` — One-click launchers
- \`life_env.py\` — 1:1 Python mirror of the dual-willpower-tank + 10s/20s pulse + RimWorld mental-break physics engine
- \`train_ppo.py\` — PyTorch MaskablePPO Actor-Critic trainer
- \`physics_config.json\` — Your current exported physics parameters
- \`calibrated_dna.json\` — Your sanitized Simple Time Tracker behavioral DNA
- \`current_browser_model.json\` — Your current browser neural weights (optional warm-start seed)
`;
}

export async function buildPcTrainingPackZip(
  config: PhysicsConfig,
  dna: CalibratedDNA,
  currentModel: SerializedModel
): Promise<Blob> {
  const zip = new JSZip();
  zip.file('README.md', buildReadmeEnglish());
  zip.file('train_pc.bat', buildWindowsBat());
  zip.file('train_pc.sh', buildUnixSh());
  zip.file('life_env.py', buildPythonLifeEnv());
  zip.file('train_ppo.py', buildPythonTrainer());
  zip.file('physics_config.json', JSON.stringify(config, null, 2));
  zip.file('calibrated_dna.json', JSON.stringify(dna, null, 2));
  zip.file('current_browser_model.json', JSON.stringify(currentModel));
  return zip.generateAsync({ type: 'blob' });
}

export function triggerFileDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
