import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { calibrateFromSttCsv, classifyActivity } from './csvParser';
import {
  computeBaselineMood,
  computeDailyWillCap,
  computeFocusEfficiency,
  computeHabitFromPracticeHours,
  computeMoodCeiling,
  computePracticeEaseFactor,
  computeRestedDailyWillCap,
  createInitialState,
  createRng,
  encodeObservation,
  getActionMask,
  simulateNovemberHydraulics,
  stepEnvironment,
} from './lifeEnv';
import { ActionId, DEFAULT_PHYSICS_CONFIG, NUM_ACTIONS, OBS_DIM, TICKS_PER_DAY } from './types';
import { MaskablePPOAgent, validateSerializedModel } from '../rl/ppo';
import { PRETRAINED_CHECKPOINTS } from '../rl/pretrainedModels';

test('CSV sanitizer cleans micro-glitches, 34h forgotten sleep, and 43.8h retroactive meditation', () => {
  const csvPath = path.resolve(
    process.cwd(),
    'public/assets/aistudio/stt_records_20261129_220715_7e48f6c4.csv'
  );
  const csvText = fs.readFileSync(csvPath, 'utf-8');
  const dna = calibrateFromSttCsv(csvText, 'stt_records_20261129_220715.csv');

  assert.ok(dna.totalRawRows > 500, 'Expected full CSV rows');
  assert.ok(dna.keptRows > 400, 'Expected valid cleaned records');
  assert.ok(dna.retroactivePracticeHours > 40, 'Should detect 43.8h retroactive meditation block');
  assert.ok(
    dna.cleanedAnomalies.some((a) => a.reason === 'forgotten_timer' && a.durationMinutes > 1800),
    'Should detect 34h forgotten sleep timer'
  );
  assert.equal(dna.vulnerabilityByHour.length, 24);
  const peakTrap = dna.vulnerabilityByHour.reduce(
    (best, v, h) => (v > best.v ? { h, v } : best),
    { h: 0, v: -1 }
  );
  assert.ok(
    peakTrap.h >= 21 || peakTrap.h <= 4,
    `Smoothed peakTrapHour must land in late-night pre-sleep window (21:00–04:00, never 05:00–12:00 asleep hours), got ${peakTrap.h}:00`
  );
  assert.equal(dna.preferredSleepStartHour, 4, 'Night-owl circular mean bedtime from CSV must be ~04:00');
  assert.ok(dna.avgSleepHours >= 8.8 && dna.avgSleepHours <= 9.5, `Expected CSV mean sleep ~9.1h, got ${dna.avgSleepHours}h`);
  assert.ok(dna.piggybackOverlapCount > 10, 'Should detect real simultaneous practice overlaps');
  assert.ok(dna.medianMealGapHours >= 3.5 && dna.medianMealGapHours <= 6.0, `Expected CSV meal gap ~4.5h, got ${dna.medianMealGapHours}`);
  assert.ok(dna.medianAwakeSpanHours >= 12.5 && dna.medianAwakeSpanHours <= 16.5, `Expected CSV awake span ~14.2h, got ${dna.medianAwakeSpanHours}`);
  assert.equal(classifyActivity('своя игра'), 'WORK_DEEP');
  assert.equal(classifyActivity('игры'), 'CHEAP_DOPAMINE');
});

test('Day-1 real depleted CNS reserve (12%) starts in CNS Coma and caps morning small tank at ~30% of normal', () => {
  const day1 = createInitialState(DEFAULT_PHYSICS_CONFIG);
  assert.equal(day1.macroWill, 12);
  assert.equal(day1.cnsComa, true);
  assert.equal(day1.dopamineHabit, 0.88);

  const restedCap = computeRestedDailyWillCap(day1.habit, DEFAULT_PHYSICS_CONFIG, day1.dopamineHabit);
  const ratio = day1.dailyWillCap / restedCap;
  assert.ok(ratio >= 0.25 && ratio <= 0.36, `Expected morning small tank ~30% of rested cap, got ${(ratio * 100).toFixed(1)}%`);

  // Smooth coupling: recovering macroWill from 12% -> 50% -> 100% steadily lifts morning small willpower cap
  const capComa = computeDailyWillCap(0.08, true, 8.5, 42, DEFAULT_PHYSICS_CONFIG, 0.88, 12);
  const capMid = computeDailyWillCap(0.08, false, 8.5, 15, DEFAULT_PHYSICS_CONFIG, 0.88, 50);
  const capFull = computeDailyWillCap(0.08, false, 8.5, 8, DEFAULT_PHYSICS_CONFIG, 0.88, 100);
  assert.ok(capComa < capMid && capMid < capFull, 'Morning dailyWillCap must increase smoothly with macroWill');

  // Unclipped 100% and Auto-DB modes: zero artificial 30% cut, scaling cleanly only when DB derives autoMorningCapRatio
  const restedRef = computeRestedDailyWillCap(0.08, DEFAULT_PHYSICS_CONFIG, 0.88);
  const unclippedCap = computeDailyWillCap(
    0.08,
    false,
    9.0,
    0,
    { ...DEFAULT_PHYSICS_CONFIG, morningCapMode: 'unclipped_100' },
    0.88,
    12
  );
  assert.ok(
    Math.abs(unclippedCap - restedRef) < 1.5,
    `unclipped_100 must preserve ~100% of rested morning tank without 30% coma cut (got ${unclippedCap} vs ${restedRef})`
  );

  const autoDefaultCap = computeDailyWillCap(
    0.08,
    false,
    9.0,
    0,
    { ...DEFAULT_PHYSICS_CONFIG, morningCapMode: 'auto_db', autoMorningCapRatio: 1.0 },
    0.88,
    12
  );
  const autoCalibrated60Cap = computeDailyWillCap(
    0.08,
    false,
    9.0,
    0,
    { ...DEFAULT_PHYSICS_CONFIG, morningCapMode: 'auto_db', autoMorningCapRatio: 0.6 },
    0.88,
    12
  );
  assert.equal(autoDefaultCap, unclippedCap);
  assert.ok(
    Math.abs(autoCalibrated60Cap / autoDefaultCap - 0.6) < 0.04,
    'auto_db must scale morning ceiling proportionally to DB-derived autoMorningCapRatio'
  );
});

