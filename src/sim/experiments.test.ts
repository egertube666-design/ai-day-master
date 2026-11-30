import test from 'node:test';
import assert from 'node:assert/strict';
import {
  borgToPct,
  calibratePhysicsFromCheckins,
  computeBorgFromBlockFraction,
  computeDailyQuestsProgress,
  computeHoursAwakeFromWakeTime,
  DAILY_CALIBRATION_QUESTS,
  DAILY_CALIBRATION_TARGET_CHECKINS,
  DAILY_CALIBRATION_TARGET_HOURS,
  describeMoodFrom100,
  ENERGY_FOUR_BLOCKS,
  formatLiveSleepDurationInput,
  formatLiveTimeColonInput,
  formatSleepDurationHm,
  getBorgBlockCenter,
  getBorgBlockIndex,
  hasBorgPrecisionPin,
  isValidBorgScore,
  isValidSafeId,
  normalizeWakeTimeHm,
  parseSleepDurationHours,
  parseWakeTimeHm,
  validateCheckinPayload,
  validateSessionPayload,
} from './experiments';
import { ActionId } from './types';

test('Borg CR10 / 4-Block 0-10 NRS validates 0.05 precision-pin steps and maps cleanly to 0..100%', () => {
  assert.equal(isValidBorgScore(0), true);
  assert.equal(isValidBorgScore(1.25), true);
  assert.equal(isValidBorgScore(3.75), true);
  assert.equal(isValidBorgScore(6.25), true);
  assert.equal(isValidBorgScore(8.75), true);
  assert.equal(isValidBorgScore(7.35), true);
  assert.equal(isValidBorgScore(10), true);
  assert.equal(isValidBorgScore(3.33), false);
  assert.equal(isValidBorgScore(-0.5), false);
  assert.equal(isValidBorgScore(10.5), false);
  assert.equal(isValidBorgScore(Number.NaN), false);

  assert.equal(borgToPct(3.0), 30);
  assert.equal(borgToPct(6.25), 62.5);
  assert.equal(borgToPct(8.75), 87.5);
  assert.equal(borgToPct(10), 100);

  // 4-block centers, indices, precision-pin detection, and sub-block double-click clamping
  assert.equal(getBorgBlockIndex(1.25), 0);
  assert.equal(getBorgBlockIndex(3.75), 1);
  assert.equal(getBorgBlockIndex(6.25), 2);
  assert.equal(getBorgBlockIndex(8.75), 3);
  assert.equal(getBorgBlockCenter(2), 6.25);
  assert.equal(hasBorgPrecisionPin(6.25), false);
  assert.equal(hasBorgPrecisionPin(6.85), true);

  // Double-click at right edge (1.0) of block 2 [5.0..7.5] stays strictly inside block 2 (7.45)
  const rightEdgeBlock2 = computeBorgFromBlockFraction(2, 1.0);
  assert.equal(rightEdgeBlock2, 7.45);
  assert.equal(getBorgBlockIndex(rightEdgeBlock2), 2);
  assert.equal(hasBorgPrecisionPin(rightEdgeBlock2), true);

  // Double-click at right edge (1.0) of block 3 [7.5..10.0] reaches 10.0
  assert.equal(computeBorgFromBlockFraction(3, 1.0), 10.0);
  assert.equal(ENERGY_FOUR_BLOCKS.length, 4);

  // D-06 neutral pre-sleep Dhyana quest is registered
  const dhyanaQuest = DAILY_CALIBRATION_QUESTS.find((q) => q.id === 'quest_dhyana_daily');
  assert.ok(dhyanaQuest, 'Expected D-06 quest_dhyana_daily');
  assert.equal(dhyanaQuest.defaultActionId, ActionId.DHYANA);

  assert.equal(describeMoodFrom100(12).labelRu, 'ЗЛОСТЬ / ГРУСТЬ');
  assert.equal(describeMoodFrom100(40).labelRu, 'ГРУСТНО-НЕЙТР.');
  assert.equal(describeMoodFrom100(95).labelRu, 'ЭКСТАЗ');
});

