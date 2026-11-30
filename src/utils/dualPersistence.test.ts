import test from 'node:test';
import assert from 'node:assert/strict';
import { ActionId } from '../sim/types';
import {
  appendDayNoteToRecord,
  applyBatchSlotsToDay,
  createEmptyRealDay,
  normalizeDayNotesLog,
} from '../sim/realDays';
import {
  buildBackupJsonString,
  computeCountdownSecondsLeft,
  CURRENT_SCHEMA_VERSION,
  DEFAULT_COUNTDOWN_DURATION_SEC,
  IDB_DB_NAME,
  IDB_RECORD_KEY,
  IDB_STORE_NAME,
  isCountdownRunning,
  mergeHistorySafely,
  mergeImportedBackupIntoState,
  needsDualStateToServerSync,
  pauseCountdownTimer,
  reconcileStates,
  reconcileStateWithServerBootstrap,
  resetCountdownTimer,
  sanitizeLoadedState,
  startCountdownTimer,
  STORAGE_KEY,
} from './persistenceVault';

test('Rule 1: Forever-fixed Dual-Storage keys match specification', () => {
  assert.equal(STORAGE_KEY, 'chronos_twin_persisted_state_v1');
  assert.equal(IDB_DB_NAME, 'ChronosTwinOfflineDB');
  assert.equal(IDB_STORE_NAME, 'state');
  assert.equal(IDB_RECORD_KEY, 'primary');
});

test('Rule 4: sanitizeLoadedState performs soft field-by-field migration without losing existing records', () => {
  let day = createEmptyRealDay('2026-11-30', '14:26');
  day = applyBatchSlotsToDay(day, {
    dateKey: '2026-11-30',
    slotIndices: [58, 59],
    actionId: ActionId.PULSE_WORK,
    source: 'live',
    wakeTimeHm: '14:26',
    sleepHoursOverride: 10.78,
    startBorg: { energyBorg: 7.5, dailyWillBorg: 8.0, burnBorg: 2.5, moodBorg: 6.0 },
    endBorg: { energyBorg: 7.0, dailyWillBorg: 7.5, burnBorg: 3.0, moodBorg: 6.0 },
  });
  day = appendDayNoteToRecord(day, {
    text: 'Первая заметка утра — не должна пропасть при обновлении схемы',
    timeHm: '14:30',
  }).day;

  // Simulate an older/partial payload missing new fields and containing one malformed field
  const legacyOrPartialRaw = {
    version: 0,
    activeTab: 'quests',
    energyBorg: 'corrupted_not_a_number',
    dailyWillBorg: 8.5,
    historyByDate: {
      '2026-11-30': day,
    },
    sessions: [
      {
        id: 'sess_valid_1',
        questId: 'quest_ai_copilot_live',
        title: 'Штурман ИИ',
        startedAt: '2026-11-30T14:30:00.000Z',
        updatedAt: '2026-11-30T14:45:00.000Z',
        status: 'active',
        targetCheckins: 12,
        checkinCount: 2,
        dateKey: '2026-11-30',
      },
      { id: '../invalid_path_traversal' },
    ],
  };

  const sanitized = sanitizeLoadedState(legacyOrPartialRaw, '2026-11-30');
  assert.equal(sanitized.version, CURRENT_SCHEMA_VERSION);
  assert.equal(sanitized.activeTab, 'quests');
  assert.equal(sanitized.energyBorg, 6.5, 'Malformed single field falls back safely without resetting whole state');
  assert.equal(sanitized.dailyWillBorg, 8.5, 'Valid Borg field is preserved');
  assert.equal(sanitized.batchBorgMode, 'auto_end', 'Missing new field gets clean default');
  assert.equal(sanitized.skipBorgRatings, false);

  const preservedDay = sanitized.historyByDate['2026-11-30'];
  assert.ok(preservedDay, 'Existing day record must survive schema migration');
  assert.equal(preservedDay.wakeTimeHm, '14:26');
  assert.equal(preservedDay.sleepHoursOverride, 10.78);
  assert.equal(preservedDay.stats.loggedSlots, 2);
  assert.equal(normalizeDayNotesLog(preservedDay).length, 1);
  assert.equal(
    normalizeDayNotesLog(preservedDay)[0].text,
    'Первая заметка утра — не должна пропасть при обновлении схемы'
  );
  assert.equal(sanitized.sessions.length, 1, 'Valid session survives even if sibling item is invalid');
});