test('Emotional state (mood): acute anger/sadness penalizes practice, sleep resets toward baseline, ecstasy unlocks only with mastery', () => {
  const dna = calibrateFromSttCsv('');
  const rng = createRng(42);

  // Day-1 ceiling prevents reaching ecstasy (90-100%) on Day 1
  const day1Ceiling = computeMoodCeiling(0.08, 0.88, 34.82, 2000);
  assert.ok(day1Ceiling < 65, `Day-1 mood ceiling should stay well below ecstasy, got ${day1Ceiling}`);

  // 2000h mastery + strong habit + detoxed YouTube unlocks ecstasy ceiling near 100%
  const masterCeiling = computeMoodCeiling(0.95, 0.02, 2000, 2000);
  assert.ok(masterCeiling >= 95, `2000h mastery should unlock ecstasy ceiling, got ${masterCeiling}`);

  // Sad/angry mood (<30) slashes PRACTICE_DEEP focus efficiency and raises resistance buildup
  const calmState = createInitialState(DEFAULT_PHYSICS_CONFIG, { initialMacroWill: 85, initialMood: 45 });
  const angryState = createInitialState(DEFAULT_PHYSICS_CONFIG, { initialMacroWill: 85, initialMood: 12 });
  const effCalm = computeFocusEfficiency(calmState, ActionId.PRACTICE_DEEP, DEFAULT_PHYSICS_CONFIG);
  const effAngry = computeFocusEfficiency(angryState, ActionId.PRACTICE_DEEP, DEFAULT_PHYSICS_CONFIG);
  assert.ok(effAngry < effCalm * 0.75, 'Acute anger/sadness must heavily reduce practice efficiency');

  const resCalm = stepEnvironment(calmState, ActionId.PRACTICE_DEEP, DEFAULT_PHYSICS_CONFIG, dna, createRng(5));
  const resAngry = stepEnvironment(angryState, ActionId.PRACTICE_DEEP, DEFAULT_PHYSICS_CONFIG, dna, createRng(5));
  assert.ok(resAngry.state.resistance > resCalm.state.resistance, 'Forcing practice while angry/sad must spike resistance');

  // SLEEP resets acute low mood back up toward baseline
  const tiredAngry = { ...angryState, energy: 30, mood: 12 };
  const afterSleep = stepEnvironment(tiredAngry, ActionId.SLEEP, DEFAULT_PHYSICS_CONFIG, dna, rng);
  const baseline = computeBaselineMood(tiredAngry.habit, tiredAngry.dopamineHabit, tiredAngry.cnsComa);
  assert.ok(afterSleep.state.mood > 12 && afterSleep.state.mood <= baseline, 'Sleep must pull low mood back toward baseline');
});

test('Dual Willpower Tank overdraft drains Macro_Will and enforces CNS Coma hysteresis (20% enter / 45% exit)', () => {
  const dna = calibrateFromSttCsv('');
  const rng = createRng(10);
  let state = createInitialState(DEFAULT_PHYSICS_CONFIG, { initialMacroWill: 22 });
  state.dailyWill = 0;
  state.macroWill = 22;
  state.cnsComa = false;

  // Pushing deep practice at 0 dailyWill should trigger overdraft -> Macro_Will drops < 20% -> CNS Coma
  const res1 = stepEnvironment(state, ActionId.PRACTICE_DEEP, DEFAULT_PHYSICS_CONFIG, dna, rng);
  assert.ok(res1.state.macroWill < 22, 'Overdraft should drain Macro_Will');

  // Force coma entry check
  let comaState = { ...res1.state, dailyWill: 0, macroWill: 19, cnsComa: true, resistance: 0, craving: 0 };
  // Recovering to 25% must NOT clear CNS Coma (hysteresis exit is 45%)
  comaState.macroWill = 25;
  const resStillComa = stepEnvironment(comaState, ActionId.CLEAN_REST, DEFAULT_PHYSICS_CONFIG, dna, rng);
  assert.equal(resStillComa.state.cnsComa, true, 'Coma must stay active between 20% and 45%');

  // Crossing 45% via Clean Rest MUST clear CNS Coma
  const nearExit = { ...comaState, macroWill: 44.8, cnsComa: true };
  const resExited = stepEnvironment(nearExit, ActionId.CLEAN_REST, DEFAULT_PHYSICS_CONFIG, dna, rng);
  assert.equal(resExited.state.cnsComa, false, 'Coma must clear once Macro_Will >= 45%');
});

