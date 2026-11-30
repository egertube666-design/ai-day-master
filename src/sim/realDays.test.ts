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
  appendDayNoteToRecord,
  applyBatchSlotsToDay,
  clearSlotsOnDay,
  computeRollingHistoryFromRealDays,
  computeWakingOnionContext,
  createEmptyRealDay,
  extractCalibrationCheckinsFromRealDays,
  extractPersonalReplaySamplesFromRealDays,
  findMissedSlotIndices,
  getEffectiveDaySleepHours,
  interpolateRealDayBorgTrajectory,
  isValidDateKey,
  mergeRealDayRecords,
  normalizeDayNotesLog,
  reconstructRealDayStateAtSlot,
  removeDayNoteFromRecord,
  shiftDateKey,
  slotIndexToHm,
  slotRangeToLabel,
  validateBatchSlotsPayload,
} from './realDays';
import { createRng } from './lifeEnv';
import { MaskablePPOAgent } from '../rl/ppo';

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

test('Message 29: computeWakingOnionContext hides -15m onion marks on last sleep slot, first post-sleep slot, and initial day reading', () => {
  let day = createEmptyRealDay('2026-11-30', '14:26');
  // Stamp sleep slots 14..56 (03:30..14:15), plus a Borg reading on last sleep slot 56
  day = applyBatchSlotsToDay(day, {
    dateKey: '2026-11-30',
    slotIndices: Array.from({ length: 42 }, (_, i) => 14 + i),
    actionId: ActionId.SLEEP,
    source: 'retroactive',
    borgMode: 'none',
    wakeTimeHm: '14:26',
  });
  day = applyBatchSlotsToDay(day, {
    dateKey: '2026-11-30',
    slotIndices: [56], // last sleep slot 14:00–14:15
    actionId: ActionId.SLEEP,
    source: 'retroactive',
    startBorg: { energyBorg: 8.0, dailyWillBorg: 8.5, burnBorg: 1.0, moodBorg: 6.5 },
    endBorg: { energyBorg: 8.0, dailyWillBorg: 8.5, burnBorg: 1.0, moodBorg: 6.5 },
  });

  // 1. Editing last sleep slot 56 -> initial reading (no onion!)
  const ctxLastSleep = computeWakingOnionContext(day, [56], 56, '14:26', ActionId.SLEEP);
  assert.equal(ctxLastSleep.isInitialDayReading, true);
  assert.equal(ctxLastSleep.previousSlots.length, 0);

  // 2. First slot right after sleep (slot 57 = 14:15–14:30 or wake slot 57/58) -> initial reading (no onion!)
  const ctxFirstPostSleep = computeWakingOnionContext(day, [57], 57, '14:26', ActionId.PULSE_WORK);
  assert.equal(ctxFirstPostSleep.isInitialDayReading, true);
  assert.equal(ctxFirstPostSleep.previousSlots.length, 0);

  // 3. Log first waking slot 58 with Borg, then inspect slot 59 -> NOW onion appears!
  day = applyBatchSlotsToDay(day, {
    dateKey: '2026-11-30',
    slotIndices: [58],
    actionId: ActionId.PULSE_WORK,
    source: 'live',
    startBorg: { energyBorg: 7.5, dailyWillBorg: 8.0, burnBorg: 2.5, moodBorg: 6.0 },
    endBorg: { energyBorg: 7.5, dailyWillBorg: 8.0, burnBorg: 2.5, moodBorg: 6.0 },
  });
  const ctxSecondWaking = computeWakingOnionContext(day, [59], 59, '14:26', ActionId.PULSE_WORK);
  assert.equal(ctxSecondWaking.isInitialDayReading, false);
  assert.equal(ctxSecondWaking.previousSlots.length, 1);
  assert.equal(ctxSecondWaking.previousSlots[0].slot, 58);
});

