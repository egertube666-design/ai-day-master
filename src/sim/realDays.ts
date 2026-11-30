import { ActionId, CalibratedDNA, NUM_ACTIONS, PhysicsConfig, SimState, TICKS_PER_DAY } from './types';
import { borgToPct, ExperimentCheckin, isValidBorgScore, normalizeWakeTimeHm } from './experiments';
import {
  computeHabitFromPracticeHours,
  computeRestedDailyWillCap,
  createInitialState,
  createRng,
  stepEnvironment,
} from './lifeEnv';

export interface RealDaySlot {
  slot: number; // 0..95 (0 = 00:00..00:15, 52 = 13:00..13:15, 95 = 23:45..24:00)
  timeHm: string; // "HH:MM" start of 15-min block
  actionId: ActionId;
  energyBorg: number | null;
  dailyWillBorg: number | null;
  burnBorg: number | null;
  moodBorg: number | null;
  source: 'live' | 'retroactive';
  loggedAt: string;
}

export interface RealDayStats {
  loggedSlots: number;
  loggedHours: number;
  coveragePct: number;
  sleepHours: number;
  workHours: number; // effective work hours (WORK_DEEP 1.0x, WORK_SHALLOW 0.85x, PULSE_WORK 0.75x)
  rawWorkHours: number;
  practiceHours: number; // effective practice hours (PRACTICE_DEEP 1.0x, PULSE_WORK 0.33x, PULSE_CHORES 0.22x)
  rawPracticeHours: number;
  mealChoresHours: number;
  mealsCount: number;
  cleanRestHours: number;
  youtubeHours: number;
  avgEnergyBorg: number | null;
  avgDailyWillBorg: number | null;
  minDailyWillBorg: number | null;
  avgBurnBorg: number | null;
  avgMoodBorg: number | null;
  cleanDay: boolean;
}

export interface RealDayRecord {
  dateKey: string; // YYYY-MM-DD
  updatedAt: string;
  wakeTimeHm: string | null;
  sleepHoursOverride?: number | null;
  dayNote: string;
  slots: (RealDaySlot | null)[]; // length 96
  stats: RealDayStats;
}

export interface RealDayIndexRow {
  dateKey: string;
  updatedAt: string;
  wakeTimeHm: string | null;
  sleepHoursOverride?: number | null;
  dayNote: string;
  stats: RealDayStats;
}

export interface RollingRealHistorySummary {
  daysWithData: number;
  totalLoggedHoursAllTime: number;
  totalPracticeHoursAllTime: number;
  totalWorkHoursAllTime: number;
  rollingSleepHours7d: number;
  rollingSleepDebtHours: number;
  rollingPracticeHours7d: number;
  rollingWorkHours7d: number;
  rollingYoutubeHours7d: number;
  rollingCleanDayRatio7d: number;
}

export interface RealDaysSummaryResponse {
  storageDir: string;
  indexFile: string;
  gitTracked: boolean;
  todayDateKey: string;
  todayRecord: RealDayRecord;
  days: RealDayIndexRow[];
  rollingHistory: RollingRealHistorySummary;
}

export interface BorgPointInput {
  energyBorg: number;
  dailyWillBorg: number;
  burnBorg: number;
  moodBorg: number;
}

export interface ValidatedBatchSlotsPayload {
  dateKey: string;
  slotIndices: number[];
  actionId: ActionId;
  source: 'live' | 'retroactive';
  wakeTimeHm?: string | null;
  sleepHoursOverride?: number | null;
  dayNote?: string;
  startBorg?: BorgPointInput | null;
  endBorg?: BorgPointInput | null;
}

