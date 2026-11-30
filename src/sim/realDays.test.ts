import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ActionId, DEFAULT_PHYSICS_CONFIG } from './types';
import { buildFallbackDNA } from './csvParser';
import { calibratePhysicsFromCheckins } from './experiments';
import {
  applyBatchSlotsToDay,
  clearSlotsOnDay,
  computeRollingHistoryFromRealDays,
  createEmptyRealDay,
  extractCalibrationCheckinsFromRealDays,
  findMissedSlotIndices,
  getEffectiveDaySleepHours,
  isValidDateKey,
  reconstructRealDayStateAtSlot,
  shiftDateKey,
  slotIndexToHm,
  slotRangeToLabel,
  validateBatchSlotsPayload,
} from './realDays';

function checkGitIgnoreWithProjectRules(pathsToCheck: string[]): Record<string, boolean> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chronos-gitignore-test-'));
  try {
    execFileSync('git', ['init', '-q'], { cwd: tmpDir });
    fs.copyFileSync(path.resolve(process.cwd(), '.gitignore'), path.join(tmpDir, '.gitignore'));
    const result: Record<string, boolean> = {};
    for (const relPath of pathsToCheck) {
      try {
        execFileSync('git', ['check-ignore', '-q', relPath], { cwd: tmpDir, stdio: 'ignore' });
        result[relPath] = true;
      } catch (err: unknown) {
        const status = (err as { status?: number })?.status;
        if (status === 1) result[relPath] = false;
        else throw err;
      }
    }
    return result;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

test('Date keys, 15-min slot formatting, and batch payload validation block path traversal', () => {
  assert.equal(isValidDateKey('2026-11-29'), true);
  assert.equal(isValidDateKey('2026-02-29'), false);
  assert.equal(isValidDateKey('../etc/passwd'), false);
  assert.equal(isValidDateKey('2026-11-29/../../secret'), false);

  assert.equal(slotIndexToHm(0), '00:00');
  assert.equal(slotIndexToHm(52), '13:00');
  assert.equal(slotRangeToLabel([52, 53, 54, 55]), '13:00–14:00');
  assert.equal(shiftDateKey('2026-11-29', -1), '2026-11-28');

  const badTraversal = validateBatchSlotsPayload({
    dateKey: '../../etc/passwd',
    slotIndices: [0, 1],
    actionId: ActionId.SLEEP,
  });
  assert.equal(badTraversal.ok, false);

  const badSlot = validateBatchSlotsPayload({
    dateKey: '2026-11-29',
    slotIndices: [96],
    actionId: ActionId.SLEEP,
  });
  assert.equal(badSlot.ok, false);
});

test('Retroactive multi-slot batch write interpolates start->end Borg scores and computes daily stats', () => {
  let day = createEmptyRealDay('2026-11-29', '13:15');

  // Stamp 36 sleep slots (9.0h: 04:15..13:15 -> slots 17..52)
  const sleepSlots = Array.from({ length: 36 }, (_, i) => 17 + i);
  const sleepValidated = validateBatchSlotsPayload({
    dateKey: '2026-11-29',
    slotIndices: sleepSlots,
    actionId: ActionId.SLEEP,
    wakeTimeHm: '13:15',
  });
  assert.equal(sleepValidated.ok, true);
  if (!sleepValidated.ok) return;
  day = applyBatchSlotsToDay(day, sleepValidated.data);

  // Retroactively select 8 slots (2.0h) of PRACTICE_DEEP with start->end Borg (willpower 7.0 -> 3.0)
  const pracValidated = validateBatchSlotsPayload({
    dateKey: '2026-11-29',
    slotIndices: [56, 57, 58, 59, 60, 61, 62, 63],
    actionId: ActionId.PRACTICE_DEEP,
    source: 'retroactive',
    startBorg: { energyBorg: 7.5, dailyWillBorg: 7.0, burnBorg: 2.5, moodBorg: 5.5 },
    endBorg: { energyBorg: 5.0, dailyWillBorg: 3.0, burnBorg: 7.5, moodBorg: 4.5 },
  });
  assert.equal(pracValidated.ok, true);
  if (!pracValidated.ok) return;
  day = applyBatchSlotsToDay(day, pracValidated.data);

  assert.equal(day.stats.sleepHours, 9.0);
  assert.equal(day.stats.practiceHours, 2.0);
  assert.equal(day.stats.loggedSlots, 44);
  assert.equal(day.slots[56]?.dailyWillBorg, 7.0);
  assert.equal(day.slots[63]?.dailyWillBorg, 3.0);
  assert.equal(day.stats.cleanDay, true);

  // Retroactive Borg trajectory feeds directly into closed-loop physics calibration
  const extracted = extractCalibrationCheckinsFromRealDays([day]);
  assert.equal(extracted.length, 8);
  const cal = calibratePhysicsFromCheckins(extracted, 38, 28);
  assert.equal(cal.practicePairs, 7);
  assert.ok(cal.suggestedPatch.baseWillpowerCap !== undefined);

  // Clearing 2 slots updates stats cleanly
  const cleared = clearSlotsOnDay(day, [62, 63]);
  assert.equal(cleared.stats.practiceHours, 1.5);
});

test('Rolling 7-day real history tracks sleep debt and clean-day ratio for dynamic PPO input', () => {
  const d1 = applyBatchSlotsToDay(createEmptyRealDay('2026-11-27'), {
    dateKey: '2026-11-27',
    slotIndices: Array.from({ length: 28 }, (_, i) => i), // 7.0h sleep (2.1h short of 9.1h)
    actionId: ActionId.SLEEP,
    source: 'retroactive',
  });
  const d2 = applyBatchSlotsToDay(createEmptyRealDay('2026-11-28'), {
    dateKey: '2026-11-28',
    slotIndices: Array.from({ length: 30 }, (_, i) => i), // 7.5h sleep (1.6h short of 9.1h)
    actionId: ActionId.SLEEP,
    source: 'retroactive',
  });

  const rolling = computeRollingHistoryFromRealDays([d1, d2], 9.1);
  assert.equal(rolling.daysWithData, 2);
  assert.equal(rolling.rollingSleepHours7d, 7.25);
  assert.ok(rolling.rollingSleepDebtHours > 2.5, 'Short sleep days must accumulate positive sleep debt');
});

test('findMissedSlotIndices and reconstructRealDayStateAtSlot power missed-slot selection and 96-slot Colony scrubbing', () => {
  const dna = buildFallbackDNA();
  const cfg = { ...DEFAULT_PHYSICS_CONFIG, morningCapMode: 'auto_db' as const, autoMorningCapRatio: 1.0 };
  let day = createEmptyRealDay('2026-11-29', '13:00'); // wake slot = 52
  day = applyBatchSlotsToDay(day, {
    dateKey: '2026-11-29',
    slotIndices: [54, 55], // 13:30–14:00 logged as WORK_DEEP with subjective dailyWillBorg = 8.0 -> 7.0
    actionId: ActionId.WORK_DEEP,
    source: 'retroactive',
    startBorg: { energyBorg: 8.0, dailyWillBorg: 8.0, burnBorg: 2.5, moodBorg: 6.0 },
    endBorg: { energyBorg: 7.5, dailyWillBorg: 7.0, burnBorg: 3.5, moodBorg: 5.5 },
  });

  // Missed slots from wake (52 = 13:00) up to 14:30 (slot 58): should pick [52, 53, 56, 57, 58] skipping [54, 55]
  const missed = findMissedSlotIndices(day, '13:00', 58);
  assert.deepEqual(missed, [52, 53, 56, 57, 58]);

  const rolling = computeRollingHistoryFromRealDays([day], dna.avgSleepHours);
  const snapEarly = reconstructRealDayStateAtSlot(day, 52, cfg, dna, rolling);
  const snapWork = reconstructRealDayStateAtSlot(day, 55, cfg, dna, rolling);

  assert.equal(snapEarly.slotTimeHm, '13:00');
  assert.equal(snapEarly.state.workTodayHours, 0);
  assert.equal(snapEarly.state.cnsComa, false, 'Real-day mode must NOT clip morning tank to 30% CNS coma');

  assert.equal(snapWork.slotTimeHm, '13:45');
  assert.equal(snapWork.state.lastAction, ActionId.WORK_DEEP);
  assert.equal(snapWork.state.workTodayHours, 0.5);
  // Subjective 7.0/10 must represent 70% of full rested morning cap (not clipped to 30%!)
  const ratio = snapWork.state.dailyWill / snapWork.state.dailyWillCap;
  assert.ok(ratio >= 0.65 && ratio <= 0.75, `Expected ~70% subjective tank at 7.0/10, got ${(ratio * 100).toFixed(1)}%`);
});

test('.gitignore keeps data/real_days/ and data/experiments/ tracked for git push while ignoring dist/ and logs', () => {
  const res = checkGitIgnoreWithProjectRules([
    'data/real_days/2026-11-29.json',
    'data/real_days/daily_stats_index.json',
    'data/experiments/checkins.jsonl',
    'dist/index.html',
    'debug.log',
  ]);
  assert.equal(
    res['data/real_days/2026-11-29.json'],
    false,
    'data/real_days/*.json MUST NOT be ignored by .gitignore so user statistics push to git!'
  );
  assert.equal(
    res['data/real_days/daily_stats_index.json'],
    false,
    'data/real_days/daily_stats_index.json MUST NOT be ignored by .gitignore!'
  );
  assert.equal(
    res['data/experiments/checkins.jsonl'],
    false,
    'data/experiments/checkins.jsonl MUST NOT be ignored by .gitignore!'
  );
  assert.equal(res['dist/index.html'], true, 'dist/ build output must remain gitignored');
  assert.equal(res['debug.log'], true, '*.log files must remain gitignored');
});

test('Space-separated wakeTimeHm normalizes cleanly and sleepHoursOverride feeds rolling sleep debt & reconstruction', () => {
  const dna = buildFallbackDNA();
  const cfg = { ...DEFAULT_PHYSICS_CONFIG, morningCapMode: 'auto_db' as const, autoMorningCapRatio: 1.0 };

  const validated = validateBatchSlotsPayload({
    dateKey: '2026-11-30',
    slotIndices: [58], // 14:30
    actionId: ActionId.PULSE_WORK,
    wakeTimeHm: '14 30', // space instead of colon!
    sleepHoursOverride: 6.5, // 6h 30m slept without needing to paint sleep slots
  });
  assert.equal(validated.ok, true);
  if (!validated.ok) return;
  assert.equal(validated.data.wakeTimeHm, '14:30');
  assert.equal(validated.data.sleepHoursOverride, 6.5);

  const day = applyBatchSlotsToDay(createEmptyRealDay('2026-11-30'), validated.data);
  assert.equal(day.wakeTimeHm, '14:30');
  assert.equal(getEffectiveDaySleepHours(day), 6.5);

  const rolling = computeRollingHistoryFromRealDays([day], 9.1);
  assert.equal(rolling.rollingSleepHours7d, 6.5);
  assert.equal(rolling.rollingSleepDebtHours, 2.6);

  const snap = reconstructRealDayStateAtSlot(day, 58, cfg, dna, rolling);
  assert.equal(snap.state.sleepLastNightHours, 6.5);
  assert.equal(snap.state.sleepTodayHours, 6.5);
});