test('Rule 2 & Rule 3: reconcileStates and mergeHistorySafely merge localStorage + IndexedDB without losing notes or days', () => {
  // Store A (localStorage): newer scalar UI state + note #2 on 2026-11-30
  let dayLocal = createEmptyRealDay('2026-11-30', '14:26');
  dayLocal = appendDayNoteToRecord(dayLocal, {
    id: 'note_2',
    text: 'Заметка после обеда (в localStorage)',
    timeHm: '16:00',
    nowIso: '2026-11-30T16:00:00.000Z',
  }).day;

  const localState = sanitizeLoadedState({
    lastSavedAtMs: 2_000_000,
    activeTab: 'quests',
    draftNote: 'Текущий черновик',
    historyByDate: { '2026-11-30': dayLocal },
  });

  // Store B (IndexedDB): older timestamp, but has historical day 2026-11-29 AND earlier note #1 + sleep slots on 2026-11-30
  let dayIdbPrev = createEmptyRealDay('2026-11-29', '13:10');
  dayIdbPrev = applyBatchSlotsToDay(dayIdbPrev, {
    dateKey: '2026-11-29',
    slotIndices: [54, 55, 56, 57],
    actionId: ActionId.PRACTICE_DEEP,
    source: 'retroactive',
  });

  let dayIdbToday = createEmptyRealDay('2026-11-30', '14:26');
  dayIdbToday = applyBatchSlotsToDay(dayIdbToday, {
    dateKey: '2026-11-30',
    slotIndices: [14, 15, 16, 17],
    actionId: ActionId.SLEEP,
    source: 'retroactive',
  });
  dayIdbToday = appendDayNoteToRecord(dayIdbToday, {
    id: 'note_1',
    text: 'Утренняя заметка (в IndexedDB)',
    timeHm: '14:30',
    nowIso: '2026-11-30T14:30:00.000Z',
  }).day;

  const idbState = sanitizeLoadedState({
    lastSavedAtMs: 1_000_000,
    activeTab: 'colony',
    historyByDate: {
      '2026-11-29': dayIdbPrev,
      '2026-11-30': dayIdbToday,
    },
  });

  // Recovery when one mirror is completely empty (null)
  assert.deepEqual(reconcileStates(null, idbState), idbState);
  assert.deepEqual(reconcileStates(localState, null), localState);

  // Full Dual-Storage merge
  const merged = reconcileStates(localState, idbState);
  assert.ok(merged);
  assert.equal(merged.activeTab, 'quests', 'Newer lastSavedAtMs wins for scalar UI settings');
  assert.equal(merged.draftNote, 'Текущий черновик');
  assert.ok(merged.historyByDate['2026-11-29'], 'Historical day from IDB is preserved');
  assert.equal(merged.historyByDate['2026-11-29'].stats.loggedSlots, 4);

  const mergedToday = merged.historyByDate['2026-11-30'];
  assert.equal(mergedToday.stats.loggedSlots, 4, 'Sleep slots from IDB are preserved');
  const notes = normalizeDayNotesLog(mergedToday);
  assert.equal(notes.length, 2, 'Both notes from IDB and localStorage are preserved chronologically');
  assert.equal(notes[0].text, 'Утренняя заметка (в IndexedDB)');
  assert.equal(notes[1].text, 'Заметка после обеда (в localStorage)');

  // Rule 2: User edits UI before async IndexedDB hydration finishes
  const livePreHydrationEdit = {
    ...sanitizeLoadedState({}),
    activeTab: 'quests' as const,
    skipBorgRatings: true,
  };
  const safeHydrated = mergeHistorySafely(merged, livePreHydrationEdit);
  assert.equal(safeHydrated.skipBorgRatings, true, 'Live pre-hydration user toggle is preserved');
  assert.equal(
    normalizeDayNotesLog(safeHydrated.historyByDate['2026-11-30']).length,
    2,
    'Historical notes from Dual-Storage are still merged in'
  );
});

