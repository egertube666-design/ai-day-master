import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  BellOff,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  Download,
  Eye,
  MessageSquarePlus,
  Moon,
  Pause,
  Play,
  RotateCcw,
  Save,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
  Volume2,
} from 'lucide-react';
import {
  ACTION_META,
  ActionId,
  CalibratedDNA,
  NUM_ACTIONS,
  PhysicsConfig,
  SerializedModel,
  TICKS_PER_DAY,
} from '../sim/types';
import {
  BURN_FOUR_BLOCKS,
  BorgAnchor,
  DAILY_CALIBRATION_MIN_HOURS,
  DAILY_CALIBRATION_QUESTS,
  DAILY_CALIBRATION_TARGET_CHECKINS,
  DAILY_CALIBRATION_TARGET_HOURS,
  DAILY_WILL_ANCHORS,
  DAILY_WILL_FOUR_BLOCKS,
  DailyCalibrationQuest,
  borgToPct,
  calibratePhysicsFromCheckins,
  computeHoursAwakeFromWakeTime,
  describeAnchor,
  describeMoodFrom100,
  ENERGY_FOUR_BLOCKS,
  ExperimentCheckin,
  ExperimentSession,
  ExperimentsSummaryResponse,
  formatLiveSleepDurationInput,
  formatLiveTimeColonInput,
  formatSleepDurationHm,
  getTodayDateKey,
  MOOD_FOUR_BLOCKS,
  normalizeWakeTimeHm,
  parseSleepDurationHours,
  parseWakeTimeHm,
  roundBorg,
  STRESS_ANCHORS,
} from '../sim/experiments';
import {
  computeDailyWillCap,
  computeRestedDailyWillCap,
  createInitialState,
  createRng,
  stepEnvironment,
} from '../sim/lifeEnv';
import {
  appendDayNoteToRecord,
  applyBatchSlotsToDay,
  BatchSlotBorgMode,
  BorgPointInput,
  clearSlotsOnDay,
  computeRollingHistoryFromRealDays,
  computeWakingOnionContext,
  createEmptyRealDay,
  findPrecedingBorgAnchorSlot,
  getEffectiveDaySleepHours,
  hmToSlotIndex,
  mergeRealDayRecords,
  normalizeDayNotesLog,
  RealDayIndexRow,
  RealDayRecord,
  RealDaysSummaryResponse,
  RealDaySlot,
  removeDayNoteFromRecord,
  RollingRealHistorySummary,
  shiftDateKey,
  slotIndexToHm,
  slotRangeToLabel,
} from '../sim/realDays';
import { MaskablePPOAgent } from '../rl/ppo';
import { PlannedQuestTimelinePreview, RealDayTimelineCard } from './RealDayTimelineCard';
import { BorgFourBlockField } from './BorgFourBlockField';
import {
  buildBackupJsonString,
  computeCountdownSecondsLeft,
  DEFAULT_COUNTDOWN_DURATION_SEC,
  isCountdownRunning,
  mergeImportedBackupIntoState,
  pauseCountdownTimer,
  PersistedAppState,
  PersistedHungerState,
  resetCountdownTimer,
  startCountdownTimer,
  syncDualStateToServer,
} from '../utils/persistenceVault';
import {
  computeAutoSelectedSlotsOnEntry,
  computeLiveSlotCursor,
  playQuarterHourChime,
  resolveAutoTargetSlotsOnTick,
  resolveSmartAutoSlotOnToday,
  unlockSharedAudioContext,
} from '../utils/slotTimelineAndChime';

interface DailyQuestsViewProps {
  activeModel: SerializedModel;
  config: PhysicsConfig;
  dna: CalibratedDNA;
  persistedState: PersistedAppState;
  onUpdatePersistedState: (updater: (prev: PersistedAppState) => PersistedAppState) => void;
  liveNowMs?: number;
  isTraining?: boolean;
  trainProgress?: { completed: number; total: number };
  initialExperiments?: ExperimentsSummaryResponse | null;
  initialRealDays?: RealDaysSummaryResponse | null;
  sharedRealDay?: RealDayRecord;
  onChangeSharedRealDay?: (day: RealDayRecord, opts?: { overwrite?: boolean }) => void;
  onSelectSharedRealDate?: (dateKey: string) => Promise<void>;
  onOpenColonyRealMode?: () => void;
  onSyncBootstrap?: (
    exp: ExperimentsSummaryResponse | null,
    rd: RealDaysSummaryResponse | null
  ) => void;
  onApplyCalibratedPhysics: (patch: Partial<PhysicsConfig>) => void;
  onRetrainWithCalibratedPhysics: (patch: Partial<PhysicsConfig>) => void;
}

const FIFTEEN_MIN_SEC = DEFAULT_COUNTDOWN_DURATION_SEC;

type JournalTab = 'days' | 'checkins' | 'sessions';

interface GhostMark {
  label: string;
  value: number;
  opacity: number;
}

function formatTimer(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

function formatShortTime(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return iso.slice(11, 16);
  }
}

