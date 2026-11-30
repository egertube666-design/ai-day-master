import { ActionId, CalibratedDNA, NUM_ACTIONS, PhysicsConfig, SimState, TICKS_PER_DAY } from './types';
import { borgToPct, coerceSoftBorgScore, ExperimentCheckin, isValidBorgScore, normalizeWakeTimeHm, roundBorg } from './experiments';
import {
  computeHabitFromPracticeHours,
  computeRestedDailyWillCap,
  createInitialState,
  createRng,
  encodeObservation,
  getActionMask,
  stepEnvironment,
} from './lifeEnv';
import type { PersonalReplaySample } from '../rl/ppo';

export interface DayNoteEntry {
  id: string;
  timeHm: string;
  slotRangeLabel?: string;
  actionId?: ActionId | null;
  text: string;
  createdAt: string;
}

export interface RealDaySlot {
  slot: number; // 0..95 (0 = 00:00..00:15, 52 = 13:00..13:15, 95 = 23:45..24:00)
  timeHm: string; // "HH:MM" start of 15-min block
  actionId: ActionId;
  energyBorg: number | null;
  dailyWillBorg: number | null;
  burnBorg: number | null;
  moodBorg: number | null;
  note?: string;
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
  practiceHours: number; // effective practice hours (PRACTICE_DEEP 1.0x, DHYANA 0.40x, PULSE_WORK 0.33x, PULSE_CHORES 0.22x)
  rawPracticeHours: number;
  dhyanaHours: number;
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
  workDoneForToday?: boolean;
  dayNote: string;
  notesLog?: DayNoteEntry[];
  slots: (RealDaySlot | null)[]; // length 96
  stats: RealDayStats;
}

export interface RealDayIndexRow {
  dateKey: string;
  updatedAt: string;
  wakeTimeHm: string | null;
  sleepHoursOverride?: number | null;
  workDoneForToday?: boolean;
  dayNote: string;
  notesCount?: number;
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
  allDays?: RealDayRecord[];
  days: RealDayIndexRow[];
  rollingHistory: RollingRealHistorySummary;
}

export interface BorgPointInput {
  energyBorg: number;
  dailyWillBorg: number;
  burnBorg: number;
  moodBorg: number;
}

export type BatchSlotBorgMode = 'auto_end' | 'interpolate' | 'uniform' | 'none';

export interface ValidatedBatchSlotsPayload {
  dateKey: string;
  slotIndices: number[];
  actionId: ActionId;
  source: 'live' | 'retroactive';
  borgMode?: BatchSlotBorgMode;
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

function roundBorgStep(val: number): number {
  return roundBorg(val);
}

export function computeRealDayStats(slots: (RealDaySlot | null)[]): RealDayStats {
  let loggedSlots = 0;
  let sleepSlots = 0;
  let workHours = 0;
  let rawWorkSlots = 0;
  let practiceHours = 0;
  let rawPracticeSlots = 0;
  let dhyanaSlots = 0;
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
      case ActionId.DHYANA:
        dhyanaSlots++;
        practiceHours += 0.25 * 0.4;
        rawPracticeSlots++;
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
    dhyanaHours: Number((dhyanaSlots * 0.25).toFixed(2)),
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
    notesLog: [],
    slots,
    stats: computeRealDayStats(slots),
  };
}

export function formatDayNoteSummaryFromLog(notesLog: DayNoteEntry[], fallbackDayNote = ''): string {
  if (!notesLog || notesLog.length === 0) return fallbackDayNote;
  return notesLog
    .map((n) => `[${n.slotRangeLabel ?? n.timeHm}] ${n.text}`)
    .join(' · ')
    .slice(0, 2000);
}

export function normalizeDayNotesLog(day: Pick<RealDayRecord, 'dayNote' | 'notesLog' | 'slots' | 'updatedAt'>): DayNoteEntry[] {
  const map = new Map<string, DayNoteEntry>();
  if (Array.isArray(day.notesLog)) {
    for (const raw of day.notesLog) {
      if (!raw || typeof raw.text !== 'string' || !raw.text.trim()) continue;
      const text = raw.text.trim().slice(0, 500);
      const timeHm = isValidHm24(raw.timeHm) ? raw.timeHm : '00:00';
      const dedupKey = `${timeHm}|${raw.slotRangeLabel ?? ''}|${text}`;
      if (!map.has(dedupKey)) {
        map.set(dedupKey, {
          id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `note_${timeHm.replace(':', '')}_${map.size}`,
          timeHm,
          slotRangeLabel: raw.slotRangeLabel,
          actionId: typeof raw.actionId === 'number' ? raw.actionId : null,
          text,
          createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : day.updatedAt,
        });
      }
    }
  }
  // Recover any legacy dayNote string if notesLog was empty
  if (map.size === 0 && typeof day.dayNote === 'string' && day.dayNote.trim()) {
    const legacyText = day.dayNote.trim().slice(0, 500);
    map.set(`00:00||${legacyText}`, {
      id: 'note_legacy_0',
      timeHm: '00:00',
      text: legacyText,
      createdAt: day.updatedAt,
    });
  }
  return Array.from(map.values()).sort((a, b) => a.timeHm.localeCompare(b.timeHm) || a.createdAt.localeCompare(b.createdAt));
}