test('Wake-up time and sleep duration parsers accept spaces as colons, decimals, and live keystrokes', () => {
  assert.equal(parseWakeTimeHm('13:30'), 13.5);
  assert.equal(parseWakeTimeHm('13 30'), 13.5);
  assert.equal(parseWakeTimeHm('9 15'), 9.25);
  assert.equal(parseWakeTimeHm('04 15'), 4.25);
  assert.equal(parseWakeTimeHm('13.45'), 13.75);
  assert.equal(parseWakeTimeHm('1320'), 13 + 20 / 60);
  assert.equal(parseWakeTimeHm('930'), 9.5);
  assert.equal(parseWakeTimeHm('14'), 14);
  assert.equal(parseWakeTimeHm('25:00'), null);
  assert.equal(parseWakeTimeHm('25 00'), null);
  assert.equal(parseWakeTimeHm('12:60'), null);
  assert.equal(parseWakeTimeHm('12 60'), null);
  assert.equal(parseWakeTimeHm('abc'), null);

  assert.equal(normalizeWakeTimeHm('13 20'), '13:20');
  assert.equal(normalizeWakeTimeHm('9 05'), '09:05');
  assert.equal(normalizeWakeTimeHm('14'), '14:00');
  assert.equal(normalizeWakeTimeHm('930'), '09:30');

  // Live space-to-colon keystroke conversion + clean Backspace
  assert.equal(formatLiveTimeColonInput('14 ', '14'), '14:');
  assert.equal(formatLiveTimeColonInput('9 ', '9'), '09:');
  assert.equal(formatLiveTimeColonInput('13 20', ''), '13:20');
  assert.equal(formatLiveTimeColonInput('14', '14:'), '14');

  // Sleep duration parser: space as colon ("8 30" -> 8.5), colon, decimal, compact
  assert.equal(parseSleepDurationHours('8 30'), 8.5);
  assert.equal(parseSleepDurationHours('8:30'), 8.5);
  assert.equal(parseSleepDurationHours('7 45'), 7.75);
  assert.equal(parseSleepDurationHours('8.5'), 8.5);
  assert.equal(parseSleepDurationHours('8,5'), 8.5);
  assert.equal(parseSleepDurationHours('830'), 8.5);
  assert.equal(parseSleepDurationHours('9'), 9);
  assert.equal(parseSleepDurationHours('22:00'), null);
  assert.equal(formatSleepDurationHm(8.5), '8:30');
  assert.equal(formatSleepDurationHm(7.75), '7:45');
  assert.equal(formatLiveSleepDurationInput('8 ', '8'), '8:');
  assert.equal(formatLiveSleepDurationInput('8 30', ''), '8:30');
  assert.equal(formatLiveSleepDurationInput('8,5', '8'), '8.5');
  assert.equal(formatLiveSleepDurationInput('8', '8:'), '8');

  // Same-day wake: woke at 13 15 (space), now 17:45 -> 4.5h awake
  const afternoon = new Date(2026, 10, 29, 17, 45, 0);
  assert.equal(computeHoursAwakeFromWakeTime('13 15', afternoon), 4.5);

  // Night-owl cross-midnight: woke at 13 20 (space), now 02:50 AM -> 13.5h awake
  const lateNight = new Date(2026, 10, 30, 2, 50, 0);
  assert.equal(computeHoursAwakeFromWakeTime('13 20', lateNight), 13.5);
});

test('Every calibration protocol has exact 15-min slot math and 5.0h daily ceiling', () => {
  assert.equal(DAILY_CALIBRATION_TARGET_HOURS, 5.0);
  assert.equal(DAILY_CALIBRATION_TARGET_CHECKINS, 20);
  for (const q of DAILY_CALIBRATION_QUESTS) {
    assert.equal(
      q.targetCheckins,
      q.durationHours * 4,
      `Quest ${q.code} must have targetCheckins === durationHours * 4`
    );
  }
});

