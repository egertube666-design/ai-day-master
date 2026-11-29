import test from 'node:test';
import assert from 'node:assert/strict';
import {
  borgToPct,
  calibratePhysicsFromCheckins,
  computeDailyQuestsProgress,
  DAILY_CALIBRATION_QUESTS,
  describeMoodFrom100,
  isValidBorgScore,
  isValidSafeId,
  validateCheckinPayload,
  validateSessionPayload,
} from './experiments';
import { ActionId } from './types';

test('Borg CR10 / 0-10 NRS validates 0.5 steps and maps cleanly to 0..100', () => {
  assert.equal(isValidBorgScore(0), true);
  assert.equal(isValidBorgScore(3.5), true);
  assert.equal(isValidBorgScore(10), true);
  assert.equal(isValidBorgScore(3.3), false);
  assert.equal(isValidBorgScore(-0.5), false);
  assert.equal(isValidBorgScore(10.5), false);
  assert.equal(isValidBorgScore(Number.NaN), false);

  assert.equal(borgToPct(3.0), 30);
  assert.equal(borgToPct(4.5), 45);
  assert.equal(borgToPct(10), 100);

  assert.equal(describeMoodFrom100(12).labelRu, 'ЗЛОСТЬ / ГРУСТЬ');
  assert.equal(describeMoodFrom100(40).labelRu, 'ГРУСТНО-НЕЙТР.');
  assert.equal(describeMoodFrom100(95).labelRu, 'ЭКСТАЗ');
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

  // Reject invalid burnIntensityBorg (not 0.5 step)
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
    burnIntensityBorg: 7.3,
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

test('Daily quest progress awards XP only for completed quests on today dateKey', () => {
  const progress = computeDailyQuestsProgress(
    [
      {
        id: 'sess_1',
        questId: 'quest_coma_recovery',
        title: 'Coma',
        startedAt: '2026-11-29T10:00:00Z',
        updatedAt: '2026-11-29T12:00:00Z',
        status: 'completed',
        targetCheckins: 10,
        checkinCount: 10,
        dateKey: '2026-11-29',
      },
      {
        id: 'sess_2',
        questId: 'quest_zero_stimulus_2h',
        title: 'Zero stim',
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
  assert.equal(progress.totalXpToday, 120);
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

