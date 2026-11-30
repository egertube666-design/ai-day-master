import {
  ActionId,
  DEFAULT_PHYSICS_CONFIG,
  NUM_ACTIONS,
  PhysicsConfig,
  SerializedModel,
} from '../sim/types';
import {
  coerceSoftBorgScore,
  ExperimentCheckin,
  ExperimentSession,
  ExperimentsSummaryResponse,
  formatSleepDurationHm,
  getTodayDateKey,
  isValidSafeId,
  normalizeWakeTimeHm,
  parseSleepDurationHours,
} from '../sim/experiments';
import {
  BatchSlotBorgMode,
  isValidDateKey,
  mergeRealDayRecords,
  RealDayRecord,
  RealDaysSummaryResponse,
  sanitizeRealDayRecord,
} from '../sim/realDays';
import { validateSerializedModel } from '../rl/ppo';

// Rule 1: Forever-fixed storage keys — NEVER rename when adding features!
export const STORAGE_KEY = 'chronos_twin_persisted_state_v1';
export const IDB_DB_NAME = 'ChronosTwinOfflineDB';
export const IDB_STORE_NAME = 'state';
export const IDB_RECORD_KEY = 'primary';
export const CURRENT_SCHEMA_VERSION = 1;
export const DEFAULT_COUNTDOWN_DURATION_SEC = 15 * 60;

// Read-only legacy keys for seamless one-way migration from older builds (never deleted)
const LEGACY_WAKE_KEY = 'chronos-twin-wake-time-v3';
const LEGACY_SLEEP_KEY = 'chronos-twin-sleep-hours-v1';
const LEGACY_CUSTOM_MODEL_KEY = 'chronos-twin-custom-ppo-v8';

export type PersistedTabId = 'colony' | 'quests';
export type PersistedColonyMode = 'sim' | 'real';
export type PersistedBrainPresetId = 'heroic' | 'novice' | 'intermediate' | 'master' | 'custom';
export type PersistedHungerState = 'fed' | 'hungry' | 'starving';

export interface PersistedCountdownTimer {
  endsAtMs: number | null; // Non-null while actively counting down (anchored to Date.now())
  remainingWhenPausedSec: number;
  durationSec: number;
  startedAtMs: number | null;
}

export interface PersistedAppState {
  version: number;
  lastSavedAtMs: number;
  activeTab: PersistedTabId;
  colonyMode: PersistedColonyMode;
  selectedBrain: PersistedBrainPresetId;
  selectedDateKey: string;
  wakeTimeHm: string | null;
  sleepDurationHm: string | null;
  hungerLevel: PersistedHungerState;
  actualActionId: ActionId;
  energyBorg: number;
  dailyWillBorg: number;
  burnIntensityBorg: number;
  moodBorg: number;
  skipBorgRatings: boolean;
  batchBorgMode: BatchSlotBorgMode;
  instantStampOnActionClick: boolean;
  soundReminderEnabled: boolean;
  draftNote: string;
  countdownTimer: PersistedCountdownTimer;
  physicsConfig: PhysicsConfig;
  customModel: SerializedModel | null;
  historyByDate: Record<string, RealDayRecord>;
  sessions: ExperimentSession[];
  checkins: ExperimentCheckin[];
}

export const DEFAULT_APP_PHYSICS_CONFIG: PhysicsConfig = {
  ...DEFAULT_PHYSICS_CONFIG,
  morningCapMode: 'auto_db',
  autoMorningCapRatio: 1.0,
};

export function createDefaultCountdownTimer(
  durationSec: number = DEFAULT_COUNTDOWN_DURATION_SEC
): PersistedCountdownTimer {
  return {
    endsAtMs: null,
    remainingWhenPausedSec: durationSec,
    durationSec,
    startedAtMs: null,
  };
}

// Rule 6: Pure Date.now()-anchored countdown helpers (zero per-second state mutations)
export function computeCountdownSecondsLeft(
  timer: PersistedCountdownTimer,
  nowMs: number = Date.now()
): number {
  if (timer.endsAtMs !== null && Number.isFinite(timer.endsAtMs)) {
    return Math.max(0, Math.ceil((timer.endsAtMs - nowMs) / 1000));
  }
  return Math.max(0, Math.min(timer.durationSec, Math.round(timer.remainingWhenPausedSec)));
}

export function isCountdownRunning(
  timer: PersistedCountdownTimer,
  nowMs: number = Date.now()
): boolean {
  return timer.endsAtMs !== null && timer.endsAtMs > nowMs;
}

export function startCountdownTimer(
  timer: PersistedCountdownTimer,
  nowMs: number = Date.now(),
  restartFull = false
): PersistedCountdownTimer {
  const duration = timer.durationSec > 0 ? timer.durationSec : DEFAULT_COUNTDOWN_DURATION_SEC;
  const currentLeft = computeCountdownSecondsLeft(timer, nowMs);
  const baseSec = restartFull || currentLeft <= 0 ? duration : currentLeft;
  return {
    endsAtMs: nowMs + baseSec * 1000,
    remainingWhenPausedSec: baseSec,
    durationSec: duration,
    startedAtMs: timer.startedAtMs ?? nowMs,
  };
}