test('Safe ID and session/checkin payload validators block path traversal and malformed scores', () => {
  assert.equal(isValidSafeId('sess_2026_abc'), true);
  assert.equal(isValidSafeId('../etc/passwd'), false);
  assert.equal(isValidSafeId('a/b'), false);
  assert.equal(isValidSafeId('ab'), false);

  const validSess = validateSessionPayload({ questId: DAILY_CALIBRATION_QUESTS[0].id });
  assert.equal(validSess.ok, true);

  const badSess = validateSessionPayload({ questId: 'nonexistent_quest' });
  assert.equal(badSess.ok, false);

  // Valid check-in with optional macroWillKnown = false (hard to feel directly)
  const validCheckin = validateCheckinPayload({
    sessionId: 'sess_test_1234',
    questId: 'quest_coma_recovery',
    elapsedMinutes: 15,
    actualActionId: ActionId.CLEAN_REST,
    aiRecommendedActionId: ActionId.CLEAN_REST,
    energyBorg: 6.5,
    dailyWillBorg: 3.0,
    macroWillKnown: false,
    macroWillBorg: null,
    moodBorg: 4.0,
    resistanceBorg: 5.5,
    cravingBorg: 6.0,
    burnIntensityBorg: 7.5,
    workDoneTodayHours: 1.5,
    practiceDoneTodayHours: 0.5,
    note: '  утром малый бак примерно на 30%  ',
  });
  assert.equal(validCheckin.ok, true);
  if (validCheckin.ok) {
    assert.equal(validCheckin.data.macroWillBorg, null);
    assert.equal(validCheckin.data.followedAi, true);
    assert.equal(validCheckin.data.burnIntensityBorg, 7.5);
    assert.equal(validCheckin.data.workDoneTodayHours, 1.5);
    assert.equal(validCheckin.data.practiceDoneTodayHours, 0.5);
    assert.equal(validCheckin.data.note, 'утром малый бак примерно на 30%');
  }

  // Reject invalid burnIntensityBorg (not 0.05 step)
  const badBurn = validateCheckinPayload({
    sessionId: 'sess_test_1234',
    questId: 'quest_coma_recovery',
    actualActionId: ActionId.PRACTICE_DEEP,
    energyBorg: 6,
    dailyWillBorg: 3,
    macroWillKnown: false,
    moodBorg: 4,
    resistanceBorg: 4,
    cravingBorg: 4,
    burnIntensityBorg: 7.333,
  });
  assert.equal(badBurn.ok, false);

  // Reject path-traversal sessionId
  const traversalCheckin = validateCheckinPayload({
    sessionId: '../../evil',
    questId: 'quest_coma_recovery',
    actualActionId: ActionId.CLEAN_REST,
    energyBorg: 5,
    dailyWillBorg: 3,
    macroWillKnown: false,
    moodBorg: 4,
    resistanceBorg: 4,
    cravingBorg: 4,
  });
  assert.equal(traversalCheckin.ok, false);

  // Reject out-of-range Borg score
  const badBorg = validateCheckinPayload({
    sessionId: 'sess_test_1234',
    questId: 'quest_coma_recovery',
    actualActionId: ActionId.CLEAN_REST,
    energyBorg: 11,
    dailyWillBorg: 3,
    macroWillKnown: false,
    moodBorg: 4,
    resistanceBorg: 4,
    cravingBorg: 4,
  });
  assert.equal(badBorg.ok, false);
});

test('Daily quest progress tracks calibrated hours against 5.0h budget and awards check-in + completion XP', () => {
  const progress = computeDailyQuestsProgress(
    [
      {
        id: 'sess_1',
        questId: 'quest_coma_recovery',
        title: 'Coma',
        startedAt: '2026-11-29T10:00:00Z',
        updatedAt: '2026-11-29T13:00:00Z',
        status: 'completed',
        targetCheckins: 12,
        checkinCount: 12,
        dateKey: '2026-11-29',
      },
      {
        id: 'sess_1b',
        questId: 'quest_zero_stimulus_2h',
        title: 'Zero partial',
        startedAt: '2026-11-29T15:00:00Z',
        updatedAt: '2026-11-29T15:30:00Z',
        status: 'active',
        targetCheckins: 8,
        checkinCount: 2,
        dateKey: '2026-11-29',
      },
      {
        id: 'sess_2',
        questId: 'quest_zero_stimulus_2h',
        title: 'Zero stim yesterday',
        startedAt: '2026-11-28T10:00:00Z',
        updatedAt: '2026-11-28T12:00:00Z',
        status: 'completed',
        targetCheckins: 8,
        checkinCount: 8,
        dateKey: '2026-11-28',
      },
    ],
    '2026-11-29'
  );
  assert.deepEqual(progress.completedQuestIdsToday, ['quest_coma_recovery']);
  assert.equal(progress.checkinsTodayCount, 14);
  assert.equal(progress.calibratedHoursToday, 3.5);
  assert.equal(progress.dailyTargetHours, 5.0);
  // 14 check-ins * 10 XP + 150 XP bonus for D-01 = 290 XP
  assert.equal(progress.totalXpToday, 290);
});

