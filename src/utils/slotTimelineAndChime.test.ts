import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeAutoSelectedSlotsOnEntry,
  computeLiveSlotCursor,
  resolveAutoTargetSlotsOnTick,
  shouldTriggerQuarterChime,
} from './slotTimelineAndChime';
import { sanitizeLoadedState } from './persistenceVault';

function makeLocalTimeMs(h: number, m: number, s = 0, ms = 0): number {
  return new Date(2026, 10, 30, h, m, s, ms).getTime();
}

test('computeLiveSlotCursor computes exact fractional progress inside a 15-minute block (0m, 5m=1/3, 7.5m=1/2, 10m=2/3)', () => {
  // 17:45:00 -> start of slot 71 (0%)
  const c0 = computeLiveSlotCursor(makeLocalTimeMs(17, 45, 0));
  assert.equal(c0.nowSlot, 71);
  assert.equal(c0.previousCompletedSlot, 70); // 17:30-17:45
  assert.equal(c0.progressPercent, 0);
  assert.equal(c0.currentHm, '17:45');

  // 17:50:00 -> 5 minutes into 17:45-18:00 = 1/3 = 33.33%
  const c5 = computeLiveSlotCursor(makeLocalTimeMs(17, 50, 0));
  assert.equal(c5.nowSlot, 71);
  assert.equal(c5.previousCompletedSlot, 70);
  assert.equal(c5.minutesIntoSlot, 5);
  assert.equal(c5.progressPercent, 33.33);

  // 17:52:30 -> 7.5 minutes into 17:45-18:00 = 1/2 = 50%
  const c75 = computeLiveSlotCursor(makeLocalTimeMs(17, 52, 30));
  assert.equal(c75.progressPercent, 50);

  // 17:55:00 -> 10 minutes into 17:45-18:00 = 2/3 = 66.67%
  const c10 = computeLiveSlotCursor(makeLocalTimeMs(17, 55, 0));
  assert.equal(c10.progressPercent, 66.67);
});

test('computeLiveSlotCursor clamps previousCompletedSlot to 0 during 00:00-00:15', () => {
  const midnight = computeLiveSlotCursor(makeLocalTimeMs(0, 4, 0));
  assert.equal(midnight.nowSlot, 0);
  assert.equal(midnight.previousCompletedSlot, 0);
});

test('computeAutoSelectedSlotsOnEntry selects previous completed 15m slot on Today and empty array on past days', () => {
  const ts = makeLocalTimeMs(15, 47, 0); // nowSlot = 63 (15:45), previousCompletedSlot = 62 (15:30-15:45)
  assert.deepEqual(computeAutoSelectedSlotsOnEntry(true, ts), [62]);
  assert.deepEqual(computeAutoSelectedSlotsOnEntry(false, ts), []);
});

test('resolveAutoTargetSlotsOnTick advances selection across 15m boundary only when in auto-single-slot mode', () => {
  const tsNextQuarter = makeLocalTimeMs(16, 1, 0); // nowSlot = 64 (16:00), previousCompletedSlot = 63 (15:45-16:00)

  // Auto mode advances [62] -> [63]
  assert.deepEqual(
    resolveAutoTargetSlotsOnTick({
      isViewingToday: true,
      isAutoSingleSlotMode: true,
      currentSelectedSlots: [62],
      nowMs: tsNextQuarter,
    }),
    [63]
  );

  // Already at [63] -> returns null (no redundant state update)
  assert.equal(
    resolveAutoTargetSlotsOnTick({
      isViewingToday: true,
      isAutoSingleSlotMode: true,
      currentSelectedSlots: [63],
      nowMs: tsNextQuarter,
    }),
    null
  );

  // Manual multi-slot selection is NOT overwritten by clock tick
  assert.equal(
    resolveAutoTargetSlotsOnTick({
      isViewingToday: true,
      isAutoSingleSlotMode: false,
      currentSelectedSlots: [58, 59, 60],
      nowMs: tsNextQuarter,
    }),
    null
  );
});

test('shouldTriggerQuarterChime fires strictly once per 15-minute boundary when soundEnabled is true', () => {
  const q1 = computeLiveSlotCursor(makeLocalTimeMs(17, 59, 58)).quarterEpochIndex;
  const q2 = computeLiveSlotCursor(makeLocalTimeMs(18, 0, 1)).quarterEpochIndex;

  assert.equal(shouldTriggerQuarterChime(null, q1, true), false);
  assert.equal(shouldTriggerQuarterChime(q1, q1, true), false);
  assert.equal(shouldTriggerQuarterChime(q1, q2, true), true);
  assert.equal(shouldTriggerQuarterChime(q1, q2, false), false);
});

test('sanitizeLoadedState soft-migrates soundReminderEnabled to true by default and preserves explicit false', () => {
  const migrated = sanitizeLoadedState({ activeTab: 'quests' });
  assert.ok(migrated);
  assert.equal(migrated.soundReminderEnabled, true);

  const muted = sanitizeLoadedState({ activeTab: 'quests', soundReminderEnabled: false });
  assert.ok(muted);
  assert.equal(muted.soundReminderEnabled, false);
});