test('Anti-cheat physics: sleepless zombie & startup friction & 10s/20s pulse habituation', () => {
  const dna = calibrateFromSttCsv('');
  const rng = createRng(77);
  const rested = createInitialState(DEFAULT_PHYSICS_CONFIG, { initialMacroWill: 90, initialMood: 45 });
  rested.sleepLastNightHours = 8.5;
  const zombie = { ...rested, sleepLastNightHours: 3.5 };

  const effRested = computeFocusEfficiency(rested, ActionId.PRACTICE_DEEP, DEFAULT_PHYSICS_CONFIG);
  const effZombie = computeFocusEfficiency(zombie, ActionId.PRACTICE_DEEP, DEFAULT_PHYSICS_CONFIG);
  assert.ok(effZombie < effRested * 0.6, 'Sleep deprivation must slash focus efficiency');

  // First slot has startup friction; second consecutive slot enters flow peak
  const flowState = { ...rested, lastAction: ActionId.PRACTICE_DEEP, consecutiveSameAction: 2 };
  const effFlow = computeFocusEfficiency(flowState, ActionId.PRACTICE_DEEP, DEFAULT_PHYSICS_CONFIG);
  assert.ok(effFlow > effRested, 'Consecutive slots 2-4 must beat slot 1 startup friction');

  // Pulse work earns both work and practice while decaying pulseFreshness
  const pRes = stepEnvironment(rested, ActionId.PULSE_WORK, DEFAULT_PHYSICS_CONFIG, dna, rng);
  assert.ok(pRes.workGained > 0 && pRes.practiceGained > 0, 'Pulse 10s/20s must award dual credit');
  assert.ok(pRes.state.pulseFreshness < 1.0, 'Continuous pulse must decay freshness');
  assert.ok(pRes.state.pulseWarmupTicks > 0, 'Pulse must grant deep practice warm-up discount');
});

test('November AI Commissar replay enters CNS Coma after 10.11–12.11 blitz', () => {
  const points = simulateNovemberHydraulics(DEFAULT_PHYSICS_CONFIG);
  assert.equal(points.length, 28);
  assert.equal(points[0].cnsComa, false);
  assert.ok(
    points.slice(12).some((p) => p.cnsComa),
    'November replay must enter CNS coma after the 3-day heroic blitz'
  );
});

test('MaskablePPO observation dim (30), action mask, one gradient update, and JSON serialization roundtrip', () => {
  const dna = calibrateFromSttCsv('');
  const state = createInitialState(DEFAULT_PHYSICS_CONFIG);
  const obs = encodeObservation(state, DEFAULT_PHYSICS_CONFIG, dna);
  assert.equal(obs.length, OBS_DIM);
  assert.equal(OBS_DIM, 30);

  const mask = getActionMask(state, DEFAULT_PHYSICS_CONFIG, dna);
  assert.equal(mask.length, NUM_ACTIONS);
  assert.ok(mask.some(Boolean));

  const agent = new MaskablePPOAgent(32, 99);
  const rng = createRng(99);
  const pt = agent.trainOneUpdate(DEFAULT_PHYSICS_CONFIG, dna, rng, {
    rolloutSteps: 128,
    ppoEpochs: 2,
    miniBatchSize: 32,
    learningRate: 0.003,
    gamma: 0.98,
    gaeLambda: 0.95,
    clipEps: 0.2,
    entropyCoef: 0.02,
  });
  assert.equal(pt.update, 1);
  assert.ok(Number.isFinite(pt.meanReward));

  const serialized = agent.toSerializedModel('Test Model');
  const check = validateSerializedModel(serialized);
  assert.equal(check.ok, true);
  if (check.ok) {
    const restored = MaskablePPOAgent.fromSerializedModel(check.model);
    const eval1 = agent.evaluate(state, DEFAULT_PHYSICS_CONFIG, dna, createRng(1), true);
    const eval2 = restored.evaluate(state, DEFAULT_PHYSICS_CONFIG, dna, createRng(1), true);
    assert.equal(eval1.action, eval2.action);
  }
});

test('Strict daily work cap: work never exceeds 3.0h and all work actions are masked once quota is reached', () => {
  const dna = calibrateFromSttCsv('');
  const rng = createRng(55);
  let state = createInitialState(DEFAULT_PHYSICS_CONFIG, { initialMacroWill: 85 });
  state.workTodayHours = 2.9;

  // One final slot of WORK_DEEP should clamp cleanly at 3.0h
  const res = stepEnvironment(state, ActionId.WORK_DEEP, DEFAULT_PHYSICS_CONFIG, dna, rng);
  assert.ok(res.state.workTodayHours <= DEFAULT_PHYSICS_CONFIG.dailyWorkTargetHours + 1e-9);
  assert.equal(Number(res.state.workTodayHours.toFixed(2)), 3.0);

  // Once at 3.0h, all three work actions must be strictly masked off
  const mask = getActionMask(res.state, DEFAULT_PHYSICS_CONFIG);
  assert.equal(mask[ActionId.WORK_DEEP], false, 'WORK_DEEP must be masked at 3.0h');
  assert.equal(mask[ActionId.WORK_SHALLOW], false, 'WORK_SHALLOW must be masked at 3.0h');
  assert.equal(mask[ActionId.PULSE_WORK], false, 'PULSE_WORK must be masked at 3.0h');

  // Even if PULSE_WORK is forcefully invoked after 3.0h, zero work and zero piggyback practice are awarded
  const forced = stepEnvironment(res.state, ActionId.PULSE_WORK, DEFAULT_PHYSICS_CONFIG, dna, rng);
  assert.equal(forced.workGained, 0);
  assert.equal(forced.practiceGained, 0);
  assert.equal(Number(forced.state.workTodayHours.toFixed(2)), 3.0);
});