const DATE_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const HM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isValidDateKey(val: unknown): val is string {
  if (typeof val !== 'string') return false;
  const m = DATE_KEY_RE.exec(val.trim());
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (year < 2020 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day;
}

export function isValidHm24(val: unknown): val is string {
  return typeof val === 'string' && HM_RE.test(val.trim());
}

export function isValidSleepHoursOverride(val: unknown): val is number {
  return typeof val === 'number' && Number.isFinite(val) && val >= 0 && val <= 18;
}

export function getEffectiveDaySleepHours(
  day: Pick<RealDayRecord, 'sleepHoursOverride' | 'stats'>
): number {
  if (isValidSleepHoursOverride(day.sleepHoursOverride) && day.sleepHoursOverride > 0) {
    return Number(day.sleepHoursOverride.toFixed(2));
  }
  return day.stats.sleepHours;
}

export function slotIndexToHm(slot: number): string {
  const clamped = Math.max(0, Math.min(TICKS_PER_DAY - 1, Math.floor(slot)));
  const totalMin = clamped * 15;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function slotRangeToLabel(slots: number[]): string {
  if (slots.length === 0) return '—';
  const sorted = [...slots].sort((a, b) => a - b);
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  const endTotalMin = (last + 1) * 15;
  const endH = Math.floor(endTotalMin / 60);
  const endM = endTotalMin % 60;
  const endHm = `${String(endH).padStart(2, '0')}:${String(endM).padStart(2, '0')}`;
  return `${slotIndexToHm(first)}–${endHm}`;
}

export function hmToSlotIndex(hm: string): number | null {
  const normalized = normalizeWakeTimeHm(hm);
  if (!normalized) return null;
  const m = /^(\d{2}):(\d{2})$/.exec(normalized);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return Math.max(0, Math.min(TICKS_PER_DAY - 1, Math.floor((h * 60 + min) / 15)));
}

export function shiftDateKey(dateKey: string, deltaDays: number): string {
  if (!isValidDateKey(dateKey)) return dateKey;
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function roundHalfBorg(val: number): number {
  return Math.max(0, Math.min(10, Math.round(val * 2) / 2));
}

export function computeRealDayStats(slots: (RealDaySlot | null)[]): RealDayStats {
  let loggedSlots = 0;
  let sleepSlots = 0;
  let workHours = 0;
  let rawWorkSlots = 0;
  let practiceHours = 0;
  let rawPracticeSlots = 0;
  let mealChoresSlots = 0;
  let mealsCount = 0;
  let cleanRestSlots = 0;
  let youtubeSlots = 0;

  let energySum = 0;
  let energyN = 0;
  let willSum = 0;
  let willN = 0;
  let minWill: number | null = null;
  let burnSum = 0;
  let burnN = 0;
  let moodSum = 0;
  let moodN = 0;

  let prevWasMeal = false;

  for (let i = 0; i < TICKS_PER_DAY; i++) {
    const s = slots[i] ?? null;
    if (!s) {
      prevWasMeal = false;
      continue;
    }
    loggedSlots++;

    const isMeal = s.actionId === ActionId.CHORES || s.actionId === ActionId.PULSE_CHORES;
    if (isMeal && !prevWasMeal) {
      mealsCount++;
    }
    prevWasMeal = isMeal;

    switch (s.actionId) {
      case ActionId.SLEEP:
        sleepSlots++;
        break;
      case ActionId.WORK_DEEP:
        workHours += 0.25;
        rawWorkSlots++;
        break;
      case ActionId.WORK_SHALLOW:
        workHours += 0.25 * 0.85;
        rawWorkSlots++;
        break;
      case ActionId.PULSE_WORK:
        workHours += 0.25 * 0.75;
        practiceHours += 0.25 * 0.33;
        rawWorkSlots++;
        rawPracticeSlots++;
        break;
      case ActionId.PRACTICE_DEEP:
        practiceHours += 0.25;
        rawPracticeSlots++;
        break;
      case ActionId.PULSE_CHORES:
        mealChoresSlots++;
        practiceHours += 0.25 * 0.22;
        break;
      case ActionId.CHORES:
        mealChoresSlots++;
        break;
      case ActionId.CLEAN_REST:
        cleanRestSlots++;
        break;
      case ActionId.CHEAP_DOPAMINE:
        youtubeSlots++;
        break;
    }

    if (s.energyBorg !== null && Number.isFinite(s.energyBorg)) {
      energySum += s.energyBorg;
      energyN++;
    }
    if (s.dailyWillBorg !== null && Number.isFinite(s.dailyWillBorg)) {
      willSum += s.dailyWillBorg;
      willN++;
      minWill = minWill === null ? s.dailyWillBorg : Math.min(minWill, s.dailyWillBorg);
    }
    if (s.burnBorg !== null && Number.isFinite(s.burnBorg)) {
      burnSum += s.burnBorg;
      burnN++;
    }
    if (s.moodBorg !== null && Number.isFinite(s.moodBorg)) {
      moodSum += s.moodBorg;
      moodN++;
    }
  }

  const loggedHours = Number((loggedSlots * 0.25).toFixed(2));
  const youtubeHours = Number((youtubeSlots * 0.25).toFixed(2));
  return {
    loggedSlots,
    loggedHours,
    coveragePct: Math.round((loggedSlots / TICKS_PER_DAY) * 100),
    sleepHours: Number((sleepSlots * 0.25).toFixed(2)),
    workHours: Number(workHours.toFixed(2)),
    rawWorkHours: Number((rawWorkSlots * 0.25).toFixed(2)),
    practiceHours: Number(practiceHours.toFixed(2)),
    rawPracticeHours: Number((rawPracticeSlots * 0.25).toFixed(2)),
    mealChoresHours: Number((mealChoresSlots * 0.25).toFixed(2)),
    mealsCount,
    cleanRestHours: Number((cleanRestSlots * 0.25).toFixed(2)),
    youtubeHours,
    avgEnergyBorg: energyN > 0 ? Number((energySum / energyN).toFixed(1)) : null,
    avgDailyWillBorg: willN > 0 ? Number((willSum / willN).toFixed(1)) : null,
    minDailyWillBorg: minWill,
    avgBurnBorg: burnN > 0 ? Number((burnSum / burnN).toFixed(1)) : null,
    avgMoodBorg: moodN > 0 ? Number((moodSum / moodN).toFixed(1)) : null,
    cleanDay: loggedHours >= 2.0 && youtubeHours <= 0.25,
  };
}

export function createEmptyRealDay(
  dateKey: string,
  wakeTimeHm: string | null = null,
  sleepHoursOverride: number | null = null
): RealDayRecord {
  const slots = new Array<RealDaySlot | null>(TICKS_PER_DAY).fill(null);
  return {
    dateKey,
    updatedAt: new Date().toISOString(),
    wakeTimeHm: wakeTimeHm ? normalizeWakeTimeHm(wakeTimeHm) : null,
    sleepHoursOverride,
    dayNote: '',
    slots,
    stats: computeRealDayStats(slots),
  };
}

function validateOptionalBorgPoint(raw: unknown): { ok: true; point: BorgPointInput | null } | { ok: false; error: string } {
  if (raw === null || raw === undefined) return { ok: true, point: null };
  if (typeof raw !== 'object') return { ok: false, error: 'Некорректный блок ощущений Borg.' };
  const obj = raw as Record<string, unknown>;
  if (!isValidBorgScore(obj.energyBorg)) return { ok: false, error: 'energyBorg: ожидается 0..10 с шагом 0.5.' };
  if (!isValidBorgScore(obj.dailyWillBorg)) return { ok: false, error: 'dailyWillBorg: ожидается 0..10 с шагом 0.5.' };
  if (!isValidBorgScore(obj.burnBorg)) return { ok: false, error: 'burnBorg: ожидается 0..10 с шагом 0.5.' };
  if (!isValidBorgScore(obj.moodBorg)) return { ok: false, error: 'moodBorg: ожидается 0..10 с шагом 0.5.' };
  return {
    ok: true,
    point: {
      energyBorg: obj.energyBorg,
      dailyWillBorg: obj.dailyWillBorg,
      burnBorg: obj.burnBorg,
      moodBorg: obj.moodBorg,
    },
  };
}

export function validateBatchSlotsPayload(
  raw: unknown
): { ok: true; data: ValidatedBatchSlotsPayload } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: 'Некорректное тело запроса записи слотов.' };
  }
  const obj = raw as Record<string, unknown>;
  if (!isValidDateKey(obj.dateKey)) {
    return { ok: false, error: 'Некорректная дата dateKey (ожидается YYYY-MM-DD).' };
  }
  if (!Array.isArray(obj.slotIndices) || obj.slotIndices.length === 0 || obj.slotIndices.length > TICKS_PER_DAY) {
    return { ok: false, error: 'Укажите хотя бы один 15-минутный слот (от 1 до 96).' };
  }
  const uniqueSet = new Set<number>();
  for (const idx of obj.slotIndices) {
    if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx >= TICKS_PER_DAY) {
      return { ok: false, error: 'Индекс слота должен быть целым числом 0..95.' };
    }
    uniqueSet.add(idx);
  }
  const slotIndices = Array.from(uniqueSet).sort((a, b) => a - b);

  const actionId = obj.actionId;
  if (typeof actionId !== 'number' || !Number.isInteger(actionId) || actionId < 0 || actionId >= NUM_ACTIONS) {
    return { ok: false, error: 'Некорректный идентификатор действия actionId (0..8).' };
  }

  const source: 'live' | 'retroactive' = obj.source === 'live' ? 'live' : 'retroactive';

  let wakeTimeHm: string | null | undefined = undefined;
  if (obj.wakeTimeHm !== undefined) {
    if (obj.wakeTimeHm === null || obj.wakeTimeHm === '') {
      wakeTimeHm = null;
    } else if (typeof obj.wakeTimeHm === 'string') {
      const normalized = normalizeWakeTimeHm(obj.wakeTimeHm);
      if (!normalized) {
        return { ok: false, error: 'Время подъёма wakeTimeHm должно быть в формате ЧЧ:ММ или ЧЧ ММ.' };
      }
      wakeTimeHm = normalized;
    } else {
      return { ok: false, error: 'Время подъёма wakeTimeHm должно быть строкой ЧЧ:ММ.' };
    }
  }

  let sleepHoursOverride: number | null | undefined = undefined;
  if (obj.sleepHoursOverride !== undefined) {
    if (obj.sleepHoursOverride === null) {
      sleepHoursOverride = null;
    } else if (isValidSleepHoursOverride(obj.sleepHoursOverride)) {
      sleepHoursOverride = Number(obj.sleepHoursOverride.toFixed(2));
    } else {
      return { ok: false, error: 'Длительность сна должна быть от 0 до 18 часов.' };
    }
  }

  const dayNote = typeof obj.dayNote === 'string' ? obj.dayNote.trim().slice(0, 500) : undefined;

  const startCheck = validateOptionalBorgPoint(obj.startBorg);
  if (!startCheck.ok) return startCheck;
  const endCheck = validateOptionalBorgPoint(obj.endBorg);
  if (!endCheck.ok) return endCheck;

  return {
    ok: true,
    data: {
      dateKey: obj.dateKey.trim(),
      slotIndices,
      actionId: actionId as ActionId,
      source,
      wakeTimeHm,
      sleepHoursOverride,
      dayNote,
      startBorg: startCheck.point,
      endBorg: endCheck.point,
    },
  };
}