function defaultWakeTimeFromDna(dna: CalibratedDNA): string {
  const wakeFloat = ((dna.preferredSleepStartHour + dna.avgSleepHours) % 24 + 24) % 24;
  const h = Math.floor(wakeFloat);
  const m = Math.round(((wakeFloat - h) * 60) / 5) * 5;
  const hh = (h + (m >= 60 ? 1 : 0)) % 24;
  const mm = m >= 60 ? 0 : m;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function formatNowHm(now: Date = new Date()): string {
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

function buildRange(a: number, b: number): number[] {
  const lo = Math.max(0, Math.min(a, b));
  const hi = Math.min(TICKS_PER_DAY - 1, Math.max(a, b));
  const out: number[] = [];
  for (let i = lo; i <= hi; i++) out.push(i);
  return out;
}

export const DailyQuestsView: React.FC<DailyQuestsViewProps> = ({
  activeModel,
  config,
  dna,
  persistedState,
  onUpdatePersistedState,
  liveNowMs,
  isTraining = false,
  trainProgress,
  initialExperiments = null,
  initialRealDays = null,
  sharedRealDay,
  onChangeSharedRealDay,
  onSelectSharedRealDate,
  onOpenColonyRealMode,
  onSyncBootstrap,
  onApplyCalibratedPhysics,
  onRetrainWithCalibratedPhysics,
}) => {
  const [summary, setSummary] = useState<ExperimentsSummaryResponse | null>(() => initialExperiments);
  const [realDaysSummary, setRealDaysSummary] = useState<RealDaysSummaryResponse | null>(() => initialRealDays);
  const [localRealDay, setLocalRealDay] = useState<RealDayRecord>(() =>
    sharedRealDay ?? initialRealDays?.todayRecord ?? createEmptyRealDay(getTodayDateKey())
  );
  const selectedRealDay = sharedRealDay ?? localRealDay;
  const updateSelectedRealDay = useCallback(
    (next: RealDayRecord, opts?: { overwrite?: boolean }) => {
      setLocalRealDay(next);
      onChangeSharedRealDay?.(next, opts);
    },
    [onChangeSharedRealDay]
  );

  const [loading, setLoading] = useState<boolean>(() => !initialExperiments);
  const [apiError, setApiError] = useState<string | null>(null);
  const [saveFeedback, setSaveFeedback] = useState<string | null>(null);
  const [saving, setSaving] = useState<boolean>(false);
  const backupFileInputRef = useRef<HTMLInputElement | null>(null);

  // Auto-select smart slot on Today upon entry (Прошлый if unlogged, else Сейчас) using strictly local browser date
  const initialNow = liveNowMs ?? Date.now();
  const initialTodayDateKey = getTodayDateKey(new Date(initialNow));
  const initialDayRecord = sharedRealDay ?? initialRealDays?.todayRecord ?? null;
  const initialDayDateKey = initialDayRecord?.dateKey ?? initialTodayDateKey;
  const [selectedSlots, setSelectedSlots] = useState<number[]>(() =>
    computeAutoSelectedSlotsOnEntry(
      initialDayDateKey === initialTodayDateKey,
      initialNow,
      initialDayRecord,
      initialDayRecord?.wakeTimeHm ?? persistedState.wakeTimeHm
    )
  );
  const isAutoSingleSlotRef = useRef<boolean>(initialDayDateKey === initialTodayDateKey);

  // Persisted UI, Borg & 15-minute sound chime preferences (stored in Dual-Storage)
  const soundReminderEnabled = persistedState.soundReminderEnabled;
  const setSoundReminderEnabled = useCallback(
    (enabled: boolean) => {
      if (enabled) {
        unlockSharedAudioContext();
        if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
          Notification.requestPermission().catch(() => {});
        }
      }
      onUpdatePersistedState((prev) =>
        prev.soundReminderEnabled === enabled ? prev : { ...prev, soundReminderEnabled: enabled }
      );
    },
    [onUpdatePersistedState]
  );

  const instantStampOnActionClick = persistedState.instantStampOnActionClick;
  const setInstantStampOnActionClick = useCallback(
    (val: boolean) => {
      onUpdatePersistedState((prev) =>
        prev.instantStampOnActionClick === val ? prev : { ...prev, instantStampOnActionClick: val }
      );
    },
    [onUpdatePersistedState]
  );

  const skipBorgRatings = persistedState.skipBorgRatings;
  const setSkipBorgRatings = useCallback(
    (val: boolean) => {
      onUpdatePersistedState((prev) =>
        prev.skipBorgRatings === val ? prev : { ...prev, skipBorgRatings: val }
      );
    },
    [onUpdatePersistedState]
  );

  const batchBorgMode = persistedState.batchBorgMode;
  const setBatchBorgMode = useCallback(
    (mode: BatchSlotBorgMode) => {
      onUpdatePersistedState((prev) => (prev.batchBorgMode === mode ? prev : { ...prev, batchBorgMode: mode }));
    },
    [onUpdatePersistedState]
  );

  // Active calibration protocol (defaults to everyday Copilot D-02)
  const [selectedQuestId, setSelectedQuestId] = useState<string>('quest_ai_copilot_live');
  const [activeSession, setActiveSession] = useState<ExperimentSession | null>(null);
  const [showOtherProtocols, setShowOtherProtocols] = useState<boolean>(false);

  // Unified journal tab
  const [journalTab, setJournalTab] = useState<JournalTab>('days');

  // Rule 5 & Rule 6: Date.now()-anchored 15-minute countdown timer + unthrottled worker liveNowMs
  const [nowMs, setNowMs] = useState<number>(() => liveNowMs ?? Date.now());
  const effectiveNowMs = liveNowMs !== undefined ? Math.max(nowMs, liveNowMs) : nowMs;
  const timerRunning = isCountdownRunning(persistedState.countdownTimer, effectiveNowMs);
  const secondsLeft = computeCountdownSecondsLeft(persistedState.countdownTimer, effectiveNowMs);

  // Wake-up time (understands spaces as ':') + Sleep duration (understands spaces as ':' or decimal hours)
  const defaultHm = useMemo(() => defaultWakeTimeFromDna(dna), [dna]);
  const [wakeTimeHm, setWakeTimeHm] = useState<string>(
    () => selectedRealDay.wakeTimeHm ?? persistedState.wakeTimeHm ?? defaultHm
  );
  const [sleepDurationInput, setSleepDurationInput] = useState<string>(() => {
    if (getEffectiveDaySleepHours(selectedRealDay) > 0) {
      return formatSleepDurationHm(getEffectiveDaySleepHours(selectedRealDay));
    }
    return persistedState.sleepDurationHm ?? formatSleepDurationHm(dna.avgSleepHours);
  });
  const [manualHoursAwake, setManualHoursAwake] = useState<number | null>(null);

  // Hunger + Unified Action + 4 Borg CR10 sliders + Draft Note (persisted in Dual-Storage)
  const hungerLevel = persistedState.hungerLevel;
  const setHungerLevel = useCallback(
    (lvl: PersistedHungerState) => {
      onUpdatePersistedState((prev) => (prev.hungerLevel === lvl ? prev : { ...prev, hungerLevel: lvl }));
    },
    [onUpdatePersistedState]
  );

  const actualActionId = persistedState.actualActionId;
  const setActualActionId = useCallback(
    (actId: ActionId) => {
      onUpdatePersistedState((prev) =>
        prev.actualActionId === actId ? prev : { ...prev, actualActionId: actId }
      );
    },
    [onUpdatePersistedState]
  );

  const energyBorg = persistedState.energyBorg;
  const setEnergyBorg = useCallback(
    (val: number) => {
      onUpdatePersistedState((prev) => (prev.energyBorg === val ? prev : { ...prev, energyBorg: val }));
    },
    [onUpdatePersistedState]
  );

  const dailyWillBorg = persistedState.dailyWillBorg;
  const setDailyWillBorg = useCallback(
    (val: number) => {
      onUpdatePersistedState((prev) =>
        prev.dailyWillBorg === val ? prev : { ...prev, dailyWillBorg: val }
      );
    },
    [onUpdatePersistedState]
  );

  const burnIntensityBorg = persistedState.burnIntensityBorg;
  const setBurnIntensityBorg = useCallback(
    (val: number) => {
      onUpdatePersistedState((prev) =>
        prev.burnIntensityBorg === val ? prev : { ...prev, burnIntensityBorg: val }
      );
    },
    [onUpdatePersistedState]
  );

  const moodBorg = persistedState.moodBorg;
  const setMoodBorg = useCallback(
    (val: number) => {
      onUpdatePersistedState((prev) => (prev.moodBorg === val ? prev : { ...prev, moodBorg: val }));
    },
    [onUpdatePersistedState]
  );

  // Optional start-of-block Borg when interpolating multi-slot selection
  const [blockStartBorg, setBlockStartBorg] = useState<BorgPointInput>({
    energyBorg: 7.0,
    dailyWillBorg: 7.5,
    burnBorg: 2.5,
    moodBorg: 5.5,
  });

  // Optional precision overrides (collapsed by default)
  const [showAdvanced, setShowAdvanced] = useState<boolean>(false);
  const [customResistanceBorg, setCustomResistanceBorg] = useState<number | null>(null);
  const [customCravingBorg, setCustomCravingBorg] = useState<number | null>(null);
  const [macroWillKnown, setMacroWillKnown] = useState<boolean>(false);
  const [macroWillBorg, setMacroWillBorg] = useState<number>(1.5);

  const note = persistedState.draftNote;
  const setNote = useCallback(
    (text: string) => {
      onUpdatePersistedState((prev) => (prev.draftNote === text ? prev : { ...prev, draftNote: text }));
    },
    [onUpdatePersistedState]
  );

  // Rule 5: Pure UI clock tick (1s foreground + unthrottled worker liveNowMs prop).
  // Never mutates persistedState -> zero storage writes on idle clock ticks!
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    const onWakeTab = () => {
      if (document.visibilityState === 'visible') {
        setNowMs(Date.now());
      }
    };
    document.addEventListener('visibilitychange', onWakeTab);
    window.addEventListener('focus', onWakeTab);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onWakeTab);
      window.removeEventListener('focus', onWakeTab);
    };
  }, []);

  // Strictly use browser-local calendar date so UTC midnight on the server never disables liveToday mode!
  const todayDateKey = getTodayDateKey(new Date(effectiveNowMs));
  const yesterdayDateKey = useMemo(() => shiftDateKey(todayDateKey, -1), [todayDateKey]);
  const isViewingToday = selectedRealDay.dateKey === todayDateKey;

  const liveSlotCursor = useMemo(() => computeLiveSlotCursor(effectiveNowMs), [effectiveNowMs]);
  const currentLiveSlot = liveSlotCursor.nowSlot;

  const hoursAwake = useMemo(
    () =>
      manualHoursAwake !== null
        ? manualHoursAwake
        : computeHoursAwakeFromWakeTime(wakeTimeHm, new Date(effectiveNowMs)),
    [manualHoursAwake, wakeTimeHm, effectiveNowMs]
  );

  const parsedSleepHours = useMemo(() => {
    const p = parseSleepDurationHours(sleepDurationInput);
    if (p !== null && p > 0) return p;
    const fromDay = getEffectiveDaySleepHours(selectedRealDay);
    return fromDay > 0 ? fromDay : Number(dna.avgSleepHours.toFixed(2));
  }, [sleepDurationInput, selectedRealDay, dna.avgSleepHours]);

  const resistanceBorg = customResistanceBorg !== null ? customResistanceBorg : burnIntensityBorg;
  const cravingBorg =
    customCravingBorg !== null
      ? customCravingBorg
      : Math.min(10, roundBorg(burnIntensityBorg * 0.85 + 1.0));

  // Reset slot selection ONLY when switching dates (smart Прошлый / Сейчас on Today)
  const prevSelectedDateKeyRef = useRef<string>(selectedRealDay.dateKey);
  useEffect(() => {
    if (prevSelectedDateKeyRef.current !== selectedRealDay.dateKey) {
      prevSelectedDateKeyRef.current = selectedRealDay.dateKey;
      const isDateToday = selectedRealDay.dateKey === todayDateKey;
      isAutoSingleSlotRef.current = isDateToday;
      setSelectedSlots(
        computeAutoSelectedSlotsOnEntry(isDateToday, Date.now(), selectedRealDay, wakeTimeHm)
      );
    }
  }, [selectedRealDay, todayDateKey, wakeTimeHm]);

  // Auto-advance selection between Прошлый (when unlogged) and Сейчас (once Прошлый is logged)
  useEffect(() => {
    const nextAuto = resolveAutoTargetSlotsOnTick({
      isViewingToday,
      isAutoSingleSlotMode: isAutoSingleSlotRef.current,
      currentSelectedSlots: selectedSlots,
      nowMs: effectiveNowMs,
      day: selectedRealDay,
      wakeTimeHm,
    });
    if (nextAuto !== null) {
      setSelectedSlots(nextAuto);
    }
  }, [isViewingToday, effectiveNowMs, selectedSlots, selectedRealDay, wakeTimeHm]);

  // Sync wakeTimeHm & sleepDurationInput whenever selectedRealDay date or hydrated day changes
  useEffect(() => {
    if (selectedRealDay.wakeTimeHm) {
      setWakeTimeHm(selectedRealDay.wakeTimeHm);
    } else if (persistedState.wakeTimeHm) {
      setWakeTimeHm(persistedState.wakeTimeHm);
    }
    const daySleep = getEffectiveDaySleepHours(selectedRealDay);
    if (daySleep > 0) {
      setSleepDurationInput(formatSleepDurationHm(daySleep));
    } else if (persistedState.sleepDurationHm) {
      setSleepDurationInput(persistedState.sleepDurationHm);
    }
  }, [selectedRealDay.dateKey, selectedRealDay.wakeTimeHm, selectedRealDay.sleepHoursOverride]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadSummary = useCallback(async () => {
    setLoading(true);
    setApiError(null);
    try {
      const res = await fetch('/api/bootstrap');
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = (await res.json()) as {
        experiments: ExperimentsSummaryResponse;
        realDays: RealDaysSummaryResponse;
      };
      setSummary(data.experiments);
      setRealDaysSummary(data.realDays);
      onSyncBootstrap?.(data.experiments, data.realDays);
    } catch {
      // Offline Dual-Storage remains active without wiping state
    } finally {
      setLoading(false);
    }
  }, [onSyncBootstrap]);

  useEffect(() => {
    if (initialExperiments) {
      setSummary(initialExperiments);
      setLoading(false);
    }
  }, [initialExperiments]);

  useEffect(() => {
    if (initialRealDays) {
      setRealDaysSummary(initialRealDays);
    }
  }, [initialRealDays]);

  useEffect(() => {
    if (!initialExperiments || !initialRealDays) {
      void loadSummary();
    }
  }, [initialExperiments, initialRealDays, loadSummary]);

  const handleSaveDayMeta = useCallback(
    async (
      dateKey: string,
      patch: {
        wakeTimeHm?: string;
        sleepHoursOverride?: number | null;
        dayNote?: string;
        workDoneForToday?: boolean;
      }
    ) => {
      // Persist immediately in Dual-Storage first so reloads/restarts never lose wake/sleep/note/workDone edits
      const nowIso = new Date().toISOString();
      const baseDay: RealDayRecord = {
        ...selectedRealDay,
        dateKey,
        updatedAt: nowIso,
        wakeTimeHm: patch.wakeTimeHm !== undefined ? patch.wakeTimeHm : selectedRealDay.wakeTimeHm,
        sleepHoursOverride:
          patch.sleepHoursOverride !== undefined
            ? patch.sleepHoursOverride
            : (selectedRealDay.sleepHoursOverride ?? null),
        workDoneForToday:
          patch.workDoneForToday !== undefined
            ? patch.workDoneForToday
            : Boolean(selectedRealDay.workDoneForToday),
      };
      const optimisticDay =
        patch.dayNote && patch.dayNote.trim()
          ? appendDayNoteToRecord(baseDay, { text: patch.dayNote, timeHm: formatNowHm(), nowIso }).day
          : baseDay;
      if (dateKey === selectedRealDay.dateKey) {
        updateSelectedRealDay(optimisticDay);
      } else {
        onUpdatePersistedState((prev) => ({
          ...prev,
          historyByDate: {
            ...prev.historyByDate,
            [dateKey]: prev.historyByDate[dateKey]
              ? mergeRealDayRecords(prev.historyByDate[dateKey], optimisticDay)
              : optimisticDay,
          },
        }));
      }

      try {
        const res = await fetch(`/api/real-days/day/${encodeURIComponent(dateKey)}/meta`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...patch,
            clientDaySnapshot: optimisticDay,
          }),
        });
        if (!res.ok) return;
        const saved = (await res.json()) as {
          day: RealDayRecord;
          allDays?: RealDayRecord[];
          days: RealDayIndexRow[];
          rollingHistory: RollingRealHistorySummary;
        };
        const reconciledDay = mergeRealDayRecords(optimisticDay, saved.day);
        if (saved.day.dateKey === selectedRealDay.dateKey) {
          updateSelectedRealDay(reconciledDay);
        }
        setRealDaysSummary((prev) => {
          if (!prev) return prev;
          const next = {
            ...prev,
            todayRecord:
              reconciledDay.dateKey === prev.todayDateKey ? reconciledDay : prev.todayRecord,
            allDays: saved.allDays ?? prev.allDays,
            days: saved.days,
            rollingHistory: saved.rollingHistory,
          };
          onSyncBootstrap?.(null, next);
          return next;
        });
      } catch {
        // Already saved safely in Dual-Storage
      }
    },
    [selectedRealDay, updateSelectedRealDay, onUpdatePersistedState, onSyncBootstrap]
  );

  // Wake-up time input handlers (space = ':')
  const commitWakeTime = (canonicalHm: string, syncServer = true) => {
    setWakeTimeHm(canonicalHm);
    setManualHoursAwake(null);
    onUpdatePersistedState((prev) =>
      prev.wakeTimeHm === canonicalHm ? prev : { ...prev, wakeTimeHm: canonicalHm }
    );
    if (syncServer) {
      void handleSaveDayMeta(selectedRealDay.dateKey, {
        wakeTimeHm: canonicalHm,
      });
    }
  };

  const handleWakeInputChange = (raw: string) => {
    const formatted = formatLiveTimeColonInput(raw, wakeTimeHm);
    setWakeTimeHm(formatted);
    setManualHoursAwake(null);
    const norm = normalizeWakeTimeHm(formatted);
    if (norm && /^\d{2}:\d{2}$/.test(formatted)) {
      onUpdatePersistedState((prev) => (prev.wakeTimeHm === norm ? prev : { ...prev, wakeTimeHm: norm }));
    }
  };

  const handleWakeInputBlur = () => {
    const norm = normalizeWakeTimeHm(wakeTimeHm) ?? defaultWakeTimeFromDna(dna);
    commitWakeTime(norm, true);
  };

  const stepWakeTimeMinutes = (deltaMinutes: number) => {
    const parsed = parseWakeTimeHm(wakeTimeHm);
    const baseMin = parsed !== null ? Math.round(parsed * 60) : 13 * 60;
    const nextMin = ((baseMin + deltaMinutes) % 1440 + 1440) % 1440;
    const h = Math.floor(nextMin / 60);
    const m = nextMin % 60;
    commitWakeTime(`${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`, true);
  };

  // Sleep duration input handlers (space = ':' or decimal hours)
  const commitSleepHours = (hours: number, syncServer = true) => {
    const clamped = Math.max(0.25, Math.min(18, Number(hours.toFixed(2))));
    const formatted = formatSleepDurationHm(clamped);
    setSleepDurationInput(formatted);
    onUpdatePersistedState((prev) =>
      prev.sleepDurationHm === formatted ? prev : { ...prev, sleepDurationHm: formatted }
    );
    if (syncServer) {
      void handleSaveDayMeta(selectedRealDay.dateKey, {
        sleepHoursOverride: clamped,
      });
    }
  };

  const handleSleepInputChange = (raw: string) => {
    const formatted = formatLiveSleepDurationInput(raw, sleepDurationInput);
    setSleepDurationInput(formatted);
  };

  const handleSleepInputBlur = () => {
    const parsed = parseSleepDurationHours(sleepDurationInput);
    commitSleepHours(parsed !== null && parsed > 0 ? parsed : dna.avgSleepHours, true);
  };

  const stepSleepMinutes = (deltaMinutes: number) => {
    const baseMin = Math.round(parsedSleepHours * 60);
    const nextMin = Math.max(15, Math.min(18 * 60, baseMin + deltaMinutes));
    commitSleepHours(nextMin / 60, true);
  };

  const handleSelectRealDate = useCallback(
    async (dateKey: string) => {
      setApiError(null);
      setSaveFeedback(null);
      if (onSelectSharedRealDate) {
        try {
          await onSelectSharedRealDate(dateKey);
        } catch (e) {
          setApiError(e instanceof Error ? e.message : 'Ошибка чтения дня.');
        }
        return;
      }
      try {
        const res = await fetch(`/api/real-days/day/${encodeURIComponent(dateKey)}`);
        if (!res.ok) throw new Error('Не удалось загрузить день');
        const data = (await res.json()) as { day: RealDayRecord };
        updateSelectedRealDay(data.day);
      } catch (e) {
        setApiError(e instanceof Error ? e.message : 'Ошибка чтения дня.');
      }
    },
    [onSelectSharedRealDate, updateSelectedRealDay]
  );

  const handleSaveBatchSlots = useCallback(
    async (params: {
      dateKey: string;
      slotIndices: number[];
      actionId: ActionId;
      source?: 'live' | 'retroactive';
      borgMode?: BatchSlotBorgMode;
      wakeTimeHm?: string;
      sleepHoursOverride?: number | null;
      dayNote?: string;
      startBorg?: BorgPointInput | null;
      endBorg?: BorgPointInput | null;
    }) => {
      setApiError(null);
      // Save immediately to Dual-Storage first so even if dev-server restarts mid-flight, zero data is lost
      const baseForDate =
        persistedState.historyByDate[params.dateKey] ??
        (params.dateKey === selectedRealDay.dateKey
          ? selectedRealDay
          : createEmptyRealDay(params.dateKey, params.wakeTimeHm ?? null));
      const localUpdated = applyBatchSlotsToDay(baseForDate, {
        dateKey: params.dateKey,
        slotIndices: params.slotIndices,
        actionId: params.actionId,
        source: params.source ?? 'retroactive',
        borgMode: params.borgMode,
        wakeTimeHm: params.wakeTimeHm,
        sleepHoursOverride: params.sleepHoursOverride,
        dayNote: params.dayNote,
        startBorg: params.startBorg,
        endBorg: params.endBorg,
      });
      if (params.dateKey === selectedRealDay.dateKey) {
        updateSelectedRealDay(localUpdated);
      } else {
        onUpdatePersistedState((prev) => {
          const existing = prev.historyByDate[params.dateKey];
          return {
            ...prev,
            historyByDate: {
              ...prev.historyByDate,
              [params.dateKey]: existing ? mergeRealDayRecords(existing, localUpdated) : localUpdated,
            },
          };
        });
      }

      let reconciledDay = localUpdated;
      try {
        const res = await fetch('/api/real-days/batch-slots', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...params,
            source: params.source ?? 'retroactive',
            clientDaySnapshot: baseForDate,
          }),
        });
        if (res.ok) {
          const saved = (await res.json()) as {
            day: RealDayRecord;
            allDays?: RealDayRecord[];
            days: RealDayIndexRow[];
            rollingHistory: RollingRealHistorySummary;
          };
          // Non-destructive merge: NEVER let a cold-started server overwrite Dual-Storage history!
          reconciledDay = mergeRealDayRecords(localUpdated, saved.day);
          if (reconciledDay.dateKey === selectedRealDay.dateKey) {
            updateSelectedRealDay(reconciledDay);
          } else {
            onUpdatePersistedState((prev) => {
              const existing = prev.historyByDate[reconciledDay.dateKey];
              return {
                ...prev,
                historyByDate: {
                  ...prev.historyByDate,
                  [reconciledDay.dateKey]: existing
                    ? mergeRealDayRecords(existing, reconciledDay)
                    : reconciledDay,
                },
              };
            });
          }
          setRealDaysSummary((prev) => {
            const next: RealDaysSummaryResponse = {
              storageDir: 'data/real_days/',
              indexFile: 'data/real_days/daily_stats_index.json',
              gitTracked: true,
              todayDateKey: prev?.todayDateKey ?? getTodayDateKey(),
              todayRecord:
                reconciledDay.dateKey === (prev?.todayDateKey ?? getTodayDateKey())
                  ? reconciledDay
                  : (prev?.todayRecord ?? reconciledDay),
              allDays: saved.allDays ?? prev?.allDays,
              days: saved.days,
              rollingHistory: saved.rollingHistory,
            };
            onSyncBootstrap?.(null, next);
            return next;
          });
          if (params.startBorg || params.endBorg) {
            await loadSummary();
          }
        }
      } catch {
        // Offline / restarting server: localUpdated is already safely stored in Dual-Storage
      }
      return reconciledDay;
    },
    [
      persistedState.historyByDate,
      selectedRealDay,
      updateSelectedRealDay,
      onUpdatePersistedState,
      onSyncBootstrap,
      loadSummary,
    ]
  );

  const handleClearRealSlots = useCallback(
    async (dateKey: string, slotIndices: number[]) => {
      setSaving(true);
      setApiError(null);
      const baseDay =
        persistedState.historyByDate[dateKey] ??
        (dateKey === selectedRealDay.dateKey ? selectedRealDay : createEmptyRealDay(dateKey));
      const localCleared = clearSlotsOnDay(baseDay, slotIndices);
      if (dateKey === selectedRealDay.dateKey) {
        updateSelectedRealDay(localCleared, { overwrite: true });
      } else {
        onUpdatePersistedState((prev) => ({
          ...prev,
          historyByDate: { ...prev.historyByDate, [dateKey]: localCleared },
        }));
      }
      setSelectedSlots([]);
      setSaveFeedback(`Очищено слотов: ${slotIndices.length}`);

      try {
        const res = await fetch(`/api/real-days/day/${encodeURIComponent(dateKey)}/slots`, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            slotIndices,
            clientDaySnapshot: baseDay,
          }),
        });
        if (!res.ok) return;
        const saved = (await res.json()) as {
          day: RealDayRecord;
          allDays?: RealDayRecord[];
          days: RealDayIndexRow[];
          rollingHistory: RollingRealHistorySummary;
        };
        const safeCleared = clearSlotsOnDay(mergeRealDayRecords(localCleared, saved.day), slotIndices);
        if (dateKey === selectedRealDay.dateKey) {
          updateSelectedRealDay(safeCleared, { overwrite: true });
        }
        setRealDaysSummary((prev) => {
          if (!prev) return prev;
          const next = {
            ...prev,
            todayRecord: safeCleared.dateKey === prev.todayDateKey ? safeCleared : prev.todayRecord,
            allDays: saved.allDays ?? prev.allDays,
            days: saved.days,
            rollingHistory: saved.rollingHistory,
          };
          onSyncBootstrap?.(null, next);
          return next;
        });
      } catch {
        // Local Dual-Storage already updated cleanly
      } finally {
        setSaving(false);
      }
    },
    [persistedState.historyByDate, selectedRealDay, updateSelectedRealDay, onUpdatePersistedState, onSyncBootstrap]
  );

  // Standalone 1-click note save (without stamping timeline slots) -> saves to Dual-Storage AND data/real_days/notes_journal.jsonl
  const handleSaveNoteOnly = async () => {
    const trimmed = note.trim();
    if (!trimmed) return;
    setSaving(true);
    setApiError(null);
    setSaveFeedback(null);

    const targetHm =
      selectedSlots.length > 0 ? slotIndexToHm(selectedSlots[0]) : formatNowHm(new Date());
    const targetRangeLabel =
      selectedSlots.length >= 2 ? slotRangeToLabel(selectedSlots) : targetHm;

    // Optimistic non-destructive Dual-Storage write first so note is never lost
    const optimistic = appendDayNoteToRecord(selectedRealDay, {
      text: trimmed,
      timeHm: targetHm,
      slotRangeLabel: targetRangeLabel,
      actionId: selectedSlots.length > 0 ? actualActionId : null,
    }).day;
    updateSelectedRealDay(optimistic);
    setNote('');

    try {
      const res = await fetch(
        `/api/real-days/day/${encodeURIComponent(selectedRealDay.dateKey)}/notes`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: trimmed,
            timeHm: targetHm,
            slotRangeLabel: targetRangeLabel,
            actionId: selectedSlots.length > 0 ? actualActionId : null,
            clientDaySnapshot: selectedRealDay,
          }),
        }
      );
      if (res.ok) {
        const saved = (await res.json()) as {
          day: RealDayRecord;
          allDays?: RealDayRecord[];
          days: RealDayIndexRow[];
          rollingHistory: RollingRealHistorySummary;
        };
        const reconciledDay = mergeRealDayRecords(optimistic, saved.day);
        updateSelectedRealDay(reconciledDay);
        setRealDaysSummary((prev) => {
          if (!prev) return prev;
          const next = {
            ...prev,
            todayRecord:
              reconciledDay.dateKey === prev.todayDateKey ? reconciledDay : prev.todayRecord,
            allDays: saved.allDays ?? prev.allDays,
            days: saved.days,
            rollingHistory: saved.rollingHistory,
          };
          onSyncBootstrap?.(null, next);
          return next;
        });
      }
      setSaveFeedback(
        `Заметка сохранена в data/real_days/${selectedRealDay.dateKey}.json и зеркало браузера.`
      );
    } catch {
      setSaveFeedback(
        'Заметка сохранена в локальную базу браузера и синхронизируется с сервером при подключении.'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteDayNote = async (noteId: string) => {
    setApiError(null);
    const baseDay = selectedRealDay;
    const optimistic = removeDayNoteFromRecord(baseDay, noteId);
    updateSelectedRealDay(optimistic, { overwrite: true });
    try {
      const res = await fetch(
        `/api/real-days/day/${encodeURIComponent(baseDay.dateKey)}/notes/${encodeURIComponent(noteId)}`,
        {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ clientDaySnapshot: baseDay }),
        }
      );
      if (res.ok) {
        const saved = (await res.json()) as {
          day: RealDayRecord;
          allDays?: RealDayRecord[];
          days: RealDayIndexRow[];
          rollingHistory: RollingRealHistorySummary;
        };
        const safeDeleted = removeDayNoteFromRecord(mergeRealDayRecords(optimistic, saved.day), noteId);
        updateSelectedRealDay(safeDeleted, { overwrite: true });
        setRealDaysSummary((prev) => {
          if (!prev) return prev;
          const next = {
            ...prev,
            todayRecord: safeDeleted.dateKey === prev.todayDateKey ? safeDeleted : prev.todayRecord,
            allDays: saved.allDays ?? prev.allDays,
            days: saved.days,
            rollingHistory: saved.rollingHistory,
          };
          onSyncBootstrap?.(null, next);
          return next;
        });
      }
      setSaveFeedback('Заметка удалена.');
    } catch {
      setSaveFeedback('Заметка удалена из локальной базы.');
    }
  };

  // Rule 7: Manual JSON Backup Download & Non-Destructive Restore
  const handleDownloadBackupJson = () => {
    try {
      const jsonStr = buildBackupJsonString(persistedState);
      const blob = new Blob([jsonStr], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `chronos-twin-backup-${todayDateKey}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(url), 2000);
      setSaveFeedback('Полный бэкап (.json) сформирован и скачан.');
    } catch {
      setApiError('Не удалось сформировать файл бэкапа.');
    }
  };

  const handleImportBackupFile = async (file: File) => {
    setSaving(true);
    setApiError(null);
    setSaveFeedback(null);
    try {
      const rawText = await file.text();
      const parsed: unknown = JSON.parse(rawText);
      const merged = mergeImportedBackupIntoState(persistedState, parsed);
      onUpdatePersistedState(() => merged);
      const synced = await syncDualStateToServer(merged).catch(() => null);
      if (synced) {
        setSummary(synced.experiments);
        setRealDaysSummary(synced.realDays);
        onSyncBootstrap?.(synced.experiments, synced.realDays);
      }
      const totalDaysCount = Object.keys(merged.historyByDate).length;
      setSaveFeedback(
        `Бэкап восстановлен без потери текущих записей (дней в базе: ${totalDaysCount}).`
      );
    } catch {
      setApiError('Некорректный JSON-файл бэкапа — текущие данные не изменены.');
    } finally {
      setSaving(false);
    }
  };

  // Stamp exact user-entered sleep duration ending at wakeTimeHm into the 96-slot grid
  const handleStampSleepUntilWake = async () => {
    const normWake = normalizeWakeTimeHm(wakeTimeHm) ?? defaultWakeTimeFromDna(dna);
    setWakeTimeHm(normWake);
    const sleepHrs = parsedSleepHours;
    setSleepDurationInput(formatSleepDurationHm(sleepHrs));

    const wSlot = hmToSlotIndex(normWake) ?? 52;
    const totalSleepSlots = Math.max(1, Math.min(72, Math.round(sleepHrs * 4)));

    setSaving(true);
    setApiError(null);
    setSaveFeedback(null);
    try {
      if (wSlot >= totalSleepSlots) {
        const morningSlots = buildRange(wSlot - totalSleepSlots, wSlot - 1);
        await handleSaveBatchSlots({
          dateKey: selectedRealDay.dateKey,
          slotIndices: morningSlots,
          actionId: ActionId.SLEEP,
          wakeTimeHm: normWake,
          sleepHoursOverride: sleepHrs,
          startBorg: null,
          endBorg: null,
        });
        setSaveFeedback(
          `Записан сон ${(morningSlots.length * 0.25).toFixed(2)} ч (${slotRangeToLabel(morningSlots)}) до подъёма ${normWake}.`
        );
      } else {
        const morningSlots = wSlot > 0 ? buildRange(0, wSlot - 1) : [];
        const prevEveningCount = totalSleepSlots - morningSlots.length;
        const prevDateKey = shiftDateKey(selectedRealDay.dateKey, -1);
        const prevSlots = buildRange(TICKS_PER_DAY - prevEveningCount, TICKS_PER_DAY - 1);
        if (prevSlots.length > 0) {
          await handleSaveBatchSlots({
            dateKey: prevDateKey,
            slotIndices: prevSlots,
            actionId: ActionId.SLEEP,
            startBorg: null,
            endBorg: null,
          });
        }
        if (morningSlots.length > 0) {
          await handleSaveBatchSlots({
            dateKey: selectedRealDay.dateKey,
            slotIndices: morningSlots,
            actionId: ActionId.SLEEP,
            wakeTimeHm: normWake,
            sleepHoursOverride: sleepHrs,
            startBorg: null,
            endBorg: null,
          });
        } else {
          await handleSaveDayMeta(selectedRealDay.dateKey, {
            wakeTimeHm: normWake,
            sleepHoursOverride: sleepHrs,
          });
        }
        setSaveFeedback(
          `Записан сон через полночь: ${(totalSleepSlots * 0.25).toFixed(2)} ч до ${normWake} (${prevDateKey} → ${selectedRealDay.dateKey}).`
        );
      }
    } finally {
      setSaving(false);
    }
  };

  const selectedQuest: DailyCalibrationQuest = useMemo(
    () => DAILY_CALIBRATION_QUESTS.find((q) => q.id === selectedQuestId) ?? DAILY_CALIBRATION_QUESTS[1],
    [selectedQuestId]
  );

  const primaryQuests = useMemo(
    () =>
      DAILY_CALIBRATION_QUESTS.filter(
        (q) =>
          q.id === 'quest_ai_copilot_live' ||
          q.id === 'quest_zero_stimulus_2h' ||
          q.id === 'quest_pure_practice_2h' ||
          q.id === 'quest_dhyana_daily'
      ),
    []
  );
  const secondaryQuests = useMemo(
    () =>
      DAILY_CALIBRATION_QUESTS.filter(
        (q) => q.id === 'quest_coma_recovery' || q.id === 'quest_youtube_binge_2h'
      ),
    []
  );

  // Context-aware onion-skinning:
  // Hides -15m ghost marks completely on the last block of sleep, the first block right after sleep,
  // or the very first waking reading of the day so initial daily measurements stay clean and distraction-free!
  const onionContext = useMemo(
    () =>
      computeWakingOnionContext(
        selectedRealDay,
        selectedSlots,
        currentLiveSlot,
        wakeTimeHm,
        actualActionId
      ),
    [selectedRealDay, selectedSlots, currentLiveSlot, wakeTimeHm, actualActionId]
  );

  const prevAutoAnchorSlot = useMemo(() => {
    if (selectedSlots.length < 2) return null;
    const firstIdx = Math.min(...selectedSlots);
    return findPrecedingBorgAnchorSlot(selectedRealDay, firstIdx);
  }, [selectedRealDay, selectedSlots]);

  const onionHistory = useMemo(() => {
    if (onionContext.isInitialDayReading || onionContext.previousSlots.length === 0) {
      return {
        hasHistory: false,
        energy: [] as GhostMark[],
        dailyWill: [] as GhostMark[],
        burn: [] as GhostMark[],
        mood: [] as GhostMark[],
        resistance: [] as GhostMark[],
        craving: [] as GhostMark[],
      };
    }

    const targetFirst =
      selectedSlots.length > 0 ? Math.min(...selectedSlots) : currentLiveSlot;
    const opacities = [0.95, 0.55, 0.3];
    const buildMarks = (getter: (s: RealDaySlot) => number): GhostMark[] =>
      onionContext.previousSlots.map((s, i) => {
        const diffMin = Math.max(15, (targetFirst - s.slot) * 15);
        const lbl = diffMin <= 45 ? `−${diffMin}м` : s.timeHm;
        return {
          label: i === 0 ? '−15м' : lbl,
          value: getter(s),
          opacity: opacities[i] ?? 0.3,
        };
      });

    return {
      hasHistory: true,
      energy: buildMarks((s) => s.energyBorg ?? 5),
      dailyWill: buildMarks((s) => s.dailyWillBorg ?? 5),
      burn: buildMarks((s) => s.burnBorg ?? 3),
      mood: buildMarks((s) => s.moodBorg ?? 5),
      resistance: buildMarks((s) => s.burnBorg ?? 3),
      craving: buildMarks((s) => Math.min(10, Math.round(((s.burnBorg ?? 3) * 0.85 + 1.0) * 2) / 2)),
    };
  }, [onionContext, selectedSlots, currentLiveSlot]);

  const rollingHistory: RollingRealHistorySummary = useMemo(
    () =>
      realDaysSummary?.rollingHistory ??
      computeRollingHistoryFromRealDays([], dna.avgSleepHours),
    [realDaysSummary?.rollingHistory, dna.avgSleepHours]
  );

  const isWorkDoneToday = Boolean(selectedRealDay.workDoneForToday);

  // Live 206-Year Grandmaster PPO Advisor (uses real wakeTimeHm, exact sleepHoursLastNight, hunger & 4 Borg blocks)
  const agent = useMemo(() => MaskablePPOAgent.fromSerializedModel(activeModel), [activeModel]);
  const liveAdvisor = useMemo(() => {
    const parsedWake = parseWakeTimeHm(wakeTimeHm);
    const baseWakeHours = parsedWake !== null ? parsedWake : (dna.preferredSleepStartHour + dna.avgSleepHours) % 24;
    const virtualHour = ((baseWakeHours + hoursAwake) % 24 + 24) % 24;
    const satietyPct = hungerLevel === 'fed' ? 76 : hungerLevel === 'hungry' ? 42 : 20;

    const todayRealStats = selectedRealDay.stats;
    const effectiveWorkToday = todayRealStats.workHours;
    const effectivePracticeToday = todayRealStats.practiceHours;
    const effectiveDhyanaToday = todayRealStats.dhyanaHours ?? 0;

    const immediateSleepShortfall = Math.max(0, Number((dna.avgSleepHours - parsedSleepHours).toFixed(2)));
    const effectiveSleepDebt = Math.max(rollingHistory.rollingSleepDebtHours, immediateSleepShortfall);

    const isUnclippedAdvisor = (config.morningCapMode ?? 'auto_db') !== 'sim_coma';
    const estMacro = macroWillKnown ? borgToPct(macroWillBorg) : isUnclippedAdvisor ? 65 : 12;
    const totalPracticeAllTime = 34.82 + Math.max(effectivePracticeToday, rollingHistory.totalPracticeHoursAllTime);
    const st = createInitialState(config, {
      initialPracticeHours: totalPracticeAllTime,
      initialDopamineHabit: dna.initialDopamineHabit,
      initialMacroWill: estMacro,
      initialMood: borgToPct(moodBorg),
      initialSatiety: satietyPct,
      initialHoursAwake: hoursAwake,
      initialSleepDebtHours: effectiveSleepDebt,
      initialRollingSleepHours: parsedSleepHours,
      initialRollingCleanDayRatio: rollingHistory.rollingCleanDayRatio7d,
      startHour: virtualHour,
    });
    st.sleepLastNightHours = parsedSleepHours;

    const restedCap = computeRestedDailyWillCap(st.habit, config, st.dopamineHabit);
    if (isUnclippedAdvisor) {
      st.cnsComa = false;
      const autoRatio = config.morningCapMode === 'auto_db' ? (config.autoMorningCapRatio ?? 1.0) : 1.0;
      st.dailyWill = (dailyWillBorg / 10) * restedCap;
      st.dailyWillCap = Math.max(st.dailyWill, restedCap * autoRatio);
    } else {
      st.dailyWillCap = computeDailyWillCap(
        st.habit,
        st.cnsComa,
        parsedSleepHours,
        st.burnout,
        config,
        st.dopamineHabit,
        st.macroWill
      );
      st.dailyWill = Math.min(st.dailyWillCap, (dailyWillBorg / 10) * restedCap);
    }
    st.energy = borgToPct(energyBorg);
    st.resistance = borgToPct(resistanceBorg);
    st.craving = borgToPct(cravingBorg);
    st.mood = borgToPct(moodBorg);
    st.satiety = satietyPct;
    // If user marked work finished early today, mask out work in temporary inference without touching real stats/RL data!
    st.workTodayHours = isWorkDoneToday
      ? Math.max(effectiveWorkToday, config.dailyWorkTargetHours)
      : effectiveWorkToday;
    if (isWorkDoneToday) {
      st.obligationDebt = 0;
    }
    st.practiceTodayHours = effectivePracticeToday;
    st.dhyanaTodayHours = effectiveDhyanaToday;

    // Derive lastAction & consecutiveSameAction strictly from logged timeline slots (never draft button state)
    let lastLoggedAction: ActionId = ActionId.CLEAN_REST;
    let consecutiveLogged = 0;
    for (let idx = Math.min(TICKS_PER_DAY - 1, currentLiveSlot); idx >= 0; idx--) {
      const loggedSlot = selectedRealDay.slots[idx];
      if (loggedSlot && loggedSlot.actionId !== null) {
        if (consecutiveLogged === 0) {
          lastLoggedAction = loggedSlot.actionId;
          consecutiveLogged = 1;
        } else if (loggedSlot.actionId === lastLoggedAction) {
          consecutiveLogged += 1;
        } else {
          break;
        }
      } else if (consecutiveLogged > 0) {
        break;
      }
    }
    st.lastAction = lastLoggedAction;
    st.consecutiveSameAction = consecutiveLogged;

    const extraWorkMask: boolean[] | undefined = isWorkDoneToday
      ? Array.from(
          { length: NUM_ACTIONS },
          (_, id) =>
            id !== ActionId.WORK_DEEP &&
            id !== ActionId.WORK_SHALLOW &&
            id !== ActionId.PULSE_WORK
        )
      : undefined;

    const ev = agent.evaluate(st, config, dna, createRng(77), true, extraWorkMask);

    const energyPct = borgToPct(energyBorg);
    let recommendedAction = ev.action;
    let stateLabel: string | null = isWorkDoneToday ? 'Работа завершена на сегодня' : null;
    let rationaleRu = '';

    if (hungerLevel === 'starving') {
      stateLabel = 'Сильный голод';
      rationaleRu =
        'Голод просаживает фокус и провоцирует срывы — спокойно поешь (15–30 мин), и бодрость вернётся.';
    } else if (energyPct <= 45 && (hoursAwake >= 14.0 || (parsedSleepHours < 6.5 && hoursAwake >= 11.5))) {
      if (recommendedAction !== ActionId.DHYANA) {
        recommendedAction = ActionId.SLEEP;
      }
      stateLabel = `Давление сна · ${hoursAwake.toFixed(1)} ч без сна`;
      rationaleRu =
        recommendedAction === ActionId.DHYANA
          ? `Перед сном (${hoursAwake.toFixed(1)} ч бодрствования) спокойное окно для нейтральной дхьяны 30–60 мин перед отбоем.`
          : `Ты спал ${parsedSleepHours.toFixed(1)} ч и бодрствуешь уже ${hoursAwake.toFixed(1)} ч при бодрости ${energyPct}% — лучше уйти в полноценный сон без экрана.`;
    } else if (energyPct <= 45 && hoursAwake < 11) {
      if (recommendedAction === ActionId.SLEEP) {
        recommendedAction = ActionId.CLEAN_REST;
      }
      stateLabel = `Перегрев ПФК · ${hoursAwake.toFixed(1)} ч без сна`;
      rationaleRu =
        recommendedAction === ActionId.CLEAN_REST
          ? `Бодрость ${energyPct}%, но без сна всего ${hoursAwake.toFixed(1)} ч — дневной сон собьёт график, лучше 15 мин тихого отдыха без YouTube.`
          : `Бодрость ${energyPct}% (${hoursAwake.toFixed(1)} ч без сна — для дневного сна рано): мягкий слот «${ACTION_META[recommendedAction].shortRu}» удержит ритм без перегрева и YouTube.`;
    } else if (borgToPct(moodBorg) < 30) {
      rationaleRu =
        recommendedAction === ActionId.CLEAN_REST
          ? `Настроение ${moodBorg.toFixed(1)}/10 — в таком фоне воля горит быстрее. Сначала сними напряжение чистым отдыхом.`
          : `Настроение ${moodBorg.toFixed(1)}/10 — бережный режим «${ACTION_META[recommendedAction].shortRu}» без штурмов, чтобы не сжечь бак.`;
    } else if (burnIntensityBorg >= 7.0) {
      rationaleRu =
        recommendedAction === ActionId.CLEAN_REST
          ? `Жжение бака ${burnIntensityBorg.toFixed(1)}/10 — высокий риск овердрафта и срыва в YouTube. Сделай паузу на чистый отдых.`
          : `Жжение бака ${burnIntensityBorg.toFixed(1)}/10 — щадящий ход «${ACTION_META[recommendedAction].shortRu}» без форсирования, чтобы избежать овердрафта.`;
    } else if (
      !isWorkDoneToday &&
      dailyWillBorg <= 3.0 &&
      effectiveWorkToday < config.dailyWorkTargetHours - 0.1
    ) {
      rationaleRu = `Субъективный бак ${dailyWillBorg.toFixed(1)}/10: спокойно закрывай норму работы (${config.dailyWorkTargetHours} ч) без штурмов, остальное время отдыхай.`;
    } else if (recommendedAction === ActionId.DHYANA) {
      rationaleRu = `Вечернее предсонное состояние — спокойное окно для нейтральной дхьяны (30–60 мин без просадки фона).`;
    } else if (recommendedAction === ActionId.CHORES || recommendedAction === ActionId.PULSE_CHORES) {
      rationaleRu = 'Пора закрыть приём пищи или бытовой слот, чтобы не провалиться по энергии вечером.';
    } else if (recommendedAction === ActionId.PRACTICE_DEEP || recommendedAction === ActionId.PULSE_WORK) {
      rationaleRu = isWorkDoneToday
        ? `Работа на сегодня закрыта досрочно — Мастер направляет свободный ресурс бака (${dailyWillBorg.toFixed(1)}/10) в практику и восстановление.`
        : `Бак ${dailyWillBorg.toFixed(1)}/10 и умеренное трение (${burnIntensityBorg.toFixed(1)}/10) после ${parsedSleepHours.toFixed(1)} ч сна позволяют спокойно взять рабочий/практический слот.`;
    } else {
      rationaleRu = isWorkDoneToday
        ? `Работа завершена на сегодня (данные обучения чистые) — оптимальный ход при баке ${dailyWillBorg.toFixed(1)}/10.`
        : `Оптимальный ход на дистанции до 2 000 ч при баке ${dailyWillBorg.toFixed(1)}/10 и сне ${parsedSleepHours.toFixed(1)} ч.`;
    }

    const lookahead: ActionId[] = [];
    let cur = st;
    const rollRng = createRng(909);
    for (let k = 0; k < 8; k++) {
      const a =
        k === 0
          ? recommendedAction
          : agent.evaluate(cur, config, dna, rollRng, true, extraWorkMask).action;
      lookahead.push(a);
      cur = stepEnvironment(cur, a, config, dna, rollRng).state;
    }

    return {
      actionId: recommendedAction,
      confidence: Math.round((ev.probs[recommendedAction] ?? 0) * 100),
      criticValue: ev.value,
      meta: ACTION_META[recommendedAction],
      lookahead,
      stateLabel,
      rationaleRu,
    };
  }, [
    agent,
    config,
    dna,
    wakeTimeHm,
    hoursAwake,
    parsedSleepHours,
    hungerLevel,
    energyBorg,
    dailyWillBorg,
    burnIntensityBorg,
    resistanceBorg,
    cravingBorg,
    moodBorg,
    macroWillKnown,
    macroWillBorg,
    selectedRealDay.slots,
    selectedRealDay.stats,
    currentLiveSlot,
    isWorkDoneToday,
    rollingHistory,
  ]);

  const handleAcceptAdvisorMove = () => {
    const now = Date.now();
    setNowMs(now);
    onUpdatePersistedState((prev) => ({
      ...prev,
      actualActionId: liveAdvisor.actionId,
      countdownTimer: startCountdownTimer(prev.countdownTimer, now, true),
    }));
    setSaveFeedback(`Выбран Совет Мастера: «${liveAdvisor.meta.labelRu}» · таймер 15:00 запущен.`);
  };

  const resetSelectionAfterSave = useCallback(
    (savedOnToday: boolean, updatedDay?: RealDayRecord) => {
      if (savedOnToday) {
        isAutoSingleSlotRef.current = true;
        setSelectedSlots(
          resolveSmartAutoSlotOnToday({
            day: updatedDay ?? selectedRealDay,
            wakeTimeHm,
            nowMs: Date.now(),
          })
        );
      } else {
        isAutoSingleSlotRef.current = false;
        setSelectedSlots([]);
      }
    },
    [selectedRealDay, wakeTimeHm]
  );

  // Unified save for multi-slot / selected timeline slots (or Borg-free live slot)
  const executeBatchSave = async (
    actionToWrite: ActionId,
    slotsToWrite: number[],
    sourceOverride: 'live' | 'retroactive' = 'retroactive'
  ) => {
    if (slotsToWrite.length === 0) return;
    const normWake = normalizeWakeTimeHm(wakeTimeHm) ?? defaultWakeTimeFromDna(dna);
    const currentEndBorg: BorgPointInput = {
      energyBorg,
      dailyWillBorg,
      burnBorg: burnIntensityBorg,
      moodBorg,
    };
    const isMulti = slotsToWrite.length >= 2;
    const effectiveMode: BatchSlotBorgMode = skipBorgRatings
      ? 'none'
      : isMulti
        ? batchBorgMode
        : 'uniform';
    const startBorgPayload =
      effectiveMode === 'none'
        ? null
        : isMulti && effectiveMode === 'interpolate'
          ? blockStartBorg
          : currentEndBorg;
    const endBorgPayload = effectiveMode === 'none' ? null : currentEndBorg;

    setSaving(true);
    setApiError(null);
    setSaveFeedback(null);
    try {
      const savedDay = await handleSaveBatchSlots({
        dateKey: selectedRealDay.dateKey,
        slotIndices: slotsToWrite,
        actionId: actionToWrite,
        source: sourceOverride,
        borgMode: effectiveMode,
        wakeTimeHm: normWake,
        sleepHoursOverride: parsedSleepHours,
        dayNote: note.trim() ? note.trim() : undefined,
        startBorg: startBorgPayload,
        endBorg: endBorgPayload,
      });
      if (actionToWrite === ActionId.CHORES || actionToWrite === ActionId.PULSE_CHORES) {
        setHungerLevel('fed');
      }
      const hours = (slotsToWrite.length * 0.25).toFixed(2);
      const borgSuffix = skipBorgRatings ? ' · без оценок ощущений' : '';
      setSaveFeedback(
        `Записано ${slotsToWrite.length} сл. (${hours} ч · ${ACTION_META[actionToWrite].shortRu}${borgSuffix}) в ${selectedRealDay.dateKey}.`
      );
      resetSelectionAfterSave(isViewingToday, savedDay);
      if (note.trim()) setNote('');
    } finally {
      setSaving(false);
    }
  };

  const handleChooseAction = (actId: ActionId) => {
    setActualActionId(actId);
    if (instantStampOnActionClick && selectedSlots.length > 0 && !saving) {
      void executeBatchSave(actId, selectedSlots);
    }
  };

  // Unified Primary Form Submit:
  // - Multi-slot selection (>= 2 slots): saves batch slots to data/real_days/
  // - Past day OR skipBorgRatings checked: saves ONLY action & time slot(s) to data/real_days/ without fake Borg numbers!
  // - Single slot on Today (including auto-selected previous 15m slot) with Borg enabled: saves BOTH 15m checkin AND stamps that exact slot!
  const handleUnifiedSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (selectedSlots.length >= 2) {
      await executeBatchSave(actualActionId, selectedSlots);
      return;
    }

    const targetSingleSlot =
      selectedSlots.length === 1 ? selectedSlots[0] : liveSlotCursor.previousCompletedSlot;

    if (!isViewingToday || skipBorgRatings) {
      await executeBatchSave(
        actualActionId,
        [targetSingleSlot],
        isViewingToday && targetSingleSlot === currentLiveSlot ? 'live' : 'retroactive'
      );
      return;
    }

    setSaving(true);
    setApiError(null);
    setSaveFeedback(null);

    const normWake = normalizeWakeTimeHm(wakeTimeHm) ?? defaultWakeTimeFromDna(dna);
    setWakeTimeHm(normWake);

    // 1) Immediately persist targetSingleSlot + Borg + note into Dual-Storage BEFORE any network call!
    const baseDayBeforeCheckin = persistedState.historyByDate[todayDateKey] ?? selectedRealDay;
    const optimisticDayAfterCheckin = applyBatchSlotsToDay(baseDayBeforeCheckin, {
      dateKey: todayDateKey,
      slotIndices: [targetSingleSlot],
      actionId: actualActionId,
      source: 'live',
      borgMode: 'uniform',
      wakeTimeHm: normWake,
      sleepHoursOverride: parsedSleepHours,
      dayNote: note.trim() ? note.trim() : undefined,
      startBorg: {
        energyBorg,
        dailyWillBorg,
        burnBorg: burnIntensityBorg,
        moodBorg,
      },
      endBorg: {
        energyBorg,
        dailyWillBorg,
        burnBorg: burnIntensityBorg,
        moodBorg,
      },
    });
    updateSelectedRealDay(optimisticDayAfterCheckin);
    if (actualActionId === ActionId.CHORES || actualActionId === ActionId.PULSE_CHORES) {
      setHungerLevel('fed');
    }

    try {
      let sessionToUse = activeSession;
      if (!sessionToUse || sessionToUse.questId !== selectedQuest.id) {
        const existingToday = (summary?.sessions ?? persistedState.sessions).find(
          (s) =>
            s.questId === selectedQuest.id &&
            s.dateKey === (summary?.todayDateKey ?? todayDateKey) &&
            s.status === 'active'
        );
        if (existingToday) {
          sessionToUse = existingToday;
          setActiveSession(existingToday);
        } else {
          const sessRes = await fetch('/api/experiments/session', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              questId: selectedQuest.id,
              title: selectedQuest.titleRu,
              targetCheckins: selectedQuest.targetCheckins,
              dateKey: todayDateKey,
            }),
          });
          if (!sessRes.ok) throw new Error('Не удалось создать сессию замеров на сервере.');
          const created = (await sessRes.json()) as { session: ExperimentSession };
          sessionToUse = created.session;
          setActiveSession(sessionToUse);
          onUpdatePersistedState((prev) => ({
            ...prev,
            sessions: [created.session, ...prev.sessions.filter((x) => x.id !== created.session.id)],
          }));
        }
      }

      const elapsedMinutes = Math.max(
        0,
        (sessionToUse.checkinCount || 0) * 15 + Math.round((FIFTEEN_MIN_SEC - secondsLeft) / 60)
      );

      const res = await fetch('/api/experiments/checkin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: sessionToUse.id,
          questId: selectedQuest.id,
          dateKey: todayDateKey,
          slotIndex: targetSingleSlot,
          wakeTimeHm: normWake,
          sleepHoursOverride: parsedSleepHours,
          elapsedMinutes,
          actualActionId,
          aiRecommendedActionId: liveAdvisor.actionId,
          energyBorg,
          dailyWillBorg,
          macroWillKnown,
          macroWillBorg: macroWillKnown ? macroWillBorg : null,
          moodBorg,
          resistanceBorg,
          cravingBorg,
          burnIntensityBorg,
          workDoneTodayHours: optimisticDayAfterCheckin.stats.workHours,
          practiceDoneTodayHours: optimisticDayAfterCheckin.stats.practiceHours,
          note,
          clientDaySnapshot: baseDayBeforeCheckin,
        }),
      });

      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error || 'Не удалось синхронизировать замер с сервером.');
      }

      const saved = (await res.json()) as {
        checkin: ExperimentCheckin;
        session: ExperimentSession;
        realDay?: RealDayRecord;
        allDays?: RealDayRecord[];
        days?: RealDayIndexRow[];
        rollingHistory?: RollingRealHistorySummary;
      };
      setActiveSession(saved.session);
      const reconciledRealDay = saved.realDay
        ? mergeRealDayRecords(optimisticDayAfterCheckin, saved.realDay)
        : optimisticDayAfterCheckin;
      updateSelectedRealDay(reconciledRealDay);

      const nowAfterSave = Date.now();
      setNowMs(nowAfterSave);
      onUpdatePersistedState((prev) => ({
        ...prev,
        draftNote: '',
        countdownTimer: timerRunning
          ? startCountdownTimer(prev.countdownTimer, nowAfterSave, true)
          : resetCountdownTimer(FIFTEEN_MIN_SEC),
        sessions: [saved.session, ...prev.sessions.filter((x) => x.id !== saved.session.id)],
        checkins: [...prev.checkins.filter((x) => x.id !== saved.checkin.id), saved.checkin],
      }));
      resetSelectionAfterSave(true, reconciledRealDay);
      setSaveFeedback(
        `Слот ${slotRangeToLabel([targetSingleSlot])} и замер #${saved.session.checkinCount}/${saved.session.targetCheckins} сохранены (${ACTION_META[actualActionId].shortRu}).`
      );
      await loadSummary();
    } catch {
      // Optimistic Dual-Storage write ALREADY succeeded above — never lose the user's slot or note!
      const nowAfterLocal = Date.now();
      setNowMs(nowAfterLocal);
      onUpdatePersistedState((prev) => ({
        ...prev,
        draftNote: '',
        countdownTimer: timerRunning
          ? startCountdownTimer(prev.countdownTimer, nowAfterLocal, true)
          : resetCountdownTimer(FIFTEEN_MIN_SEC),
      }));
      resetSelectionAfterSave(true, optimisticDayAfterCheckin);
      setSaveFeedback(
        `Слот ${slotRangeToLabel([targetSingleSlot])} (${ACTION_META[actualActionId].shortRu}) сохранён в двойную память браузера (localStorage + IndexedDB).`
      );
    } finally {
      setSaving(false);
    }
  };

  const handleStartQuest = async (quest: DailyCalibrationQuest) => {
    setSelectedQuestId(quest.id);
    setActualActionId(quest.defaultActionId);
    setSaveFeedback(null);
    setApiError(null);

    const existing = (summary?.sessions ?? persistedState.sessions).find(
      (s) =>
        s.questId === quest.id &&
        s.dateKey === (summary?.todayDateKey ?? todayDateKey) &&
        s.status === 'active'
    );
    if (existing) {
      const now = Date.now();
      setNowMs(now);
      setActiveSession(existing);
      onUpdatePersistedState((prev) => ({
        ...prev,
        actualActionId: quest.defaultActionId,
        countdownTimer: startCountdownTimer(prev.countdownTimer, now, true),
      }));
      setSaveFeedback(
        `Активен модуль «${quest.code}» (${existing.checkinCount}/${existing.targetCheckins}) · таймер 15:00 запущен.`
      );
      return;
    }

    try {
      const res = await fetch('/api/experiments/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          questId: quest.id,
          title: quest.titleRu,
          targetCheckins: quest.targetCheckins,
        }),
      });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error || 'Ошибка создания сессии');
      }
      const data = (await res.json()) as { session: ExperimentSession };
      const now = Date.now();
      setNowMs(now);
      setActiveSession(data.session);
      onUpdatePersistedState((prev) => ({
        ...prev,
        actualActionId: quest.defaultActionId,
        countdownTimer: startCountdownTimer(prev.countdownTimer, now, true),
        sessions: [data.session, ...prev.sessions.filter((x) => x.id !== data.session.id)],
      }));
      setSaveFeedback(`Модуль «${quest.code}» запущен · таймер 15:00 идёт.`);
      await loadSummary();
    } catch (e) {
      setApiError(e instanceof Error ? e.message : 'Ошибка запуска модуля.');
    }
  };

  const handleDeleteSession = async (sessionId: string) => {
    setApiError(null);
    onUpdatePersistedState((prev) => ({
      ...prev,
      sessions: prev.sessions.filter((s) => s.id !== sessionId),
      checkins: prev.checkins.filter((c) => c.sessionId !== sessionId),
    }));
    try {
      const res = await fetch(`/api/experiments/session/${encodeURIComponent(sessionId)}`, {
        method: 'DELETE',
      });
      if (!res.ok) throw new Error('Не удалось удалить сессию.');
      if (activeSession?.id === sessionId) {
        setActiveSession(null);
      }
      setSaveFeedback('Сессия удалена.');
      await loadSummary();
    } catch (err) {
      setApiError(err instanceof Error ? err.message : 'Ошибка удаления.');
    }
  };

  const completedTodaySet = useMemo(
    () => new Set(summary?.completedQuestIdsToday ?? []),
    [summary?.completedQuestIdsToday]
  );

  const calibratedHoursToday = summary?.calibratedHoursToday ?? 0;
  const checkinsTodayCount = summary?.checkinsTodayCount ?? 0;
  const budgetPct = Math.min(100, Math.round((calibratedHoursToday / DAILY_CALIBRATION_TARGET_HOURS) * 100));

  const effectiveCheckinsList = useMemo(
    () =>
      summary && summary.recentCheckins.length > 0
        ? summary.recentCheckins
        : [...persistedState.checkins].reverse(),
    [summary, persistedState.checkins]
  );

  // Diagonal hatched future quest slots preview on 1. Хроника суток
  const plannedQuestPreview: PlannedQuestTimelinePreview | null = useMemo(() => {
    if (!isViewingToday) return null;
    const slotIndices: number[] = [];

    if (selectedQuest.id === 'quest_dhyana_daily') {
      const dhyanaLoggedSlots = selectedRealDay.slots.filter((s) => s?.actionId === ActionId.DHYANA).length;
      // 30–60 min target/max (up to 4 slots = 1.0 h) in the pre-sleep window
      const rem = Math.max(0, 4 - dhyanaLoggedSlots);
      if (rem === 0) return null;
      const wakeIdx = hmToSlotIndex(wakeTimeHm) ?? 20;
      const preSleepStart = Math.min(
        TICKS_PER_DAY - rem,
        Math.max(currentLiveSlot, wakeIdx + 52)
      );
      for (let i = preSleepStart; i < TICKS_PER_DAY && slotIndices.length < rem; i++) {
        const entry = selectedRealDay.slots[i];
        if (!entry || entry.actionId === null) {
          slotIndices.push(i);
        }
      }
    } else {
      const doneTodayForQuest = effectiveCheckinsList.filter(
        (c) => c.timestamp.slice(0, 10) === todayDateKey && c.questId === selectedQuest.id
      ).length;
      const rem = Math.min(8, Math.max(0, selectedQuest.targetCheckins - doneTodayForQuest));
      if (rem === 0) return null;
      for (let i = currentLiveSlot; i < TICKS_PER_DAY && slotIndices.length < rem; i++) {
        const entry = selectedRealDay.slots[i];
        if (!entry || entry.actionId === null) {
          slotIndices.push(i);
        }
      }
    }

    if (slotIndices.length === 0) return null;
    return {
      code: selectedQuest.code,
      titleRu: selectedQuest.titleRu,
      color: ACTION_META[selectedQuest.defaultActionId].color,
      slotIndices,
    };
  }, [
    isViewingToday,
    selectedQuest,
    selectedRealDay.slots,
    wakeTimeHm,
    currentLiveSlot,
    effectiveCheckinsList,
    todayDateKey,
  ]);

  const chartPoints = useMemo(() => {
    return [...effectiveCheckinsList].slice(0, 20).reverse();
  }, [effectiveCheckinsList]);

  const calibration = useMemo(
    () =>
      calibratePhysicsFromCheckins(
        effectiveCheckinsList,
        config.baseWillpowerCap,
        config.firstChipCravingSpike
      ),
    [effectiveCheckinsList, config.baseWillpowerCap, config.firstChipCravingSpike]
  );

  const moodInfo = describeMoodFrom100(borgToPct(moodBorg));
  const dayNotes = useMemo(() => normalizeDayNotesLog(selectedRealDay), [selectedRealDay]);
  const daysList = useMemo(() => {
    const serverRows = realDaysSummary?.days ?? [];
    const byDate = new Map<string, RealDayIndexRow>();
    for (const r of serverRows) byDate.set(r.dateKey, r);
    for (const d of Object.values(persistedState.historyByDate)) {
      const hasData =
        d.stats.loggedSlots > 0 ||
        (d.notesLog?.length ?? 0) > 0 ||
        Boolean(d.dayNote) ||
        Boolean(d.wakeTimeHm) ||
        (d.sleepHoursOverride !== null && d.sleepHoursOverride !== undefined);
      if (!hasData) continue;
      const existing = byDate.get(d.dateKey);
      if (!existing || d.stats.loggedSlots >= existing.stats.loggedSlots || (d.notesLog?.length ?? 0) > (existing.notesCount ?? 0)) {
        byDate.set(d.dateKey, {
          dateKey: d.dateKey,
          updatedAt: d.updatedAt,
          wakeTimeHm: d.wakeTimeHm,
          sleepHoursOverride: d.sleepHoursOverride ?? null,
          dayNote: d.dayNote,
          notesCount: normalizeDayNotesLog(d).length,
          stats: d.stats,
        });
      }
    }
    return Array.from(byDate.values()).sort((a, b) => b.dateKey.localeCompare(a.dateKey));
  }, [realDaysSummary?.days, persistedState.historyByDate]);

  const renderCompactQuestRow = (q: DailyCalibrationQuest) => {
    const isSelected = q.id === selectedQuest.id;
    const isDoneToday = completedTodaySet.has(q.id);
    const activeForQuest = summary?.sessions.find(
      (s) => s.questId === q.id && s.dateKey === summary.todayDateKey
    );
    const progressCount = activeForQuest?.checkinCount ?? 0;

    return (
      <div
        key={q.id}
        className={`transition-colors ${isSelected ? 'bg-[#172234]' : 'hover:bg-[#151D2B]'}`}
      >
        <button
          type="button"
          onClick={() => {
            setSelectedQuestId(q.id);
            setActualActionId(q.defaultActionId);
          }}
          className="w-full text-left px-3.5 py-2.5 space-y-0.5 cursor-pointer"
        >
          <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-[#94A3B8]">
            <div className="flex items-center gap-1.5 truncate">
              <span className={isSelected ? 'text-[#38BDF8] font-semibold' : 'text-[#CBD5E1]'}>
                {q.code}
              </span>
              <span aria-hidden="true">·</span>
              <span>{q.durationHours.toFixed(1)} ч</span>
              <span aria-hidden="true">·</span>
              <span className="text-[#64748B] truncate">{q.roleBadgeRu.toLowerCase()}</span>
            </div>
            <span className="shrink-0 text-[#E2E8F0]">
              {progressCount}/{q.targetCheckins}
            </span>
          </div>
          <div className="text-xs font-medium text-[#F8FAFC] flex items-center gap-1.5 leading-snug">
            {isDoneToday && <CheckCircle2 className="w-3.5 h-3.5 text-[#10B981] shrink-0" />}
            <span>{q.titleRu}</span>
          </div>
        </button>

        {isSelected && (
          <div className="px-3.5 pb-3 pt-1 space-y-2 border-t border-[#1E293B]/60">
            <p className="text-[11px] text-[#94A3B8] leading-snug">{q.calibratesWhatRu}.</p>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-mono tabular-nums text-[#F59E0B]">+{q.xpReward} XP</span>
              <button
                type="button"
                onClick={() => void handleStartQuest(q)}
                className="px-3 py-1 text-xs font-medium rounded-md bg-[#1E293B] border border-[#2A3B56] text-[#E2E8F0] hover:border-[#38BDF8] hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {activeForQuest ? 'Продолжить' : 'Запустить'}
              </button>
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      {/* TOP CONTEXT BAR: Date + Wake Time (space = ':') + Sleep Hours (space = ':') + Hunger + 5.0h Budget */}
      <section
        aria-label="Параметры суток: дата, подъём, длительность сна и голод"
        className="bg-[#131A26] border border-[#232E42] rounded-lg p-4 space-y-3"
      >
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-12 gap-4 items-end">
          {/* 1. Date Selector */}
          <div className="xl:col-span-4 space-y-1">
            <label htmlFor="real-day-date-picker" className="block text-xs font-medium text-[#94A3B8]">
              Дата суток
            </label>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => void handleSelectRealDate(shiftDateKey(selectedRealDay.dateKey, -1))}
                aria-label="Предыдущий день"
                className="p-1.5 rounded-md bg-[#0B0F17] border border-[#232E42] text-[#CBD5E1] hover:text-white cursor-pointer shrink-0"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <div className="relative flex-1 min-w-[8.2rem]">
                <Calendar className="w-3.5 h-3.5 text-[#38BDF8] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="real-day-date-picker"
                  type="date"
                  value={selectedRealDay.dateKey}
                  onChange={(e) => {
                    if (e.target.value) void handleSelectRealDate(e.target.value);
                  }}
                  className="w-full pl-8 pr-2 py-1.5 text-xs font-mono tabular-nums bg-[#0B0F17] border border-[#2A3B56] rounded-md text-[#F8FAFC] focus:outline-none focus:border-[#38BDF8]"
                />
              </div>
              <button
                type="button"
                onClick={() => void handleSelectRealDate(shiftDateKey(selectedRealDay.dateKey, 1))}
                aria-label="Следующий день"
                className="p-1.5 rounded-md bg-[#0B0F17] border border-[#232E42] text-[#CBD5E1] hover:text-white cursor-pointer shrink-0"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => void handleSelectRealDate(yesterdayDateKey)}
                className={`px-2.5 py-1.5 text-xs rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  selectedRealDay.dateKey === yesterdayDateKey
                    ? 'bg-[#1E293B] text-white ring-1 ring-[#38BDF8]'
                    : 'bg-[#0B0F17] text-[#94A3B8] hover:text-white'
                }`}
              >
                Вчера
              </button>
              <button
                type="button"
                onClick={() => void handleSelectRealDate(todayDateKey)}
                className={`px-2.5 py-1.5 text-xs rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  isViewingToday
                    ? 'bg-[#1E293B] text-white ring-1 ring-[#38BDF8]'
                    : 'bg-[#0B0F17] text-[#94A3B8] hover:text-white'
                }`}
              >
                Сегодня
              </button>
            </div>
          </div>

          {/* 2. Wake-Up Time (space = ':') */}
          <div className="xl:col-span-3 space-y-1">
            <label htmlFor="wake-time-input" className="block text-xs font-medium text-[#CBD5E1]">
              Подъём <span className="text-[#64748B] font-normal">(через пробел: 13 20)</span>
            </label>
            <div className="flex items-center gap-1.5">
              <input
                id="wake-time-input"
                type="text"
                inputMode="text"
                placeholder="13:00"
                maxLength={6}
                aria-label="Время подъёма ЧЧ:ММ (можно через пробел)"
                value={wakeTimeHm}
                onChange={(e) => handleWakeInputChange(e.target.value)}
                onBlur={handleWakeInputBlur}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    stepWakeTimeMinutes(15);
                  } else if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    stepWakeTimeMinutes(-15);
                  } else if (e.key === 'Enter') {
                    e.preventDefault();
                    handleWakeInputBlur();
                  }
                }}
                className="w-[4.8rem] bg-[#0B0F17] border border-[#2A3B56] rounded-md px-2 py-1.5 text-xs font-mono tabular-nums text-center text-[#F8FAFC] focus:outline-none focus:border-[#38BDF8]"
              />
              <button
                type="button"
                onClick={() => commitWakeTime(formatNowHm(), true)}
                className="px-2.5 py-1.5 text-xs font-medium rounded-md bg-[#1E293B] text-[#E2E8F0] hover:bg-[#334155] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Сейчас
              </button>
              <span
                className="font-mono tabular-nums text-xs text-[#38BDF8] whitespace-nowrap"
                data-testid="hours-awake-display"
              >
                {hoursAwake.toFixed(1)} ч бодр.
              </span>
            </div>
          </div>

          {/* 3. Sleep Duration (space = ':' or decimal hours) + 1-Click Stamp Sleep */}
          <div className="xl:col-span-3 space-y-1">
            <label htmlFor="sleep-hours-input" className="block text-xs font-medium text-[#CBD5E1]">
              Спал <span className="text-[#64748B] font-normal">(8 30 или 8.5)</span>
            </label>
            <div className="flex items-center gap-1.5">
              <input
                id="sleep-hours-input"
                type="text"
                inputMode="text"
                placeholder="8:30"
                maxLength={6}
                aria-label="Сколько часов спал (можно через пробел Ч ММ или Ч.Ч)"
                value={sleepDurationInput}
                onChange={(e) => handleSleepInputChange(e.target.value)}
                onBlur={handleSleepInputBlur}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    stepSleepMinutes(15);
                  } else if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    stepSleepMinutes(-15);
                  } else if (e.key === 'Enter') {
                    e.preventDefault();
                    handleSleepInputBlur();
                  }
                }}
                className="w-[4.4rem] bg-[#0B0F17] border border-[#2A3B56] rounded-md px-2 py-1.5 text-xs font-mono tabular-nums text-center text-[#F8FAFC] focus:outline-none focus:border-[#38BDF8]"
              />
              <span
                className="font-mono tabular-nums text-xs text-[#818CF8] whitespace-nowrap"
                data-testid="sleep-hours-parsed"
              >
                = {parsedSleepHours.toFixed(2)} ч
              </span>
              <button
                type="button"
                disabled={saving}
                data-testid="stamp-sleep-btn"
                onClick={() => void handleStampSleepUntilWake()}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md bg-[#1E1B4B] border border-[#6366F1]/60 text-[#E0E7FF] hover:bg-[#312E81] transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
              >
                <Moon className="w-3.5 h-3.5 text-[#818CF8]" />
                В сетку
              </button>
            </div>
          </div>

          {/* 4. Hunger Selector */}
          <div className="xl:col-span-2 space-y-1">
            <span className="block text-xs font-medium text-[#CBD5E1]">Голод</span>
            <div className="grid grid-cols-3 gap-1 bg-[#0B0F17] p-0.5 rounded-md border border-[#1E293B]">
              {(
                [
                  { key: 'fed', label: 'Сыт' },
                  { key: 'hungry', label: 'Пора' },
                  { key: 'starving', label: 'Голоден' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => setHungerLevel(opt.key)}
                  className={`py-1 px-1 text-[11px] font-medium rounded transition-colors cursor-pointer whitespace-nowrap truncate ${
                    hungerLevel === opt.key
                      ? opt.key === 'fed'
                        ? 'bg-[#1E293B] text-[#6EE7B7]'
                        : 'bg-[#1E293B] text-[#FBBF24]'
                      : 'text-[#94A3B8] hover:text-white'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Compact Daily Budget & Cross-Navigation Line */}
        <div className="pt-2.5 border-t border-[#1E293B] flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[#94A3B8]">
            <span>
              Бюджет замеров:{' '}
              <strong
                className="font-mono tabular-nums text-[#10B981]"
                data-testid="daily-calibrated-hours"
              >
                {calibratedHoursToday.toFixed(2)} / {DAILY_CALIBRATION_TARGET_HOURS.toFixed(1)} ч
              </strong>{' '}
              <span className="font-mono tabular-nums text-[#64748B]">
                ({checkinsTodayCount}/{DAILY_CALIBRATION_TARGET_CHECKINS})
              </span>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Всего замеров:{' '}
              <strong
                className="font-mono tabular-nums text-[#38BDF8]"
                data-testid="total-checkins-count"
              >
                {summary?.totalCheckinsAllTime ?? 0}
              </strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Опыт:{' '}
              <strong className="font-mono tabular-nums text-[#F59E0B]">
                +{summary?.totalXpToday ?? 0} XP
              </strong>
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Every-15-Minutes Sound Reminder Toggle + Instant Chime Test */}
            <div className="inline-flex items-center gap-1 bg-[#0B0F17] border border-[#232E42] rounded-md p-0.5">
              <button
                type="button"
                aria-pressed={soundReminderEnabled}
                data-testid="sound-reminder-toggle"
                onClick={() => setSoundReminderEnabled(!soundReminderEnabled)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  soundReminderEnabled
                    ? 'bg-[#172C46] text-[#E0F2FE] ring-1 ring-[#38BDF8]/70'
                    : 'text-[#94A3B8] hover:text-white'
                }`}
              >
                {soundReminderEnabled ? (
                  <Bell className="w-3.5 h-3.5 text-[#38BDF8]" />
                ) : (
                  <BellOff className="w-3.5 h-3.5 text-[#64748B]" />
                )}
                <span>Звук каждые 15м: {soundReminderEnabled ? 'Вкл' : 'Выкл'}</span>
              </button>
              <button
                type="button"
                data-testid="test-chime-btn"
                onClick={() => {
                  unlockSharedAudioContext();
                  playQuarterHourChime(0.8);
                }}
                aria-label="Проверить звук уведомления 15 минут"
                title="Проверить звуковой сигнал каждые 15 минут"
                className="inline-flex items-center gap-1 px-2 py-1 text-xs text-[#CBD5E1] hover:text-white hover:bg-[#1E293B] rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Volume2 className="w-3.5 h-3.5 text-[#38BDF8]" />
                <span>Проверить</span>
              </button>
            </div>

            <div
              title={`Минимум ${DAILY_CALIBRATION_MIN_HOURS.toFixed(1)} ч · Потолок ${DAILY_CALIBRATION_TARGET_HOURS.toFixed(1)} ч`}
              className="hidden sm:block relative w-28 h-1.5 bg-[#0B0F17] rounded-full overflow-hidden"
            >
              <div
                className="h-full rounded-full transition-all duration-200"
                style={{
                  width: `${budgetPct}%`,
                  backgroundColor:
                    calibratedHoursToday >= DAILY_CALIBRATION_TARGET_HOURS
                      ? '#10B981'
                      : calibratedHoursToday >= DAILY_CALIBRATION_MIN_HOURS
                        ? '#38BDF8'
                        : '#F59E0B',
                }}
              />
            </div>

            <div className="inline-flex items-center gap-1">
              <button
                type="button"
                onClick={handleDownloadBackupJson}
                title="Скачать полный резервный JSON-бэкап всех дней и замеров"
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md bg-[#0B0F17] border border-[#232E42] text-[#CBD5E1] hover:border-[#38BDF8] hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 text-[#38BDF8]" />
                <span>Бэкап .json</span>
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => backupFileInputRef.current?.click()}
                title="Восстановить и объединить данные из сохранённого .json файла"
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md bg-[#0B0F17] border border-[#232E42] text-[#CBD5E1] hover:border-[#10B981] hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
              >
                <Upload className="w-3.5 h-3.5 text-[#10B981]" />
                <span>Из .json</span>
              </button>
            </div>

            {onOpenColonyRealMode && (
              <button
                type="button"
                onClick={onOpenColonyRealMode}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md bg-[#0B0F17] border border-[#232E42] text-[#CBD5E1] hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Eye className="w-3.5 h-3.5 text-[#10B981]" />
                В Колонии
              </button>
            )}
          </div>
        </div>

        {isViewingToday &&
          selectedRealDay.stats.loggedSlots === 0 &&
          (persistedState.historyByDate[yesterdayDateKey]?.stats.loggedSlots ?? 0) > 0 && (
            <div className="pt-2 border-t border-[#1E293B]/60 flex flex-wrap items-center justify-between gap-2 text-xs text-[#94A3B8]">
              <span>
                Начались новые календарные сутки ({todayDateKey}). За вчера ({yesterdayDateKey}) в базе сохранено{' '}
                <strong className="font-mono tabular-nums text-[#E2E8F0]">
                  {persistedState.historyByDate[yesterdayDateKey]!.stats.loggedSlots} сл.
                </strong>
              </span>
              <button
                type="button"
                onClick={() => void handleSelectRealDate(yesterdayDateKey)}
                className="text-[#38BDF8] hover:underline font-medium whitespace-nowrap cursor-pointer"
              >
                Открыть вчерашний день →
              </button>
            </div>
          )}
      </section>

      {isTraining && trainProgress && (
        <div
          role="status"
          className="bg-[#131A26] border border-[#38BDF8]/50 rounded-lg px-4 py-2.5 flex items-center justify-between gap-4 text-xs"
        >
          <span className="text-[#E2E8F0] font-medium">
            Идёт фоновое дообучение нейросети под твою физику...
          </span>
          <span className="font-mono tabular-nums text-[#38BDF8] shrink-0">
            {trainProgress.completed} / {trainProgress.total}
          </span>
        </div>
      )}

      {apiError && (
        <div
          role="alert"
          className="px-4 py-2.5 rounded-lg bg-[#7F1D1D]/40 border border-[#EF4444] text-xs text-[#FCA5A5]"
        >
          {apiError}
        </div>
      )}
      {saveFeedback && (
        <div
          role="status"
          data-testid="real-day-save-status"
          className="px-4 py-2.5 rounded-lg bg-[#064E3B]/40 border border-[#10B981]/60 text-xs text-[#6EE7B7]"
        >
          {saveFeedback}
        </div>
      )}

      {/* MAIN 2-COLUMN WORKSPACE: 8 Cols Unified Recording Cockpit | 4 Cols Calibration & Tabbed Journal */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* LEFT / MAIN 8 COLUMNS: Master Advisor + Single Unified Recording Form */}
        <div className="lg:col-span-8 space-y-4">
          {/* FOCAL ANCHOR: 206-Year Grandmaster Live Advisor + 15:00 Timer */}
          <section
            data-testid="live-advisor-card"
            className="bg-[#131A26] border border-[#2A3B56] rounded-lg p-5 space-y-3.5"
          >
            {/* Row 1: Unbreakable Metadata Strip + Compact 15:00 Timer */}
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 pb-2.5 border-b border-[#1E293B]/80">
              <div className="flex flex-wrap items-center gap-y-1 text-xs text-[#94A3B8]">
                <span className="font-semibold text-[#38BDF8] whitespace-nowrap">
                  Совет Мастера (206 вирт. лет)
                </span>
                <span className="whitespace-nowrap">
                  <span aria-hidden="true" className="mx-2 text-[#475569]">
                    ·
                  </span>
                  <span className="font-mono tabular-nums">
                    V(s) = {liveAdvisor.criticValue.toFixed(1)}
                  </span>
                </span>
                <span className="whitespace-nowrap">
                  <span aria-hidden="true" className="mx-2 text-[#475569]">
                    ·
                  </span>
                  <span className="font-mono tabular-nums text-[#F59E0B]">
                    бак {dailyWillBorg.toFixed(1)}/10
                  </span>
                </span>
                <span className="whitespace-nowrap">
                  <span aria-hidden="true" className="mx-2 text-[#475569]">
                    ·
                  </span>
                  <span className="font-mono tabular-nums text-[#818CF8]">
                    сон {parsedSleepHours.toFixed(1)} ч
                  </span>
                </span>
                {liveAdvisor.stateLabel && (
                  <span className="whitespace-nowrap">
                    <span aria-hidden="true" className="mx-2 text-[#475569]">
                      ·
                    </span>
                    <span className="text-[#CBD5E1] font-medium">{liveAdvisor.stateLabel}</span>
                  </span>
                )}
              </div>

              <div className="inline-flex items-center gap-1.5 bg-[#0B0F17] border border-[#1E293B] rounded-md px-2.5 py-1 shrink-0">
                <Clock className="w-3.5 h-3.5 text-[#38BDF8]" />
                <span
                  className="text-xs font-bold font-mono tabular-nums text-[#F8FAFC]"
                  data-testid="countdown-timer-display"
                >
                  {formatTimer(secondsLeft)}
                </span>
                <button
                  type="button"
                  data-testid="countdown-toggle-btn"
                  onClick={() => {
                    const ts = Date.now();
                    setNowMs(ts);
                    onUpdatePersistedState((prev) => ({
                      ...prev,
                      countdownTimer: isCountdownRunning(prev.countdownTimer, ts)
                        ? pauseCountdownTimer(prev.countdownTimer, ts)
                        : startCountdownTimer(prev.countdownTimer, ts, false),
                    }));
                  }}
                  className="ml-1 inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded bg-[#1E293B] text-[#E2E8F0] hover:bg-[#334155] transition-colors cursor-pointer whitespace-nowrap"
                >
                  {timerRunning ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                  {timerRunning ? 'Пауза' : '15м'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setNowMs(Date.now());
                    onUpdatePersistedState((prev) => ({
                      ...prev,
                      countdownTimer: resetCountdownTimer(FIFTEEN_MIN_SEC),
                    }));
                  }}
                  aria-label="Сбросить 15-минутный таймер"
                  className="p-0.5 text-[#94A3B8] hover:text-white transition-colors cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                </button>
              </div>
            </div>

            {/* Row 2: Wide Readable Recommendation + Action Buttons (never crushes left column) */}
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-1.5 flex-1 min-w-[260px] sm:min-w-[340px]">
                <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
                  <span
                    className="text-xl font-bold tracking-tight"
                    style={{ color: liveAdvisor.meta.color }}
                    data-testid="live-ai-recommendation"
                  >
                    {liveAdvisor.meta.labelRu}
                  </span>
                  <span className="text-xs font-mono tabular-nums text-[#94A3B8] whitespace-nowrap">
                    уверенность {liveAdvisor.confidence}%
                  </span>
                </div>

                <p className="text-sm text-[#CBD5E1] leading-relaxed max-w-2xl">
                  {liveAdvisor.rationaleRu}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  data-testid="work-done-today-toggle"
                  onClick={() => {
                    const nextFlag = !isWorkDoneToday;
                    void handleSaveDayMeta(selectedRealDay.dateKey, {
                      workDoneForToday: nextFlag,
                    });
                    setSaveFeedback(
                      nextFlag
                        ? 'Работа отмечена завершённой на сегодня: из советов Мастера убрана работа без искажения истории и обучения ИИ.'
                        : 'Режим обычного рабочего плана возвращён.'
                    );
                  }}
                  className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    isWorkDoneToday
                      ? 'bg-[#143025] border-[#22C55E] text-[#86EFAC] hover:bg-[#193B2D]'
                      : 'bg-[#0B0F17] border-[#2A3B56] text-[#CBD5E1] hover:border-[#38BDF8] hover:text-white'
                  }`}
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  {isWorkDoneToday ? 'Работа завершена ✓ (вернуть)' : 'Закончил работу сегодня'}
                </button>

                <button
                  type="button"
                  data-testid="accept-master-advice-btn"
                  onClick={handleAcceptAdvisorMove}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-md bg-[#38BDF8] text-[#0B0F17] hover:bg-[#7DD3FC] transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  Выбрать Совет Мастера
                </button>
              </div>
            </div>

            {/* Compact 2-Hour Lookahead Strip (8 × 15 min) */}
            <div className="pt-2.5 border-t border-[#1E293B] flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs text-[#94A3B8]">План Мастера на 2 часа (8 × 15 мин):</span>
              <div className="grid grid-cols-8 gap-1 flex-1 min-w-[240px] max-w-md">
                {liveAdvisor.lookahead.map((act, idx) => {
                  const m = ACTION_META[act];
                  return (
                    <div
                      key={idx}
                      title={`+${(idx + 1) * 15} мин: ${m.labelRu}`}
                      className="py-1 text-center space-y-0.5 bg-[#0B0F17] rounded"
                    >
                      <div className="h-1.5 mx-1.5 rounded-xs" style={{ backgroundColor: m.color }} />
                      <div className="text-[10px] font-mono tabular-nums text-[#94A3B8]">
                        +{(idx + 1) * 15}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </section>

          {/* SINGLE UNIFIED RECORDING COCKPIT: 96-Slot Grid -> 1 Action Picker -> 1 Borg Section -> 1 Save Button */}
          <form
            onSubmit={(e) => void handleUnifiedSubmit(e)}
            className="bg-[#131A26] border border-[#232E42] rounded-lg p-5 space-y-5"
          >
            {/* Step 1: 96-Slot Timeline Grid */}
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="text-sm font-semibold text-[#F8FAFC]">
                  1. Хроника суток (96 × 15 мин · выдели ЛКМ пропущенные или оставь текущий слот)
                </h2>
                <span className="text-xs font-mono text-[#64748B]" data-testid="real-day-git-path">
                  data/real_days/{selectedRealDay.dateKey}.json
                </span>
              </div>

              <RealDayTimelineCard
                todayDateKey={todayDateKey}
                selectedDay={selectedRealDay}
                wakeTimeHm={wakeTimeHm}
                selectedSlots={selectedSlots}
                nowMs={effectiveNowMs}
                plannedQuestPreview={plannedQuestPreview}
                onChangeSelectedSlots={(slots, meta) => {
                  isAutoSingleSlotRef.current = Boolean(meta?.isAutoSingleSlot);
                  setSelectedSlots(slots);
                }}
                onClearSlots={handleClearRealSlots}
                busy={saving}
              />
            </div>

            {/* Step 2: THE ONLY Action Picker */}
            <div className="pt-4 border-t border-[#1E293B] space-y-2.5" data-testid="action-choice-menu">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-[#F8FAFC]">
                  2. Действие:{' '}
                  <span style={{ color: ACTION_META[actualActionId].color }}>
                    {ACTION_META[actualActionId].labelRu}
                  </span>
                </span>
                <label className="inline-flex items-center gap-1.5 text-[11px] text-[#94A3B8] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={instantStampOnActionClick}
                    onChange={(e) => setInstantStampOnActionClick(e.target.checked)}
                    className="accent-[#38BDF8] cursor-pointer"
                  />
                  Записывать выделенные слоты сразу в 1 клик
                </label>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5">
                {Array.from({ length: NUM_ACTIONS }, (_, id) => {
                  const actId = id as ActionId;
                  const m = ACTION_META[actId];
                  const isChosen = actualActionId === actId;
                  const isMaster = liveAdvisor.actionId === actId;
                  return (
                    <button
                      key={actId}
                      type="button"
                      data-testid={`choose-action-${actId}`}
                      onClick={() => handleChooseAction(actId)}
                      className={`flex items-center justify-between gap-1.5 px-2.5 py-2 text-xs rounded-md border text-left transition-colors cursor-pointer whitespace-nowrap ${
                        isChosen
                          ? 'bg-[#172234] border-[#38BDF8] text-white font-semibold'
                          : isMaster
                            ? 'bg-[#111C2D] border-[#38BDF8]/40 text-[#E2E8F0] hover:border-[#38BDF8]'
                            : 'bg-[#0B0F17] border-[#1E293B] text-[#CBD5E1] hover:text-white hover:border-[#2A3B56]'
                      }`}
                    >
                      <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
                        <span
                          className="w-2.5 h-2.5 rounded-xs shrink-0"
                          style={{ backgroundColor: m.color }}
                        />
                        <span className="truncate">{m.shortRu}</span>
                      </span>
                      {isMaster && (
                        <span
                          className="text-[10px] font-mono text-[#38BDF8] shrink-0"
                          title="Рекомендация Мастера"
                        >
                          ★<span className="hidden xl:inline"> Мастер</span>
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Step 3: THE ONLY 4-Block Borg Section (Collapsible via 'Не знаю / ХЗ' checkbox) */}
            <div className="pt-4 border-t border-[#1E293B] space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="font-semibold text-[#F8FAFC]">
                    3. Ощущения по шкале 0–10 (от своих 100%, без искусственной урезки)
                  </span>
                  {!skipBorgRatings && (
                    <span className="text-[11px] font-mono text-[#64748B]" data-testid="onion-context-status">
                      {onionContext.isInitialDayReading
                        ? onionContext.reasonRu
                        : onionHistory.hasHistory
                          ? 'белая риска = −15м · 2× клик = точная метка'
                          : '1 клик = блок · 2× клик = точная метка · 1 клик сбрасывает метку'}
                    </span>
                  )}
                </div>

                <label
                  htmlFor="skip-borg-checkbox"
                  className="inline-flex items-center gap-1.5 text-xs text-[#CBD5E1] hover:text-white cursor-pointer select-none"
                >
                  <input
                    id="skip-borg-checkbox"
                    data-testid="skip-borg-checkbox"
                    type="checkbox"
                    checked={skipBorgRatings}
                    onChange={(e) => setSkipBorgRatings(e.target.checked)}
                    className="accent-[#38BDF8] cursor-pointer"
                  />
                  <span>Не знаю / ХЗ — не записывать ощущения</span>
                </label>
              </div>

              {skipBorgRatings ? (
                <p
                  className="text-xs text-[#94A3B8] leading-snug"
                  data-testid="borg-collapsed-notice"
                >
                  Блоки ощущений свёрнуты: сохранится только выбранное действие и время, без записи цифр ощущений в статистику и калибровку.
                </p>
              ) : (
                <>
                  {/* Smart Multi-Slot Borg Mode Bar when >= 2 slots selected */}
                  {selectedSlots.length >= 2 && (
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
                      <div className="flex items-center gap-1 bg-[#0B0F17] p-0.5 rounded-md border border-[#1E293B]">
                        {(
                          [
                            { id: 'auto_end', label: 'К концу блока (авто)' },
                            { id: 'interpolate', label: 'Начало → Конец' },
                            { id: 'uniform', label: 'Ровно весь блок' },
                          ] as const
                        ).map((m) => (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() => setBatchBorgMode(m.id)}
                            className={`px-2.5 py-1 text-[11px] rounded transition-colors cursor-pointer whitespace-nowrap ${
                              batchBorgMode === m.id
                                ? 'bg-[#1E293B] text-white font-medium'
                                : 'text-[#94A3B8] hover:text-white'
                            }`}
                          >
                            {m.label}
                          </button>
                        ))}
                      </div>

                      <span className="text-[11px] font-mono text-[#64748B]">
                        {batchBorgMode === 'auto_end'
                          ? actualActionId === ActionId.SLEEP
                            ? 'запишет оценку только в последний слот сна (пробуждение)'
                            : prevAutoAnchorSlot
                              ? `авто-переход от ${prevAutoAnchorSlot.timeHm} (бак ${prevAutoAnchorSlot.dailyWillBorg?.toFixed(1)}) → к концу блока`
                              : `запишет точку в конец блока (${slotIndexToHm(Math.max(...selectedSlots))}) без ложного 0-расхода`
                          : batchBorgMode === 'interpolate'
                            ? 'плавная интерполяция процентов от начала к концу блока'
                            : 'одинаковая цифра во все ячейки блока'}
                      </span>
                    </div>
                  )}

                  {/* Optional Start-of-Block Row when >= 2 slots selected and 'interpolate' mode active */}
                  {selectedSlots.length >= 2 && batchBorgMode === 'interpolate' && (
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pb-2 border-b border-[#1E293B] text-xs">
                      {(
                        [
                          { key: 'energyBorg', label: 'Бодр. в начале' },
                          { key: 'dailyWillBorg', label: 'Бак в начале' },
                          { key: 'burnBorg', label: 'Жжение в начале' },
                          { key: 'moodBorg', label: 'Настр. в начале' },
                        ] as const
                      ).map((f) => (
                        <label key={f.key} className="flex items-center justify-between gap-1.5 text-[#94A3B8]">
                          <span className="truncate">{f.label}</span>
                          <input
                            type="number"
                            min={0}
                            max={10}
                            step={0.05}
                            value={blockStartBorg[f.key]}
                            onChange={(e) => {
                              const num = roundBorg(Number(e.target.value));
                              setBlockStartBorg((prev) => ({
                                ...prev,
                                [f.key]: Number.isFinite(num) ? num : 0,
                              }));
                            }}
                            className="w-14 bg-[#0B0F17] border border-[#2A3B56] rounded px-1.5 py-1 text-right font-mono tabular-nums text-xs text-[#F8FAFC]"
                          />
                        </label>
                      ))}
                    </div>
                  )}

                  <div className="space-y-4" data-testid="borg-sliders-panel">
                    <BorgFourBlockField
                      id="borg-energy"
                      label="Бодрость"
                      value={energyBorg}
                      blocks={ENERGY_FOUR_BLOCKS}
                      accentColor="#6366F1"
                      ghostMarks={onionHistory.energy}
                      onChange={setEnergyBorg}
                    />

                    <BorgFourBlockField
                      id="borg-daily-will"
                      label="Малый бак воли"
                      value={dailyWillBorg}
                      blocks={DAILY_WILL_FOUR_BLOCKS}
                      accentColor="#F59E0B"
                      ghostMarks={onionHistory.dailyWill}
                      onChange={setDailyWillBorg}
                    />

                    <BorgFourBlockField
                      id="borg-burn"
                      label="Жжение бака / тяга в YouTube"
                      value={burnIntensityBorg}
                      blocks={BURN_FOUR_BLOCKS}
                      accentColor={burnIntensityBorg >= 7 ? '#EF4444' : '#F97316'}
                      ghostMarks={onionHistory.burn}
                      onChange={setBurnIntensityBorg}
                    />

                    <BorgFourBlockField
                      id="borg-mood"
                      label={`Настроение (${moodInfo.labelRu.toLowerCase()})`}
                      value={moodBorg}
                      blocks={MOOD_FOUR_BLOCKS}
                      accentColor={moodInfo.color}
                      ghostMarks={onionHistory.mood}
                      onChange={setMoodBorg}
                    />
                  </div>

                  {/* Optional Precision Overrides (Tucked Away) */}
                  <div className="pt-1">
                    <button
                      type="button"
                      onClick={() => setShowAdvanced((v) => !v)}
                      className="inline-flex items-center gap-1.5 text-xs text-[#64748B] hover:text-[#CBD5E1] transition-colors cursor-pointer"
                    >
                      <SlidersHorizontal className="w-3.5 h-3.5 text-[#38BDF8]" />
                      <span>Доп. параметры (резерв ЦНС, раздельная скука/тяга)</span>
                      {showAdvanced ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                    </button>

                    {showAdvanced && (
                      <div className="pt-3 space-y-3">
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                          <BorgSliderField
                            id="borg-resistance"
                            label="Скука / сопротивление (отдельно)"
                            value={resistanceBorg}
                            anchors={STRESS_ANCHORS}
                            accentColor="#F97316"
                            ghostMarks={onionHistory.resistance}
                            compact
                            onChange={(v) => setCustomResistanceBorg(v)}
                          />
                          <BorgSliderField
                            id="borg-craving"
                            label="Тяга к YouTube (отдельно)"
                            value={cravingBorg}
                            anchors={STRESS_ANCHORS}
                            accentColor="#EF4444"
                            ghostMarks={onionHistory.craving}
                            compact
                            onChange={(v) => setCustomCravingBorg(v)}
                          />
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                          <span className="text-xs text-[#CBD5E1]">Большой месячный резерв ЦНС</span>
                          <label className="inline-flex items-center gap-2 text-xs text-[#94A3B8] cursor-pointer">
                            <input
                              type="checkbox"
                              checked={!macroWillKnown}
                              onChange={(e) => setMacroWillKnown(!e.target.checked)}
                              className="accent-[#38BDF8] cursor-pointer"
                            />
                            Авто-оценка симулятора
                          </label>
                        </div>
                        {macroWillKnown && (
                          <BorgSliderField
                            id="borg-macro-will"
                            label="Большой резерв ЦНС (субъективно)"
                            value={macroWillBorg}
                            anchors={DAILY_WILL_ANCHORS}
                            accentColor="#10B981"
                            compact
                            onChange={setMacroWillBorg}
                          />
                        )}
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>

            {/* THE ONLY Note Input + Standalone Note Button + Primary Save Button */}
            <div className="space-y-3 pt-3 border-t border-[#1E293B]">
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  id="ema-note"
                  type="text"
                  maxLength={500}
                  aria-label="Заметка к замеру или дню"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                      e.preventDefault();
                      void handleSaveNoteOnly();
                    }
                  }}
                  placeholder="Заметка (черновик автосохраняется): «проснулся бодрым», «поел — отпустило»..."
                  className="flex-1 bg-[#0B0F17] border border-[#232E42] rounded-md px-3 py-2 text-xs text-[#F8FAFC] placeholder:text-[#475569] focus:outline-none focus:border-[#38BDF8]"
                />

                {note.trim().length > 0 && (
                  <button
                    type="button"
                    disabled={saving}
                    data-testid="save-note-only-btn"
                    onClick={() => void handleSaveNoteOnly()}
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md bg-[#172234] border border-[#2A3B56] text-[#E2E8F0] hover:border-[#38BDF8] hover:text-white transition-colors cursor-pointer disabled:opacity-60 whitespace-nowrap shrink-0"
                  >
                    <MessageSquarePlus className="w-3.5 h-3.5 text-[#38BDF8]" />
                    Только заметку
                  </button>
                )}

                <button
                  type="submit"
                  disabled={saving}
                  data-testid="unified-save-btn"
                  className="inline-flex items-center justify-center gap-2 px-5 py-2 text-xs font-semibold rounded-md bg-[#38BDF8] text-[#0B0F17] hover:bg-[#7DD3FC] transition-colors cursor-pointer disabled:opacity-60 whitespace-nowrap shrink-0"
                >
                  <Save className="w-4 h-4" />
                  {saving
                    ? 'Сохранение...'
                    : selectedSlots.length === 1
                      ? `Записать слот ${slotRangeToLabel(selectedSlots)} · ${ACTION_META[actualActionId].shortRu}`
                      : selectedSlots.length > 1
                        ? `Записать ${selectedSlots.length} сл. (${(selectedSlots.length * 0.25).toFixed(2)} ч · ${ACTION_META[actualActionId].shortRu})`
                        : isViewingToday
                          ? `Записать слот ${slotRangeToLabel([liveSlotCursor.previousCompletedSlot])} · ${ACTION_META[actualActionId].shortRu}`
                          : `Записать в ${selectedRealDay.dateKey} · ${ACTION_META[actualActionId].shortRu}`}
                </button>
              </div>

              {/* Chronological Saved Notes Log for Selected Day (Never Overwrites Previous Notes!) */}
              {dayNotes.length > 0 && (
                <div className="pt-2 border-t border-[#1E293B]/70 space-y-1.5" data-testid="day-notes-list">
                  <div className="flex items-center justify-between text-[11px] text-[#94A3B8]">
                    <span>
                      Сохранённые заметки за {selectedRealDay.dateKey} ({dayNotes.length})
                    </span>
                    <span className="font-mono text-[#64748B]">data/real_days/notes_journal.jsonl</span>
                  </div>
                  <ul className="divide-y divide-[#1E293B]/70">
                    {dayNotes.map((n) => (
                      <li key={n.id} className="py-1.5 flex items-start justify-between gap-2 text-xs">
                        <div className="min-w-0 flex-1 leading-snug">
                          <span className="font-mono tabular-nums text-[#38BDF8] mr-2">
                            {n.slotRangeLabel ?? n.timeHm}
                          </span>
                          {n.actionId !== null && n.actionId !== undefined && ACTION_META[n.actionId] && (
                            <span className="text-[#94A3B8] mr-1.5">
                              {ACTION_META[n.actionId].shortRu} ·
                            </span>
                          )}
                          <span className="text-[#E2E8F0] break-words">{n.text}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleDeleteDayNote(n.id)}
                          aria-label={`Удалить заметку ${n.text}`}
                          className="p-0.5 rounded text-[#64748B] hover:text-[#FCA5A5] transition-colors cursor-pointer shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </form>
        </div>

        {/* RIGHT SIDEBAR 4 COLUMNS: Auto-Physics Calibration + Optional Modules + Single Tabbed Journal */}
        <aside className="lg:col-span-4 space-y-4">
          {/* Card 1: Auto-Physics Calibration */}
          <section className="bg-[#131A26] border border-[#232E42] rounded-lg p-4 space-y-3">
            <div className="flex items-baseline justify-between gap-2">
              <h2 className="text-sm font-semibold text-[#F8FAFC]">Авто-калибровка физики</h2>
              <span className="text-[11px] font-mono tabular-nums text-[#38BDF8] shrink-0">
                интервалов: {calibration.totalPairs}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-x-4 gap-y-2.5 pt-1 text-xs">
              <div>
                <div className="text-[11px] text-[#64748B]">Оценка 100% бака</div>
                <div className="font-mono tabular-nums font-semibold text-[#F59E0B]">
                  {calibration.estimatedFullTankHours !== null
                    ? `≈ ${calibration.estimatedFullTankHours} ч`
                    : 'копим базу'}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[#64748B]">Потолок утра (авто)</div>
                <div className="font-mono tabular-nums font-semibold text-[#10B981]">
                  {Math.round(calibration.autoMorningCapRatio * 100)}%
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[#64748B]">Ср. сон (7 дней)</div>
                <div className="font-mono tabular-nums font-semibold text-[#818CF8]">
                  {rollingHistory.rollingSleepHours7d.toFixed(1)} ч
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[#64748B]">Долг сна</div>
                <div className="font-mono tabular-nums font-semibold text-[#E2E8F0]">
                  {rollingHistory.rollingSleepDebtHours.toFixed(1)} ч
                </div>
              </div>
            </div>

            {calibration.findingsRu.length > 0 ? (
              <ul className="space-y-1 text-xs text-[#CBD5E1] leading-snug pt-2 border-t border-[#1E293B]">
                {calibration.findingsRu.map((line, i) => (
                  <li key={i}>• {line}</li>
                ))}
              </ul>
            ) : (
              <p className="text-[11px] text-[#64748B] leading-snug pt-2 border-t border-[#1E293B]">
                Отмечай обычные слоты по ходу дня или блоки «Начало → Конец» — симулятор сам вычислит расход и ёмкость бака.
              </p>
            )}

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                disabled={Object.keys(calibration.suggestedPatch).length === 0}
                onClick={() => {
                  onApplyCalibratedPhysics(calibration.suggestedPatch);
                  setSaveFeedback('Физика и ёмкость бака обновлены по накопленным замерам.');
                }}
                className="px-3 py-1.5 text-xs font-medium rounded-md border border-[#2A3B56] text-[#E2E8F0] hover:bg-[#1E293B] transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
              >
                Применить физику
              </button>
              <button
                type="button"
                disabled={Object.keys(calibration.suggestedPatch).length === 0 || isTraining}
                onClick={() => onRetrainWithCalibratedPhysics(calibration.suggestedPatch)}
                className="px-3 py-1.5 text-xs font-semibold rounded-md bg-[#10B981] text-[#0B0F17] hover:bg-[#34D399] transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
              >
                Подогнать и дообучить
              </button>
            </div>
          </section>

          {/* Card 2: Compact Calibration Modules (Optional) */}
          <section className="bg-[#131A26] border border-[#232E42] rounded-lg overflow-hidden">
            <div className="px-3.5 py-2.5 border-b border-[#1E293B] flex items-baseline justify-between gap-2">
              <h2 className="text-sm font-semibold text-[#F8FAFC]">Модули замеров</h2>
              <span className="text-[11px] font-mono tabular-nums text-[#64748B]">1–2 по желанию</span>
            </div>

            <div className="divide-y divide-[#1E293B]">{primaryQuests.map(renderCompactQuestRow)}</div>

            <div className="border-t border-[#1E293B]">
              <button
                type="button"
                onClick={() => setShowOtherProtocols((v) => !v)}
                className="w-full px-3.5 py-2 flex items-center justify-between text-xs text-[#94A3B8] hover:text-white transition-colors cursor-pointer"
              >
                <span>Щадящий день (D-01) и лог срыва (D-05)</span>
                {showOtherProtocols ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              </button>
              {showOtherProtocols && (
                <div className="divide-y divide-[#1E293B] border-t border-[#1E293B]">
                  {secondaryQuests.map(renderCompactQuestRow)}
                </div>
              )}
            </div>
          </section>

          {/* Card 3: SINGLE Unified Journal & Manual JSON Backup/Restore */}
          <section className="bg-[#131A26] border border-[#232E42] rounded-lg p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1 bg-[#0B0F17] p-0.5 rounded-md border border-[#1E293B]">
                {(
                  [
                    { id: 'days', label: `Дни (${daysList.length})` },
                    {
                      id: 'checkins',
                      label: `Замеры (${summary?.totalCheckinsAllTime ?? persistedState.checkins.length})`,
                    },
                    {
                      id: 'sessions',
                      label: `Сессии (${(summary?.sessions ?? persistedState.sessions).length})`,
                    },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setJournalTab(t.id)}
                    className={`px-2.5 py-1 text-xs rounded transition-colors cursor-pointer whitespace-nowrap font-mono tabular-nums ${
                      journalTab === t.id
                        ? 'bg-[#1E293B] text-white font-semibold'
                        : 'text-[#94A3B8] hover:text-white'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Rule 7: Two clear manual JSON backup/restore buttons */}
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                data-testid="download-backup-json-btn"
                title="Скачать полный бэкап всех дней и замеров (.json)"
                onClick={handleDownloadBackupJson}
                className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md bg-[#0B0F17] border border-[#2A3B56] text-[#E2E8F0] hover:border-[#38BDF8] hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
                <span>Скачать .json</span>
              </button>

              <button
                type="button"
                disabled={saving}
                data-testid="restore-backup-json-btn"
                title="Восстановить данные из .json без затирания текущих записей"
                onClick={() => backupFileInputRef.current?.click()}
                className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md bg-[#0B0F17] border border-[#2A3B56] text-[#E2E8F0] hover:border-[#10B981] hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
              >
                <Upload className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
                <span>Загрузить .json</span>
              </button>

              <input
                ref={backupFileInputRef}
                type="file"
                accept=".json,application/json"
                aria-label="Загрузить JSON-бэкап"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    void handleImportBackupFile(file);
                  }
                  e.target.value = '';
                }}
              />
            </div>

            {journalTab === 'days' && (
              <div>
                {daysList.length > 0 ? (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs text-left border-collapse">
                      <thead>
                        <tr className="border-b border-[#1E293B] text-[#64748B]">
                          <th className="py-1.5 pr-2 font-medium">Дата</th>
                          <th className="py-1.5 px-1.5 font-medium">Подъём</th>
                          <th className="py-1.5 px-1.5 text-right font-medium">Сон</th>
                          <th className="py-1.5 px-1.5 text-right font-medium">Раб.</th>
                          <th className="py-1.5 px-1.5 text-right font-medium">Пр.</th>
                          <th className="py-1.5 pl-1 text-right font-medium">Зам.</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#1E293B] font-mono tabular-nums">
                        {daysList.slice(0, 12).map((row) => {
                          const isCur = row.dateKey === selectedRealDay.dateKey;
                          const rowSleep = getEffectiveDaySleepHours(row);
                          const nCount = row.notesCount ?? (row.dayNote ? 1 : 0);
                          return (
                            <tr
                              key={row.dateKey}
                              title={row.dayNote ? row.dayNote : undefined}
                              className={isCur ? 'bg-[#172234]' : 'hover:bg-[#161F30]'}
                            >
                              <td className="py-1.5 pr-2 whitespace-nowrap">
                                <button
                                  type="button"
                                  onClick={() => void handleSelectRealDate(row.dateKey)}
                                  className={`underline-offset-2 hover:underline cursor-pointer ${
                                    isCur ? 'text-[#38BDF8] font-bold' : 'text-[#E2E8F0]'
                                  }`}
                                >
                                  {row.dateKey.slice(5)}
                                </button>
                              </td>
                              <td className="py-1.5 px-1.5 text-[#94A3B8]">{row.wakeTimeHm ?? '—'}</td>
                              <td className="py-1.5 px-1.5 text-right text-[#818CF8]">
                                {rowSleep.toFixed(1)}ч
                              </td>
                              <td className="py-1.5 px-1.5 text-right text-[#10B981]">
                                {row.stats.workHours.toFixed(1)}ч
                              </td>
                              <td className="py-1.5 px-1.5 text-right text-[#38BDF8]">
                                {row.stats.practiceHours.toFixed(1)}ч
                              </td>
                              <td className="py-1.5 pl-1 text-right text-[#CBD5E1]">
                                {nCount > 0 ? nCount : '—'}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="text-xs text-[#94A3B8]">
                    Пока нет сохранённых дней. Укажи время подъёма и сна сверху или запиши первый слот.
                  </p>
                )}
              </div>
            )}

            {journalTab === 'checkins' && (
              <div className="space-y-2.5">
                {chartPoints.length >= 2 && <MiniBorgChart points={chartPoints} />}
                {summary && summary.recentCheckins.length > 0 ? (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs text-left border-collapse">
                      <thead>
                        <tr className="border-b border-[#1E293B] text-[#64748B]">
                          <th className="py-1.5 pr-2 font-medium">Время</th>
                          <th className="py-1.5 px-1.5 font-medium">Действие</th>
                          <th className="py-1.5 px-1 text-right font-medium">Бак</th>
                          <th className="py-1.5 pl-1 text-right font-medium">Жж.</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#1E293B] font-mono tabular-nums">
                        {summary.recentCheckins.slice(0, 10).map((c) => (
                          <tr key={c.id} className="hover:bg-[#161F30]">
                            <td className="py-1.5 pr-2 text-[#94A3B8] whitespace-nowrap">
                              {formatShortTime(c.timestamp)}
                            </td>
                            <td className="py-1.5 px-1.5 font-sans text-[#E2E8F0] truncate max-w-[110px]">
                              {ACTION_META[c.actualActionId]?.shortRu ?? c.actualActionId}
                            </td>
                            <td className="py-1.5 px-1 text-right text-[#F59E0B]">
                              {c.dailyWillBorg.toFixed(1)}
                            </td>
                            <td className="py-1.5 pl-1 text-right text-[#FB923C]">
                              {(c.burnIntensityBorg ?? c.resistanceBorg).toFixed(1)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  !loading && <p className="text-xs text-[#94A3B8]">Пока нет сохранённых замеров.</p>
                )}
              </div>
            )}

            {journalTab === 'sessions' && (
              <div>
                {summary && summary.sessions.length > 0 ? (
                  <div className="divide-y divide-[#1E293B]">
                    {summary.sessions.slice(0, 8).map((s) => (
                      <div key={s.id} className="py-2 flex items-center justify-between gap-2 text-xs">
                        <div className="min-w-0">
                          <div className="font-medium text-[#E2E8F0] truncate">{s.title}</div>
                          <div className="text-[11px] text-[#64748B] font-mono tabular-nums">
                            {s.dateKey} · {s.checkinCount}/{s.targetCheckins} ({(s.checkinCount * 0.25).toFixed(2)} ч)
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleDeleteSession(s.id)}
                          aria-label={`Удалить сессию ${s.title}`}
                          className="p-1 rounded text-[#94A3B8] hover:text-[#FCA5A5] transition-colors cursor-pointer shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-[#94A3B8]">Пока нет открытых сессий.</p>
                )}
              </div>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
};

function BorgSliderField({
  id,
  label,
  value,
  anchors,
  accentColor,
  ghostMarks,
  compact = false,
  onChange,
}: {
  id: string;
  label: string;
  value: number;
  anchors: readonly BorgAnchor[];
  accentColor: string;
  ghostMarks?: GhostMark[];
  compact?: boolean;
  onChange: (val: number) => void;
}) {
  const prevMark = ghostMarks && ghostMarks.length > 0 ? ghostMarks[0] : null;
  const delta = prevMark !== null ? Number((value - prevMark.value).toFixed(1)) : null;

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
        <label htmlFor={id} className="text-[#E2E8F0] font-medium">
          {label}
        </label>
        <div className="flex items-center gap-2 font-mono tabular-nums">
          {delta !== null && (
            <>
              <span
                className={
                  delta === 0
                    ? 'text-[11px] text-[#64748B]'
                    : delta > 0
                      ? 'text-[11px] text-[#6EE7B7]'
                      : 'text-[11px] text-[#FCA5A5]'
                }
                data-testid={`${id}-onion-delta`}
              >
                {delta === 0 ? 'как −15м' : `${delta > 0 ? '+' : ''}${delta.toFixed(1)} от −15м`}
              </span>
              <span aria-hidden="true" className="text-[#475569]">
                ·
              </span>
            </>
          )}
          <span className="text-[11px] text-[#94A3B8] hidden sm:inline">
            {describeAnchor(value, anchors)}
          </span>
          <span className="font-bold text-sm min-w-[2.2rem] text-right" style={{ color: accentColor }}>
            {value.toFixed(1)}
          </span>
        </div>
      </div>

      <div className="relative py-2">
        <div className="relative h-2.5 bg-[#0B0F17] border border-[#1E293B] rounded-full overflow-visible pointer-events-none">
          <div
            className="h-full rounded-full transition-all duration-100"
            style={{ width: `${(value / 10) * 100}%`, backgroundColor: accentColor, opacity: 0.8 }}
          />
          <div
            className="absolute top-1/2 -translate-y-1/2 w-3.5 h-3.5 rounded-full bg-[#F8FAFC] border-2 shadow-sm transition-all duration-75"
            style={{
              left: `calc(${(value / 10) * 100}% - 7px)`,
              borderColor: accentColor,
            }}
          />
          {ghostMarks?.map((g) => (
            <div
              key={g.label}
              title={`Прошлый замер ${g.label}: ${g.value.toFixed(1)}/10`}
              className="absolute top-[-4px] bottom-[-4px] w-[3px] rounded-full bg-white"
              style={{
                left: `calc(${(g.value / 10) * 100}% - 1.5px)`,
                opacity: g.opacity,
              }}
              data-testid={`${id}-ghost-${g.label}`}
            >
              {g.label === '−15м' && (
                <span className="absolute -bottom-3.5 left-1/2 -translate-x-1/2 text-[9px] font-mono text-[#CBD5E1] whitespace-nowrap">
                  −15м
                </span>
              )}
            </div>
          ))}
        </div>

        <input
          id={id}
          type="range"
          min={0}
          max={10}
          step={0.5}
          value={value}
          onChange={(e) => onChange(Number(e.target.value))}
          className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
        />
      </div>

      {!compact && (
        <div className="flex flex-wrap gap-1">
          {anchors.map((a) => {
            const active = Math.abs(value - a.value) < 0.26;
            const wasPrev = prevMark !== null && Math.abs(prevMark.value - a.value) < 0.26;
            return (
              <button
                key={a.value}
                type="button"
                onClick={() => onChange(a.value)}
                className={`px-2 py-0.5 text-[11px] rounded transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-[#1E293B] text-white font-medium ring-1 ring-[#38BDF8]'
                    : wasPrev
                      ? 'bg-[#0B0F17] text-[#CBD5E1] ring-1 ring-[#475569]'
                      : 'bg-[#0B0F17] text-[#94A3B8] hover:text-[#E2E8F0]'
                }`}
              >
                <span className="font-mono tabular-nums text-[#64748B] mr-1">{a.value}</span>
                {a.shortRu}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function MiniBorgChart({ points }: { points: ExperimentCheckin[] }) {
  const w = 480;
  const h = 104;
  const padL = 24;
  const padR = 10;
  const padT = 8;
  const padB = 14;
  const innerW = w - padL - padR;
  const innerH = h - padT - padB;

  const buildPath = (getter: (c: ExperimentCheckin) => number) =>
    points
      .map((p, i) => {
        const x = padL + (i / Math.max(1, points.length - 1)) * innerW;
        const y = padT + innerH - (getter(p) / 10) * innerH;
        return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-auto bg-[#0B0F17] rounded border border-[#1E293B]">
      {[0, 5, 10].map((v) => {
        const y = padT + innerH - (v / 10) * innerH;
        return (
          <g key={v}>
            <line x1={padL} y1={y} x2={w - padR} y2={y} stroke="#1E293B" strokeWidth="1" />
            <text x={padL - 5} y={y + 3} textAnchor="end" fill="#64748B" fontSize="9" fontFamily="JetBrains Mono">
              {v}
            </text>
          </g>
        );
      })}
      <path d={buildPath((c) => c.energyBorg)} fill="none" stroke="#6366F1" strokeWidth="1.4" opacity="0.7" />
      <path
        d={buildPath((c) => c.burnIntensityBorg ?? c.resistanceBorg)}
        fill="none"
        stroke="#F97316"
        strokeWidth="1.7"
        opacity="0.9"
      />
      <path d={buildPath((c) => c.moodBorg)} fill="none" stroke="#38BDF8" strokeWidth="1.8" />
      <path d={buildPath((c) => c.dailyWillBorg)} fill="none" stroke="#F59E0B" strokeWidth="2.1" />
    </svg>
  );
}