test('Message 29 & 30: borgMode "none" skips Borg stats, "auto_end" interpolates from preceding anchor, and notesLog never overwrites earlier notes', () => {
  let day = createEmptyRealDay('2026-11-30', '14:26');

  // Anchor reading at slot 58 (dailyWill = 8.0) + Note #1
  day = applyBatchSlotsToDay(day, {
    dateKey: '2026-11-30',
    slotIndices: [58],
    actionId: ActionId.CHORES,
    source: 'live',
    dayNote: 'Позавтракал после пробуждения',
    startBorg: { energyBorg: 8.0, dailyWillBorg: 8.0, burnBorg: 1.5, moodBorg: 6.5 },
    endBorg: { energyBorg: 8.0, dailyWillBorg: 8.0, burnBorg: 1.5, moodBorg: 6.5 },
  });

  // Skip-Borg ("ХЗ / не знаю") on slots 59..60 + Note #2 -> nulls Borg so statistics are never polluted, keeps Note #1!
  day = applyBatchSlotsToDay(day, {
    dateKey: '2026-11-30',
    slotIndices: [59, 60],
    actionId: ActionId.CLEAN_REST,
    source: 'retroactive',
    borgMode: 'none',
    dayNote: 'Отвлекался — ощущения ХЗ',
    startBorg: { energyBorg: 1.0, dailyWillBorg: 1.0, burnBorg: 9.0, moodBorg: 1.0 },
    endBorg: { energyBorg: 1.0, dailyWillBorg: 1.0, burnBorg: 9.0, moodBorg: 1.0 },
  });
  assert.equal(day.slots[59]?.dailyWillBorg, null);
  assert.equal(day.slots[60]?.dailyWillBorg, null);
  assert.equal(day.stats.avgDailyWillBorg, 8.0, 'Skipped Borg slots must not drag down daily Borg average');

  // Case A: auto_end after a 30m unrated gap (slots 59..60 had Borg = null):
  // Pins Borg ONLY to the final slot (64) without fabricating fake trajectories across the unrated gap!
  day = applyBatchSlotsToDay(day, {
    dateKey: '2026-11-30',
    slotIndices: [61, 62, 63, 64],
    actionId: ActionId.PRACTICE_DEEP,
    source: 'retroactive',
    borgMode: 'auto_end',
    dayNote: 'Плотный блок практики 1 час',
    endBorg: { energyBorg: 6.0, dailyWillBorg: 6.0, burnBorg: 4.5, moodBorg: 5.5 },
  });
  assert.equal(day.slots[61]?.dailyWillBorg, null);
  assert.equal(day.slots[64]?.dailyWillBorg, 6.0);

  // Case B: auto_end directly following Borg anchor slot 64 (dailyWill = 6.0) -> ending at 2.0 across [65..68]:
  // Automatically interpolates 5.0 -> 4.0 -> 3.0 -> 2.0!
  day = applyBatchSlotsToDay(day, {
    dateKey: '2026-11-30',
    slotIndices: [65, 66, 67, 68],
    actionId: ActionId.PRACTICE_DEEP,
    source: 'retroactive',
    borgMode: 'auto_end',
    endBorg: { energyBorg: 4.5, dailyWillBorg: 2.0, burnBorg: 7.5, moodBorg: 5.0 },
  });
  assert.equal(day.slots[65]?.dailyWillBorg, 5.0);
  assert.equal(day.slots[68]?.dailyWillBorg, 2.0);

  // Verify ALL 3 notes are preserved in chronological order + notes_journal.jsonl is git-tracked
  const notes = normalizeDayNotesLog(day);
  assert.equal(notes.length, 3);
  assert.equal(notes[0].text, 'Позавтракал после пробуждения');
  assert.equal(notes[1].text, 'Отвлекался — ощущения ХЗ');
  assert.equal(notes[2].text, 'Плотный блок практики 1 час');

  // Delete middle note cleanly
  const afterDel = removeDayNoteFromRecord(day, notes[1].id);
  assert.equal(normalizeDayNotesLog(afterDel).length, 2);

  // Merge two copies of the same day with different notes
  const otherCopy = appendDayNoteToRecord(createEmptyRealDay('2026-11-30'), {
    id: 'extra_note',
    text: 'Вечерняя заметка',
    timeHm: '21:00',
  }).day;
  const merged = mergeRealDayRecords(afterDel, otherCopy);
  assert.equal(normalizeDayNotesLog(merged).length, 3);

  const gitRes = checkGitIgnoreWithProjectRules(['data/real_days/notes_journal.jsonl']);
  assert.equal(gitRes['data/real_days/notes_journal.jsonl'], false);
});