export function applyBatchSlotsToDay(
  day: RealDayRecord,
  payload: ValidatedBatchSlotsPayload,
  nowIso: string = new Date().toISOString()
): RealDayRecord {
  const nextSlots: (RealDaySlot | null)[] = Array.from({ length: TICKS_PER_DAY }, (_, i) => day.slots[i] ?? null);
  const count = payload.slotIndices.length;
  const startB = payload.startBorg ?? null;
  const endB = payload.endBorg ?? startB;

  payload.slotIndices.forEach((slotIdx, pos) => {
    const t = count <= 1 ? 1 : pos / (count - 1);
    const interp = (a: number, b: number) => roundHalfBorg(a + (b - a) * t);

    nextSlots[slotIdx] = {
      slot: slotIdx,
      timeHm: slotIndexToHm(slotIdx),
      actionId: payload.actionId,
      energyBorg: startB && endB ? interp(startB.energyBorg, endB.energyBorg) : null,
      dailyWillBorg: startB && endB ? interp(startB.dailyWillBorg, endB.dailyWillBorg) : null,
      burnBorg: startB && endB ? interp(startB.burnBorg, endB.burnBorg) : null,
      moodBorg: startB && endB ? interp(startB.moodBorg, endB.moodBorg) : null,
      source: payload.source,
      loggedAt: nowIso,
    };
  });

  return {
    dateKey: day.dateKey,
    updatedAt: nowIso,
    wakeTimeHm: payload.wakeTimeHm !== undefined ? payload.wakeTimeHm : day.wakeTimeHm,
    sleepHoursOverride:
      payload.sleepHoursOverride !== undefined ? payload.sleepHoursOverride : (day.sleepHoursOverride ?? null),
    dayNote: payload.dayNote !== undefined ? payload.dayNote : day.dayNote,
    slots: nextSlots,
    stats: computeRealDayStats(nextSlots),
  };
}