export function pauseCountdownTimer(
  timer: PersistedCountdownTimer,
  nowMs: number = Date.now()
): PersistedCountdownTimer {
  const left = computeCountdownSecondsLeft(timer, nowMs);
  if (timer.endsAtMs === null && timer.remainingWhenPausedSec === left) {
    return timer;
  }
  return {
    ...timer,
    endsAtMs: null,
    remainingWhenPausedSec: left,
  };
}

export function resetCountdownTimer(
  durationSec: number = DEFAULT_COUNTDOWN_DURATION_SEC
): PersistedCountdownTimer {
  return createDefaultCountdownTimer(durationSec);
}

function sanitizePhysicsConfig(raw: unknown): PhysicsConfig {
  const base = { ...DEFAULT_APP_PHYSICS_CONFIG };
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as Record<string, unknown>;
  const num = (key: keyof PhysicsConfig, min: number, max: number): number => {
    const val = r[key as string];
    return typeof val === 'number' && Number.isFinite(val)
      ? Math.max(min, Math.min(max, val))
      : (base[key] as number);
  };
  const mode = r.morningCapMode;
  return {
    goalHours: num('goalHours', 100, 20000),
    dailyWorkTargetHours: num('dailyWorkTargetHours', 0, 16),
    dailyDhyanaTargetHours: num('dailyDhyanaTargetHours', 0, 4),
    dailyChoresTargetHours: num('dailyChoresTargetHours', 0, 12),
    baseWillpowerCap: num('baseWillpowerCap', 5, 250),
    habitWillpowerBonus: num('habitWillpowerBonus', 0, 250),
    overdraftMultiplier: num('overdraftMultiplier', 0.5, 10),
    comaEnterThreshold: num('comaEnterThreshold', 0, 95),
    comaExitThreshold: num('comaExitThreshold', 5, 100),
    startupFrictionEfficiency: num('startupFrictionEfficiency', 0.1, 1.5),
    flowPeakEfficiency: num('flowPeakEfficiency', 0.5, 2.5),
    pulseWorkRate: num('pulseWorkRate', 0, 2),
    pulsePracticeRate: num('pulsePracticeRate', 0, 2),
    pulseWillCostFactor: num('pulseWillCostFactor', 0.05, 1.5),
    pulseHabituationDecay: num('pulseHabituationDecay', 0, 1),
    pulseHabituationRecover: num('pulseHabituationRecover', 0, 1),
    pulseWarmupDiscount: num('pulseWarmupDiscount', 0, 1),
    firstChipCravingSpike: num('firstChipCravingSpike', 0, 100),
    habitHalfLifeDays: num('habitHalfLifeDays', 1, 365),
    habitFullHours: num('habitFullHours', 50, 10000),
    maxPracticeEaseFactor: num('maxPracticeEaseFactor', 1, 10),
    enablePulseActions: typeof r.enablePulseActions === 'boolean' ? r.enablePulseActions : base.enablePulseActions,
    morningCapMode:
      mode === 'auto_db' || mode === 'unclipped_100' || mode === 'sim_coma' ? mode : base.morningCapMode,
    autoMorningCapRatio: num('autoMorningCapRatio', 0.2, 1.0),
  };
}

function sanitizeCountdownTimer(raw: unknown): PersistedCountdownTimer {
  const def = createDefaultCountdownTimer();
  if (!raw || typeof raw !== 'object') return def;
  const r = raw as Record<string, unknown>;
  const durationSec =
    typeof r.durationSec === 'number' && Number.isFinite(r.durationSec) && r.durationSec >= 60 && r.durationSec <= 14400
      ? Math.round(r.durationSec)
      : def.durationSec;
  const endsAtMs =
    typeof r.endsAtMs === 'number' && Number.isFinite(r.endsAtMs) && r.endsAtMs > 0 ? r.endsAtMs : null;
  const remainingWhenPausedSec =
    typeof r.remainingWhenPausedSec === 'number' && Number.isFinite(r.remainingWhenPausedSec)
      ? Math.max(0, Math.min(durationSec, Math.round(r.remainingWhenPausedSec)))
      : durationSec;
  const startedAtMs =
    typeof r.startedAtMs === 'number' && Number.isFinite(r.startedAtMs) && r.startedAtMs > 0
      ? r.startedAtMs
      : null;
  return {
    endsAtMs,
    remainingWhenPausedSec,
    durationSec,
    startedAtMs,
  };
}