test('Message 33 & 34: interpolateRealDayBorgTrajectory smoothly interpolates 4-block Borg gaps for RL & workDoneForToday leaves training data clean', () => {
  const dna = buildFallbackDNA();
  const cfg = DEFAULT_PHYSICS_CONFIG;
  let day = createEmptyRealDay('2026-11-30', '14:00');

  // Sleep 05:00..14:00 (slots 20..55), with a rating at slot 55
  day = applyBatchSlotsToDay(day, {
    dateKey: '2026-11-30',
    slotIndices: Array.from({ length: 36 }, (_, i) => 20 + i),
    actionId: ActionId.SLEEP,
    source: 'retroactive',
    borgMode: 'none',
    wakeTimeHm: '14:00',
  });
  day = applyBatchSlotsToDay(day, {
    dateKey: '2026-11-30',
    slotIndices: [55],
    actionId: ActionId.SLEEP,
    source: 'retroactive',
    startBorg: { energyBorg: 1.25, dailyWillBorg: 1.25, burnBorg: 1.25, moodBorg: 1.25 },
    endBorg: { energyBorg: 1.25, dailyWillBorg: 1.25, burnBorg: 1.25, moodBorg: 1.25 },
  });

  // Waking slot 56 (14:00): Block 3 (6.25 = 62.5%)
  day = applyBatchSlotsToDay(day, {
    dateKey: '2026-11-30',
    slotIndices: [56],
    actionId: ActionId.WORK_DEEP,
    source: 'live',
    startBorg: { energyBorg: 6.25, dailyWillBorg: 6.25, burnBorg: 1.25, moodBorg: 6.25 },
    endBorg: { energyBorg: 6.25, dailyWillBorg: 6.25, burnBorg: 1.25, moodBorg: 6.25 },
  });

  // Unrated waking gap slots 57..59 (borgMode: 'none')
  day = applyBatchSlotsToDay(day, {
    dateKey: '2026-11-30',
    slotIndices: [57, 58, 59],
    actionId: ActionId.WORK_DEEP,
    source: 'retroactive',
    borgMode: 'none',
  });

  // Slot 60 (15:00): Block 2 (3.75 = 37.5%)
  day = applyBatchSlotsToDay(day, {
    dateKey: '2026-11-30',
    slotIndices: [60],
    actionId: ActionId.WORK_DEEP,
    source: 'live',
    startBorg: { energyBorg: 3.75, dailyWillBorg: 3.75, burnBorg: 3.75, moodBorg: 3.75 },
    endBorg: { energyBorg: 3.75, dailyWillBorg: 3.75, burnBorg: 3.75, moodBorg: 3.75 },
  });

  // Unrated rest slot 61 -> Slot 62 (Block 4 = 8.75 = 87.5%)
  day = applyBatchSlotsToDay(day, {
    dateKey: '2026-11-30',
    slotIndices: [61],
    actionId: ActionId.CLEAN_REST,
    source: 'retroactive',
    borgMode: 'none',
  });
  day = applyBatchSlotsToDay(day, {
    dateKey: '2026-11-30',
    slotIndices: [62],
    actionId: ActionId.CLEAN_REST,
    source: 'live',
    startBorg: { energyBorg: 8.75, dailyWillBorg: 6.25, burnBorg: 1.25, moodBorg: 8.75 },
    endBorg: { energyBorg: 8.75, dailyWillBorg: 6.25, burnBorg: 1.25, moodBorg: 8.75 },
  });

  // Also log 2 pre-sleep Dhyana slots (0.5h) and toggle workDoneForToday = true
  day = applyBatchSlotsToDay(day, {
    dateKey: '2026-11-30',
    slotIndices: [90, 91],
    actionId: ActionId.DHYANA,
    source: 'live',
    borgMode: 'none',
  });
  day = { ...day, workDoneForToday: true };

  assert.equal(day.stats.dhyanaHours, 0.5);
  assert.equal(day.stats.workHours, 1.25, 'workDoneForToday must NOT alter logged workHours');

  const interp = interpolateRealDayBorgTrajectory(day);
  // Midpoint slot 58 between 6.25 (slot 56) and 3.75 (slot 60) -> exact 5.0 (50%) while raw slot stays null!
  assert.equal(day.slots[58]?.energyBorg, null);
  assert.equal(interp[58]?.energyBorg, 5.0);
  // Midpoint slot 61 between 3.75 (slot 60) and 8.75 (slot 62) -> exact 6.25 (62.5%)!
  assert.equal(interp[61]?.energyBorg, 6.25);

  // Personal replay samples extract cleanly and train PPO actor without throwing or NaNs
  const samples = extractPersonalReplaySamplesFromRealDays([day], cfg, dna);
  assert.ok(samples.length >= 5, `Expected >=5 personal replay samples, got ${samples.length}`);
  const agent = new MaskablePPOAgent(32, 7);
  const stepsUsed = agent.trainOnPersonalReplay(samples, createRng(7));
  assert.ok(stepsUsed > 0);
});