export function clearSlotsOnDay(
  day: RealDayRecord,
  slotIndices: number[],
  nowIso: string = new Date().toISOString()
): RealDayRecord {
  const nextSlots: (RealDaySlot | null)[] = Array.from({ length: TICKS_PER_DAY }, (_, i) => day.slots[i] ?? null);
  for (const idx of slotIndices) {
    if (Number.isInteger(idx) && idx >= 0 && idx < TICKS_PER_DAY) {
      nextSlots[idx] = null;
    }
  }
  return {
    ...day,
    updatedAt: nowIso,
    slots: nextSlots,
    stats: computeRealDayStats(nextSlots),
  };
}

/**
 * Computes rolling 7-day real statistics & homeostatic sleep debt across logged real days.
 * Feeds directly into the Live 206-Year PPO Advisor so recommendations adapt to multi-day history.
 */
export function computeRollingHistoryFromRealDays(
  days: Pick<RealDayRecord, 'dateKey' | 'sleepHoursOverride' | 'stats'>[],
  targetSleepHours = 9.1
): RollingRealHistorySummary {
  const nonEmpty = days
    .filter((d) => d.stats.loggedSlots > 0 || getEffectiveDaySleepHours(d) > 0)
    .sort((a, b) => b.dateKey.localeCompare(a.dateKey));

  if (nonEmpty.length === 0) {
    return {
      daysWithData: 0,
      totalLoggedHoursAllTime: 0,
      totalPracticeHoursAllTime: 0,
      totalWorkHoursAllTime: 0,
      rollingSleepHours7d: Number(targetSleepHours.toFixed(2)),
      rollingSleepDebtHours: 0,
      rollingPracticeHours7d: 0,
      rollingWorkHours7d: 0,
      rollingYoutubeHours7d: 0,
      rollingCleanDayRatio7d: 0.5,
    };
  }

  let totalLoggedHoursAllTime = 0;
  let totalPracticeHoursAllTime = 0;
  let totalWorkHoursAllTime = 0;
  for (const d of nonEmpty) {
    totalLoggedHoursAllTime += d.stats.loggedHours;
    totalPracticeHoursAllTime += d.stats.practiceHours;
    totalWorkHoursAllTime += d.stats.workHours;
  }

  const recent7 = nonEmpty.slice(0, 7);
  const sleepDays = recent7.filter((d) => getEffectiveDaySleepHours(d) >= 3.0);
  const rollingSleepHours7d =
    sleepDays.length > 0
      ? sleepDays.reduce((s, d) => s + getEffectiveDaySleepHours(d), 0) / sleepDays.length
      : targetSleepHours;

  // Rolling sleep debt accumulates shortfalls over recent sleep-logged days (decayed)
  let sleepDebt = 0;
  for (const d of [...sleepDays].reverse()) {
    const diff = targetSleepHours - getEffectiveDaySleepHours(d);
    sleepDebt = Math.max(0, Math.min(10, sleepDebt * 0.75 + diff));
  }

  const n7 = recent7.length;
  const rollingPracticeHours7d = recent7.reduce((s, d) => s + d.stats.practiceHours, 0) / n7;
  const rollingWorkHours7d = recent7.reduce((s, d) => s + d.stats.workHours, 0) / n7;
  const rollingYoutubeHours7d = recent7.reduce((s, d) => s + d.stats.youtubeHours, 0) / n7;
  const cleanCount = recent7.filter((d) => d.stats.cleanDay).length;

  return {
    daysWithData: nonEmpty.length,
    totalLoggedHoursAllTime: Number(totalLoggedHoursAllTime.toFixed(2)),
    totalPracticeHoursAllTime: Number(totalPracticeHoursAllTime.toFixed(2)),
    totalWorkHoursAllTime: Number(totalWorkHoursAllTime.toFixed(2)),
    rollingSleepHours7d: Number(rollingSleepHours7d.toFixed(2)),
    rollingSleepDebtHours: Number(sleepDebt.toFixed(2)),
    rollingPracticeHours7d: Number(rollingPracticeHours7d.toFixed(2)),
    rollingWorkHours7d: Number(rollingWorkHours7d.toFixed(2)),
    rollingYoutubeHours7d: Number(rollingYoutubeHours7d.toFixed(2)),
    rollingCleanDayRatio7d: Number((cleanCount / n7).toFixed(2)),
  };
}