test('YouTube habit suppresses Day-1 willpower, decays on clean detox days, and rises on binges', () => {
  const dna = calibrateFromSttCsv('');
  const hooked = createInitialState(DEFAULT_PHYSICS_CONFIG, { initialHabit: 0.08, initialDopamineHabit: 0.88, initialMacroWill: 100 });
  const detoxed = createInitialState(DEFAULT_PHYSICS_CONFIG, { initialHabit: 0.08, initialDopamineHabit: 0.05, initialMacroWill: 100 });

  assert.equal(hooked.macroWill, 100, 'Explicit 100% macro tank works when passed');
  assert.ok(hooked.dailyWillCap < detoxed.dailyWillCap, 'Strong YouTube habit must suppress morning willpower cap');
  assert.ok(hooked.craving > detoxed.craving, 'Strong YouTube habit must raise morning craving floor');

  // Simulate 1 clean day (end-of-day rollover with 0 YouTube) -> dopamineHabit decays
  const rng = createRng(12);
  let cleanState = { ...hooked, tickInDay: 95, dopamineTodayHours: 0, sleepLastNightHours: 8.5 };
  const afterClean = stepEnvironment(cleanState, ActionId.CLEAN_REST, DEFAULT_PHYSICS_CONFIG, dna, rng);
  assert.ok(afterClean.dayEnded);
  assert.ok(afterClean.state.dopamineHabit < hooked.dopamineHabit, 'Clean day must reduce YouTube habit');

  // Simulate 1 binge day (3h YouTube) -> dopamineHabit increases
  let bingeState = { ...hooked, tickInDay: 95, dopamineTodayHours: 3.0, sleepLastNightHours: 8.5 };
  const afterBinge = stepEnvironment(bingeState, ActionId.CHEAP_DOPAMINE, DEFAULT_PHYSICS_CONFIG, dna, rng);
  assert.ok(afterBinge.dayEnded);
  assert.ok(afterBinge.state.dopamineHabit > hooked.dopamineHabit, 'Heavy YouTube binge must reinforce addiction');

  // Anti-cheat: SLEEP cannot farm dailyWill mid-day and is masked once sleepCurrentBlockHours >= maxSleepBlock
  const tired = { ...hooked, energy: 30, dailyWill: 4, sleepTodayHours: 2.0, hoursAwake: 14.5 };
  const afterSleepTick = stepEnvironment(tired, ActionId.SLEEP, DEFAULT_PHYSICS_CONFIG, dna, rng);
  assert.equal(afterSleepTick.state.dailyWill, 4, 'Sleep tick must not farm dailyWill mid-day');
  const overslept = {
    ...hooked,
    lastAction: ActionId.SLEEP,
    sleepCurrentBlockHours: 10.25,
    energy: 95,
    hoursAwake: 0,
  };
  assert.equal(getActionMask(overslept, DEFAULT_PHYSICS_CONFIG, dna)[ActionId.SLEEP], false, 'Sleep must be masked past biological block cap');
});

test('Biological hunger scale: eating locked when satiety > 50%, unlocks <= 50%, and restores energy with digestion delay', () => {
  const dna = calibrateFromSttCsv('');
  const rng = createRng(101);

  // When full (satiety = 70%), CHORES and PULSE_CHORES must be strictly masked off
  const fullState = createInitialState(DEFAULT_PHYSICS_CONFIG, { initialSatiety: 70, initialMacroWill: 80 });
  const fullMask = getActionMask(fullState, DEFAULT_PHYSICS_CONFIG, dna);
  assert.equal(fullMask[ActionId.CHORES], false, 'Cannot start eating when satiety > 50%');
  assert.equal(fullMask[ActionId.PULSE_CHORES], false, 'Cannot start pulse-eating when satiety > 50%');

  // When hungry (satiety = 44%), eating unlocks!
  const hungryState = {
    ...createInitialState(DEFAULT_PHYSICS_CONFIG, { initialSatiety: 44, initialMacroWill: 80 }),
    energy: 50,
    lastAction: ActionId.CLEAN_REST,
  };
  const hungryMask = getActionMask(hungryState, DEFAULT_PHYSICS_CONFIG, dna);
  assert.equal(hungryMask[ActionId.CHORES], true, 'Eating must unlock when satiety <= 50%');
  assert.equal(hungryMask[ActionId.PULSE_CHORES], true, 'Pulse-eating must unlock when satiety <= 50%');

  // Tick 0 (eating): satiety jumps, digestion buffer queues up, energy does NOT jump immediately!
  const eat1 = stepEnvironment(hungryState, ActionId.CHORES, DEFAULT_PHYSICS_CONFIG, dna, rng);
  assert.ok(eat1.state.satiety > 75, 'Eating must increase satiety');
  assert.ok(eat1.state.digestionEnergyBuffer >= 6, 'Eating must queue delayed digestion energy');
  assert.equal(eat1.state.digestionDelayTicks, 1, 'Eating must have 15-min digestion onset delay');
  assert.ok(eat1.state.energy <= hungryState.energy, 'Energy must NOT jump instantaneously on the eating tick');

  // Meal completion inertia: after tick 1 (satiety ~82% < 88%), pawn completes realistic 30m meal (tick 2)
  const midMealMask = getActionMask(eat1.state, DEFAULT_PHYSICS_CONFIG, dna);
  assert.equal(midMealMask[ActionId.CHORES], true, 'Meal completion inertia must allow finishing tick 2 of a 30m meal');
  assert.equal(midMealMask[ActionId.PRACTICE_DEEP], false, 'Meal completion inertia prevents walking away mid-meal');

  const eat2 = stepEnvironment(eat1.state, ActionId.CHORES, DEFAULT_PHYSICS_CONFIG, dna, rng);
  assert.equal(Math.round(eat2.state.satiety), 100, '30-min meal must fill satiety to 100%');
  assert.equal(getActionMask(eat2.state, DEFAULT_PHYSICS_CONFIG, dna)[ActionId.CHORES], false, 'Full 100% satiety must lock eating');

  // Tick 1 after finishing meal (CLEAN_REST): digestion releases delayed energy smoothly upward!
  const wait1 = stepEnvironment(eat2.state, ActionId.CLEAN_REST, DEFAULT_PHYSICS_CONFIG, dna, rng);
  const wait2 = stepEnvironment(wait1.state, ActionId.CLEAN_REST, DEFAULT_PHYSICS_CONFIG, dna, rng);
  const wait3 = stepEnvironment(wait2.state, ActionId.CLEAN_REST, DEFAULT_PHYSICS_CONFIG, dna, rng);
  assert.ok(wait3.state.energy > eat2.state.energy + 3.0, 'Post-meal digestion must restore energy 30-60m after eating');

  // Hard biological hunger force (satiety <= 18% while awake): forces eating (ZERO starving to 0%!)
  const starving = { ...hungryState, satiety: 17 };
  const starveMask = getActionMask(starving, DEFAULT_PHYSICS_CONFIG, dna);
  assert.equal(starveMask[ActionId.PRACTICE_DEEP], false, 'Hard hunger <=18% must block PRACTICE_DEEP');
  assert.equal(starveMask[ActionId.CLEAN_REST], false, 'Hard hunger <=18% must block CLEAN_REST until fed');
  assert.equal(starveMask[ActionId.CHORES], true, 'Hard hunger <=18% must force eating');
});

