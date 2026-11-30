import { TICKS_PER_DAY } from '../sim/types';

export const QUARTER_HOUR_SEC = 15 * 60; // 900s
export const QUARTER_HOUR_MS = QUARTER_HOUR_SEC * 1000; // 900_000ms

export interface LiveSlotCursor {
  nowSlot: number; // 0..95 currently running 15-min slot
  previousCompletedSlot: number; // 0..95 just-completed 15-min slot (default target on entry)
  secondsIntoSlot: number; // 0..899.999 elapsed inside the current 15-min slot
  minutesIntoSlot: number; // 0..15 float minutes elapsed inside current 15-min slot
  progressRatio: number; // 0..1 fractional position inside current 15-min slot (5m -> 1/3, 7.5m -> 1/2, 10m -> 2/3)
  progressPercent: number; // 0..100 percentage for CSS `left: ${progressPercent}%`
  quarterEpochIndex: number; // Monotonic 15-minute wall-clock bucket (`Math.floor(nowMs / 900_000)`)
  currentHm: string; // Exact local "HH:MM"
}

/**
 * Computes exact live 15-minute slot index, sub-slot fractional arrow position (`0..1`),
 * and the previous completed 15-minute slot to pre-select on entry.
 */
export function computeLiveSlotCursor(nowMs: number = Date.now()): LiveSlotCursor {
  const safeMs = Number.isFinite(nowMs) ? nowMs : Date.now();
  const d = new Date(safeMs);
  const hours = d.getHours();
  const minutes = d.getMinutes();
  const seconds = d.getSeconds();
  const millis = d.getMilliseconds();

  const totalMinutes = hours * 60 + minutes;
  const nowSlot = Math.max(0, Math.min(TICKS_PER_DAY - 1, Math.floor(totalMinutes / 15)));
  const previousCompletedSlot = nowSlot > 0 ? nowSlot - 1 : 0;

  const secondsIntoSlot = Math.max(
    0,
    Math.min(QUARTER_HOUR_SEC, (minutes % 15) * 60 + seconds + millis / 1000)
  );
  const progressRatio = Math.max(0, Math.min(1, secondsIntoSlot / QUARTER_HOUR_SEC));
  const progressPercent = Number((progressRatio * 100).toFixed(2));
  const minutesIntoSlot = Number((secondsIntoSlot / 60).toFixed(2));
  const quarterEpochIndex = Math.floor(safeMs / QUARTER_HOUR_MS);
  const currentHm = `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;

  return {
    nowSlot,
    previousCompletedSlot,
    secondsIntoSlot,
    minutesIntoSlot,
    progressRatio,
    progressPercent,
    quarterEpochIndex,
    currentHm,
  };
}

import { hmToSlotIndex, RealDayRecord } from '../sim/realDays';

/**
 * Smart target slot resolver for Today:
 * - If `previousCompletedSlot` (after wakeTimeHm) is still EMPTY (`null`), targets `[previousCompletedSlot]` (`Прошлый`)
 *   so the user never forgets to stamp the just-finished 15m block.
 * - As soon as `previousCompletedSlot` IS logged (including right after saving `Прошлый`!), automatically switches
 *   selection to `[nowSlot]` (`Сейчас`)!
 */
export function resolveSmartAutoSlotOnToday(params: {
  day?: Pick<RealDayRecord, 'slots' | 'wakeTimeHm'> | null;
  wakeTimeHm?: string | null;
  nowMs?: number;
}): number[] {
  const cursor = computeLiveSlotCursor(params.nowMs ?? Date.now());
  if (!params.day) {
    return [cursor.previousCompletedSlot];
  }
  const effectiveWakeHm = params.day.wakeTimeHm ?? params.wakeTimeHm ?? null;
  const wakeSlot = effectiveWakeHm ? (hmToSlotIndex(effectiveWakeHm) ?? 0) : 0;
  const prevSlot = cursor.previousCompletedSlot;
  const prevIsUnloggedAfterWake =
    cursor.nowSlot > wakeSlot && prevSlot >= wakeSlot && !params.day.slots[prevSlot];

  if (prevIsUnloggedAfterWake) {
    return [prevSlot];
  }
  return [cursor.nowSlot];
}

/**
 * Returns the initial selected slots when opening the daily timeline:
 * On today's date, selects `Прошлый` if empty, or `Сейчас` if `Прошлый` was already logged!
 */
export function computeAutoSelectedSlotsOnEntry(
  isViewingToday: boolean,
  nowMs: number = Date.now(),
  day?: Pick<RealDayRecord, 'slots' | 'wakeTimeHm'> | null,
  wakeTimeHm?: string | null
): number[] {
  if (!isViewingToday) return [];
  if (day) {
    return resolveSmartAutoSlotOnToday({ day, wakeTimeHm, nowMs });
  }
  const { previousCompletedSlot } = computeLiveSlotCursor(nowMs);
  return [previousCompletedSlot];
}

/**
 * Determines whether `selectedSlots` should automatically snap to the smart target slot (`Прошлый` when unlogged,
 * or `Сейчас` once `Прошлый` is logged) when a 15-minute boundary crosses or day slots update.
 */
export function resolveAutoTargetSlotsOnTick(params: {
  isViewingToday: boolean;
  isAutoSingleSlotMode: boolean;
  currentSelectedSlots: number[];
  nowMs: number;
  day?: Pick<RealDayRecord, 'slots' | 'wakeTimeHm'> | null;
  wakeTimeHm?: string | null;
}): number[] | null {
  if (!params.isViewingToday || !params.isAutoSingleSlotMode) {
    return null;
  }
  const target = params.day
    ? resolveSmartAutoSlotOnToday({
        day: params.day,
        wakeTimeHm: params.wakeTimeHm,
        nowMs: params.nowMs,
      })[0]
    : computeLiveSlotCursor(params.nowMs).previousCompletedSlot;

  if (
    params.currentSelectedSlots.length === 1 &&
    params.currentSelectedSlots[0] === target
  ) {
    return null; // Unchanged
  }
  return [target];
}

/**
 * Pure gate for the every-15-minute sound notification:
 * Fires strictly once whenever `quarterEpochIndex` advances while `soundEnabled` is true.
 */
export function shouldTriggerQuarterChime(
  lastQuarterEpochIndex: number | null,
  currentQuarterEpochIndex: number,
  soundEnabled: boolean
): boolean {
  if (!soundEnabled) return false;
  if (lastQuarterEpochIndex === null || !Number.isFinite(lastQuarterEpochIndex)) return false;
  return currentQuarterEpochIndex > lastQuarterEpochIndex;
}

// --- Web Audio API Synthesizer for Clean 15-Minute Reminder Chime (Zero External Assets) ---

let sharedAudioCtx: AudioContext | null = null;

function getOrCreateAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedAudioCtx) {
    try {
      sharedAudioCtx = new Ctor();
    } catch {
      sharedAudioCtx = null;
    }
  }
  return sharedAudioCtx;
}

/**
 * Resumes Web Audio context on user gesture (pointerdown / keydown) so background 15-minute chimes can play.
 */
export function unlockSharedAudioContext(): void {
  const ctx = getOrCreateAudioContext();
  if (ctx && ctx.state === 'suspended') {
    ctx.resume().catch(() => {});
  }
}

/**
 * Plays a gentle, unmistakable 2-note harmonic chime (`D5 587.33 Hz` -> `A5 880 Hz`)
 * reminding the user to log the just-completed 15-minute block.
 */
export function playQuarterHourChime(volume = 0.7): boolean {
  const ctx = getOrCreateAudioContext();
  if (!ctx) return false;
  try {
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    const clampedVol = Math.max(0.05, Math.min(1, volume));
    const t0 = ctx.currentTime + 0.01;

    const notes = [
      { freq: 587.33, startOffset: 0, duration: 0.42, gainPeak: 0.24 * clampedVol }, // D5
      { freq: 880.0, startOffset: 0.16, duration: 0.68, gainPeak: 0.28 * clampedVol }, // A5
    ];

    for (const n of notes) {
      const start = t0 + n.startOffset;
      const stop = start + n.duration;

      const oscMain = ctx.createOscillator();
      const oscHarmonic = ctx.createOscillator();
      const gain = ctx.createGain();

      oscMain.type = 'sine';
      oscMain.frequency.setValueAtTime(n.freq, start);

      oscHarmonic.type = 'triangle';
      oscHarmonic.frequency.setValueAtTime(n.freq * 2, start);

      const harmonicGain = ctx.createGain();
      harmonicGain.gain.setValueAtTime(0.18, start);

      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.001, n.gainPeak), start + 0.018);
      gain.gain.exponentialRampToValueAtTime(0.0001, stop);

      oscMain.connect(gain);
      oscHarmonic.connect(harmonicGain);
      harmonicGain.connect(gain);
      gain.connect(ctx.destination);

      oscMain.start(start);
      oscHarmonic.start(start);
      oscMain.stop(stop + 0.02);
      oscHarmonic.stop(stop + 0.02);
    }
    return true;
  } catch {
    return false;
  }
}