function sanitizeSessionItem(raw: unknown): ExperimentSession | null {
  if (!raw || typeof raw !== 'object') return null;
  const s = raw as Record<string, unknown>;
  if (!isValidSafeId(s.id) || !isValidSafeId(s.questId) || !isValidDateKey(s.dateKey)) return null;
  const targetCheckins =
    typeof s.targetCheckins === 'number' && Number.isInteger(s.targetCheckins) && s.targetCheckins >= 1
      ? Math.min(96, s.targetCheckins)
      : 8;
  const checkinCount =
    typeof s.checkinCount === 'number' && Number.isInteger(s.checkinCount) && s.checkinCount >= 0
      ? Math.min(200, s.checkinCount)
      : 0;
  return {
    id: s.id,
    questId: s.questId,
    title: typeof s.title === 'string' && s.title.trim() ? s.title.trim().slice(0, 120) : s.questId,
    startedAt:
      typeof s.startedAt === 'string' && s.startedAt.trim()
        ? s.startedAt.trim().slice(0, 40)
        : new Date().toISOString(),
    updatedAt:
      typeof s.updatedAt === 'string' && s.updatedAt.trim()
        ? s.updatedAt.trim().slice(0, 40)
        : new Date().toISOString(),
    status: s.status === 'completed' || checkinCount >= targetCheckins ? 'completed' : 'active',
    targetCheckins,
    checkinCount,
    dateKey: s.dateKey,
  };
}

function sanitizeCheckinItem(raw: unknown): ExperimentCheckin | null {
  if (!raw || typeof raw !== 'object') return null;
  const c = raw as Record<string, unknown>;
  const energyBorg = coerceSoftBorgScore(c.energyBorg);
  const dailyWillBorg = coerceSoftBorgScore(c.dailyWillBorg);
  const moodBorg = coerceSoftBorgScore(c.moodBorg);
  const resistanceBorg = coerceSoftBorgScore(c.resistanceBorg);
  const cravingBorg = coerceSoftBorgScore(c.cravingBorg);
  if (
    typeof c.id !== 'string' ||
    !isValidSafeId(c.id) ||
    c.id.startsWith('rd_') ||
    !isValidSafeId(c.sessionId) ||
    !isValidSafeId(c.questId) ||
    typeof c.actualActionId !== 'number' ||
    !Number.isInteger(c.actualActionId) ||
    c.actualActionId < 0 ||
    c.actualActionId >= NUM_ACTIONS ||
    energyBorg === null ||
    dailyWillBorg === null ||
    moodBorg === null ||
    resistanceBorg === null ||
    cravingBorg === null
  ) {
    return null;
  }
  return {
    id: c.id,
    sessionId: c.sessionId,
    questId: c.questId,
    timestamp:
      typeof c.timestamp === 'string' && c.timestamp.trim()
        ? c.timestamp.trim().slice(0, 40)
        : new Date().toISOString(),
    elapsedMinutes:
      typeof c.elapsedMinutes === 'number' && Number.isFinite(c.elapsedMinutes)
        ? Math.max(0, Math.min(1440, Math.round(c.elapsedMinutes)))
        : 0,
    actualActionId: c.actualActionId as ActionId,
    aiRecommendedActionId:
      typeof c.aiRecommendedActionId === 'number' &&
      Number.isInteger(c.aiRecommendedActionId) &&
      c.aiRecommendedActionId >= 0 &&
      c.aiRecommendedActionId < NUM_ACTIONS
        ? (c.aiRecommendedActionId as ActionId)
        : null,
    followedAi: typeof c.followedAi === 'boolean' ? c.followedAi : null,
    energyBorg,
    dailyWillBorg,
    macroWillKnown: Boolean(c.macroWillKnown),
    macroWillBorg: coerceSoftBorgScore(c.macroWillBorg),
    moodBorg,
    resistanceBorg,
    cravingBorg,
    burnIntensityBorg: coerceSoftBorgScore(c.burnIntensityBorg) ?? resistanceBorg,
    workDoneTodayHours:
      typeof c.workDoneTodayHours === 'number' && Number.isFinite(c.workDoneTodayHours)
        ? Math.max(0, Math.min(24, Number(c.workDoneTodayHours.toFixed(2))))
        : 0,
    practiceDoneTodayHours:
      typeof c.practiceDoneTodayHours === 'number' && Number.isFinite(c.practiceDoneTodayHours)
        ? Math.max(0, Math.min(24, Number(c.practiceDoneTodayHours.toFixed(2))))
        : 0,
    note: typeof c.note === 'string' ? c.note.trim().slice(0, 500) : '',
  };
}

/**
 * Rule 4: Soft, field-by-field schema migration instead of resetting on version mismatch or partial JSON.
 * Supports:
 * - Current Dual-Storage PersistedAppState objects
 * - Wrapped backup envelopes (`{ persistedState: ... }`)
 * - Server export files (`{ realDays: [...], sessions: [...], checkins: [...] }`)
 */