test('Rule 5: reconcileStateWithServerBootstrap returns exact same reference (=== prev) when nothing changed', () => {
  let day = createEmptyRealDay('2026-11-30', '14:26');
  day = applyBatchSlotsToDay(day, {
    dateKey: '2026-11-30',
    slotIndices: [14, 15],
    actionId: ActionId.SLEEP,
    source: 'retroactive',
    wakeTimeHm: '14:26',
    sleepHoursOverride: 10.78,
  });

  const state = sanitizeLoadedState({
    lastSavedAtMs: 5_000_000,
    wakeTimeHm: '14:26',
    sleepDurationHm: '10:47',
    historyByDate: { '2026-11-30': day },
  });

  const next = reconcileStateWithServerBootstrap(
    state,
    {
      storageDir: 'data/real_days/',
      indexFile: 'data/real_days/daily_stats_index.json',
      gitTracked: true,
      todayDateKey: '2026-11-30',
      todayRecord: day,
      days: [],
      rollingHistory: {
        daysWithData: 1,
        totalLoggedHoursAllTime: 0.5,
        totalPracticeHoursAllTime: 0,
        totalWorkHoursAllTime: 0,
        rollingSleepHours7d: 10.78,
        rollingSleepDebtHours: 0,
        rollingPracticeHours7d: 0,
        rollingWorkHours7d: 0,
        rollingYoutubeHours7d: 0,
        rollingCleanDayRatio7d: 1,
      },
    },
    null
  );

  assert.equal(next, state, 'Must return exact same reference (=== prev) to prevent spurious storage writes');
});

test('Rule 6: Date.now()-anchored countdown timer survives tab switches and page reloads accurately', () => {
  const t0 = 1_700_000_000_000;
  const initial = resetCountdownTimer(DEFAULT_COUNTDOWN_DURATION_SEC); // 900s
  assert.equal(isCountdownRunning(initial, t0), false);
  assert.equal(computeCountdownSecondsLeft(initial, t0), 900);

  // Start timer at t0
  const running = startCountdownTimer(initial, t0);
  assert.equal(isCountdownRunning(running, t0), true);
  assert.equal(computeCountdownSecondsLeft(running, t0 + 125_000), 775, 'After 125s real time, 775s remain');

  // Pause at t0 + 125s -> reload 10 minutes later -> still paused at 775s
  const paused = pauseCountdownTimer(running, t0 + 125_000);
  assert.equal(isCountdownRunning(paused, t0 + 725_000), false);
  assert.equal(computeCountdownSecondsLeft(paused, t0 + 725_000), 775);

  // Resume at t0 + 725s -> 75s later -> 700s remain
  const resumed = startCountdownTimer(paused, t0 + 725_000);
  assert.equal(computeCountdownSecondsLeft(resumed, t0 + 800_000), 700);
});

test('Rule 7 & Server Auto-Heal: JSON backup export/import merges non-destructively and detects missing server records', () => {
  let d1 = createEmptyRealDay('2026-11-28', '13:00');
  d1 = appendDayNoteToRecord(d1, { text: 'Старый бэкап заметка', timeHm: '15:00' }).day;
  const backupSource = sanitizeLoadedState({
    lastSavedAtMs: 1_000,
    historyByDate: { '2026-11-28': d1 },
  });
  const backupJson = buildBackupJsonString(backupSource);

  // Current state has a brand-new day 2026-11-30
  let d2 = createEmptyRealDay('2026-11-30', '14:26');
  d2 = appendDayNoteToRecord(d2, { text: 'Свежая заметка сегодня', timeHm: '14:40' }).day;
  const currentState = sanitizeLoadedState({
    lastSavedAtMs: 2_000,
    historyByDate: { '2026-11-30': d2 },
  });

  const restored = mergeImportedBackupIntoState(currentState, JSON.parse(backupJson), 3_000);
  assert.ok(restored.historyByDate['2026-11-28'], 'Imported historical day is restored');
  assert.ok(restored.historyByDate['2026-11-30'], 'Current day is NOT overwritten when importing older backup');
  assert.equal(
    needsDualStateToServerSync(restored, {
      storageDir: 'data/real_days/',
      indexFile: 'data/real_days/daily_stats_index.json',
      gitTracked: true,
      todayDateKey: '2026-11-30',
      todayRecord: createEmptyRealDay('2026-11-30'),
      days: [],
      rollingHistory: {
        daysWithData: 0,
        totalLoggedHoursAllTime: 0,
        totalPracticeHoursAllTime: 0,
        totalWorkHoursAllTime: 0,
        rollingSleepHours7d: 9.1,
        rollingSleepDebtHours: 0,
        rollingPracticeHours7d: 0,
        rollingWorkHours7d: 0,
        rollingYoutubeHours7d: 0,
        rollingCleanDayRatio7d: 1,
      },
    }),
    true,
    'Detects when Dual-Storage holds days/notes missing after a server container restart'
  );
});