test('Closed-loop calibratePhysicsFromCheckins derives real willpower cap and first-chip spike from 15-min pairs', () => {
  const res = calibratePhysicsFromCheckins(
    [
      {
        id: 'c1',
        sessionId: 'sess_cal_1',
        questId: 'quest_pure_practice_2h',
        timestamp: '2026-11-29T10:00:00.000Z',
        elapsedMinutes: 0,
        actualActionId: ActionId.PRACTICE_DEEP,
        aiRecommendedActionId: ActionId.PRACTICE_DEEP,
        followedAi: true,
        energyBorg: 7,
        dailyWillBorg: 6.0,
        macroWillKnown: false,
        macroWillBorg: null,
        moodBorg: 4,
        resistanceBorg: 4,
        cravingBorg: 3,
        burnIntensityBorg: 7.5,
        workDoneTodayHours: 0,
        practiceDoneTodayHours: 0,
        note: '',
      },
      {
        id: 'c2',
        sessionId: 'sess_cal_1',
        questId: 'quest_pure_practice_2h',
        timestamp: '2026-11-29T10:15:00.000Z',
        elapsedMinutes: 15,
        actualActionId: ActionId.PRACTICE_DEEP,
        aiRecommendedActionId: ActionId.CLEAN_REST,
        followedAi: false,
        energyBorg: 6.5,
        dailyWillBorg: 4.5, // dropped 1.5 in 15m -> steeper drain than default 0.9
        macroWillKnown: false,
        macroWillBorg: null,
        moodBorg: 3.5,
        resistanceBorg: 7,
        cravingBorg: 6,
        burnIntensityBorg: 8.0,
        workDoneTodayHours: 0,
        practiceDoneTodayHours: 0.25,
        note: '',
      },
      {
        id: 'c3',
        sessionId: 'sess_cal_2',
        questId: 'quest_youtube_binge_2h',
        timestamp: '2026-11-29T15:00:00.000Z',
        elapsedMinutes: 0,
        actualActionId: ActionId.CHEAP_DOPAMINE,
        aiRecommendedActionId: ActionId.CLEAN_REST,
        followedAi: false,
        energyBorg: 5,
        dailyWillBorg: 3,
        macroWillKnown: false,
        macroWillBorg: null,
        moodBorg: 4,
        resistanceBorg: 5,
        cravingBorg: 4.0,
        burnIntensityBorg: 4,
        workDoneTodayHours: 3,
        practiceDoneTodayHours: 0.5,
        note: '',
      },
      {
        id: 'c4',
        sessionId: 'sess_cal_2',
        questId: 'quest_youtube_binge_2h',
        timestamp: '2026-11-29T15:15:00.000Z',
        elapsedMinutes: 15,
        actualActionId: ActionId.CHEAP_DOPAMINE,
        aiRecommendedActionId: ActionId.CLEAN_REST,
        followedAi: false,
        energyBorg: 4.5,
        dailyWillBorg: 2.5,
        macroWillKnown: false,
        macroWillBorg: null,
        moodBorg: 3.5,
        resistanceBorg: 6,
        cravingBorg: 7.0, // +3.0 craving spike in 15m
        burnIntensityBorg: 6,
        workDoneTodayHours: 3,
        practiceDoneTodayHours: 0.5,
        note: '',
      },
    ],
    38,
    22
  );

  assert.equal(res.totalPairs, 2);
  assert.equal(res.practicePairs, 1);
  assert.equal(res.youtubePairs, 1);
  assert.equal(res.confidence, 'early');
  assert.ok(res.suggestedPatch.baseWillpowerCap !== undefined && res.suggestedPatch.baseWillpowerCap < 38);
  assert.ok(res.suggestedPatch.firstChipCravingSpike !== undefined && res.suggestedPatch.firstChipCravingSpike > 35);
  assert.ok(res.suggestedPatch.overdraftMultiplier !== undefined && res.suggestedPatch.overdraftMultiplier > 2.2);
  assert.equal(res.findingsRu.length, 2);
});