export function sanitizeLoadedState(
  raw: unknown,
  todayFallback: string = getTodayDateKey()
): PersistedAppState {
  const outer = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const r =
    outer.persistedState && typeof outer.persistedState === 'object'
      ? { ...outer, ...(outer.persistedState as Record<string, unknown>) }
      : outer;

  const historyByDate: Record<string, RealDayRecord> = {};
  if (r.historyByDate && typeof r.historyByDate === 'object' && !Array.isArray(r.historyByDate)) {
    for (const val of Object.values(r.historyByDate as Record<string, unknown>)) {
      const clean = sanitizeRealDayRecord(val);
      if (clean) {
        historyByDate[clean.dateKey] = historyByDate[clean.dateKey]
          ? mergeRealDayRecords(historyByDate[clean.dateKey], clean)
          : clean;
      }
    }
  }
  const arrayDaysSource = Array.isArray(r.realDays)
    ? r.realDays
    : Array.isArray(r.days)
      ? r.days
      : [];
  for (const item of arrayDaysSource) {
    const clean = sanitizeRealDayRecord(item);
    if (clean) {
      historyByDate[clean.dateKey] = historyByDate[clean.dateKey]
        ? mergeRealDayRecords(historyByDate[clean.dateKey], clean)
        : clean;
    }
  }
  // Support direct import of a single `YYYY-MM-DD.json` RealDayRecord or `{ day: RealDayRecord }`
  const singleDayCandidates = [r.day, r];
  for (const candidate of singleDayCandidates) {
    if (candidate && typeof candidate === 'object' && Array.isArray((candidate as Record<string, unknown>).slots)) {
      const cleanSingle = sanitizeRealDayRecord(candidate);
      if (cleanSingle) {
        historyByDate[cleanSingle.dateKey] = historyByDate[cleanSingle.dateKey]
          ? mergeRealDayRecords(historyByDate[cleanSingle.dateKey], cleanSingle)
          : cleanSingle;
      }
    }
  }

  const sessionsMap = new Map<string, ExperimentSession>();
  const rawSessions = Array.isArray(r.sessions) ? r.sessions : [];
  for (const item of rawSessions) {
    const clean = sanitizeSessionItem(item);
    if (clean) sessionsMap.set(clean.id, clean);
  }

  const checkinsMap = new Map<string, ExperimentCheckin>();
  const rawCheckins = Array.isArray(r.checkins) ? r.checkins : [];
  for (const item of rawCheckins) {
    const clean = sanitizeCheckinItem(item);
    if (clean) checkinsMap.set(clean.id, clean);
  }

  let customModel: SerializedModel | null = null;
  if (r.customModel && typeof r.customModel === 'object') {
    const modelRes = validateSerializedModel(r.customModel);
    if (modelRes.ok) customModel = modelRes.model;
  }

  const cleanBorgOrDefault = (val: unknown, fallback: number): number =>
    coerceSoftBorgScore(val) ?? fallback;

  const rawWake = typeof r.wakeTimeHm === 'string' ? normalizeWakeTimeHm(r.wakeTimeHm) : null;
  let sleepDurationHm: string | null = null;
  if (typeof r.sleepDurationHm === 'string' && r.sleepDurationHm.trim()) {
    const parsedHrs = parseSleepDurationHours(r.sleepDurationHm);
    if (parsedHrs !== null && parsedHrs > 0) {
      sleepDurationHm = formatSleepDurationHm(parsedHrs);
    }
  }

  const rawBorgMode = r.batchBorgMode;
  const batchBorgMode: BatchSlotBorgMode =
    rawBorgMode === 'auto_end' ||
    rawBorgMode === 'interpolate' ||
    rawBorgMode === 'uniform' ||
    rawBorgMode === 'none'
      ? rawBorgMode
      : 'auto_end';

  const rawBrain = r.selectedBrain;
  const selectedBrain: PersistedBrainPresetId =
    rawBrain === 'heroic' ||
    rawBrain === 'novice' ||
    rawBrain === 'intermediate' ||
    rawBrain === 'master' ||
    rawBrain === 'custom'
      ? rawBrain
      : 'master';

  return {
    version: CURRENT_SCHEMA_VERSION,
    lastSavedAtMs:
      typeof r.lastSavedAtMs === 'number' && Number.isFinite(r.lastSavedAtMs) && r.lastSavedAtMs >= 0
        ? r.lastSavedAtMs
        : 0,
    activeTab: r.activeTab === 'quests' ? 'quests' : 'colony',
    colonyMode: r.colonyMode === 'real' ? 'real' : 'sim',
    selectedBrain,
    selectedDateKey: isValidDateKey(r.selectedDateKey) ? r.selectedDateKey : todayFallback,
    wakeTimeHm: rawWake,
    sleepDurationHm,
    hungerLevel:
      r.hungerLevel === 'hungry' || r.hungerLevel === 'starving' || r.hungerLevel === 'fed'
        ? r.hungerLevel
        : 'fed',
    actualActionId:
      typeof r.actualActionId === 'number' &&
      Number.isInteger(r.actualActionId) &&
      r.actualActionId >= 0 &&
      r.actualActionId < NUM_ACTIONS
        ? (r.actualActionId as ActionId)
        : ActionId.PULSE_WORK,
    energyBorg: cleanBorgOrDefault(r.energyBorg, 6.5),
    dailyWillBorg: cleanBorgOrDefault(r.dailyWillBorg, 7.0),
    burnIntensityBorg: cleanBorgOrDefault(r.burnIntensityBorg, 3.5),
    moodBorg: cleanBorgOrDefault(r.moodBorg, 5.0),
    skipBorgRatings: typeof r.skipBorgRatings === 'boolean' ? r.skipBorgRatings : false,
    batchBorgMode,
    instantStampOnActionClick:
      typeof r.instantStampOnActionClick === 'boolean' ? r.instantStampOnActionClick : false,
    soundReminderEnabled:
      typeof r.soundReminderEnabled === 'boolean' ? r.soundReminderEnabled : true,
    draftNote: typeof r.draftNote === 'string' ? r.draftNote.slice(0, 500) : '',
    countdownTimer: sanitizeCountdownTimer(r.countdownTimer),
    physicsConfig: sanitizePhysicsConfig(r.physicsConfig),
    customModel,
    historyByDate,
    sessions: Array.from(sessionsMap.values()),
    checkins: Array.from(checkinsMap.values()).sort((a, b) => a.timestamp.localeCompare(b.timestamp)),
  };
}

