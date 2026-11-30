import {
  ActionId,
  CalibratedDNA,
  DEFAULT_PHYSICS_CONFIG,
  LogCategory,
  MentalBreakType,
  NOVEMBER_COMMISSAR_DATA,
  NUM_ACTIONS,
  OBS_DIM,
  PhysicsConfig,
  SimState,
  StepResult,
  TICKS_PER_DAY,
} from './types';

export type RngFn = () => number;

/** Fast deterministic Mulberry32 PRNG */
export function createRng(seed: number): RngFn {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function clamp(val: number, min: number, max: number): number {
  return val < min ? min : val > max ? max : val;
}

export function actionToLogCategory(action: ActionId): LogCategory {
  switch (action) {
    case ActionId.SLEEP:
      return 'SLEEP';
    case ActionId.WORK_DEEP:
      return 'WORK_DEEP';
    case ActionId.WORK_SHALLOW:
    case ActionId.PULSE_WORK:
      return 'WORK_SHALLOW';
    case ActionId.PRACTICE_DEEP:
    case ActionId.DHYANA:
      return 'PRACTICE';
    case ActionId.CHORES:
    case ActionId.PULSE_CHORES:
      return 'CHORES';
    case ActionId.CLEAN_REST:
      return 'CLEAN_REST';
    case ActionId.CHEAP_DOPAMINE:
      return 'CHEAP_DOPAMINE';
  }
}

export function computeHabitFromPracticeHours(
  totalPracticeHours: number,
  config: PhysicsConfig = DEFAULT_PHYSICS_CONFIG
): number {
  const fullHours = Math.max(100, config.habitFullHours ?? 1700);
  return clamp(Math.max(0, totalPracticeHours) / fullHours, 0, 1);
}

/**
 * Continuous practice ease coefficient:
 * Smoothly scales on every fraction of a percent of habit:
 * - 0.00% habit (0 h)    -> 1.000x
 * - 2.05% habit (34.8 h) -> 1.041x
 * - 15.47% habit (263 h) -> 1.309x
 * - 25.00% habit (425 h) -> 1.500x
 * - 50.00% habit (850 h) -> 2.000x
 * - 100.0% habit (1700h) -> 3.000x easier
 */
export function computePracticeEaseFactor(
  habit: number,
  config: PhysicsConfig = DEFAULT_PHYSICS_CONFIG
): number {
  const h = clamp(habit, 0, 1);
  const maxEase = Math.max(1.0, config.maxPracticeEaseFactor ?? 3.0);
  return 1 + h * (maxEase - 1);
}

export function computeRestedDailyWillCap(
  habit: number,
  config: PhysicsConfig,
  dopamineHabit = 0.0
): number {
  const baseCap = config.baseWillpowerCap - dopamineHabit * 11 + habit * config.habitWillpowerBonus;
  return clamp(baseCap * 1.05, 8, 95);
}

export function computeDailyWillCap(
  habit: number,
  cnsComa: boolean,
  sleepLastNightHours: number,
  burnout: number,
  config: PhysicsConfig,
  dopamineHabit = 0.0,
  macroWill = 100
): number {
  // Strong YouTube habit suppresses available morning willpower until weaned off
  const baseCap = config.baseWillpowerCap - dopamineHabit * 11 + habit * config.habitWillpowerBonus;
  // Sleep deprivation cuts morning willpower cap sharply (anti-cheat #1: Sleepless Zombie)
  const sleepFactor = clamp(sleepLastNightHours / 7.5, 0.35, 1.05);
  const burnoutFactor = burnout >= 70 ? 0.55 : 1 - (burnout / 100) * 0.25;

  const capMode = config.morningCapMode ?? 'sim_coma';
  let macroFactor = 1.0;
  if (capMode === 'unclipped_100') {
    macroFactor = 1.0;
  } else if (capMode === 'auto_db') {
    // No arbitrary 30% cut: starts at 1.0 (100%) and uses database-calibrated ratio once standard actions accumulate
    macroFactor = clamp(config.autoMorningCapRatio ?? 1.0, 0.3, 1.05);
  } else {
    // Virtual multi-year RL simulation coupling when no human morning Borg rating exists
    const macroNorm = clamp(macroWill / 100, 0, 1);
    macroFactor = cnsComa
      ? clamp(0.28 + macroNorm * 0.4, 0.28, 0.48)
      : clamp(0.36 + macroNorm * 0.64, 0.36, 1.0);
  }
  return clamp(baseCap * sleepFactor * burnoutFactor * macroFactor, 8, 95);
}

export function computeFocusEfficiency(state: SimState, action: ActionId, config: PhysicsConfig): number {
  // Anti-cheat #1: Sleepless Zombie — sleep < 7.5h slashes assimilation
  const sleepMult =
    state.sleepLastNightHours < 5.0
      ? 0.25 + (state.sleepLastNightHours / 5.0) * 0.2
      : clamp(0.45 + ((state.sleepLastNightHours - 5.0) / 2.8) * 0.55, 0.45, 1.05);

  const energyMult = state.energy < 20 ? 0.4 : clamp(0.55 + (state.energy / 100) * 0.5, 0.55, 1.05);

  // Anti-cheat #2: Startup Friction — first 15m of deep work/practice is 0.65x, slots 2-4 hit flow 1.15x
  let blockMult = 1.0;
  if (action === ActionId.PRACTICE_DEEP || action === ActionId.WORK_DEEP) {
    const isContinuation = state.lastAction === action;
    const slotNum = isContinuation ? state.consecutiveSameAction + 1 : 1;
    if (slotNum === 1) {
      blockMult = config.startupFrictionEfficiency;
      // 10s/20s Pulse warm-up synergy softens startup penalty
      if (action === ActionId.PRACTICE_DEEP && state.pulseWarmupTicks > 0) {
        blockMult = Math.min(1.0, blockMult + 0.22);
      }
    } else if (slotNum >= 2 && slotNum <= 4) {
      blockMult = config.flowPeakEfficiency;
    } else if (slotNum <= 6) {
      blockMult = 1.0;
    } else {
      blockMult = 0.72; // diminishing returns after 90+ min straight
    }
  }

  // Cognitive saturation: brain assimilation drops steeply past physiological daily practice capacity
  // While hooked on YouTube (high dopamineHabit) & weak practice habit, capacity is only ~0.7–1.1h/day
  let satMult = 1.0;
  if (action === ActionId.PRACTICE_DEEP) {
    const dailySweetSpot = clamp(1.1 + state.habit * 2.5 - state.dopamineHabit * 0.55, 0.55, 3.7);
    if (state.practiceTodayHours > dailySweetSpot) {
      satMult = clamp(1 - (state.practiceTodayHours - dailySweetSpot) * 0.42, 0.22, 1.0);
    }
  }

  // Anti-cheat #3: Obligation Debt freezes practice assimilation above critical anxiety threshold
  let debtMult = 1.0;
  if (
    (action === ActionId.PRACTICE_DEEP || action === ActionId.PULSE_WORK || action === ActionId.PULSE_CHORES) &&
    state.obligationDebt > 55
  ) {
    debtMult = clamp(1 - (state.obligationDebt - 55) / 55, 0.2, 1.0);
  }

  // Emotional state penalty: acute anger / deep sadness (mood < 30) severely degrades practice focus
  let moodMult = 1.0;
  if (action === ActionId.PRACTICE_DEEP && state.mood < 30) {
    moodMult = clamp(0.42 + (state.mood / 30) * 0.58, 0.42, 1.0);
  } else if (action === ActionId.PRACTICE_DEEP && state.mood > 60) {
    moodMult = clamp(1.0 + ((state.mood - 60) / 40) * 0.12, 1.0, 1.12);
  }

  // Hunger / hypoglycemia penalty: low satiety (<20%) degrades focus & assimilation
  let hungerMult = 1.0;
  if (state.satiety < 20) {
    hungerMult = clamp(0.7 + (state.satiety / 20) * 0.3, 0.7, 1.0);
  }

  return clamp(sleepMult * energyMult * blockMult * satMult * debtMult * moodMult * hungerMult, 0.15, 1.25);
}

/**
 * Computes physiological mood ceiling (0..100).
 * User baseline is sad-neutral (~38-42). Ecstasy (90-100%) is unreachable on Day 1
 * and unlocks gradually only with strong habit + approaching 2,000h of practice.
 */
export function computeMoodCeiling(habit: number, dopamineHabit: number, totalPracticeHours: number, goalHours: number): number {
  const masteryProgress = clamp(totalPracticeHours / Math.max(500, goalHours), 0, 1);
  return clamp(56 + habit * 24 + masteryProgress * 20 - dopamineHabit * 12, 42, 100);
}

export function computeBaselineMood(habit: number, dopamineHabit: number, cnsComa: boolean): number {
  return clamp(40 + habit * 16 - dopamineHabit * 8 - (cnsComa ? 6 : 0), 26, 62);
}

/**
 * Computes RimWorld-style mental stability (0..100) and break risk thresholds.
 * Minor Break tick: 42%, Major Break tick: 25%, Extreme Break tick: 12%.
 */
export function computeStability(state: SimState): {
  stability: number;
  minorThreshold: number;
  majorThreshold: number;
  extremeThreshold: number;
} {
  const moodPenalty = state.mood < 32 ? (32 - state.mood) * 0.65 : 0;
  const moodBuffer = state.mood > 48 ? (state.mood - 48) * 0.18 : 0;
  const pressure = state.resistance * 0.58 + state.craving * 0.48 + state.burnout * 0.22 + moodPenalty;
  const buffer = state.dailyWill * 0.82 + (state.cnsComa ? 0 : state.macroWill * 0.16) + moodBuffer;
  const stability = clamp(50 + buffer - pressure, 0, 100);
  return {
    stability,
    minorThreshold: 42,
    majorThreshold: 25,
    extremeThreshold: 12,
  };
}

export function computeWakeRelativeVulnerability(hoursAwake: number, dna: CalibratedDNA): number {
  const csvBaseWake = (dna.preferredSleepStartHour + dna.avgSleepHours) % 24;
  const mappedHour = Math.floor(((csvBaseWake + Math.max(0, hoursAwake)) % 24 + 24) % 24) % 24;
  return dna.vulnerabilityByHour[mappedHour] ?? 1.0;
}

export function createInitialState(
  config: PhysicsConfig = DEFAULT_PHYSICS_CONFIG,
  options?: {
    initialHabit?: number;
    initialDopamineHabit?: number;
    initialMacroWill?: number;
    initialMood?: number;
    initialPracticeHours?: number;
    initialSatiety?: number;
    initialHoursAwake?: number;
    initialSleepDebtHours?: number;
    initialRollingSleepHours?: number;
    initialRollingPracticeHours?: number;
    initialRollingCleanDayRatio?: number;
    startHour?: number;
    preFillMorningSleep?: { bedHour: number; sleepHours: number };
  }
): SimState {
  const initialPracticeHours = options?.initialPracticeHours ?? 34.82;
  const initialHabit = clamp(
    options?.initialHabit ?? computeHabitFromPracticeHours(initialPracticeHours, config),
    0,
    1
  );
  const initialDopamineHabit = options?.initialDopamineHabit ?? 0.88;
  // User's real current state (Nov 29): CNS reserve depleted near zero (12% -> CNS Coma active!)
  const initialMacroWill = options?.initialMacroWill ?? 12;
  const cnsComa = initialMacroWill < config.comaEnterThreshold;
  const startHour = options?.startHour ?? 13;
  const startTick = Math.round(((startHour % 24 + 24) % 24) * 4) % TICKS_PER_DAY;
  const sleepLastNight = options?.preFillMorningSleep?.sleepHours ?? 9.1;
  const dailyWillCap = computeDailyWillCap(
    initialHabit,
    cnsComa,
    sleepLastNight,
    cnsComa ? 42 : 8,
    config,
    initialDopamineHabit,
    initialMacroWill
  );
  const initialCraving = clamp(8 + initialDopamineHabit * 30, 8, 55);
  const initialMood = options?.initialMood ?? computeBaselineMood(initialHabit, initialDopamineHabit, cnsComa);
  // Morning waking satiety (~68%) decays to <=50% right around CSV median wake-to-first-meal (~1.5h)
  const initialSatiety = clamp(options?.initialSatiety ?? 68, 5, 100);
  const initialHoursAwake = clamp(options?.initialHoursAwake ?? 0, 0, 24);
  const initialSleepDebtHours = clamp(options?.initialSleepDebtHours ?? 0, 0, 10);
  const initialRollingSleepHours = clamp(options?.initialRollingSleepHours ?? sleepLastNight, 4, 12);
  const initialRollingPracticeHours = clamp(options?.initialRollingPracticeHours ?? 0.4, 0, 6);
  const initialRollingCleanDayRatio = clamp(options?.initialRollingCleanDayRatio ?? (cnsComa ? 0.35 : 0.7), 0, 1);

  const todaySchedule = new Array<ActionId | null>(TICKS_PER_DAY).fill(null);
  let preFilledSleepHours = 0;
  if (options?.preFillMorningSleep) {
    const bedTick = Math.round(((options.preFillMorningSleep.bedHour % 24 + 24) % 24) * 4) % TICKS_PER_DAY;
    const sleepTicks = Math.max(0, Math.min(TICKS_PER_DAY, Math.round(options.preFillMorningSleep.sleepHours * 4)));
    for (let i = 0; i < sleepTicks; i++) {
      const idx = (bedTick + i) % TICKS_PER_DAY;
      if (idx < startTick) {
        todaySchedule[idx] = ActionId.SLEEP;
        preFilledSleepHours += 0.25;
      }
    }
  }

  return {
    day: 1,
    tickInDay: startTick,
    energy: 92,
    satiety: initialSatiety,
    digestionEnergyBuffer: 0,
    digestionDelayTicks: 0,
    hoursAwake: initialHoursAwake,
    ticksSinceWake: Math.round(initialHoursAwake * 4),
    sleepDebtHours: initialSleepDebtHours,
    rollingSleepHours: initialRollingSleepHours,
    rollingPracticeHours: initialRollingPracticeHours,
    rollingCleanDayRatio: initialRollingCleanDayRatio,
    awakeHoursToday: 0,
    mealsToday: 0,
    dailyWill: dailyWillCap,
    dailyWillCap,
    macroWill: initialMacroWill,
    cnsComa,
    resistance: 10,
    craving: initialCraving,
    mood: initialMood,
    habit: initialHabit,
    dopamineHabit: initialDopamineHabit,
    burnout: cnsComa ? 42 : 8,
    pulseFreshness: 1.0,
    workTodayHours: 0,
    practiceTodayHours: 0,
    dhyanaTodayHours: 0,
    dhyanaBreakthroughTicks: 0,
    choresTodayHours: 0,
    dopamineTodayHours: 0,
    sleepTodayHours: preFilledSleepHours,
    sleepLastNightHours: sleepLastNight,
    sleepCurrentBlockHours: 0,
    obligationDebt: 0,
    choresDebt: 0,
    totalPracticeHours: initialPracticeHours,
    streakDays: 0,
    bestStreakDays: 3,
    streakShields: 1,
    lastAction: ActionId.SLEEP,
    consecutiveSameAction: 0,
    pulseWarmupTicks: 0,
    breakType: 'NONE',
    breakTicksRemaining: 0,
    breaksToday: 0,
    totalBreaks: 0,
    overdraftToday: 0,
    todaySchedule,
    todayBreakFlags: new Array<boolean>(TICKS_PER_DAY).fill(false),
  };
}

/**
 * Valid action mask for MaskablePPO (boolean[9]).
 * Enforces biological rails with DYNAMIC SCHEDULE-INVARIANT SLEEP:
 * - Eating (CHORES / PULSE_CHORES) locked whenever satiety > 50% (except finishing an active 30m meal)
 * - Starvation guard (satiety <= 18% while awake) forces eating
 * - Dynamic Homeostatic Sleep Gate: orients purely by time since waking (hoursAwake), current energy,
 *   and rolling multi-day sleep debt (sleepDebtHours) — 100% invariant to shifted sleep schedules!
 */
export function getActionMask(
  state: SimState,
  config: PhysicsConfig,
  dna?: Pick<CalibratedDNA, 'avgSleepHours' | 'medianAwakeSpanHours' | 'preferredSleepStartHour'>
): boolean[] {
  const mask = new Array<boolean>(NUM_ACTIONS).fill(true);

  if (!config.enablePulseActions) {
    mask[ActionId.PULSE_WORK] = false;
    mask[ActionId.PULSE_CHORES] = false;
  }

  // During a forced mental break, environment takes control
  if (state.breakTicksRemaining > 0) {
    mask.fill(false);
    if (state.breakType === 'EXTREME') {
      mask[ActionId.CLEAN_REST] = true;
      mask[ActionId.CHORES] = state.satiety <= 50;
      mask[ActionId.SLEEP] = state.energy < 80;
    } else {
      mask[ActionId.CHEAP_DOPAMINE] = true;
    }
    return mask;
  }

  // Dynamic Schedule-Invariant Homeostatic Sleep Parameters (adapts to rolling sleepDebtHours, zero wall-clock lock!)
  const targetSleep = clamp(dna?.avgSleepHours ?? 9.1, 7.5, 9.75);
  const debtAdjust = clamp((state.sleepDebtHours ?? 0) * 0.35, 0, 1.0);
  const minSleepCore = clamp(targetSleep - 0.1 + debtAdjust * 0.3, 7.5, 9.75);
  const maxSleepBlock = clamp(targetSleep + 0.65 + debtAdjust * 0.6, 8.75, 10.5);

  const idealAwake = clamp(24 - targetSleep - debtAdjust * 0.5, 12.5, 16.5);
  const minAwakeForSleep = clamp(idealAwake - 1.15, 11.5, 14.25);
  const maxAwakeSoft = clamp(idealAwake + 0.65, 14.5, 16.25);
  const maxAwakeHard = 17.0;

  const inSleepBlock = state.lastAction === ActionId.SLEEP && state.sleepCurrentBlockHours > 0;
  const inMealBlock =
    (state.lastAction === ActionId.CHORES || state.lastAction === ActionId.PULSE_CHORES) &&
    state.consecutiveSameAction >= 1 &&
    state.consecutiveSameAction < 2;
  const inDhyanaMinBlock =
    state.lastAction === ActionId.DHYANA &&
    state.consecutiveSameAction >= 1 &&
    state.consecutiveSameAction < 2 &&
    (state.dhyanaTodayHours ?? 0) < 0.5 - 0.001;

  // 1. Monolithic sleep inertia: once asleep, complete core biological sleep (~9.0h + debt recovery) before waking
  if (inSleepBlock && state.sleepCurrentBlockHours < minSleepCore) {
    mask.fill(false);
    mask[ActionId.SLEEP] = true;
    return mask;
  }

  // 2. Meal completion inertia: once seated to eat (started at <=50%), finish a realistic 30m meal up to ~95-100%
  if (inMealBlock && state.satiety < 88) {
    mask.fill(false);
    mask[ActionId.CHORES] = true;
    if (config.enablePulseActions) mask[ActionId.PULSE_CHORES] = true;
    return mask;
  }

  // 2b. Dhyana 30-minute minimum inertia: once started before sleep, finish at least 30 minutes (2 slots)
  if (inDhyanaMinBlock && state.satiety > 18 && state.energy > 6) {
    mask.fill(false);
    mask[ActionId.DHYANA] = true;
    return mask;
  }

  // 3. Hard biological hunger force: cannot starve below 18% while awake (zero unrealistic meal skipping!)
  if (!inSleepBlock && state.satiety <= 18) {
    mask.fill(false);
    mask[ActionId.CHORES] = true;
    if (config.enablePulseActions) mask[ActionId.PULSE_CHORES] = true;
    return mask;
  }

  // 4. Homeostatic sleep pressure ceiling or severe exhaustion forces sleep regardless of wall-clock hour
  if (
    !inSleepBlock &&
    (state.energy <= 6 ||
      state.hoursAwake >= maxAwakeHard ||
      (state.hoursAwake >= maxAwakeSoft && state.energy <= 52))
  ) {
    mask.fill(false);
    mask[ActionId.SLEEP] = true;
    return mask;
  }

  // Dynamic Homeostatic Sleep Gate: prevents early-day sleep farming while letting shifted schedules sleep naturally!
  if (inSleepBlock) {
    if (state.sleepCurrentBlockHours >= maxSleepBlock) {
      mask[ActionId.SLEEP] = false;
    }
  } else {
    const canEnterSleep =
      state.hoursAwake >= minAwakeForSleep ||
      (state.hoursAwake >= 9.5 && (state.energy <= 22 || state.mood < 18) && state.sleepTodayHours < 10.0) ||
      state.energy <= 10;
    if (!canEnterSleep) {
      mask[ActionId.SLEEP] = false;
    }
  }

  // 5. Hard Biological Eating Lock: CANNOT start eating when satiety > 50%!
  if (state.satiety > 50) {
    mask[ActionId.CHORES] = false;
    mask[ActionId.PULSE_CHORES] = false;
  }

  // Cap any single eating/cooking session at 30m (2 ticks) so meals stay discrete & spaced ~4.2h apart
  if (
    (state.lastAction === ActionId.CHORES || state.lastAction === ActionId.PULSE_CHORES) &&
    state.consecutiveSameAction >= 2
  ) {
    mask[ActionId.CHORES] = false;
    mask[ActionId.PULSE_CHORES] = false;
  }

  // Strict daily work cap: exactly dailyWorkTargetHours (e.g. 3.0h) — no extra work exists once quota is met
  if (state.workTodayHours >= config.dailyWorkTargetHours - 0.001) {
    mask[ActionId.WORK_DEEP] = false;
    mask[ActionId.WORK_SHALLOW] = false;
    mask[ActionId.PULSE_WORK] = false;
  }

  // CNS Coma Fumes Wall (matches Nov 16–29 CSV paralysis): once the morning coma tank is spent and overdraft >= 3.5,
  // 30% surface rest relief cannot fund solo deep practice until monolithic sleep recharges the prefrontal tank
  if (state.cnsComa && state.overdraftToday >= 3.5 && state.dailyWill <= state.dailyWillCap * 0.32) {
    mask[ActionId.PRACTICE_DEEP] = false;
  }

  // Dhyana gate: strictly 30m min – 1.0h max per day, and ONLY when sleepy / pre-sleep (never during daytime wakefulness!)
  const dhyanaHours = state.dhyanaTodayHours ?? 0;
  const isSleepyForDhyana =
    !inSleepBlock &&
    (state.energy <= 40 || state.hoursAwake >= Math.max(10.5, minAwakeForSleep - 1.5));
  const continuingDhyanaUpToHour =
    state.lastAction === ActionId.DHYANA &&
    state.consecutiveSameAction >= 1 &&
    dhyanaHours > 0 &&
    dhyanaHours < 1.0 - 0.001;
  if (dhyanaHours >= 1.0 - 0.001 || (!isSleepyForDhyana && !continuingDhyanaUpToHour)) {
    mask[ActionId.DHYANA] = false;
  }

  // Safety guard: ensure at least one action is unmasked
  if (!mask.some(Boolean)) {
    mask[ActionId.CLEAN_REST] = true;
  }
  return mask;
}

/**
 * 30-dimensional SCHEDULE-INVARIANT observation vector shared 1:1 with Python MaskablePPO.
 * Uses wake-relative biological phase (hoursAwake, ticksSinceWake) + rolling multi-day history
 * instead of wall-clock hours so sleep-schedule shifts never confuse the agent!
 */
export function encodeObservation(state: SimState, config: PhysicsConfig, dna: CalibratedDNA): Float32Array {
  const obs = new Float32Array(OBS_DIM);
  const targetSleep = clamp(dna.avgSleepHours || 9.1, 7.5, 9.75);
  const idealAwake = clamp(24 - targetSleep, 13.0, 16.5);
  const inSleep = state.lastAction === ActionId.SLEEP && state.sleepCurrentBlockHours > 0;
  // Continuous 0..1 biological cycle phase anchored at wake-up (0.0 = just woke, ~0.62 = bedtime, 0.62..1.0 = sleeping)
  const bioCycleFrac = inSleep
    ? 0.62 + 0.38 * clamp(state.sleepCurrentBlockHours / targetSleep, 0, 1)
    : 0.62 * clamp(state.hoursAwake / idealAwake, 0, 1.25);
  const bioAngle = bioCycleFrac * Math.PI * 2;
  const wakeRelVuln = computeWakeRelativeVulnerability(state.hoursAwake, dna);

  obs[0] = Math.sin(bioAngle);
  obs[1] = Math.cos(bioAngle);
  obs[2] = state.energy / 100;
  obs[3] = state.dailyWill / 100;
  obs[4] = state.dailyWillCap / 100;
  obs[5] = state.macroWill / 100;
  obs[6] = state.cnsComa ? 1 : 0;
  obs[7] = state.resistance / 100;
  obs[8] = state.craving / 100;
  obs[9] = state.habit;
  obs[10] = state.burnout / 100;
  obs[11] = state.pulseFreshness;
  obs[12] = clamp(state.workTodayHours / Math.max(0.5, config.dailyWorkTargetHours), 0, 1.5) / 1.5;
  obs[13] = clamp(state.practiceTodayHours / 4.0, 0, 1.5) / 1.5;
  obs[14] = clamp(state.choresTodayHours / Math.max(0.5, config.dailyChoresTargetHours), 0, 1.5) / 1.5;
  obs[15] = clamp(state.sleepLastNightHours / 10.0, 0, 1.2) / 1.2;
  obs[16] = state.obligationDebt / 100;
  obs[17] = state.choresDebt / 100;
  obs[18] = clamp(state.consecutiveSameAction / 12, 0, 1);
  obs[19] = (wakeRelVuln - 0.5) / 1.5;
  obs[20] = state.pulseWarmupTicks > 0 ? 1 : 0;
  obs[21] = state.breakTicksRemaining > 0 ? 1 : 0;
  obs[22] = state.dopamineHabit;
  obs[23] = state.mood / 100;
  obs[24] = state.satiety / 100;
  obs[25] = clamp(state.hoursAwake / 18, 0, 1);
  obs[26] = clamp((state.ticksSinceWake ?? Math.round(state.hoursAwake * 4)) / 64, 0, 1);
  obs[27] = clamp((state.sleepDebtHours ?? 0) / 8, 0, 1);
  obs[28] = clamp((state.rollingSleepHours ?? targetSleep) / 10, 0, 1.2) / 1.2;
  obs[29] = clamp(state.rollingCleanDayRatio ?? 0.5, 0, 1);
  return obs;
}

function drainWillpower(
  state: SimState,
  cost: number,
  config: PhysicsConfig
): { overdraft: number } {
  if (cost <= 0) return { overdraft: 0 };
  if (state.dailyWill >= cost) {
    state.dailyWill -= cost;
    return { overdraft: 0 };
  }
  const excess = cost - state.dailyWill;
  state.dailyWill = 0;
  // Credit valve into Macro Willpower tank with steep penalty (2.2x)
  const macroCost = excess * config.overdraftMultiplier * 0.42;
  state.macroWill = clamp(state.macroWill - macroCost, 0, 100);
  state.burnout = clamp(state.burnout + excess * 0.35, 0, 100);
  state.overdraftToday += excess;
  if (state.macroWill < config.comaEnterThreshold) {
    state.cnsComa = true;
  }
  return { overdraft: excess };
}

/**
 * Advances the digital twin simulation by one 15-minute tick.
 */
export function stepEnvironment(
  prevState: SimState,
  requestedAction: ActionId,
  config: PhysicsConfig,
  dna: CalibratedDNA,
  rng: RngFn,
  mutateInPlace = false
): StepResult {
  const s: SimState = mutateInPlace
    ? prevState
    : {
        ...prevState,
        todaySchedule: [...prevState.todaySchedule],
        todayBreakFlags: [...prevState.todayBreakFlags],
      };

  const vuln = computeWakeRelativeVulnerability(s.hoursAwake, dna);

  let effectiveAction = requestedAction;
  let breakTriggered: MentalBreakType = 'NONE';
  let inBreak = s.breakTicksRemaining > 0;

  // Enforce active mental break
  if (inBreak) {
    if (s.breakType === 'EXTREME') {
      if (
        effectiveAction !== ActionId.CLEAN_REST &&
        effectiveAction !== ActionId.CHORES &&
        effectiveAction !== ActionId.SLEEP
      ) {
        effectiveAction = s.energy < 35 ? ActionId.SLEEP : ActionId.CLEAN_REST;
      }
    } else {
      effectiveAction = ActionId.CHEAP_DOPAMINE;
    }
    s.breakTicksRemaining = Math.max(0, s.breakTicksRemaining - 1);
    if (s.breakTicksRemaining === 0) {
      s.breakType = 'NONE';
    }
  } else {
    // Check if pushing a demanding task triggers a RimWorld Mental Break
    const isDemanding =
      effectiveAction === ActionId.PRACTICE_DEEP ||
      effectiveAction === ActionId.WORK_DEEP ||
      effectiveAction === ActionId.WORK_SHALLOW;

    if (isDemanding) {
      const { stability, minorThreshold, majorThreshold, extremeThreshold } = computeStability(s);

      if (s.burnout >= 72 && s.obligationDebt >= 45 && stability < extremeThreshold + 10) {
        if (rng() < 0.35) {
          breakTriggered = 'EXTREME';
          s.breakType = 'EXTREME';
          s.breakTicksRemaining = Math.max(8, TICKS_PER_DAY - s.tickInDay - 1);
          effectiveAction = ActionId.CLEAN_REST;
          s.breaksToday++;
          s.totalBreaks++;
          inBreak = true;
        }
      } else if (stability < majorThreshold) {
        const majorProb = clamp(((majorThreshold - stability) / majorThreshold) * 0.42 * vuln, 0.05, 0.78);
        if (rng() < majorProb) {
          breakTriggered = 'MAJOR';
          s.breakType = 'MAJOR';
          const baseTicks =
            s.hoursAwake < 4
              ? dna.bingeProfileTicks.morning
              : s.hoursAwake < 11
                ? dna.bingeProfileTicks.day
                : dna.bingeProfileTicks.night;
          const jitter = Math.round((rng() - 0.5) * 4);
          s.breakTicksRemaining = clamp(baseTicks + jitter, 5, 16);
          effectiveAction = ActionId.CHEAP_DOPAMINE;
          s.breaksToday++;
          s.totalBreaks++;
          inBreak = true;
        }
      } else if (stability < minorThreshold) {
        const minorProb = clamp(((minorThreshold - stability) / minorThreshold) * 0.24 * vuln, 0.02, 0.4);
        if (rng() < minorProb) {
          breakTriggered = 'MINOR';
          s.breakType = 'MINOR';
          s.breakTicksRemaining = 2 + Math.floor(rng() * 3); // 30-60 min
          effectiveAction = ActionId.CHEAP_DOPAMINE;
          s.breaksToday++;
          s.totalBreaks++;
          inBreak = true;
        }
      }
    }
  }

  // Transition friction from previous activity category
  const prevCat = actionToLogCategory(s.lastAction);
  const nextCat = actionToLogCategory(effectiveAction);
  const isSwitch = s.lastAction !== effectiveAction;
  const transitionMult = isSwitch ? (dna.transitionFriction[prevCat]?.[nextCat] ?? 1.0) : 1.0;

  const focusEff = computeFocusEfficiency(s, effectiveAction, config);
  const practiceEase = computePracticeEaseFactor(s.habit, config); // Continuous 1.0x -> 3.0x ease across 0..1700h
  const habitDiscount = 1 / practiceEase; // 1.000 at 0%, 0.667 at 25%, 0.500 at 50%, 0.333 at 100% (never zero!)
  const dopamineDrag = 1 + s.dopamineHabit * 0.55; // Strong YouTube habit adds up to +55% resistance & willpower tax
  const moodDrag = s.mood < 30 ? 1 + ((30 - s.mood) / 30) * 0.7 : 1.0; // Acute anger/sadness makes practice much harder!
  const moodCeiling = computeMoodCeiling(s.habit, s.dopamineHabit, s.totalPracticeHours, config.goalHours);
  const baselineMood = computeBaselineMood(s.habit, s.dopamineHabit, s.cnsComa);
  const sleepStressMult = s.sleepLastNightHours < 5.5 ? 2.1 : s.sleepLastNightHours < 7.0 ? 1.35 : 1.0;

  // Persistent YouTube addiction creates background withdrawal craving while awake and off-YouTube
  if (effectiveAction !== ActionId.SLEEP && effectiveAction !== ActionId.CHEAP_DOPAMINE && s.dopamineHabit > 0.02) {
    s.craving = clamp(s.craving + s.dopamineHabit * 0.85 * vuln, 0, 100);
  }

  // Occasional stochastic emotional dips (deep sadness / sudden anger spikes) when stressed or tired
  if (effectiveAction !== ActionId.SLEEP && effectiveAction !== ActionId.DHYANA && !inBreak) {
    const dipChance = 0.004 + (s.burnout / 100) * 0.008 + (s.obligationDebt / 100) * 0.006;
    if (rng() < dipChance) {
      s.mood = clamp(s.mood - (12 + rng() * 14), 0, moodCeiling);
    }
  }

  let practiceGained = 0;
  let workGained = 0;
  let choresGained = 0;
  let reward = 0;

  // Track consecutive slots
  if (effectiveAction === s.lastAction) {
    s.consecutiveSameAction++;
  } else {
    s.consecutiveSameAction = 1;
  }

  // Decay pulse warm-up & Dhyana breakthrough windows when off those actions
  if (s.pulseWarmupTicks > 0 && effectiveAction !== ActionId.PULSE_WORK) {
    s.pulseWarmupTicks--;
  }
  if ((s.dhyanaBreakthroughTicks ?? 0) > 0 && effectiveAction !== ActionId.DHYANA) {
    s.dhyanaBreakthroughTicks = Math.max(0, (s.dhyanaBreakthroughTicks ?? 0) - 1);
  }

  // Recover pulse freshness when NOT using pulse actions
  if (effectiveAction !== ActionId.PULSE_WORK && effectiveAction !== ActionId.PULSE_CHORES) {
    s.pulseFreshness = clamp(s.pulseFreshness + config.pulseHabituationRecover, 0.15, 1.0);
  }

  // Biological digestion & satiety metabolism (calibrated to user's CSV meal gap, e.g. 4.17h)
  const prevSatiety = s.satiety;
  const mealGapHours = clamp(dna.medianMealGapHours || 4.17, 2.5, 6.5);
  const awakeSatietyDecay = 50 / (mealGapHours * 4); // ~3.0%/tick for 4.17h gap -> 100% -> 50% in ~4.2h!

  // Delayed post-meal energy restoration: releases smoothly 15–75 min after eating (never an instant potion!)
  if (s.digestionDelayTicks > 0) {
    s.digestionDelayTicks--;
  } else if (s.digestionEnergyBuffer > 0) {
    const rate = effectiveAction === ActionId.SLEEP ? 1.5 : 2.8;
    const released = Math.min(s.digestionEnergyBuffer, rate);
    s.digestionEnergyBuffer = Math.max(0, s.digestionEnergyBuffer - released);
    s.energy = clamp(s.energy + released, 0, 100);
    if (s.mood < baselineMood) {
      s.mood = clamp(s.mood + 0.35, 0, moodCeiling);
    }
  }

  // Continuous satiety burn (basal slow burn during sleep so waking satiety stays ~66-70% -> Meal #1 ~1.5h after waking)
  if (effectiveAction === ActionId.SLEEP) {
    s.satiety = clamp(s.satiety - 0.18, 54, 100);
  } else if (effectiveAction !== ActionId.CHORES && effectiveAction !== ActionId.PULSE_CHORES) {
    s.satiety = clamp(s.satiety - awakeSatietyDecay, 0, 100);
  }

  // Hunger discomfort penalty (<28% satiety while awake & not eating)
  if (
    s.satiety < 28 &&
    effectiveAction !== ActionId.SLEEP &&
    effectiveAction !== ActionId.CHORES &&
    effectiveAction !== ActionId.PULSE_CHORES
  ) {
    s.resistance = clamp(s.resistance + 1.5, 0, 100);
    s.mood = clamp(s.mood - 0.5, 0, moodCeiling);
    reward -= 0.45;
  }

  // Execute action physics
  switch (effectiveAction) {
    case ActionId.SLEEP: {
      // Schedule-invariant homeostatic sleep recovery: full restorative rate at ANY wall-clock schedule!
      const homeostaticBonus = s.hoursAwake >= 11.5 || s.sleepCurrentBlockHours > 0 ? 1.15 : 0.85;
      const targetSleep = clamp(dna.avgSleepHours, 7.5, 9.75) + clamp((s.sleepDebtHours ?? 0) * 0.2, 0, 0.6);
      const overSleepMult = s.sleepCurrentBlockHours > targetSleep + 0.5 ? 0.3 : 1.0;
      s.energy = clamp(s.energy + 2.35 * homeostaticBonus * overSleepMult, 0, 100);
      s.resistance = clamp(s.resistance - 2.6, 0, 100);
      s.craving = clamp(s.craving - 1.4, 0, 100);
      // Sleep resets acute sadness / anger back up toward baseline mood!
      if (s.mood < baselineMood) {
        s.mood = Math.min(baselineMood, s.mood + 2.4);
      }
      s.sleepCurrentBlockHours += 0.25;
      s.sleepTodayHours += 0.25;
      s.hoursAwake = 0;
      s.ticksSinceWake = 0;
      if (s.sleepCurrentBlockHours <= targetSleep + 0.15) {
        reward += 0.16;
      } else {
        reward -= 0.22;
      }
      break;
    }

    case ActionId.WORK_DEEP: {
      s.energy = clamp(s.energy - 1.95, 0, 100);
      const willCost = (isSwitch ? 3.5 * transitionMult : 2.1) * (s.cnsComa ? 1.35 : 1.0);
      const { overdraft } = drainWillpower(s, willCost, config);
      const runFactor = 1 + Math.max(0, s.consecutiveSameAction - 3) * 0.24;
      s.resistance = clamp(s.resistance + 3.1 * runFactor * sleepStressMult * vuln, 0, 100);
      s.craving = clamp(s.craving + 1.3 * vuln, 0, 100);

      const remainingWork = Math.max(0, config.dailyWorkTargetHours - s.workTodayHours);
      workGained = Math.min(0.25 * focusEff, remainingWork);
      s.workTodayHours = Math.min(config.dailyWorkTargetHours, s.workTodayHours + workGained);

      reward += workGained * 5.0 - overdraft * 0.16;
      break;
    }

    case ActionId.WORK_SHALLOW: {
      // Familiar routine work fits inside a ~30% CNS-Coma morning tank (~8 will for 3.0h) so the agent can pay bills & heal Coma
      s.energy = clamp(s.energy - 1.55, 0, 100);
      const willCost = (isSwitch ? 1.05 * transitionMult : 0.52) * (s.cnsComa ? 1.1 : 1.0);
      const { overdraft } = drainWillpower(s, willCost, config);
      s.resistance = clamp(s.resistance + 1.85 * sleepStressMult * vuln, 0, 100);
      s.craving = clamp(s.craving + 1.1 * vuln, 0, 100);

      const remainingWork = Math.max(0, config.dailyWorkTargetHours - s.workTodayHours);
      workGained = Math.min(0.25 * 0.85 * clamp(focusEff + 0.1, 0.3, 1.05), remainingWork);
      s.workTodayHours = Math.min(config.dailyWorkTargetHours, s.workTodayHours + workGained);

      reward += workGained * 4.7 - overdraft * 0.16;
      break;
    }

    case ActionId.PRACTICE_DEEP: {
      s.energy = clamp(s.energy - 1.9, 0, 100);
      const warmupFactor = s.pulseWarmupTicks > 0 ? 1 - config.pulseWarmupDiscount : 1.0;
      const dailySweetSpot = clamp(1.1 + s.habit * 2.5 - s.dopamineHabit * 0.55, 0.55, 3.7);
      const satLoad = 1 + Math.max(0, s.practiceTodayHours - dailySweetSpot) * 1.45;
      const entryCost = isSwitch ? 5.6 * transitionMult * warmupFactor : 3.8;
      const willCost = entryCost * habitDiscount * dopamineDrag * moodDrag * satLoad;
      const { overdraft } = drainWillpower(s, willCost, config);

      const streakPush = Math.pow(1.18, Math.min(10, s.consecutiveSameAction));
      const resGain = 3.9 * streakPush * habitDiscount * dopamineDrag * moodDrag * satLoad * sleepStressMult * vuln * warmupFactor;
      s.resistance = clamp(s.resistance + resGain, 0, 100);
      s.craving = clamp(s.craving + 1.9 * habitDiscount * dopamineDrag * satLoad * vuln, 0, 100);

      // Forcing practice while angry/overdrafted worsens mood; deep mastery practice slowly lifts mood toward mastery ceiling
      if (overdraft > 0 || s.mood < 25) {
        s.mood = clamp(s.mood - (overdraft * 0.45 + 0.8), 0, moodCeiling);
      } else if (s.habit > 0.45 && s.dopamineHabit < 0.25) {
        s.mood = clamp(s.mood + 0.45 * s.habit, 0, moodCeiling);
      }

      practiceGained = 0.25 * focusEff;
      s.practiceTodayHours += practiceGained;
      s.totalPracticeHours += practiceGained;

      reward += practiceGained * 6.5;
      reward -= overdraft * (s.cnsComa ? 0.65 : 0.28);
      break;
    }

    case ActionId.PULSE_WORK: {
      // 10s practice / 20s shallow work piggyback — strictly capped by remaining daily work!
      s.energy = clamp(s.energy - 1.65, 0, 100);
      const pulseDrag = 1 + s.dopamineHabit * 0.22;
      const pulseHabitEase = 1 + clamp(s.habit, 0, 1) * 0.35;
      const willCost =
        (((isSwitch ? 1.45 * transitionMult : 0.72) * config.pulseWillCostFactor) / pulseHabitEase + 0.2) *
        pulseDrag;
      const { overdraft } = drainWillpower(s, willCost, config);

      const habituationStress = s.pulseFreshness < 0.35 ? 2.1 : 1.0;
      s.resistance = clamp(
        s.resistance + (1.55 * habituationStress * pulseDrag * sleepStressMult * vuln) / pulseHabitEase,
        0,
        100
      );
      s.craving = clamp(s.craving + 1.05 * vuln, 0, 100);

      const remainingWork = Math.max(0, config.dailyWorkTargetHours - s.workTodayHours);
      const rawWork = 0.25 * config.pulseWorkRate * clamp(focusEff + 0.1, 0.35, 1.05);
      workGained = Math.min(rawWork, remainingWork);
      const workRatio = rawWork > 0.0001 ? workGained / rawWork : 0;

      const effFresh = s.pulseFreshness;
      const detoxFactor = 0.7 + 0.3 * (1 - s.dopamineHabit);
      practiceGained =
        0.25 * config.pulsePracticeRate * effFresh * detoxFactor * clamp(focusEff + 0.15, 0.35, 1.1) * workRatio;

      s.workTodayHours = Math.min(config.dailyWorkTargetHours, s.workTodayHours + workGained);
      s.practiceTodayHours += practiceGained;
      s.totalPracticeHours += practiceGained;
      s.pulseFreshness = clamp(s.pulseFreshness - config.pulseHabituationDecay, 0.15, 1.0);
      if (workGained > 0.001) {
        s.pulseWarmupTicks = 3; // Next 45m gets -30% entry friction into deep practice
      }

      reward += workGained * 4.6 + practiceGained * 6.4 - overdraft * 0.2;
      break;
    }

    case ActionId.PULSE_CHORES: {
      s.energy = clamp(s.energy - 0.65, 0, 100);
      const { overdraft } = drainWillpower(s, 0.95, config);
      s.resistance = clamp(s.resistance + 0.65, 0, 100);
      s.craving = clamp(s.craving - 0.4, 0, 100);

      // Multitask meal + chores fills satiety (+32%/15m -> 30m meal lifts ~35% -> ~99%) & queues delayed energy
      s.satiety = clamp(s.satiety + 32, 0, 100);
      s.digestionEnergyBuffer = clamp(s.digestionEnergyBuffer + 5.0, 0, 16);
      if (isSwitch) {
        s.digestionDelayTicks = 1; // 15-min onset delay before digestion restores energy
        s.mealsToday++;
      }

      choresGained = 0.25 * 0.9;
      practiceGained = 0.25 * 0.22 * s.pulseFreshness;
      s.choresTodayHours += choresGained;
      s.practiceTodayHours += practiceGained;
      s.totalPracticeHours += practiceGained;
      s.pulseFreshness = clamp(s.pulseFreshness - config.pulseHabituationDecay * 0.85, 0.15, 1.0);
      s.pulseWarmupTicks = Math.max(s.pulseWarmupTicks, 2);

      if (prevSatiety <= 55) {
        reward += prevSatiety < 35 ? 1.0 : 0.7;
      }
      if (s.choresTodayHours <= config.dailyChoresTargetHours + 0.5) {
        reward += choresGained * 2.4;
      }
      reward += practiceGained * 6.0;
      reward -= overdraft * 0.16;
      break;
    }

    case ActionId.CHORES: {
      s.energy = clamp(s.energy - 0.45, 0, 100);
      s.resistance = clamp(s.resistance - 2.8, 0, 100);
      s.craving = clamp(s.craving - 1.5, 0, 100);
      s.mood = clamp(s.mood + (s.mood < 20 ? 1.8 : 1.0), 0, moodCeiling);
      s.choresDebt = clamp(s.choresDebt - 6, 0, 100);

      // Calm full meal fills satiety (+38%/15m -> 30m meal hits 100%) and queues delayed digestion energy
      s.satiety = clamp(s.satiety + 38, 0, 100);
      s.digestionEnergyBuffer = clamp(s.digestionEnergyBuffer + 6.0, 0, 12.5);
      if (isSwitch) {
        s.digestionDelayTicks = 1; // 15-min onset delay before digestion restores energy
        s.mealsToday++;
      }

      choresGained = 0.25;
      s.choresTodayHours += choresGained;
      if (prevSatiety <= 55) {
        reward += prevSatiety < 35 ? 1.25 : 0.85;
      }
      if (s.choresTodayHours <= config.dailyChoresTargetHours + 0.5) {
        reward += choresGained * 2.6;
      } else if (prevSatiety > 55) {
        reward -= 0.15;
      }
      break;
    }

    case ActionId.CLEAN_REST: {
      // Walk, tea, quiet music, massage — clears resistance/craving, settles post-catharsis mood, and heals CNS;
      // does NOT endlessly refill the daily willpower tank (only tiny relief up to 30% of cap)
      s.energy = clamp(s.energy - 1.15, 0, 100);
      const debtBlock = s.obligationDebt > 50 ? 0.45 : 1.0;
      const restCeiling = s.dailyWillCap * 0.3;
      if (s.dailyWill < restCeiling) {
        s.dailyWill = Math.min(restCeiling, s.dailyWill + 0.45 * debtBlock);
      }
      s.resistance = clamp(s.resistance - 11.0, 0, 100);
      s.craving = clamp(s.craving - 6.4, 0, 100);
      s.burnout = clamp(s.burnout - 1.1, 0, 100);
      s.macroWill = clamp(s.macroWill + 0.35 * debtBlock, 0, 100);
      const moodRecovery = s.mood < 20 ? 3.2 : s.mood < baselineMood ? 1.7 : 0.45;
      s.mood = clamp(s.mood + moodRecovery * debtBlock, 0, moodCeiling);
      if (s.cnsComa && s.macroWill >= config.comaExitThreshold) {
        s.cnsComa = false;
      }
      reward += 0.06;
      break;
    }

    case ActionId.CHEAP_DOPAMINE: {
      // YouTube / Games: does NOT restore willpower; triggers First Chip Effect, emotional hangover & reinforces addiction!
      s.energy = clamp(s.energy - 1.25, 0, 100);
      s.dopamineTodayHours += 0.25;
      s.resistance = clamp(s.resistance - 4.0, 0, 100);
      s.mood = clamp(s.mood - 1.2, 0, moodCeiling);
      if (isSwitch) {
        s.craving = clamp(s.craving + config.firstChipCravingSpike * 0.75, 0, 100);
      } else {
        s.craving = clamp(s.craving + 4.5, 0, 100);
      }
      // Voluntary cheap dopamine risks trapping the pawn into a binge
      if (!inBreak && rng() < 0.28 * vuln) {
        s.breakType = 'MINOR';
        s.breakTicksRemaining = 2 + Math.floor(rng() * 3);
        s.breaksToday++;
        s.totalBreaks++;
      }
      reward -= 0.45;
      break;
    }

    case ActionId.DHYANA: {
      // Pre-sleep Dhyana (30m min – 1.0h max, strictly neutral: preserves exact starting mood, energy & willpower tank with zero negative side effects)
      s.dhyanaBreakthroughTicks = 0;
      const prevDhyana = s.dhyanaTodayHours ?? 0;
      const nextDhyana = prevDhyana + 0.25;
      s.dhyanaTodayHours = nextDhyana;

      practiceGained = 0.25 * 0.35;
      s.practiceTodayHours += practiceGained;
      s.totalPracticeHours += practiceGained;

      const minDhyana = clamp(config.dailyDhyanaTargetHours ?? 0.5, 0.5, 1.0);
      if (prevDhyana < minDhyana - 0.001) {
        reward += 0.25 * 5.2 + practiceGained * 4.0;
      } else if (prevDhyana < 1.0 - 0.001) {
        reward += 0.25 * 2.4 + practiceGained * 3.5;
      }
      break;
    }
  }

  // Continuous fractional habit growth on every 15-min slot of practice (100% habit at 1,700h = +0.0147% per 0.25h)
  if (practiceGained > 0) {
    const habitFullHours = Math.max(100, config.habitFullHours ?? 1700);
    const masteryCeiling = computeHabitFromPracticeHours(s.totalPracticeHours, config);
    const baseDelta = practiceGained / habitFullHours;
    const dopaMod = 1 - s.dopamineHabit * 0.15;
    // If rusty from missed weeks (s.habit < masteryCeiling), active practice gently warms back up toward cumulative hours
    const rustWarmup =
      s.habit < masteryCeiling
        ? (masteryCeiling - s.habit) * 0.04 * clamp(practiceGained / 0.25, 0.1, 1.5)
        : 0;
    const upperBound = Math.max(s.habit, masteryCeiling);
    s.habit = clamp(Math.min(upperBound, s.habit + baseDelta * dopaMod + rustWarmup), 0, 1);
  }

  // Record in today's 96-slot timeline
  s.todaySchedule[s.tickInDay] = effectiveAction;
  s.todayBreakFlags[s.tickInDay] = inBreak || breakTriggered !== 'NONE';

  // Penalty for triggering a new mental break
  if (breakTriggered === 'MINOR') reward -= 1.6;
  if (breakTriggered === 'MAJOR') reward -= 4.2;
  if (breakTriggered === 'EXTREME') reward -= 8.0;

  // Track awake span, wake-relative slot count & perform biological wake-up recharge upon completing monolithic sleep!
  if (effectiveAction !== ActionId.SLEEP) {
    s.hoursAwake = clamp(s.hoursAwake + 0.25, 0, 30);
    s.ticksSinceWake = (s.ticksSinceWake ?? 0) + 1;
    s.awakeHoursToday = (s.awakeHoursToday ?? 0) + 0.25;
    if (s.sleepCurrentBlockHours > 0) {
      const finishedSleepHours = s.sleepCurrentBlockHours;
      const targetSleep = clamp(dna.avgSleepHours, 7.5, 9.75);
      s.sleepCurrentBlockHours = 0;
      s.ticksSinceWake = 1;
      if (finishedSleepHours >= 2.5) {
        s.sleepLastNightHours = finishedSleepHours;
        s.rollingSleepHours = clamp(
          (s.rollingSleepHours ?? targetSleep) * 0.78 + finishedSleepHours * 0.22,
          4,
          12
        );
        s.sleepDebtHours = clamp(
          (s.sleepDebtHours ?? 0) * 0.72 + (targetSleep - finishedSleepHours),
          0,
          10
        );
      }
      // Morning Prefrontal, Hormonal & Macro-CNS Reset happens UPON WAKING from monolithic sleep (>=6.5h),
      // completely independent of what wall-clock hour (07:00, 13:25, 19:30) the user woke up!
      if (finishedSleepHours >= 6.5) {
        if (finishedSleepHours >= 7.0 && s.overdraftToday < 5.0) {
          // Graded CNS recovery per restful wake-sleep cycle (full +6% at 0 overdraft, tapers smoothly to 0 at 5.0 overdraft)
          const calmFactor = clamp(1 - s.overdraftToday / 5.0, 0.2, 1.0);
          const prevMacro = s.macroWill;
          const heal = (s.cnsComa ? 6.2 : 5.0) * calmFactor;
          s.macroWill = clamp(s.macroWill + heal, 0, 100);
          s.burnout = clamp(s.burnout - 5.5 * calmFactor, 0, 100);
          if (s.cnsComa) {
            reward += (s.macroWill - prevMacro) * 0.55;
          }
        } else if (s.overdraftToday > 5.0) {
          reward -= s.overdraftToday * (s.cnsComa ? 0.45 : 0.25);
        }

        if (s.macroWill < config.comaEnterThreshold) {
          s.cnsComa = true;
        } else if (s.cnsComa && s.macroWill >= config.comaExitThreshold) {
          s.cnsComa = false;
          reward += 8.0;
        }

        // Reset wake-cycle overdraft counter at the start of the newly recharged wake episode
        s.overdraftToday = 0;

        s.dailyWillCap = computeDailyWillCap(
          s.habit,
          s.cnsComa,
          s.sleepLastNightHours,
          s.burnout,
          config,
          s.dopamineHabit,
          s.macroWill
        );
        s.dailyWill = s.dailyWillCap;
        s.resistance = clamp(s.resistance * 0.25, 0, 100);
        s.craving = clamp(
          s.craving * 0.45 + 6 + s.dopamineHabit * 28 + (s.cnsComa ? 14 : 0),
          0,
          100
        );
        const wakeBaseMood = computeBaselineMood(s.habit, s.dopamineHabit, s.cnsComa);
        const wakeMoodCap = computeMoodCeiling(
          s.habit,
          s.dopamineHabit,
          s.totalPracticeHours,
          config.goalHours
        );
        s.mood = clamp(
          s.mood * 0.25 + wakeBaseMood * 0.75 + (s.breaksToday === 0 ? 1.5 : -2.5),
          10,
          wakeMoodCap
        );
        // Hepatic morning glycogen keeps waking satiety ~67-70% -> Meal #1 naturally unlocks ~1.5h after waking
        s.satiety = clamp(Math.max(s.satiety, 67), 65, 71);
      }
    }
  }

  s.lastAction = effectiveAction;
  s.tickInDay++;

  // End-of-day calendar rollover (every 96 ticks = 24 hours at 00:00 midnight)
  let dayEnded = false;
  if (s.tickInDay >= TICKS_PER_DAY) {
    dayEnded = true;
    s.tickInDay = 0;
    const wasDayOne = s.day === 1;
    const dayAwakeSpan = s.awakeHoursToday ?? 14;
    s.day++;

    // Update sleepLastNightHours & sleepDebtHours if an all-nighter occurred
    const sleepTicksToday = s.todaySchedule.filter((a) => a === ActionId.SLEEP).length;
    if (!wasDayOne && s.hoursAwake >= 22.0 && sleepTicksToday === 0 && effectiveAction !== ActionId.SLEEP) {
      s.sleepLastNightHours = 0;
      s.sleepDebtHours = clamp((s.sleepDebtHours ?? 0) + 6.0, 0, 10);
      s.rollingSleepHours = clamp((s.rollingSleepHours ?? 8.5) * 0.78, 3, 12);
    }

    // Pro-rate Day-1 quotas if simulation started late in the calendar day (supports shifted 24h wake schedules!)
    const dayOneScale = wasDayOne ? clamp(dayAwakeSpan / 11.0, 0, 1) : 1.0;

    // 1. Work obligation check (Anti-Cheat #3 — strict daily work target, e.g. 3.0h)
    const effectiveWorkTarget = config.dailyWorkTargetHours * dayOneScale;
    const workShortfall = Math.max(0, effectiveWorkTarget - s.workTodayHours);
    if (workShortfall > 0.15) {
      s.obligationDebt = clamp(s.obligationDebt + workShortfall * 18, 0, 100);
      reward -= workShortfall * 4.0;
    } else if (!wasDayOne || dayOneScale >= 0.5) {
      s.obligationDebt = clamp(s.obligationDebt - 22, 0, 100);
      reward += 3.5 * dayOneScale;
    }

    // 2. Chores / Food / Groceries check (pro-rated on Day 1 for arbitrary wake hours)
    const effectiveChoresTarget = wasDayOne
      ? Math.min(config.dailyChoresTargetHours * dayOneScale, 1.0)
      : config.dailyChoresTargetHours;
    const choresShortfall = Math.max(0, effectiveChoresTarget - s.choresTodayHours);
    if (choresShortfall > 0.35) {
      s.choresDebt = clamp(s.choresDebt + choresShortfall * 15, 0, 100);
      reward -= choresShortfall * 1.6;
    } else if (!wasDayOne || dayOneScale >= 0.5) {
      s.choresDebt = clamp(s.choresDebt - 18, 0, 100);
      reward += 1.0 * dayOneScale;
    }

    // 3. Sleep hygiene aligned to user's calibrated baseline (~8.5–10.0h for 9.1h CSV norm + debt recovery)
    const minHealthySleep = clamp(dna.avgSleepHours - 0.85, 7.25, 8.5);
    const maxHealthySleep = clamp(dna.avgSleepHours + 0.85, 9.0, 10.5);
    if (s.sleepLastNightHours < minHealthySleep) {
      s.burnout = clamp(s.burnout + (minHealthySleep - s.sleepLastNightHours) * 4.5, 0, 100);
      reward -= (minHealthySleep - s.sleepLastNightHours) * 2.3;
    } else if (s.sleepLastNightHours >= minHealthySleep + 0.25 && s.sleepLastNightHours <= maxHealthySleep) {
      reward += 2.5;
    }

    // 4. Adaptive daily practice norm & streak tracking (habit itself grows continuously per practiced hour toward 1,700h!)
    const adaptiveDailyNorm = s.cnsComa
      ? 0.4
      : clamp(0.65 + s.habit * 1.8 - s.dopamineHabit * 0.25, 0.45, 2.5);
    const masteryCeiling = computeHabitFromPracticeHours(s.totalPracticeHours, config);
    if (s.practiceTodayHours >= adaptiveDailyNorm) {
      s.streakDays++;
      s.bestStreakDays = Math.max(s.bestStreakDays, s.streakDays);
      // Earn streak shield every 7 clean days (max 3)
      if (s.streakDays % 7 === 0 && s.streakShields < 3) {
        s.streakShields++;
      }
      reward += 2.2 + Math.min(2.5, s.streakDays * 0.12);
    } else if (s.practiceTodayHours >= 0.3 && s.streakShields > 0) {
      // Streak Shield absorbs a light day without losing streak
      s.streakShields--;
    } else {
      s.streakDays = 0;
      if (s.practiceTodayHours < 0.15) {
        // Gentle rust on zero-practice days, never erasing deep cumulative mastery below 75% of earned hours
        const decay = 1 - Math.pow(0.5, 1 / Math.max(14, config.habitHalfLifeDays * 3));
        s.habit = clamp(Math.max(masteryCeiling * 0.75, s.habit * (1 - decay)), 0, 1);
      }
    }

    // 4b. YouTube / Cheap Dopamine Habit Detox (takes ~35 clean days to wean off from 88% -> <5%)
    if (s.dopamineTodayHours <= 0.01) {
      const prevDopa = s.dopamineHabit;
      s.dopamineHabit = clamp(s.dopamineHabit - 0.024, 0, 1);
      if (prevDopa > 0.05) {
        reward += prevDopa * 2.2; // reward investing clean days into breaking YouTube addiction
      }
    } else if (s.dopamineTodayHours <= 0.75) {
      s.dopamineHabit = clamp(s.dopamineHabit - 0.008, 0, 1);
    } else {
      // Heavy YouTube binge reinforces the addiction back upward
      s.dopamineHabit = clamp(s.dopamineHabit + (s.dopamineTodayHours - 0.75) * 0.022, 0, 1);
      reward -= (s.dopamineTodayHours - 0.75) * 0.8;
    }

    // 4c. Daily Dhyana minimum hygiene (30–60m/day cleanses samskaras and accelerates long-term baseline calm)
    const effectiveDhyanaMin = clamp(config.dailyDhyanaTargetHours ?? 0.5, 0, 1.5) * dayOneScale;
    const dhyanaDone = s.dhyanaTodayHours ?? 0;
    if (effectiveDhyanaMin >= 0.15) {
      if (dhyanaDone >= effectiveDhyanaMin - 0.01) {
        reward += 1.4 * dayOneScale;
        s.dopamineHabit = clamp(s.dopamineHabit - 0.004 * dayOneScale, 0, 1);
      } else if (!s.cnsComa && dayOneScale >= 0.6) {
        reward -= (effectiveDhyanaMin - dhyanaDone) * 2.2;
      }
    }

    // 5. Coma threshold check at calendar rollover (actual Macro_Will sleep healing & overdraft reset happen upon waking from monolithic sleep!)
    if (s.macroWill < config.comaEnterThreshold) {
      s.cnsComa = true;
      reward -= 5.0;
    } else if (s.cnsComa && s.macroWill >= config.comaExitThreshold) {
      s.cnsComa = false;
      reward += 8.0;
    }

    // Update dailyWillCap ceiling (note: actual dailyWill prefrontal tank refills upon waking from monolithic sleep!)
    s.dailyWillCap = computeDailyWillCap(
      s.habit,
      s.cnsComa,
      s.sleepLastNightHours,
      s.burnout,
      config,
      s.dopamineHabit,
      s.macroWill
    );
    s.dailyWill = Math.min(s.dailyWill, s.dailyWillCap);
    if (s.sleepLastNightHours < 7.0) {
      const nextMoodCap = computeMoodCeiling(s.habit, s.dopamineHabit, s.totalPracticeHours, config.goalHours);
      s.mood = clamp(s.mood - (7.0 - s.sleepLastNightHours) * 4.0, 0, nextMoodCap);
    }

    // Update rolling multi-day history (7-day EMA of practice & clean zero-binge/low-overdraft days)
    const wasCleanDay = s.breaksToday === 0 && s.dopamineTodayHours <= 0.25 && s.overdraftToday <= 2.5 ? 1 : 0;
    s.rollingPracticeHours = clamp((s.rollingPracticeHours ?? 0.4) * 0.78 + s.practiceTodayHours * 0.22, 0, 8);
    s.rollingCleanDayRatio = clamp((s.rollingCleanDayRatio ?? 0.5) * 0.78 + wasCleanDay * 0.22, 0, 1);

    // Reset daily calendar accumulators (satiety, digestionEnergyBuffer, hoursAwake, overdraftToday & rolling history carry over across midnight until sleep!)
    s.workTodayHours = 0;
    s.practiceTodayHours = 0;
    s.dhyanaTodayHours = 0;
    s.dhyanaBreakthroughTicks = 0;
    s.choresTodayHours = 0;
    s.dopamineTodayHours = 0;
    s.sleepTodayHours = 0;
    s.awakeHoursToday = 0;
    s.mealsToday = 0;
    s.breaksToday = 0;
    if (mutateInPlace) {
      s.todaySchedule.fill(null);
      s.todayBreakFlags.fill(false);
    } else {
      s.todaySchedule = new Array<ActionId | null>(TICKS_PER_DAY).fill(null);
      s.todayBreakFlags = new Array<boolean>(TICKS_PER_DAY).fill(false);
    }
  }

  const done = s.totalPracticeHours >= config.goalHours;
  return {
    state: s,
    reward,
    done,
    effectiveAction,
    breakTriggered,
    focusEfficiency: focusEff,
    practiceGained,
    workGained,
    choresGained,
    dayEnded,
  };
}

/**
 * Replays the user's real November AI Commissar daily hours through our Dual-Tank hydraulics
 * to prove how the 10.11–12.11 heroic blitz breached the Macro Willpower tank (<20% CNS Coma).
 */
export interface NovemberHydraulicsPoint {
  date: string;
  actualHours: number;
  dailyCapHours: number;
  macroWillPct: number;
  cnsComa: boolean;
  phase: 'warmup' | 'blitz' | 'fumes' | 'coma';
  adaptivePulseHours: number;
}

export function simulateNovemberHydraulics(config: PhysicsConfig): NovemberHydraulicsPoint[] {
  // Starts from 100% full Macro Willpower tank on Nov 02 (matches user's real motivation tank curve!)
  let macroWill = 100;
  let cnsComa = false;
  let habit = 0.08;
  let dopamineHabit = 0.88;

  // Compare against an adaptive detox-first + 10s/20s pulse strategy over the same 28 days
  let adaptiveMacro = 100;
  let adaptiveHabit = 0.08;
  let adaptiveDopa = 0.88;

  return NOVEMBER_COMMISSAR_DATA.map((d) => {
    const safeDailyPracticeHours = cnsComa
      ? 0.35
      : (config.baseWillpowerCap / 38) * (1.25 - dopamineHabit * 0.45 + habit * 1.4);
    const overdraftHours = Math.max(0, d.actualHours - safeDailyPracticeHours);

    if (overdraftHours > 0) {
      macroWill = clamp(macroWill - overdraftHours * 13.5 * (config.overdraftMultiplier / 2.2), 0, 100);
    } else if (d.actualHours <= 0.3) {
      macroWill = clamp(macroWill + 4.0, 0, 100);
    } else {
      macroWill = clamp(macroWill + 1.8, 0, 100);
      habit = clamp(habit + 0.01, 0, 1);
      dopamineHabit = clamp(dopamineHabit - 0.01, 0.2, 1);
    }

    if (macroWill < config.comaEnterThreshold) cnsComa = true;
    else if (cnsComa && macroWill >= config.comaExitThreshold) cnsComa = false;

    // Adaptive strategy spends the first weeks gently detoxing YouTube while staying inside daily cap
    const pulseBonus = config.enablePulseActions ? config.pulsePracticeRate * (1.5 + (1 - adaptiveDopa) * 0.8) : 0;
    const adaptiveDaily = Number(
      Math.min(
        3.8,
        (config.baseWillpowerCap / 38) * (0.95 - adaptiveDopa * 0.3 + adaptiveHabit * 1.6) + pulseBonus
      ).toFixed(2)
    );
    adaptiveDopa = clamp(adaptiveDopa - 0.024, 0, 1);
    adaptiveHabit = clamp(adaptiveHabit + 0.016, 0, 1);
    adaptiveMacro = clamp(adaptiveMacro - 0.15, 86, 100);

    return {
      date: d.date,
      actualHours: d.actualHours,
      dailyCapHours: Number(safeDailyPracticeHours.toFixed(2)),
      macroWillPct: Number(macroWill.toFixed(1)),
      cnsComa,
      phase: d.phase,
      adaptivePulseHours: adaptiveDaily,
    };
  });
}