/**
 * Extracts consecutive Borg-annotated 15-min slot trajectories from real days as ExperimentCheckin[]
 * so closed-loop Physics Calibration works seamlessly even when the user logs multi-hour blocks retroactively!
 */
export function extractCalibrationCheckinsFromRealDays(days: RealDayRecord[]): ExperimentCheckin[] {
  const out: ExperimentCheckin[] = [];
  const sortedDays = [...days].sort((a, b) => a.dateKey.localeCompare(b.dateKey));

  for (const day of sortedDays) {
    let runIndex = 0;
    let prevSlotNum = -10;
    for (let i = 0; i < TICKS_PER_DAY; i++) {
      const s = day.slots[i];
      if (
        !s ||
        s.dailyWillBorg === null ||
        s.energyBorg === null ||
        s.burnBorg === null ||
        s.moodBorg === null
      ) {
        continue;
      }
      // Only keep retroactive slots here (live slots already exist in checkins.jsonl)
      if (s.source === 'live') {
        continue;
      }
      if (i - prevSlotNum > 3) {
        runIndex++;
      }
      prevSlotNum = i;
      const sessionId = `realday_${day.dateKey.replace(/-/g, '')}_r${runIndex}`;
      const tsIso = `${day.dateKey}T${s.timeHm}:00.000Z`;
      const cravingBorg = roundHalfBorg(Math.min(10, s.burnBorg * 0.85 + (s.actionId === ActionId.CHEAP_DOPAMINE ? 2.0 : 1.0)));

      out.push({
        id: `rd_${day.dateKey}_${i}`,
        sessionId,
        questId: 'quest_ai_copilot_live',
        timestamp: tsIso,
        elapsedMinutes: i * 15,
        actualActionId: s.actionId,
        aiRecommendedActionId: null,
        followedAi: null,
        energyBorg: s.energyBorg,
        dailyWillBorg: s.dailyWillBorg,
        macroWillKnown: false,
        macroWillBorg: null,
        moodBorg: s.moodBorg,
        resistanceBorg: s.burnBorg,
        cravingBorg,
        burnIntensityBorg: s.burnBorg,
        workDoneTodayHours: day.stats.workHours,
        practiceDoneTodayHours: day.stats.practiceHours,
        note: day.dayNote,
      });
    }
  }
  return out;
}