function countStateRecords(s: PersistedAppState): number {
  let score = s.sessions.length + s.checkins.length;
  for (const d of Object.values(s.historyByDate)) {
    score += d.stats.loggedSlots + (d.notesLog?.length ?? 0) * 2;
  }
  return score;
}

/**
 * Rule 3: Non-destructive Dual-Storage reconciliation (`localStorage` + `IndexedDB`).
 * - Recovers automatically when either store is null or empty.
 * - Takes scalar preferences from the store with the newer `lastSavedAtMs` (or richer data if `lastSavedAtMs === 0`).
 * - Merges `historyByDate`, `notesLog`, `sessions`, and `checkins` across both stores without losing a single entry.
 */
export function reconcileStates(
  localState: PersistedAppState | null,
  idbState: PersistedAppState | null
): PersistedAppState | null {
  if (!localState && !idbState) return null;
  if (!localState) return idbState;
  if (!idbState) return localState;

  const localNewer =
    localState.lastSavedAtMs !== idbState.lastSavedAtMs
      ? localState.lastSavedAtMs > idbState.lastSavedAtMs
      : countStateRecords(localState) >= countStateRecords(idbState);

  const primary = localNewer ? localState : idbState;
  const secondary = localNewer ? idbState : localState;

  const mergedHistory: Record<string, RealDayRecord> = {};
  const allDates = new Set([
    ...Object.keys(secondary.historyByDate),
    ...Object.keys(primary.historyByDate),
  ]);
  for (const dk of allDates) {
    const da = primary.historyByDate[dk];
    const db = secondary.historyByDate[dk];
    if (da && db) {
      mergedHistory[dk] = mergeRealDayRecords(da, db);
    } else if (da) {
      mergedHistory[dk] = da;
    } else if (db) {
      mergedHistory[dk] = db;
    }
  }

  const sessionsById = new Map<string, ExperimentSession>();
  for (const s of [...secondary.sessions, ...primary.sessions]) {
    const existing = sessionsById.get(s.id);
    if (
      !existing ||
      s.checkinCount > existing.checkinCount ||
      (s.checkinCount === existing.checkinCount && s.updatedAt >= existing.updatedAt)
    ) {
      sessionsById.set(s.id, s);
    }
  }

  const checkinsById = new Map<string, ExperimentCheckin>();
  for (const c of [...secondary.checkins, ...primary.checkins]) {
    if (!checkinsById.has(c.id)) {
      checkinsById.set(c.id, c);
    }
  }

  return {
    ...primary,
    version: CURRENT_SCHEMA_VERSION,
    lastSavedAtMs: Math.max(primary.lastSavedAtMs, secondary.lastSavedAtMs),
    wakeTimeHm: primary.wakeTimeHm ?? secondary.wakeTimeHm,
    sleepDurationHm: primary.sleepDurationHm ?? secondary.sleepDurationHm,
    draftNote: primary.draftNote || (primary.lastSavedAtMs === 0 ? secondary.draftNote : ''),
    customModel: primary.customModel ?? secondary.customModel,
    historyByDate: mergedHistory,
    sessions: Array.from(sessionsById.values()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    checkins: Array.from(checkinsById.values()).sort((a, b) => a.timestamp.localeCompare(b.timestamp)),
  };
}

/**
 * Rule 2: If the user interacted with the UI in the few milliseconds before IndexedDB resolved,
 * keep the user's live UI choices (`liveUserState`) as primary while merging any historical days/notes from IDB (`reconciledFromDisk`).
 */
export function mergeHistorySafely(
  reconciledFromDisk: PersistedAppState,
  liveUserState: PersistedAppState
): PersistedAppState {
  const stampedLive: PersistedAppState = {
    ...liveUserState,
    lastSavedAtMs: Math.max(liveUserState.lastSavedAtMs, reconciledFromDisk.lastSavedAtMs + 1),
  };
  return reconcileStates(stampedLive, reconciledFromDisk) ?? liveUserState;
}

function isRealDayEqual(a: RealDayRecord | undefined, b: RealDayRecord): boolean {
  if (!a) return false;
  if (a.updatedAt !== b.updatedAt) return false;
  if (a.wakeTimeHm !== b.wakeTimeHm) return false;
  if ((a.sleepHoursOverride ?? null) !== (b.sleepHoursOverride ?? null)) return false;
  if (Boolean(a.workDoneForToday) !== Boolean(b.workDoneForToday)) return false;
  if (a.dayNote !== b.dayNote) return false;
  if ((a.notesLog?.length ?? 0) !== (b.notesLog?.length ?? 0)) return false;
  if (a.stats.loggedSlots !== b.stats.loggedSlots) return false;
  return JSON.stringify(a.slots) === JSON.stringify(b.slots) &&
    JSON.stringify(a.notesLog ?? []) === JSON.stringify(b.notesLog ?? []);
}

/**
 * Rule 5: Reconciles state with `/api/bootstrap` server response WITHOUT creating a new object reference (`return prev;`)
 * when nothing actually changed — preventing spurious `savePersistedState` writes.
 */
export function reconcileStateWithServerBootstrap(
  prev: PersistedAppState,
  serverRealDays?: RealDaysSummaryResponse | null,
  serverExperiments?: ExperimentsSummaryResponse | null
): PersistedAppState {
  let changed = false;
  let nextHistory = prev.historyByDate;
  let nextWake = prev.wakeTimeHm;
  let nextSleep = prev.sleepDurationHm;

  if (serverRealDays) {
    const rawServerDays: unknown[] = [];
    if (Array.isArray(serverRealDays.allDays)) {
      rawServerDays.push(...serverRealDays.allDays);
    }
    if (serverRealDays.todayRecord) {
      rawServerDays.push(serverRealDays.todayRecord);
    }

    let mutatedHistory: Record<string, RealDayRecord> | null = null;
    for (const rawDay of rawServerDays) {
      const srvDay = sanitizeRealDayRecord(rawDay);
      if (!srvDay) continue;
      const hasSrvData =
        srvDay.stats.loggedSlots > 0 ||
        (srvDay.notesLog?.length ?? 0) > 0 ||
        Boolean(srvDay.dayNote) ||
        Boolean(srvDay.wakeTimeHm) ||
        Boolean(srvDay.workDoneForToday) ||
        (srvDay.sleepHoursOverride !== null && srvDay.sleepHoursOverride !== undefined);
      const currentMap = mutatedHistory ?? nextHistory;
      const localDay = currentMap[srvDay.dateKey];
      if (!hasSrvData && !localDay) continue;

      const mergedDay = localDay ? mergeRealDayRecords(localDay, srvDay) : srvDay;
      if (!isRealDayEqual(localDay, mergedDay)) {
        if (!mutatedHistory) {
          mutatedHistory = { ...nextHistory };
        }
        mutatedHistory[srvDay.dateKey] = mergedDay;
        changed = true;
      }

      if (srvDay.dateKey === prev.selectedDateKey || srvDay.dateKey === serverRealDays.todayDateKey) {
        if (!nextWake && mergedDay.wakeTimeHm) {
          nextWake = mergedDay.wakeTimeHm;
          changed = true;
        }
        if (
          !nextSleep &&
          mergedDay.sleepHoursOverride !== null &&
          mergedDay.sleepHoursOverride !== undefined &&
          mergedDay.sleepHoursOverride > 0
        ) {
          nextSleep = formatSleepDurationHm(mergedDay.sleepHoursOverride);
          changed = true;
        }
      }
    }

    if (mutatedHistory) {
      nextHistory = mutatedHistory;
    }
  }

  let nextSessions = prev.sessions;
  let nextCheckins = prev.checkins;
  if (serverExperiments) {
    const sessMap = new Map<string, ExperimentSession>();
    for (const s of prev.sessions) sessMap.set(s.id, s);
    let sessAddedOrUpdated = false;
    for (const rawS of serverExperiments.sessions) {
      const cleanS = sanitizeSessionItem(rawS);
      if (!cleanS) continue;
      const cur = sessMap.get(cleanS.id);
      if (!cur || cleanS.checkinCount > cur.checkinCount) {
        sessMap.set(cleanS.id, cleanS);
        sessAddedOrUpdated = true;
      }
    }
    if (sessAddedOrUpdated) {
      nextSessions = Array.from(sessMap.values()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      changed = true;
    }

    const chkMap = new Map<string, ExperimentCheckin>();
    for (const c of prev.checkins) chkMap.set(c.id, c);
    let chkAdded = false;
    for (const rawC of serverExperiments.recentCheckins) {
      const cleanC = sanitizeCheckinItem(rawC);
      if (!cleanC) continue;
      if (!chkMap.has(cleanC.id)) {
        chkMap.set(cleanC.id, cleanC);
        chkAdded = true;
      }
    }
    if (chkAdded) {
      nextCheckins = Array.from(chkMap.values()).sort((a, b) => a.timestamp.localeCompare(b.timestamp));
      changed = true;
    }
  }

  if (!changed) {
    return prev; // Exact same reference -> zero unnecessary re-renders or storage writes!
  }

  return {
    ...prev,
    wakeTimeHm: nextWake,
    sleepDurationHm: nextSleep,
    historyByDate: nextHistory,
    sessions: nextSessions,
    checkins: nextCheckins,
  };
}

// --- Browser localStorage + IndexedDB IO ---

export function readRawLocalStorage(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function migrateLegacyKeysIntoBase(base: PersistedAppState): PersistedAppState {
  if (typeof window === 'undefined') return base;
  let next = base;
  try {
    if (!next.wakeTimeHm) {
      const lw = window.localStorage.getItem(LEGACY_WAKE_KEY);
      const norm = lw ? normalizeWakeTimeHm(lw) : null;
      if (norm) next = { ...next, wakeTimeHm: norm };
    }
    if (!next.sleepDurationHm) {
      const ls = window.localStorage.getItem(LEGACY_SLEEP_KEY);
      const parsed = ls ? parseSleepDurationHours(ls) : null;
      if (parsed !== null && parsed > 0) {
        next = { ...next, sleepDurationHm: formatSleepDurationHm(parsed) };
      }
    }
    if (!next.customModel) {
      const lm = window.localStorage.getItem(LEGACY_CUSTOM_MODEL_KEY);
      if (lm) {
        const res = validateSerializedModel(JSON.parse(lm));
        if (res.ok) next = { ...next, customModel: res.model };
      }
    }
  } catch {
    // Never reset or delete anything in catch
  }
  return next;
}

/**
 * Rule 2: Synchronous lazy reader for `useState(() => loadPersistedState())`.
 * Never clears `localStorage` on parse error.
 */
export function loadPersistedState(rawOverride?: string | null): PersistedAppState {
  const raw = rawOverride !== undefined ? rawOverride : readRawLocalStorage();
  if (!raw) {
    return migrateLegacyKeysIntoBase(sanitizeLoadedState({}));
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return migrateLegacyKeysIntoBase(sanitizeLoadedState(parsed));
  } catch {
    return migrateLegacyKeysIntoBase(sanitizeLoadedState({}));
  }
}

function openIdb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE_NAME)) {
          db.createObjectStore(IDB_STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function readIdbState(): Promise<PersistedAppState | null> {
  const db = await openIdb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE_NAME, 'readonly');
      const store = tx.objectStore(IDB_STORE_NAME);
      const req = store.get(IDB_RECORD_KEY);
      req.onsuccess = () => {
        db.close();
        if (!req.result || typeof req.result !== 'object') {
          resolve(null);
          return;
        }
        resolve(sanitizeLoadedState(req.result));
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

export async function writeIdbState(payload: PersistedAppState): Promise<void> {
  const db = await openIdb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE_NAME, 'readwrite');
      const store = tx.objectStore(IDB_STORE_NAME);
      store.put(payload, IDB_RECORD_KEY);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

/**
 * Rule 3: Dual-Mirroring writer (`localStorage` synchronously + `IndexedDB` asynchronously).
 */
export function savePersistedState(state: PersistedAppState, nowMs: number = Date.now()): void {
  const payload: PersistedAppState = {
    ...state,
    version: CURRENT_SCHEMA_VERSION,
    lastSavedAtMs: nowMs,
  };
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Quota or privacy mode — IndexedDB mirror below still protects larger payloads
    }
  }
  void writeIdbState(payload);
}

/**
 * Rule 2 & Rule 3: Hydrates from Dual-Storage on startup and heals whichever mirror was empty/behind.
 */
export async function hydrateFromDualStorage(
  initialRawLocal: string | null
): Promise<PersistedAppState | null> {
  let parsedLocal: PersistedAppState | null = null;
  if (initialRawLocal) {
    try {
      parsedLocal = sanitizeLoadedState(JSON.parse(initialRawLocal));
    } catch {
      parsedLocal = null;
    }
  }
  const idbState = await readIdbState();
  const reconciled = reconcileStates(parsedLocal, idbState);
  if (!reconciled) return null;

  // Auto-heal missing or older mirror immediately across BOTH localStorage and IndexedDB
  const stamped: PersistedAppState = {
    ...reconciled,
    version: CURRENT_SCHEMA_VERSION,
    lastSavedAtMs: reconciled.lastSavedAtMs || Date.now(),
  };
  const shouldHealLocal =
    !parsedLocal ||
    (idbState !== null &&
      (idbState.lastSavedAtMs > parsedLocal.lastSavedAtMs ||
        countStateRecords(stamped) > countStateRecords(parsedLocal)));
  if (shouldHealLocal && typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(stamped));
    } catch {
      // Ignore quota errors
    }
  }
  const shouldHealIdb =
    !idbState ||
    (parsedLocal !== null &&
      (parsedLocal.lastSavedAtMs > idbState.lastSavedAtMs ||
        countStateRecords(stamped) > countStateRecords(idbState)));
  if (shouldHealIdb) {
    await writeIdbState(stamped);
  }
  return stamped;
}