test('Dynamic schedule-invariant sleep rails: wake-relative homeostatic gate, sleepDebtHours adaptation, and monolithic ~9h core', () => {
  const dna = calibrateFromSttCsv('');

  // 1. Mid-sleep at 8.5h (< minSleepCore 9.0h): must STILL hold monolithic SLEEP regardless of wall-clock hour
  const midSleep = {
    ...createInitialState(DEFAULT_PHYSICS_CONFIG, { initialMacroWill: 80, startHour: 11 }),
    lastAction: ActionId.SLEEP,
    sleepCurrentBlockHours: 8.5,
    energy: 86,
  };
  const midMask = getActionMask(midSleep, DEFAULT_PHYSICS_CONFIG, dna);
  assert.equal(midMask[ActionId.SLEEP], true);
  assert.equal(midMask[ActionId.PRACTICE_DEEP], false, 'Monolithic sleep inertia must hold SLEEP until ~9.0h core');

  // 2. Early in wake cycle (hoursAwake = 7.5h, energy = 58%): SLEEP is locked even at 04:00 AM if user woke at 20:30!
  const earlyWakeAt4Am = {
    ...createInitialState(DEFAULT_PHYSICS_CONFIG, { initialMacroWill: 80, initialHoursAwake: 7.5, startHour: 4 }),
    lastAction: ActionId.CLEAN_REST,
    energy: 58,
  };
  assert.equal(
    getActionMask(earlyWakeAt4Am, DEFAULT_PHYSICS_CONFIG, dna)[ActionId.SLEEP],
    false,
    'Dynamic gate must NOT force or allow sleep at 04:00 AM if user only woke 7.5h ago'
  );

  // 3. Full awake span (hoursAwake = 14.5h) unlocks SLEEP at ANY shifted wall-clock hour (04:00, 21:30, or 10:00!)
  for (const shiftedBedHour of [4, 21.5, 10]) {
    const readyToSleep = {
      ...createInitialState(DEFAULT_PHYSICS_CONFIG, {
        initialMacroWill: 80,
        initialHoursAwake: 14.5,
        startHour: shiftedBedHour,
      }),
      lastAction: ActionId.CLEAN_REST,
      energy: 42,
    };
    assert.equal(
      getActionMask(readyToSleep, DEFAULT_PHYSICS_CONFIG, dna)[ActionId.SLEEP],
      true,
      `14.5h awake must unlock SLEEP at shifted bedtime hour ${shiftedBedHour}`
    );
  }

  // 4. Rolling multi-day sleep debt (sleepDebtHours = 4.0h) unlocks recovery sleep earlier (~13.25h awake)
  const debtTired = {
    ...createInitialState(DEFAULT_PHYSICS_CONFIG, {
      initialMacroWill: 80,
      initialHoursAwake: 13.25,
      initialSleepDebtHours: 4.0,
      startHour: 15,
    }),
    lastAction: ActionId.CLEAN_REST,
    energy: 44,
  };
  assert.equal(
    getActionMask(debtTired, DEFAULT_PHYSICS_CONFIG, dna)[ActionId.SLEEP],
    true,
    'Accumulated sleepDebtHours must dynamically unlock earlier recovery sleep'
  );

  // 5. Hard awake ceiling (>=17.0h) forces SLEEP regardless of wall-clock hour
  const exhaustedAwake = {
    ...earlyWakeAt4Am,
    hoursAwake: 17.25,
  };
  const ceilingMask = getActionMask(exhaustedAwake, DEFAULT_PHYSICS_CONFIG, dna);
  assert.equal(ceilingMask[ActionId.SLEEP], true, 'Hard awake ceiling must force SLEEP');
  assert.equal(ceilingMask[ActionId.PRACTICE_DEEP], false);
});