/**
 * Finds all empty (unlogged) 15-minute slot indices between wake-up slot and `upToSlot` (inclusive)
 * so the user can highlight all missed slots in 1 click without overwriting already-logged slots.
 */
export function findMissedSlotIndices(
  day: RealDayRecord,
  wakeTimeHm: string | null,
  upToSlot: number = TICKS_PER_DAY - 1
): number[] {
  const clampedEnd = Math.max(0, Math.min(TICKS_PER_DAY - 1, Math.floor(upToSlot)));
  const wakeIdx = wakeTimeHm ? hmToSlotIndex(wakeTimeHm) : null;
  const startIdx = wakeIdx !== null && wakeIdx <= clampedEnd ? wakeIdx : 0;
  const missed: number[] = [];
  for (let i = startIdx; i <= clampedEnd; i++) {
    if (!day.slots[i]) {
      missed.push(i);
    }
  }
  return missed;
}

/**
 * Reconstructs a complete SimState snapshot at a specific 15-min slot (`0..95`) of a RealDayRecord
 * so ColonyView's "Мой реальный день" mode supports full day rollback and smooth 96-slot slider scrubbing!
 * Uses unclipped subjective morning willpower (100% scale, or autoMorningCapRatio from DB — zero hardcoded 30% cut).
 */