/**
 * Checks whether Dual-Storage holds days, slots, notes, or check-ins missing or older on the server
 * (e.g. after a dev-server or Cloud Run container restart).
 */
export function needsDualStateToServerSync(
  state: PersistedAppState,
  serverRealDays?: RealDaysSummaryResponse | null,
  serverExperiments?: ExperimentsSummaryResponse | null
): boolean {
  const serverMap = new Map((serverRealDays?.days ?? []).map((row) => [row.dateKey, row]));

  for (const d of Object.values(state.historyByDate)) {
    const hasData =
      d.stats.loggedSlots > 0 ||
      (d.notesLog?.length ?? 0) > 0 ||
      Boolean(d.dayNote) ||
      Boolean(d.wakeTimeHm) ||
      Boolean(d.workDoneForToday) ||
      (d.sleepHoursOverride !== null && d.sleepHoursOverride !== undefined);
    if (!hasData) continue;

    const sRow = serverMap.get(d.dateKey);
    if (!sRow) return true;
    if (d.stats.loggedSlots > sRow.stats.loggedSlots) return true;
    if ((d.notesLog?.length ?? 0) > (sRow.notesCount ?? 0)) return true;
    if (Boolean(d.workDoneForToday) !== Boolean(sRow.workDoneForToday)) return true;
    if ((d.updatedAt || '') > (sRow.updatedAt || '')) return true;
  }

  if (serverExperiments) {
    if (state.sessions.length > serverExperiments.sessions.length) return true;
    if (state.checkins.length > serverExperiments.totalCheckinsAllTime) return true;
  } else if (state.sessions.length > 0 || state.checkins.length > 0) {
    return true;
  }

  return false;
}