test('206y pretrained PPO 14-day schedule-invariance audit: succeeds across CSV Night-Owl (13:25), Morning (07:00), and Evening (19:30) wake schedules', () => {
  const csvPath = path.resolve(
    process.cwd(),
    'public/assets/aistudio/stt_records_20261129_220715_7e48f6c4.csv'
  );
  const dna = calibrateFromSttCsv(fs.readFileSync(csvPath, 'utf-8'), 'stt_records_20261129_220715.csv');
  const cfg = { ...DEFAULT_PHYSICS_CONFIG, dailyChoresTargetHours: dna.dailyChoresHours };
  const agent = MaskablePPOAgent.fromSerializedModel(PRETRAINED_CHECKPOINTS.master);

  const schedules = [
    { name: 'CSV Night-Owl (13:25 wake)', wakeHour: (dna.preferredSleepStartHour + dna.avgSleepHours) % 24 },
    { name: 'Shifted Morning (07:00 wake)', wakeHour: 7.0 },
    { name: 'Shifted Evening (19:30 wake)', wakeHour: 19.5 },
  ];

  for (const sched of schedules) {
    const rng = createRng(2026);
    const bedHour = ((sched.wakeHour - dna.avgSleepHours) % 24 + 24) % 24;
    let st = createInitialState(cfg, {
      initialDopamineHabit: dna.initialDopamineHabit,
      initialMacroWill: 12,
      initialHoursAwake: 0,
      initialSatiety: 69,
      startHour: sched.wakeHour,
      preFillMorningSleep: {
        bedHour,
        sleepHours: dna.avgSleepHours,
      },
    });

    const sleepBlocks: { bedHour: number; wakeHour: number; durH: number }[] = [];
    let curSleepBedTick = -1;
    let curSleepTicks = 0;
    let lastWakeGlobalTick = st.tickInDay;
    let mealsSinceWake = 0;
    let lastMealStartGlobalTick = -999;

    for (let d = 1; d <= 14; d++) {
      let dayMeals = 0;
      let dayWork = 0;
      let minSat = 100;

      while (true) {
        const tickBefore = st.tickInDay;
        const globalTick = (st.day - 1) * TICKS_PER_DAY + st.tickInDay;
        const prevAct = st.lastAction;
        const prevSat = st.satiety;
        const a = agent.evaluate(st, cfg, dna, rng, false).action;

        if (a === ActionId.SLEEP && prevAct !== ActionId.SLEEP) {
          curSleepBedTick = tickBefore;
          curSleepTicks = 1;
        } else if (a === ActionId.SLEEP && prevAct === ActionId.SLEEP) {
          curSleepTicks++;
        } else if (a !== ActionId.SLEEP && prevAct === ActionId.SLEEP && curSleepTicks > 0) {
          sleepBlocks.push({
            bedHour: curSleepBedTick * 0.25,
            wakeHour: tickBefore * 0.25,
            durH: curSleepTicks * 0.25,
          });
          curSleepTicks = 0;
          lastWakeGlobalTick = globalTick;
          mealsSinceWake = 0;
        }

        const isMeal = a === ActionId.CHORES || a === ActionId.PULSE_CHORES;
        const wasMeal = prevAct === ActionId.CHORES || prevAct === ActionId.PULSE_CHORES;
        if (isMeal && !wasMeal) {
          dayMeals++;
          mealsSinceWake++;
          assert.ok(
            prevSat <= 50.01,
            `${sched.name} Day ${d}: meal started above 50% satiety (${prevSat.toFixed(1)}%)`
          );
          if (mealsSinceWake === 1) {
            const wakeDelayH = (globalTick - lastWakeGlobalTick) * 0.25;
            assert.ok(
              wakeDelayH >= 1.0 && wakeDelayH <= 3.5,
              `${sched.name} Day ${d}: first meal after wake must be ~1.5h post-wake (got ${wakeDelayH.toFixed(2)}h)`
            );
          }
          if (lastMealStartGlobalTick >= 0) {
            const gapHours = (globalTick - lastMealStartGlobalTick) * 0.25;
            assert.ok(gapHours >= 3.5, `${sched.name} Day ${d}: inter-meal gap too short (${gapHours}h)`);
          }
          lastMealStartGlobalTick = globalTick;
        }

        const res = stepEnvironment(st, a, cfg, dna, rng);
        dayWork += res.workGained;
        minSat = Math.min(minSat, res.state.satiety);
        st = res.state;
        if (res.dayEnded) break;
      }

      assert.ok(
        dayWork <= cfg.dailyWorkTargetHours + 1e-6,
        `${sched.name} Day ${d}: work exceeded 3.0h cap (${dayWork})`
      );
      assert.ok(minSat >= 18, `${sched.name} Day ${d}: agent starved down to ${minSat.toFixed(1)}%`);
      if (d >= 2) {
        assert.ok(
          dayMeals >= 2 && dayMeals <= 4,
          `${sched.name} Day ${d}: expected 2–4 meals/day, got ${dayMeals}`
        );
      }
    }

    assert.ok(
      sleepBlocks.length >= 12,
      `${sched.name}: expected >=12 monolithic sleep blocks in 14 days, got ${sleepBlocks.length}`
    );
    for (let i = 0; i < sleepBlocks.length; i++) {
      const sb = sleepBlocks[i];
      assert.ok(
        sb.durH >= 8.75 && sb.durH <= 10.25,
        `${sched.name} Night #${i + 1}: sleep duration must match ~9.1h monolithic CSV core, got ${sb.durH.toFixed(2)}h`
      );
    }
    assert.ok(
      st.macroWill > 20,
      `${sched.name}: expected macroWill recovery above Day-1 12% coma after 14 days, got ${st.macroWill.toFixed(1)}%`
    );
    assert.ok(
      st.totalPracticeHours > 42,
      `${sched.name}: expected steady practice gain above 34.82h baseline, got ${st.totalPracticeHours.toFixed(1)}h`
    );
  }
});