export function appendDayNoteToRecord(
  day: RealDayRecord,
  input: {
    id?: string;
    text: string;
    timeHm?: string;
    slotRangeLabel?: string;
    actionId?: ActionId | null;
    nowIso?: string;
  }
): { day: RealDayRecord; entry: DayNoteEntry | null } {
  const trimmed = input.text.trim().slice(0, 500);
  if (!trimmed) return { day, entry: null };

  const nowIso = input.nowIso ?? new Date().toISOString();
  const timeHm = input.timeHm && isValidHm24(input.timeHm) ? input.timeHm : slotIndexToHm(0);
  const existingLog = normalizeDayNotesLog(day);
  const dedupKey = `${timeHm}|${input.slotRangeLabel ?? ''}|${trimmed}`;
  const already = existingLog.find((n) => `${n.timeHm}|${n.slotRangeLabel ?? ''}|${n.text}` === dedupKey);
  if (already) {
    return {
      day: {
        ...day,
        notesLog: existingLog,
        dayNote: formatDayNoteSummaryFromLog(existingLog, day.dayNote),
      },
      entry: already,
    };
  }

  const entry: DayNoteEntry = {
    id:
      typeof input.id === 'string' && input.id.trim()
        ? input.id.trim()
        : `note_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    timeHm,
    slotRangeLabel: input.slotRangeLabel,
    actionId: input.actionId ?? null,
    text: trimmed,
    createdAt: nowIso,
  };
  const nextLog = [...existingLog, entry].sort(
    (a, b) => a.timeHm.localeCompare(b.timeHm) || a.createdAt.localeCompare(b.createdAt)
  );
  return {
    day: {
      ...day,
      updatedAt: nowIso,
      notesLog: nextLog,
      dayNote: formatDayNoteSummaryFromLog(nextLog, trimmed),
    },
    entry,
  };
}

export function removeDayNoteFromRecord(
  day: RealDayRecord,
  noteId: string,
  nowIso: string = new Date().toISOString()
): RealDayRecord {
  const existingLog = normalizeDayNotesLog(day);
  const removed = existingLog.find((n) => n.id === noteId);
  const nextLog = existingLog.filter((n) => n.id !== noteId);
  const nextSlots = day.slots.map((s) => {
    if (!s || !removed || s.note !== removed.text) return s;
    const copy = { ...s };
    delete copy.note;
    return copy;
  });
  return {
    ...day,
    updatedAt: nowIso,
    notesLog: nextLog,
    dayNote: formatDayNoteSummaryFromLog(nextLog, ''),
    slots: nextSlots,
  };
}

function validateOptionalBorgPoint(raw: unknown): { ok: true; point: BorgPointInput | null } | { ok: false; error: string } {
  if (raw === null || raw === undefined) return { ok: true, point: null };
  if (typeof raw !== 'object') return { ok: false, error: 'Некорректный блок ощущений Borg.' };
  const obj = raw as Record<string, unknown>;
  if (!isValidBorgScore(obj.energyBorg)) return { ok: false, error: 'energyBorg: ожидается 0..10 (шаг 0.05).' };
  if (!isValidBorgScore(obj.dailyWillBorg)) return { ok: false, error: 'dailyWillBorg: ожидается 0..10 (шаг 0.05).' };
  if (!isValidBorgScore(obj.burnBorg)) return { ok: false, error: 'burnBorg: ожидается 0..10 (шаг 0.05).' };
  if (!isValidBorgScore(obj.moodBorg)) return { ok: false, error: 'moodBorg: ожидается 0..10 (шаг 0.05).' };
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
    return { ok: false, error: 'Некорректный идентификатор действия actionId (0..9).' };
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

  const rawBorgMode = obj.borgMode;
  const borgMode: BatchSlotBorgMode | undefined =
    rawBorgMode === 'auto_end' ||
    rawBorgMode === 'interpolate' ||
    rawBorgMode === 'uniform' ||
    rawBorgMode === 'none'
      ? rawBorgMode
      : undefined;

  return {
    ok: true,
    data: {
      dateKey: obj.dateKey.trim(),
      slotIndices,
      actionId: actionId as ActionId,
      source,
      borgMode,
      wakeTimeHm,
      sleepHoursOverride,
      dayNote,
      startBorg: startCheck.point,
      endBorg: endCheck.point,
    },
  };
}

/**
 * Finds the most recent Borg-rated slot immediately preceding `firstSlotIdx` (within up to 2 slots,
 * i.e. <= 30m gap) that belongs to the current waking period (or a morning baseline stamped on the last sleep slot).
 */
export function findPrecedingBorgAnchorSlot(
  day: Pick<RealDayRecord, 'slots'>,
  firstSlotIdx: number
): RealDaySlot | null {
  for (let i = firstSlotIdx - 1; i >= Math.max(0, firstSlotIdx - 2); i--) {
    const s = day.slots[i];
    if (!s) continue;
    if (
      s.energyBorg !== null &&
      s.dailyWillBorg !== null &&
      s.burnBorg !== null &&
      s.moodBorg !== null
    ) {
      return s;
    }
    // Stop if we hit an unrated sleep wall
    if (s.actionId === ActionId.SLEEP) {
      return null;
    }
  }
  return null;
}

/**
 * Determines whether recording at `targetSlotIndices` (with `actionId`) represents the initial baseline
 * of the waking day (either the last block of sleep or the first block right after sleep / first waking reading),
 * in which case `-15m` onion-skinning ghost marks MUST be hidden so they never distract the user.
 * Otherwise returns up to 3 consecutive waking Borg slots (`-15m`, `-30m`, `-45m`) from the same waking period.
 */
export function computeWakingOnionContext(
  day: Pick<RealDayRecord, 'slots' | 'wakeTimeHm'>,
  targetSlotIndices: number[],
  fallbackLiveSlot: number,
  effectiveWakeTimeHm: string | null,
  actionId: ActionId
): {
  isInitialDayReading: boolean;
  reasonRu: string | null;
  previousSlots: RealDaySlot[];
} {
  const firstSlot =
    targetSlotIndices.length > 0
      ? Math.min(...targetSlotIndices)
      : Math.max(0, Math.min(TICKS_PER_DAY - 1, Math.floor(fallbackLiveSlot)));

  if (actionId === ActionId.SLEEP) {
    return {
      isInitialDayReading: true,
      reasonRu: 'Запись сна · без сравнения с −15м',
      previousSlots: [],
    };
  }

  const wakeIdx = effectiveWakeTimeHm
    ? hmToSlotIndex(effectiveWakeTimeHm)
    : day.wakeTimeHm
      ? hmToSlotIndex(day.wakeTimeHm)
      : null;

  const existingAtFirst = day.slots[firstSlot] ?? null;
  const prevImmediate = firstSlot > 0 ? (day.slots[firstSlot - 1] ?? null) : null;

  // Explicitly on the last block of sleep or the very first slot immediately following sleep / wakeTimeHm
  if (
    existingAtFirst?.actionId === ActionId.SLEEP ||
    prevImmediate?.actionId === ActionId.SLEEP ||
    (wakeIdx !== null && (firstSlot === wakeIdx || firstSlot === wakeIdx - 1))
  ) {
    return {
      isInitialDayReading: true,
      reasonRu: 'Начальный замер дня после сна · чисто с листа',
      previousSlots: [],
    };
  }

  // Scan backwards within the current waking period (stopping at sleep or wakeIdx)
  const stopBound = wakeIdx !== null && wakeIdx <= firstSlot ? wakeIdx : 0;
  const wakingBorgBefore: RealDaySlot[] = [];
  for (let i = firstSlot - 1; i >= stopBound; i--) {
    const s = day.slots[i];
    if (!s) continue;
    if (s.actionId === ActionId.SLEEP) {
      // If the user recorded morning baseline on the last slot of sleep, include it ONLY if firstSlot > i + 1
      if (
        s.dailyWillBorg !== null &&
        s.energyBorg !== null &&
        s.burnBorg !== null &&
        s.moodBorg !== null
      ) {
        wakingBorgBefore.push(s);
      }
      break;
    }
    if (
      s.dailyWillBorg !== null &&
      s.energyBorg !== null &&
      s.burnBorg !== null &&
      s.moodBorg !== null
    ) {
      wakingBorgBefore.push(s);
    }
  }

  if (wakingBorgBefore.length === 0) {
    return {
      isInitialDayReading: true,
      reasonRu: 'Первый замер за день · без риски −15м',
      previousSlots: [],
    };
  }

  // Keep only recent slots within 3 hours (12 slots) of firstSlot so stale morning marks don't haunt evening logs
  const nearby = wakingBorgBefore.filter((s) => firstSlot - s.slot <= 12).slice(0, 3);
  return {
    isInitialDayReading: false,
    reasonRu: null,
    previousSlots: nearby,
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
  const mode: BatchSlotBorgMode =
    payload.borgMode ??
    (!startB && !endB
      ? 'none'
      : startB && endB && (
            startB.dailyWillBorg !== endB.dailyWillBorg ||
            startB.energyBorg !== endB.energyBorg ||
            startB.burnBorg !== endB.burnBorg ||
            startB.moodBorg !== endB.moodBorg
          )
        ? 'interpolate'
        : 'uniform');

  const firstIdx = payload.slotIndices[0];
  const prevAnchor =
    mode === 'auto_end' && count >= 2 && payload.actionId !== ActionId.SLEEP
      ? findPrecedingBorgAnchorSlot(day, firstIdx)
      : null;

  payload.slotIndices.forEach((slotIdx, pos) => {
    let slotBorg: BorgPointInput | null = null;

    if (mode === 'none' || (!startB && !endB)) {
      slotBorg = null;
    } else if (count === 1) {
      slotBorg = endB ?? startB;
    } else if (mode === 'auto_end') {
      const targetEnd = endB ?? startB;
      if (!targetEnd) {
        slotBorg = null;
      } else if (payload.actionId === ActionId.SLEEP) {
        // Multi-slot sleep with a wake-up rating: attach Borg ONLY to the final block of sleep!
        slotBorg = pos === count - 1 ? targetEnd : null;
      } else if (prevAnchor) {
        // Automatically stretch transition from preceding slot (t=0) to end of block (t=1)
        const t = (pos + 1) / count;
        const interp = (a: number, b: number) => roundBorgStep(a + (b - a) * t);
        slotBorg = {
          energyBorg: interp(prevAnchor.energyBorg!, targetEnd.energyBorg),
          dailyWillBorg: interp(prevAnchor.dailyWillBorg!, targetEnd.dailyWillBorg),
          burnBorg: interp(prevAnchor.burnBorg!, targetEnd.burnBorg),
          moodBorg: interp(prevAnchor.moodBorg!, targetEnd.moodBorg),
        };
      } else {
        // Unrated gap before this block (or initial multi-slot morning block):
        // Pin Borg to the end slot of the block so we never fabricate fake 0.0-drain intervals!
        slotBorg = pos === count - 1 ? targetEnd : null;
      }
    } else if (mode === 'interpolate' && startB && endB) {
      const t = count <= 1 ? 1 : pos / (count - 1);
      const interp = (a: number, b: number) => roundBorgStep(a + (b - a) * t);
      slotBorg = {
        energyBorg: interp(startB.energyBorg, endB.energyBorg),
        dailyWillBorg: interp(startB.dailyWillBorg, endB.dailyWillBorg),
        burnBorg: interp(startB.burnBorg, endB.burnBorg),
        moodBorg: interp(startB.moodBorg, endB.moodBorg),
      };
    } else {
      const flat = endB ?? startB;
      slotBorg = flat ? { ...flat } : null;
    }

    const prevExistingSlot = day.slots[slotIdx] ?? null;
    const incomingSlotNote = payload.dayNote && payload.dayNote.trim() ? payload.dayNote.trim() : undefined;
    const preservedNote = incomingSlotNote ?? prevExistingSlot?.note;

    nextSlots[slotIdx] = {
      slot: slotIdx,
      timeHm: slotIndexToHm(slotIdx),
      actionId: payload.actionId,
      energyBorg: slotBorg ? slotBorg.energyBorg : null,
      dailyWillBorg: slotBorg ? slotBorg.dailyWillBorg : null,
      burnBorg: slotBorg ? slotBorg.burnBorg : null,
      moodBorg: slotBorg ? slotBorg.moodBorg : null,
      ...(preservedNote ? { note: preservedNote } : {}),
      source: payload.source,
      loggedAt: nowIso,
    };
  });

  const baseUpdated: RealDayRecord = {
    dateKey: day.dateKey,
    updatedAt: nowIso,
    wakeTimeHm: payload.wakeTimeHm !== undefined ? payload.wakeTimeHm : day.wakeTimeHm,
    sleepHoursOverride:
      payload.sleepHoursOverride !== undefined ? payload.sleepHoursOverride : (day.sleepHoursOverride ?? null),
    ...(day.workDoneForToday !== undefined ? { workDoneForToday: Boolean(day.workDoneForToday) } : {}),
    dayNote: day.dayNote,
    notesLog: normalizeDayNotesLog(day),
    slots: nextSlots,
    stats: computeRealDayStats(nextSlots),
  };

  if (payload.dayNote && payload.dayNote.trim()) {
    const firstSlotHm = slotIndexToHm(payload.slotIndices[0]);
    const rangeLabel =
      payload.slotIndices.length >= 2 ? slotRangeToLabel(payload.slotIndices) : firstSlotHm;
    return appendDayNoteToRecord(baseUpdated, {
      text: payload.dayNote,
      timeHm: firstSlotHm,
      slotRangeLabel: rangeLabel,
      actionId: payload.actionId,
      nowIso,
    }).day;
  }

  return {
    ...baseUpdated,
    dayNote: formatDayNoteSummaryFromLog(baseUpdated.notesLog ?? [], baseUpdated.dayNote),
  };
}

/**
 * Non-destructively merges two RealDayRecord snapshots for the same dateKey (e.g., server disk vs browser localStorage vault)
 * so container restarts, offline edits, or tab reloads NEVER lose any logged slots, Borg scores, wake/sleep settings, or notes!
 */
export function mergeRealDayRecords(a: RealDayRecord, b: RealDayRecord): RealDayRecord {
  const aNewer = (a.updatedAt || '') >= (b.updatedAt || '');
  const primary = aNewer ? a : b;
  const secondary = aNewer ? b : a;

  const mergedSlots: (RealDaySlot | null)[] = Array.from({ length: TICKS_PER_DAY }, (_, idx) => {
    const sa = a.slots[idx] ?? null;
    const sb = b.slots[idx] ?? null;
    if (!sa) return sb;
    if (!sb) return sa;
    const sNewer = (sa.loggedAt || '') >= (sb.loggedAt || '') ? sa : sb;
    const sOlder = sNewer === sa ? sb : sa;
    const note = sNewer.note ?? sOlder.note;
    return {
      ...sNewer,
      energyBorg: sNewer.energyBorg ?? sOlder.energyBorg,
      dailyWillBorg: sNewer.dailyWillBorg ?? sOlder.dailyWillBorg,
      burnBorg: sNewer.burnBorg ?? sOlder.burnBorg,
      moodBorg: sNewer.moodBorg ?? sOlder.moodBorg,
      ...(note ? { note } : {}),
    };
  });

  const combinedLog = normalizeDayNotesLog({
    dayNote: primary.dayNote || secondary.dayNote,
    notesLog: [...normalizeDayNotesLog(a), ...normalizeDayNotesLog(b)],
    slots: mergedSlots,
    updatedAt: primary.updatedAt || secondary.updatedAt,
  });

  const wakeTimeHm = primary.wakeTimeHm ?? secondary.wakeTimeHm ?? null;
  const sleepHoursOverride =
    isValidSleepHoursOverride(primary.sleepHoursOverride) && (primary.sleepHoursOverride ?? 0) > 0
      ? primary.sleepHoursOverride
      : isValidSleepHoursOverride(secondary.sleepHoursOverride) && (secondary.sleepHoursOverride ?? 0) > 0
        ? secondary.sleepHoursOverride
        : (primary.sleepHoursOverride ?? secondary.sleepHoursOverride ?? null);

  const primaryHasFewerSlots = primary.stats.loggedSlots < secondary.stats.loggedSlots;
  const workDoneForToday = primaryHasFewerSlots
    ? Boolean(primary.workDoneForToday) || Boolean(secondary.workDoneForToday)
    : primary.workDoneForToday !== undefined
      ? Boolean(primary.workDoneForToday)
      : Boolean(secondary.workDoneForToday);

  return {
    dateKey: primary.dateKey,
    updatedAt: primary.updatedAt || secondary.updatedAt || new Date().toISOString(),
    wakeTimeHm,
    sleepHoursOverride,
    workDoneForToday,
    notesLog: combinedLog,
    dayNote: formatDayNoteSummaryFromLog(combinedLog, primary.dayNote || secondary.dayNote),
    slots: mergedSlots,
    stats: computeRealDayStats(mergedSlots),
  };
}

/**
 * Validates and sanitizes an untrusted RealDayRecord object (from disk, browser vault sync, or JSON import)
 * so malformed fields never corrupt project files in data/real_days/.
 */
export function sanitizeRealDayRecord(raw: unknown): RealDayRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (!isValidDateKey(obj.dateKey)) return null;
  const dateKey = obj.dateKey.trim();
  const updatedAt =
    typeof obj.updatedAt === 'string' && obj.updatedAt.trim().length >= 10
      ? obj.updatedAt.trim().slice(0, 40)
      : new Date().toISOString();
  const wakeTimeHm =
    typeof obj.wakeTimeHm === 'string' && obj.wakeTimeHm.trim()
      ? normalizeWakeTimeHm(obj.wakeTimeHm)
      : null;
  const sleepHoursOverride = isValidSleepHoursOverride(obj.sleepHoursOverride)
    ? Number(obj.sleepHoursOverride.toFixed(2))
    : null;
  const workDoneForToday =
    typeof obj.workDoneForToday === 'boolean' ? obj.workDoneForToday : undefined;
  const rawSlots = Array.isArray(obj.slots) ? obj.slots : [];

  const sanitizedSlots: (RealDaySlot | null)[] = Array.from({ length: TICKS_PER_DAY }, (_, idx) => {
    const s = rawSlots[idx];
    if (!s || typeof s !== 'object') return null;
    const rec = s as Record<string, unknown>;
    const act = rec.actionId;
    if (typeof act !== 'number' || !Number.isInteger(act) || act < 0 || act >= NUM_ACTIONS) {
      return null;
    }
    const cleanBorg = (v: unknown): number | null => coerceSoftBorgScore(v);
    const noteText =
      typeof rec.note === 'string' && rec.note.trim() ? rec.note.trim().slice(0, 500) : undefined;
    return {
      slot: idx,
      timeHm: slotIndexToHm(idx),
      actionId: act as ActionId,
      energyBorg: cleanBorg(rec.energyBorg),
      dailyWillBorg: cleanBorg(rec.dailyWillBorg),
      burnBorg: cleanBorg(rec.burnBorg),
      moodBorg: cleanBorg(rec.moodBorg),
      ...(noteText ? { note: noteText } : {}),
      source: rec.source === 'live' ? 'live' : 'retroactive',
      loggedAt:
        typeof rec.loggedAt === 'string' && rec.loggedAt.trim()
          ? rec.loggedAt.trim().slice(0, 40)
          : updatedAt,
    };
  });

  const rawDayNote = typeof obj.dayNote === 'string' ? obj.dayNote.trim().slice(0, 2000) : '';
  const incomingLog = Array.isArray(obj.notesLog) ? (obj.notesLog.slice(0, 200) as DayNoteEntry[]) : [];
  const coveredNoteTexts = new Set(
    incomingLog
      .map((n) => (n && typeof n.text === 'string' ? n.text.trim() : ''))
      .filter(Boolean)
  );
  const rawNotesFromSlots: DayNoteEntry[] = [];
  for (const s of sanitizedSlots) {
    if (s?.note && !coveredNoteTexts.has(s.note)) {
      coveredNoteTexts.add(s.note);
      rawNotesFromSlots.push({
        id: `note_slot_${s.slot}`,
        timeHm: s.timeHm,
        slotRangeLabel: s.timeHm,
        actionId: s.actionId,
        text: s.note,
        createdAt: s.loggedAt,
      });
    }
  }

  const notesLog = normalizeDayNotesLog({
    dayNote: rawDayNote,
    notesLog: [...incomingLog, ...rawNotesFromSlots],
    slots: sanitizedSlots,
    updatedAt,
  }).slice(0, 200);

  return {
    dateKey,
    updatedAt,
    wakeTimeHm,
    sleepHoursOverride,
    ...(workDoneForToday !== undefined ? { workDoneForToday } : {}),
    notesLog,
    dayNote: formatDayNoteSummaryFromLog(notesLog, rawDayNote.slice(0, 500)),
    slots: sanitizedSlots,
    stats: computeRealDayStats(sanitizedSlots),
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
 * Linearly interpolates Borg ratings across unrated waking gaps `[i1..i2]` (up to 6 hours / 24 slots)
 * when the user logs e.g. Block 3 (62.5% / 6.25) at `i1` and later Block 2 (37.5% / 3.75) or Block 4 (87.5% / 8.75) at `i2`.
 * Never interpolates across `ActionId.SLEEP` slots or across `wakeTimeHm` boundaries!
 */
export function interpolateRealDayBorgTrajectory(
  day: Pick<RealDayRecord, 'slots' | 'wakeTimeHm'>
): (BorgPointInput | null)[] {
  const result: (BorgPointInput | null)[] = new Array<BorgPointInput | null>(TICKS_PER_DAY).fill(null);
  const anchorIndices: number[] = [];
  const wakeIdx = day.wakeTimeHm ? hmToSlotIndex(day.wakeTimeHm) : null;

  for (let i = 0; i < TICKS_PER_DAY; i++) {
    const s = day.slots[i];
    if (
      s &&
      s.energyBorg !== null &&
      s.dailyWillBorg !== null &&
      s.burnBorg !== null &&
      s.moodBorg !== null
    ) {
      result[i] = {
        energyBorg: s.energyBorg,
        dailyWillBorg: s.dailyWillBorg,
        burnBorg: s.burnBorg,
        moodBorg: s.moodBorg,
      };
      anchorIndices.push(i);
    }
  }

  for (let a = 0; a < anchorIndices.length - 1; a++) {
    const i1 = anchorIndices[a];
    const i2 = anchorIndices[a + 1];
    const span = i2 - i1;
    if (span <= 1 || span > 24) continue;

    // Never cross a wake-up boundary if i1 was before wakeIdx (excluding wakeIdx - 1 morning baseline)
    if (wakeIdx !== null && i1 < wakeIdx - 1 && i2 >= wakeIdx) continue;

    // Never interpolate across any SLEEP slot inside [i1..i2]
    // (Allow i1 === wakeIdx - 1 ONLY when i1 was a morning baseline stamped on the last block of sleep)
    let crossesSleep = false;
    for (let k = i1; k <= i2; k++) {
      const sk = day.slots[k];
      if (!sk) continue;
      if (sk.actionId === ActionId.SLEEP) {
        const isLastSleepMorningAnchor =
          k === i1 && (day.slots[k + 1]?.actionId !== ActionId.SLEEP);
        if (!isLastSleepMorningAnchor) {
          crossesSleep = true;
          break;
        }
      }
    }
    if (crossesSleep) continue;

    const p1 = result[i1]!;
    const p2 = result[i2]!;
    for (let k = i1 + 1; k < i2; k++) {
      const t = (k - i1) / span;
      result[k] = {
        energyBorg: roundBorgStep(p1.energyBorg + (p2.energyBorg - p1.energyBorg) * t),
        dailyWillBorg: roundBorgStep(p1.dailyWillBorg + (p2.dailyWillBorg - p1.dailyWillBorg) * t),
        burnBorg: roundBorgStep(p1.burnBorg + (p2.burnBorg - p1.burnBorg) * t),
        moodBorg: roundBorgStep(p1.moodBorg + (p2.moodBorg - p1.moodBorg) * t),
      };
    }
  }

  return result;
}

/**
 * Extracts consecutive Borg-annotated (and smartly cross-time interpolated) 15-min slot trajectories from real days
 * as ExperimentCheckin[] so closed-loop Physics Calibration learns smoothly from 4-block Borg markings!
 */
export function extractCalibrationCheckinsFromRealDays(days: RealDayRecord[]): ExperimentCheckin[] {
  const out: ExperimentCheckin[] = [];
  const sortedDays = [...days].sort((a, b) => a.dateKey.localeCompare(b.dateKey));

  for (const day of sortedDays) {
    const interpolatedBorg = interpolateRealDayBorgTrajectory(day);
    let runIndex = 0;
    let prevSlotNum = -10;
    for (let i = 0; i < TICKS_PER_DAY; i++) {
      const s = day.slots[i];
      const b = interpolatedBorg[i];
      if (!s || !b) {
        continue;
      }
      const hadExplicitBorg =
        s.dailyWillBorg !== null &&
        s.energyBorg !== null &&
        s.burnBorg !== null &&
        s.moodBorg !== null;
      // Live slots with explicit Borg already exist in checkins.jsonl; keep retroactive slots AND interpolated gap slots!
      if (s.source === 'live' && hadExplicitBorg) {
        continue;
      }
      // Skip artificial flat-stamp duplicates on effortful work/practice blocks so uniform stamps never fake 0.0 drain
      const prevKept = out.length > 0 ? out[out.length - 1] : null;
      const prevDaySlot = prevSlotNum >= 0 ? day.slots[prevSlotNum] : null;
      const isEffortful =
        s.actionId === ActionId.PRACTICE_DEEP ||
        s.actionId === ActionId.PULSE_WORK ||
        s.actionId === ActionId.WORK_DEEP ||
        s.actionId === ActionId.WORK_SHALLOW;
      if (
        isEffortful &&
        hadExplicitBorg &&
        prevKept &&
        prevDaySlot &&
        i - prevSlotNum === 1 &&
        prevDaySlot.loggedAt === s.loggedAt &&
        prevDaySlot.actionId === s.actionId &&
        prevDaySlot.dailyWillBorg === b.dailyWillBorg &&
        prevDaySlot.energyBorg === b.energyBorg &&
        prevDaySlot.burnBorg === b.burnBorg
      ) {
        continue;
      }
      if (i - prevSlotNum > 3) {
        runIndex++;
      }
      prevSlotNum = i;
      const sessionId = `realday_${day.dateKey.replace(/-/g, '')}_r${runIndex}`;
      const tsIso = `${day.dateKey}T${s.timeHm}:00.000Z`;
      const cravingBorg = roundBorgStep(
        Math.min(10, b.burnBorg * 0.85 + (s.actionId === ActionId.CHEAP_DOPAMINE ? 2.0 : 1.0))
      );

      out.push({
        id: `rd_${day.dateKey}_${i}`,
        sessionId,
        questId: 'quest_ai_copilot_live',
        timestamp: tsIso,
        elapsedMinutes: i * 15,
        actualActionId: s.actionId,
        aiRecommendedActionId: null,
        followedAi: null,
        energyBorg: b.energyBorg,
        dailyWillBorg: b.dailyWillBorg,
        macroWillKnown: false,
        macroWillBorg: null,
        moodBorg: b.moodBorg,
        resistanceBorg: b.burnBorg,
        cravingBorg,
        burnIntensityBorg: b.burnBorg,
        workDoneTodayHours: day.stats.workHours,
        practiceDoneTodayHours: day.stats.practiceHours,
        note: s.note ?? day.dayNote,
      });
    }
  }
  return out;
}

/**
 * Extracts supervised / advantage-weighted personal replay samples from logged RealDayRecords
 * (using smart cross-time Borg interpolation across unrated gaps) so browser PPO training learns directly
 * from the user's real state transitions without being corrupted by `workDoneForToday` inference overrides!
 */
export function extractPersonalReplaySamplesFromRealDays(
  days: RealDayRecord[],
  config: PhysicsConfig,
  dna: CalibratedDNA
): PersonalReplaySample[] {
  const samples: PersonalReplaySample[] = [];
  const sortedDays = [...days]
    .filter((d) => d.stats.loggedSlots >= 2)
    .sort((a, b) => a.dateKey.localeCompare(b.dateKey));
  if (sortedDays.length === 0) return samples;

  const personalConfig: PhysicsConfig = {
    ...config,
    morningCapMode: config.morningCapMode === 'sim_coma' ? 'auto_db' : config.morningCapMode ?? 'auto_db',
  };

  let runningPracticeHours = 34.82;

  for (const day of sortedDays) {
    const interpolatedBorg = interpolateRealDayBorgTrajectory(day);
    const firstBorg = interpolatedBorg.find((b, idx) => b !== null && day.slots[idx]?.actionId !== ActionId.SLEEP) ??
      interpolatedBorg.find((b) => b !== null);

    const st = createInitialState(personalConfig, {
      initialPracticeHours: runningPracticeHours,
      initialHabit: computeHabitFromPracticeHours(runningPracticeHours, personalConfig),
      initialDopamineHabit: dna.initialDopamineHabit,
      initialMacroWill: 52,
      initialHoursAwake: 0,
      initialSleepDebtHours: 0,
      initialRollingSleepHours: getEffectiveDaySleepHours(day) > 0 ? getEffectiveDaySleepHours(day) : dna.avgSleepHours,
      initialRollingCleanDayRatio: day.stats.cleanDay ? 0.8 : 0.4,
      startHour: 0,
    });

    const fullTankCap = computeRestedDailyWillCap(st.habit, personalConfig, st.dopamineHabit);
    st.dailyWillCap = fullTankCap;
    if (firstBorg) {
      st.dailyWill = (firstBorg.dailyWillBorg / 10) * fullTankCap;
    }
    st.cnsComa = false;

    const rng = createRng(2026);
    let cur = st;
    const wakeSlot = day.wakeTimeHm ? hmToSlotIndex(day.wakeTimeHm) : null;

    for (let i = 0; i < TICKS_PER_DAY; i++) {
      const entry = day.slots[i] ?? null;
      const curBorg = interpolatedBorg[i];
      cur.tickInDay = i;
      if (wakeSlot !== null && i === wakeSlot) {
        cur.hoursAwake = 0;
        cur.ticksSinceWake = 0;
      }

      if (!entry) {
        if (wakeSlot === null || i >= wakeSlot) {
          cur.hoursAwake = Math.min(24, cur.hoursAwake + 0.25);
          cur.ticksSinceWake = (cur.ticksSinceWake ?? 0) + 1;
        }
        continue;
      }

      // Record personal transition sample on waking actions (and healthy sleep starts)
      if (entry.actionId !== ActionId.SLEEP) {
        const obs = encodeObservation(cur, personalConfig, dna);
        const mask = getActionMask(cur, personalConfig, dna).slice();
        mask[entry.actionId] = true; // Ensure logged action is valid under mask

        const nextBorg = i + 1 < TICKS_PER_DAY ? interpolatedBorg[i + 1] : null;
        const willDelta =
          curBorg && nextBorg ? nextBorg.dailyWillBorg - curBorg.dailyWillBorg : 0;
        const burnNext = nextBorg?.burnBorg ?? curBorg?.burnBorg ?? 4;

        let advantageWeight = 0.4;
        if (entry.actionId === ActionId.CHEAP_DOPAMINE) {
          // Negative advantage teaches actor not to imitate YouTube/binge slips
          advantageWeight = -0.95 - Math.max(0, (burnNext - 4) * 0.12);
        } else if (
          entry.actionId === ActionId.PRACTICE_DEEP ||
          entry.actionId === ActionId.PULSE_WORK ||
          entry.actionId === ActionId.DHYANA
        ) {
          // Note: Dhyana intentionally ignores mood drops so samskara catharsis is rewarded, never penalized!
          const sustainableBonus = burnNext <= 7.0 ? 0.45 : -0.15;
          advantageWeight = 1.05 + sustainableBonus + Math.max(-0.25, Math.min(0.3, willDelta * 0.12));
        } else if (entry.actionId === ActionId.WORK_DEEP || entry.actionId === ActionId.WORK_SHALLOW) {
          const sustainableBonus = burnNext <= 7.2 ? 0.35 : -0.15;
          advantageWeight = 0.85 + sustainableBonus;
        } else if (
          entry.actionId === ActionId.CLEAN_REST ||
          entry.actionId === ActionId.CHORES ||
          entry.actionId === ActionId.PULSE_CHORES
        ) {
          const recoveryBonus = willDelta >= -0.2 ? 0.3 : 0.05;
          advantageWeight = 0.65 + recoveryBonus;
        }

        samples.push({
          obs,
          mask,
          action: entry.actionId,
          advantageWeight: Math.max(-2.0, Math.min(2.0, advantageWeight)),
        });
      }

      const stepped = stepEnvironment(cur, entry.actionId, personalConfig, dna, rng);
      cur = stepped.state;
      if (curBorg) {
        cur.energy = borgToPct(curBorg.energyBorg);
        cur.dailyWill = (curBorg.dailyWillBorg / 10) * fullTankCap;
        cur.dailyWillCap = Math.max(cur.dailyWillCap, cur.dailyWill);
        cur.resistance = borgToPct(curBorg.burnBorg);
        cur.mood = borgToPct(curBorg.moodBorg);
      }
      cur.lastAction = entry.actionId;
    }

    runningPracticeHours += day.stats.practiceHours;
  }

  return samples;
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
 * Uses unclipped subjective morning willpower (100% scale, or autoMorningCapRatio from DB — zero hardcoded 30% cut)
 * and smooth cross-time Borg interpolation across unrated waking gaps.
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

  const interpolatedBorg = interpolateRealDayBorgTrajectory(day);
  // Find earliest Borg-annotated waking slot (or Borg-rated final sleep slot at wake-up) to initialize subjective morning tank
  const firstBorgSlot =
    day.slots.find((s) => s !== null && s.actionId !== ActionId.SLEEP && s.dailyWillBorg !== null) ??
    day.slots.find((s) => s !== null && s.dailyWillBorg !== null);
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
    const interpB = interpolatedBorg[i];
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
      // Anchor to explicit or cross-time interpolated 0..10 Borg ratings!
      const eBorg = entry.energyBorg ?? interpB?.energyBorg ?? null;
      const wBorg = entry.dailyWillBorg ?? interpB?.dailyWillBorg ?? null;
      const bBorg = entry.burnBorg ?? interpB?.burnBorg ?? null;
      const mBorg = entry.moodBorg ?? interpB?.moodBorg ?? null;
      if (eBorg !== null) cur.energy = borgToPct(eBorg);
      if (wBorg !== null) {
        cur.dailyWill = (wBorg / 10) * fullTankCap;
        cur.dailyWillCap = Math.max(cur.dailyWillCap, cur.dailyWill);
      }
      if (bBorg !== null) {
        cur.resistance = borgToPct(bBorg);
      }
      if (mBorg !== null) {
        cur.mood = borgToPct(mBorg);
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
        if (interpB) {
          cur.energy = borgToPct(interpB.energyBorg);
          cur.dailyWill = (interpB.dailyWillBorg / 10) * fullTankCap;
          cur.dailyWillCap = Math.max(cur.dailyWillCap, cur.dailyWill);
          cur.resistance = borgToPct(interpB.burnBorg);
          cur.mood = borgToPct(interpB.moodBorg);
        } else {
          cur.energy = Math.max(15, cur.energy - 0.9);
        }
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
    dhyanaTodayHours: upToStats.dhyanaHours,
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