/**
 * Pushes Dual-Storage days, notes, sessions, and check-ins to `POST /api/persistence/sync`
 * so git-tracked `data/real_days/*.json` and `notes_journal.jsonl` on the server are healed automatically.
 */
export async function syncDualStateToServer(state: PersistedAppState): Promise<{
  syncedDaysCount: number;
  syncedSessionsCount: number;
  syncedCheckinsCount: number;
  experiments: ExperimentsSummaryResponse;
  realDays: RealDaysSummaryResponse;
} | null> {
  const days = Object.values(state.historyByDate);
  if (days.length === 0 && state.sessions.length === 0 && state.checkins.length === 0) {
    return null;
  }
  const res = await fetch('/api/persistence/sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      days,
      sessions: state.sessions,
      checkins: state.checkins,
    }),
  });
  if (!res.ok) return null;
  return (await res.json()) as {
    syncedDaysCount: number;
    syncedSessionsCount: number;
    syncedCheckinsCount: number;
    experiments: ExperimentsSummaryResponse;
    realDays: RealDaysSummaryResponse;
  };
}

/**
 * Rule 7: Manual JSON Backup Builder & Non-Destructive Importer
 */
export function buildBackupJsonString(state: PersistedAppState): string {
  const realDays = Object.values(state.historyByDate).sort((a, b) =>
    b.dateKey.localeCompare(a.dateKey)
  );
  return JSON.stringify(
    {
      schema: 'chronos-twin-dual-backup-v1',
      version: CURRENT_SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      persistedState: {
        ...state,
        version: CURRENT_SCHEMA_VERSION,
        lastSavedAtMs: Date.now(),
      },
      realDays,
      sessions: state.sessions,
      checkins: state.checkins,
    },
    null,
    2
  );
}