test('1,700-hour practice habit curve & continuous 3.0x ease factor: fractional % per slot, ~15.5% at 263h, 1.50x at 25%, 3.00x at 1,700h', () => {
  const dna = calibrateFromSttCsv('');
  const cfg = DEFAULT_PHYSICS_CONFIG;

  // 1. Exact cumulative hour milestones (1,700h = 100%, NEVER 98% at 263h!)
  const day1 = createInitialState(cfg); // 34.82h default
  assert.ok(
    Math.abs(day1.habit - 34.82 / 1700) < 1e-6,
    `Day-1 34.82h habit must be ~2.05% (0.02048), got ${(day1.habit * 100).toFixed(2)}%`
  );

  const h263 = computeHabitFromPracticeHours(263, cfg);
  assert.ok(
    h263 > 0.15 && h263 < 0.16,
    `At 263h, habit must be ~15.47% (never 98%), got ${(h263 * 100).toFixed(2)}%`
  );
  assert.equal(computeHabitFromPracticeHours(425, cfg), 0.25, '425h must equal 25.00% habit');
  assert.equal(computeHabitFromPracticeHours(850, cfg), 0.5, '850h must equal 50.00% habit');
  assert.equal(computeHabitFromPracticeHours(1700, cfg), 1.0, '1,700h must reach 100.00% habit');
  assert.equal(computeHabitFromPracticeHours(2000, cfg), 1.0, '2,000h clamps cleanly at 100.00% habit');

  // 2. Smooth continuous ease factor on every fraction of a percent (0% -> 1.00x, 25% -> 1.50x, 50% -> 2.00x, 100% -> 3.00x)
  assert.equal(computePracticeEaseFactor(0.0, cfg), 1.0);
  assert.equal(computePracticeEaseFactor(0.25, cfg), 1.5);
  assert.equal(computePracticeEaseFactor(0.5, cfg), 2.0);
  assert.equal(computePracticeEaseFactor(1.0, cfg), 3.0);

  // Strict monotonicity across every 0.1% step (0.001)
  for (let p = 0; p < 1000; p++) {
    const e1 = computePracticeEaseFactor(p / 1000, cfg);
    const e2 = computePracticeEaseFactor((p + 1) / 1000, cfg);
    assert.ok(e2 > e1, `Ease must strictly increase at every 0.1% fraction (step ${p})`);
  }

  // 3. Every single 15-min slot of practice grows habit smoothly by gradual fractions of a percent without midnight jumps
  let slotState = createInitialState(cfg, {
    initialPracticeHours: 420,
    initialDopamineHabit: 0.05,
    initialMacroWill: 90,
    initialMood: 50,
  });
  const habitBeforeSlot = slotState.habit;
  const afterOneSlot = stepEnvironment(slotState, ActionId.PRACTICE_DEEP, cfg, dna, createRng(7));
  const deltaPct = (afterOneSlot.state.habit - habitBeforeSlot) * 100;
  assert.ok(
    deltaPct > 0.005 && deltaPct < 0.03,
    `Single 15m practice slot must add a gradual fraction of a percent (~0.01-0.015%), got +${deltaPct.toFixed(4)}%`
  );

  // End-of-day rollover must NOT add artificial +2.2% habit jumps!
  const endOfDayState = {
    ...afterOneSlot.state,
    tickInDay: 95,
    practiceTodayHours: 2.5,
    workTodayHours: 3.0,
    choresTodayHours: 1.75,
    sleepLastNightHours: 9.0,
  };
  const habitBeforeMidnight = endOfDayState.habit;
  const afterMidnight = stepEnvironment(endOfDayState, ActionId.CLEAN_REST, cfg, dna, createRng(8));
  assert.equal(afterMidnight.dayEnded, true);
  assert.equal(
    afterMidnight.state.habit,
    habitBeforeMidnight,
    'Midnight rollover must not inflate habit beyond practiced hours / 1,700h'
  );

  // 4. Direct physics verification: 100% habit (1,700h) makes PRACTICE_DEEP 3.0x easier in willpower & resistance than 0% habit!
  const baseClean = {
    ...createInitialState(cfg, {
      initialHabit: 0,
      initialPracticeHours: 0,
      initialDopamineHabit: 0,
      initialMacroWill: 95,
      initialMood: 50,
    }),
    dailyWill: 60,
    dailyWillCap: 60,
    resistance: 10,
    practiceTodayHours: 0,
    lastAction: ActionId.PRACTICE_DEEP,
    consecutiveSameAction: 1,
  };
  const masterClean = {
    ...baseClean,
    habit: 1.0,
    totalPracticeHours: 1700,
  };

  const stepZero = stepEnvironment(baseClean, ActionId.PRACTICE_DEEP, cfg, dna, createRng(11));
  const stepMaster = stepEnvironment(masterClean, ActionId.PRACTICE_DEEP, cfg, dna, createRng(11));

  const willSpentZero = 60 - stepZero.state.dailyWill;
  const willSpentMaster = 60 - stepMaster.state.dailyWill;
  const resGainZero = stepZero.state.resistance - 10;
  const resGainMaster = stepMaster.state.resistance - 10;

  assert.ok(
    Math.abs(willSpentZero / willSpentMaster - 3.0) < 1e-4,
    `At 100% habit (1,700h), willpower cost must be 3.0x lower (got ${(willSpentZero / willSpentMaster).toFixed(4)}x)`
  );
  assert.ok(
    Math.abs(resGainZero / resGainMaster - 3.0) < 1e-4,
    `At 100% habit (1,700h), resistance buildup must be 3.0x lower (got ${(resGainZero / resGainMaster).toFixed(4)}x)`
  );
});