export function reconstructRealDayStateAtSlot(
  day: RealDayRecord,
  targetSlotIdx: number,
  config: PhysicsConfig,
  dna: CalibratedDNA,
  rollingHistory?: RollingRealHistorySummary
): {
  state: SimState;
  slotEntry: RealDaySlot | null;
  slotTimeHm: string;
  loggedUpToSlotHours: number;
} {
  const clampedSlot = Math.max(0, Math.min(TICKS_PER_DAY - 1, Math.floor(targetSlotIdx)));
  const personalConfig: PhysicsConfig = {
    ...config,
    morningCapMode: config.morningCapMode === 'sim_coma' ? 'auto_db' : config.morningCapMode ?? 'auto_db',
  };

  // Find earliest Borg-annotated waking slot on this day to initialize subjective morning tank (0..10 -> 0..100%)
  const firstBorgSlot = day.slots.find((s) => s !== null && s.actionId !== ActionId.SLEEP && s.dailyWillBorg !== null);
  const priorDaysPractice = Math.max(
    0,
    (rollingHistory?.totalPracticeHoursAllTime ?? day.stats.practiceHours) - day.stats.practiceHours
  );
  const startDayTotalPractice = 34.82 + priorDaysPractice;
  const effectiveSleepLastNight =
    getEffectiveDaySleepHours(day) > 0
      ? getEffectiveDaySleepHours(day)
      : (rollingHistory?.rollingSleepHours7d ?? dna.avgSleepHours);

  const st = createInitialState(personalConfig, {
    initialPracticeHours: startDayTotalPractice,
    initialHabit: computeHabitFromPracticeHours(startDayTotalPractice, personalConfig),
    initialDopamineHabit: dna.initialDopamineHabit,
    initialMacroWill: 50,
    initialHoursAwake: 0,
    initialSleepDebtHours: rollingHistory?.rollingSleepDebtHours ?? 0,
    initialRollingSleepHours: rollingHistory?.rollingSleepHours7d ?? dna.avgSleepHours,
    initialRollingCleanDayRatio: rollingHistory?.rollingCleanDayRatio7d ?? 0.5,
    startHour: 0,
  });
  st.sleepLastNightHours = effectiveSleepLastNight;

  const fullTankCap = computeRestedDailyWillCap(st.habit, personalConfig, st.dopamineHabit);
  const autoRatio = Math.max(0.3, Math.min(1.0, personalConfig.autoMorningCapRatio ?? 1.0));
  st.dailyWillCap = fullTankCap * autoRatio;
  st.dailyWill = firstBorgSlot?.dailyWillBorg !== null && firstBorgSlot?.dailyWillBorg !== undefined
    ? (firstBorgSlot.dailyWillBorg / 10) * fullTankCap
    : st.dailyWillCap;
  st.dailyWillCap = Math.max(st.dailyWillCap, st.dailyWill);
  st.cnsComa = false;

  const rng = createRng(2026);
  let cur = st;
  let loggedCountUpTo = 0;
  const wakeSlot = day.wakeTimeHm ? hmToSlotIndex(day.wakeTimeHm) : null;

  for (let i = 0; i <= clampedSlot; i++) {
    const entry = day.slots[i] ?? null;
    cur.tickInDay = i;
    if (wakeSlot !== null && i === wakeSlot) {
      cur.hoursAwake = 0;
      cur.ticksSinceWake = 0;
      if (firstBorgSlot?.dailyWillBorg !== null && firstBorgSlot?.dailyWillBorg !== undefined) {
        cur.dailyWill = (firstBorgSlot.dailyWillBorg / 10) * fullTankCap;
      } else {
        cur.dailyWill = cur.dailyWillCap;
      }
    }

    if (entry) {
      loggedCountUpTo++;
      const stepped = stepEnvironment(cur, entry.actionId, personalConfig, dna, rng);
      cur = stepped.state;
      // Anchor directly to user's subjective 0..10 Borg ratings whenever recorded on this slot!
      if (entry.energyBorg !== null) cur.energy = borgToPct(entry.energyBorg);
      if (entry.dailyWillBorg !== null) {
        cur.dailyWill = (entry.dailyWillBorg / 10) * fullTankCap;
        cur.dailyWillCap = Math.max(cur.dailyWillCap, cur.dailyWill);
      }
      if (entry.burnBorg !== null) {
        cur.resistance = borgToPct(entry.burnBorg);
      }
      if (entry.moodBorg !== null) {
        cur.mood = borgToPct(entry.moodBorg);
      }
      cur.lastAction = entry.actionId;
    } else {
      // Unlogged slot: gently advance awake time after wakeSlot without inventing fake work/practice hours
      const beforeWake = wakeSlot !== null && i < wakeSlot;
      if (beforeWake) {
        cur.lastAction = ActionId.SLEEP;
      } else {
        cur.hoursAwake = Math.min(24, cur.hoursAwake + 0.25);
        cur.ticksSinceWake = (cur.ticksSinceWake ?? 0) + 1;
        cur.satiety = Math.max(15, cur.satiety - 2.2);
        cur.energy = Math.max(15, cur.energy - 0.9);
        if (i === clampedSlot) {
          cur.lastAction = ActionId.CLEAN_REST;
        }
      }
    }
  }

  // Populate full 96-slot visual bar from the entire day's saved slots while positioning cursor at clampedSlot
  const fullSchedule = Array.from({ length: TICKS_PER_DAY }, (_, idx) => day.slots[idx]?.actionId ?? null);
  const fullBreaks = Array.from(
    { length: TICKS_PER_DAY },
    (_, idx) => day.slots[idx]?.actionId === ActionId.CHEAP_DOPAMINE
  );
  const upToStats = computeRealDayStats(day.slots.map((s, idx) => (idx <= clampedSlot ? s : null)));

  const cumulativePracticeAtSlot = Number((startDayTotalPractice + upToStats.practiceHours).toFixed(2));
  const displaySleepHours =
    upToStats.sleepHours > 0 ? upToStats.sleepHours : (getEffectiveDaySleepHours(day) > 0 ? getEffectiveDaySleepHours(day) : 0);
  cur = {
    ...cur,
    tickInDay: clampedSlot,
    workTodayHours: upToStats.workHours,
    practiceTodayHours: upToStats.practiceHours,
    choresTodayHours: upToStats.mealChoresHours,
    sleepTodayHours: displaySleepHours,
    sleepLastNightHours: effectiveSleepLastNight,
    dopamineTodayHours: upToStats.youtubeHours,
    mealsToday: upToStats.mealsCount,
    todaySchedule: fullSchedule,
    todayBreakFlags: fullBreaks,
    totalPracticeHours: cumulativePracticeAtSlot,
    habit: computeHabitFromPracticeHours(cumulativePracticeAtSlot, personalConfig),
  };

  return {
    state: cur,
    slotEntry: day.slots[clampedSlot] ?? null,
    slotTimeHm: slotIndexToHm(clampedSlot),
    loggedUpToSlotHours: Number((loggedCountUpTo * 0.25).toFixed(2)),
  };
}