export function mergeImportedBackupIntoState(
  current: PersistedAppState,
  rawImported: unknown,
  nowMs: number = Date.now()
): PersistedAppState {
  const rawObj = rawImported && typeof rawImported === 'object' ? (rawImported as Record<string, unknown>) : {};
  const hasFullPersistedState =
    Boolean(rawObj.persistedState && typeof rawObj.persistedState === 'object') ||
    typeof rawObj.activeTab === 'string' ||
    Boolean(rawObj.historyByDate && typeof rawObj.historyByDate === 'object');

  const sanitizedImport = sanitizeLoadedState(rawImported, current.selectedDateKey);
  if (hasFullPersistedState) {
    // Keep user on their current activeTab (e.g. 'quests') while applying newer scalar settings & merging all days/notes
    const stampedImport: PersistedAppState = {
      ...sanitizedImport,
      activeTab: current.activeTab,
      lastSavedAtMs: nowMs,
    };
    return reconcileStates(current, stampedImport) ?? stampedImport;
  }

  // Data-only export (`/api/real-days/export`, `/api/experiments/export`, or standalone `YYYY-MM-DD.json`):
  // Keep `current` scalar UI preferences as primary while merging all imported days, notes, sessions, and checkins!
  const importedDates = Object.keys(sanitizedImport.historyByDate).sort((a, b) => b.localeCompare(a));
  const preferredDateKey =
    current.historyByDate[current.selectedDateKey]?.stats.loggedSlots
      ? current.selectedDateKey
      : (importedDates[0] ?? current.selectedDateKey);

  const primaryCurrent: PersistedAppState = {
    ...current,
    selectedDateKey: preferredDateKey,
    lastSavedAtMs: nowMs,
  };
  const secondaryImport: PersistedAppState = {
    ...sanitizedImport,
    lastSavedAtMs: Math.max(0, nowMs - 1),
  };
  return reconcileStates(primaryCurrent, secondaryImport) ?? primaryCurrent;
}