test('Message 34 Neutral Pre-Sleep Dhyana (ActionId.DHYANA) & extraActionMask early work finish', () => {
  const dna = calibrateFromSttCsv('');
  const cfg = DEFAULT_PHYSICS_CONFIG;

  // 1. Blocked during normal daytime wakefulness (hoursAwake = 4.0h, energy = 75%)
  const daytimeState = {
    ...createInitialState(cfg, { initialMacroWill: 80, initialHoursAwake: 4.0, startHour: 17 }),
    energy: 75,
    satiety: 70,
    lastAction: ActionId.CLEAN_REST,
  };
  assert.equal(
    getActionMask(daytimeState, cfg, dna)[ActionId.DHYANA],
    false,
    'Dhyana must NOT be offered during alert daytime wakefulness'
  );
  assert.equal(
    getActionMask(
      { ...daytimeState, lastAction: ActionId.DHYANA, consecutiveSameAction: 0 },
      cfg,
      dna
    )[ActionId.DHYANA],
    false,
    'Draft lastAction = DHYANA with consecutiveSameAction = 0 must NOT trigger 30m inertia during daytime'
  );

  // 2. Unlocked when sleepy / pre-sleep (hoursAwake = 13.5h OR energy <= 40%)
  const preSleepState = {
    ...daytimeState,
    hoursAwake: 13.5,
    energy: 38,
    mood: 52.5,
    dailyWill: 24.5,
  };
  assert.equal(
    getActionMask(preSleepState, cfg, dna)[ActionId.DHYANA],
    true,
    'Dhyana must unlock in pre-sleep / sleepy state'
  );

  // 3. Always 100% neutral across seeds: exact starting mood, energy, and dailyWill preserved!
  for (let seed = 1; seed <= 30; seed++) {
    const res = stepEnvironment(preSleepState, ActionId.DHYANA, cfg, dna, createRng(seed));
    assert.equal(res.state.mood, preSleepState.mood, 'Dhyana must never drop or alter mood');
    assert.equal(res.state.energy, preSleepState.energy, 'Dhyana must preserve starting energy');
    assert.equal(res.state.dailyWill, preSleepState.dailyWill, 'Dhyana must preserve starting willpower');
    assert.equal(res.state.dhyanaTodayHours, 0.25);
  }

  // 4. 30-minute minimum inertia (after 1 slot = 0.25h < 0.5h, holds DHYANA for slot 2)
  const afterSlot1 = stepEnvironment(preSleepState, ActionId.DHYANA, cfg, dna, createRng(1)).state;
  const inertiaMask = getActionMask(afterSlot1, cfg, dna);
  assert.equal(inertiaMask[ActionId.DHYANA], true, 'Must continue Dhyana to complete 30m minimum');
  assert.equal(inertiaMask[ActionId.CLEAN_REST], false, 'Cannot abort Dhyana after 15m before 30m minimum');

  // After 2 slots (0.5h), user/agent can freely switch to SLEEP or continue up to 1.0h max
  const afterSlot2 = stepEnvironment(afterSlot1, ActionId.DHYANA, cfg, dna, createRng(2)).state;
  assert.equal(afterSlot2.dhyanaTodayHours, 0.5);
  const postMinMask = getActionMask(afterSlot2, cfg, dna);
  assert.equal(postMinMask[ActionId.DHYANA], true, 'Can continue Dhyana between 30m and 60m');
  assert.equal(postMinMask[ActionId.CLEAN_REST], true, '30m minimum satisfied');

  // 5. Hard 1.0h daily maximum cap
  const afterSlot3 = stepEnvironment(afterSlot2, ActionId.DHYANA, cfg, dna, createRng(3)).state;
  const afterSlot4 = stepEnvironment(afterSlot3, ActionId.DHYANA, cfg, dna, createRng(4)).state;
  assert.equal(afterSlot4.dhyanaTodayHours, 1.0);
  assert.equal(
    getActionMask(afterSlot4, cfg, dna)[ActionId.DHYANA],
    false,
    'Dhyana must be masked off once 1.0h daily maximum is reached'
  );

  // 6. extraActionMask cleanly suppresses work recommendations when user clicks "Закончил работу сегодня"
  const agent = MaskablePPOAgent.fromSerializedModel(PRETRAINED_CHECKPOINTS.master);
  const extraWorkMask = Array.from(
    { length: NUM_ACTIONS },
    (_, id) =>
      id !== ActionId.WORK_DEEP &&
      id !== ActionId.WORK_SHALLOW &&
      id !== ActionId.PULSE_WORK
  );
  const evalNoWork = agent.evaluate(daytimeState, cfg, dna, createRng(77), true, extraWorkMask);
  assert.notEqual(evalNoWork.action, ActionId.WORK_DEEP);
  assert.notEqual(evalNoWork.action, ActionId.WORK_SHALLOW);
  assert.notEqual(evalNoWork.action, ActionId.PULSE_WORK);
});
