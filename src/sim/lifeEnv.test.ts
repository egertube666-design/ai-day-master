import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { calibrateFromSttCsv, classifyActivity } from './csvParser';
import {
  computeFocusEfficiency,
  createInitialState,
  createRng,
  encodeObservation,
  getActionMask,
  simulateNovemberHydraulics,
  stepEnvironment,
} from './lifeEnv';
import { ActionId, DEFAULT_PHYSICS_CONFIG, NUM_ACTIONS, OBS_DIM } from './types';
import { MaskablePPOAgent, validateSerializedModel } from '../rl/ppo';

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
  assert.ok(dna.piggybackOverlapCount > 10, 'Should detect real simultaneous practice overlaps');
  assert.equal(classifyActivity('своя игра'), 'WORK_DEEP');
  assert.equal(classifyActivity('игры'), 'CHEAP_DOPAMINE');
});

test('Dual Willpower Tank overdraft drains Macro_Will and enforces CNS Coma hysteresis (20% enter / 45% exit)', () => {
  const dna = calibrateFromSttCsv('');
  const rng = createRng(10);
  let state = createInitialState(DEFAULT_PHYSICS_CONFIG);
  state.dailyWill = 0;
  state.macroWill = 22;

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
  const rested = createInitialState(DEFAULT_PHYSICS_CONFIG);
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

test('MaskablePPO observation dim, action mask, one gradient update, and JSON serialization roundtrip', () => {
  const dna = calibrateFromSttCsv('');
  const state = createInitialState(DEFAULT_PHYSICS_CONFIG);
  const obs = encodeObservation(state, DEFAULT_PHYSICS_CONFIG, dna);
  assert.equal(obs.length, OBS_DIM);

  const mask = getActionMask(state, DEFAULT_PHYSICS_CONFIG);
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
  let state = createInitialState(DEFAULT_PHYSICS_CONFIG);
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

  assert.equal(hooked.macroWill, 100, 'Day 1 starts from 100% motivation tank');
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

  // Anti-cheat: SLEEP cannot farm dailyWill mid-day and is masked once daily sleep >= 9.5h
  const tired = { ...hooked, energy: 30, dailyWill: 4, sleepTodayHours: 2.0 };
  const afterSleepTick = stepEnvironment(tired, ActionId.SLEEP, DEFAULT_PHYSICS_CONFIG, dna, rng);
  assert.equal(afterSleepTick.state.dailyWill, 4, 'Sleep tick must not farm dailyWill mid-day');
  const overslept = { ...hooked, energy: 30, sleepTodayHours: 9.5 };
  assert.equal(getActionMask(overslept, DEFAULT_PHYSICS_CONFIG)[ActionId.SLEEP], false, 'Sleep must be masked at >= 9.5h');
});