test('Everyday standard-work check-ins calibrate tank capacity and multi-day database computes autoMorningCapRatio', () => {
  const res = calibratePhysicsFromCheckins(
    [
      // Day 1: woke with subjective 8.0/10, worked 2 consecutive 15-min slots
      {
        id: 'w1',
        sessionId: 'sess_day1',
        questId: 'quest_ai_copilot_live',
        timestamp: '2026-11-28T13:00:00.000Z',
        elapsedMinutes: 0,
        actualActionId: ActionId.WORK_DEEP,
        aiRecommendedActionId: ActionId.WORK_DEEP,
        followedAi: true,
        energyBorg: 7.5,
        dailyWillBorg: 8.0,
        macroWillKnown: false,
        macroWillBorg: null,
        moodBorg: 5.5,
        resistanceBorg: 2.5,
        cravingBorg: 2.0,
        burnIntensityBorg: 2.5,
        workDoneTodayHours: 0,
        practiceDoneTodayHours: 0,
        note: '',
      },
      {
        id: 'w2',
        sessionId: 'sess_day1',
        questId: 'quest_ai_copilot_live',
        timestamp: '2026-11-28T13:15:00.000Z',
        elapsedMinutes: 15,
        actualActionId: ActionId.WORK_DEEP,
        aiRecommendedActionId: ActionId.WORK_DEEP,
        followedAi: true,
        energyBorg: 7.0,
        dailyWillBorg: 7.0, // -1.0 drop on WORK_DEEP
        macroWillKnown: false,
        macroWillBorg: null,
        moodBorg: 5.0,
        resistanceBorg: 3.5,
        cravingBorg: 2.5,
        burnIntensityBorg: 3.5,
        workDoneTodayHours: 0.25,
        practiceDoneTodayHours: 0,
        note: '',
      },
      // Day 2: woke with subjective 6.0/10, worked 2 consecutive 15-min slots
      {
        id: 'w3',
        sessionId: 'sess_day2',
        questId: 'quest_ai_copilot_live',
        timestamp: '2026-11-29T13:30:00.000Z',
        elapsedMinutes: 0,
        actualActionId: ActionId.WORK_SHALLOW,
        aiRecommendedActionId: ActionId.WORK_SHALLOW,
        followedAi: true,
        energyBorg: 6.5,
        dailyWillBorg: 6.0,
        macroWillKnown: false,
        macroWillBorg: null,
        moodBorg: 5.0,
        resistanceBorg: 3.0,
        cravingBorg: 3.0,
        burnIntensityBorg: 3.0,
        workDoneTodayHours: 0,
        practiceDoneTodayHours: 0,
        note: '',
      },
      {
        id: 'w4',
        sessionId: 'sess_day2',
        questId: 'quest_ai_copilot_live',
        timestamp: '2026-11-29T13:45:00.000Z',
        elapsedMinutes: 15,
        actualActionId: ActionId.WORK_SHALLOW,
        aiRecommendedActionId: ActionId.WORK_SHALLOW,
        followedAi: true,
        energyBorg: 6.0,
        dailyWillBorg: 5.5, // -0.5 drop on WORK_SHALLOW
        macroWillKnown: false,
        macroWillBorg: null,
        moodBorg: 5.0,
        resistanceBorg: 3.5,
        cravingBorg: 3.0,
        burnIntensityBorg: 3.5,
        workDoneTodayHours: 0.25,
        practiceDoneTodayHours: 0,
        note: '',
      },
    ],
    38,
    22
  );

  assert.equal(res.practicePairs, 0);
  assert.equal(res.workPairs, 2);
  assert.equal(res.standardActionPairs, 2);
  assert.equal(res.wakeReadingsCount, 2);
  assert.ok(res.estimatedFullTankHours !== null && res.estimatedFullTankHours > 1.5);
  assert.ok(res.suggestedPatch.baseWillpowerCap !== undefined, 'Must calibrate baseWillpowerCap from standard work alone');
  assert.equal(res.suggestedPatch.morningCapMode, 'auto_db');
  // Mean morning Borg across Day 1 (8.0) and Day 2 (6.0) = 7.0 -> 0.70 observedMorningRatio
  assert.equal(res.observedMorningRatio, 0.7);
  assert.ok(res.autoMorningCapRatio >= 0.5 && res.autoMorningCapRatio <= 0.85);
});


