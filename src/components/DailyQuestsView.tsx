import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  Download,
  Eye,
  Moon,
  Pause,
  Play,
  RotateCcw,
  Save,
  SlidersHorizontal,
  Sparkles,
  Trash2,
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
  BURN_INTENSITY_ANCHORS,
  BorgAnchor,
  DAILY_CALIBRATION_MIN_HOURS,
  DAILY_CALIBRATION_QUESTS,
  DAILY_CALIBRATION_TARGET_CHECKINS,
  DAILY_CALIBRATION_TARGET_HOURS,
  DAILY_WILL_ANCHORS,
  DailyCalibrationQuest,
  borgToPct,
  calibratePhysicsFromCheckins,
  computeHoursAwakeFromWakeTime,
  describeAnchor,
  describeMoodFrom100,
  ENERGY_ANCHORS,
  ExperimentCheckin,
  ExperimentSession,
  ExperimentsSummaryResponse,
  formatLiveSleepDurationInput,
  formatLiveTimeColonInput,
  formatSleepDurationHm,
  getTodayDateKey,
  MOOD_BORG_ANCHORS,
  normalizeWakeTimeHm,
  parseSleepDurationHours,
  parseWakeTimeHm,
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
  BorgPointInput,
  computeRollingHistoryFromRealDays,
  createEmptyRealDay,
  getEffectiveDaySleepHours,
  hmToSlotIndex,
  RealDayIndexRow,
  RealDayRecord,
  RealDaysSummaryResponse,
  RollingRealHistorySummary,
  shiftDateKey,
  slotIndexToHm,
  slotRangeToLabel,
} from '../sim/realDays';
import { MaskablePPOAgent } from '../rl/ppo';
import { RealDayTimelineCard } from './RealDayTimelineCard';

interface DailyQuestsViewProps {
  activeModel: SerializedModel;
  config: PhysicsConfig;
  dna: CalibratedDNA;
  isTraining?: boolean;
  trainProgress?: { completed: number; total: number };
  initialExperiments?: ExperimentsSummaryResponse | null;
  initialRealDays?: RealDaysSummaryResponse | null;
  sharedRealDay?: RealDayRecord;
  onChangeSharedRealDay?: (day: RealDayRecord) => void;
  onSelectSharedRealDate?: (dateKey: string) => Promise<void>;
  onOpenColonyRealMode?: () => void;
  onSyncBootstrap?: (
    exp: ExperimentsSummaryResponse | null,
    rd: RealDaysSummaryResponse | null
  ) => void;
  onApplyCalibratedPhysics: (patch: Partial<PhysicsConfig>) => void;
  onRetrainWithCalibratedPhysics: (patch: Partial<PhysicsConfig>) => void;
}

const FIFTEEN_MIN_SEC = 15 * 60;
const WAKE_TIME_STORAGE_KEY = 'chronos-twin-wake-time-v3';
const SLEEP_HOURS_STORAGE_KEY = 'chronos-twin-sleep-hours-v1';

type QuickHungerState = 'fed' | 'hungry' | 'starving';
type BatchBorgMode = 'uniform' | 'interpolate' | 'none';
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

function loadSavedWakeTime(fallbackHm: string): string {
  try {
    const raw = window.localStorage.getItem(WAKE_TIME_STORAGE_KEY);
    const norm = raw ? normalizeWakeTimeHm(raw) : null;
    return norm ?? fallbackHm;
  } catch {
    return fallbackHm;
  }
}

function loadSavedSleepDuration(fallbackHours: number): string {
  try {
    const raw = window.localStorage.getItem(SLEEP_HOURS_STORAGE_KEY);
    const parsed = raw ? parseSleepDurationHours(raw) : null;
    return formatSleepDurationHm(parsed ?? fallbackHours);
  } catch {
    return formatSleepDurationHm(fallbackHours);
  }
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
    (next: RealDayRecord) => {
      setLocalRealDay(next);
      onChangeSharedRealDay?.(next);
    },
    [onChangeSharedRealDay]
  );

  const [loading, setLoading] = useState<boolean>(() => !initialExperiments);
  const [apiError, setApiError] = useState<string | null>(null);
  const [saveFeedback, setSaveFeedback] = useState<string | null>(null);
  const [saving, setSaving] = useState<boolean>(false);

  // Selected slots on the 96-slot timeline (empty = live current 15m check-in mode on today)
  const [selectedSlots, setSelectedSlots] = useState<number[]>([]);
  const [instantStampOnActionClick, setInstantStampOnActionClick] = useState<boolean>(false);
  const [batchBorgMode, setBatchBorgMode] = useState<BatchBorgMode>('uniform');

  // Active calibration protocol (defaults to everyday Copilot D-02)
  const [selectedQuestId, setSelectedQuestId] = useState<string>('quest_ai_copilot_live');
  const [activeSession, setActiveSession] = useState<ExperimentSession | null>(null);
  const [showOtherProtocols, setShowOtherProtocols] = useState<boolean>(false);

  // Unified journal tab
  const [journalTab, setJournalTab] = useState<JournalTab>('days');

  // 15-minute EMA countdown timer
  const [secondsLeft, setSecondsLeft] = useState<number>(FIFTEEN_MIN_SEC);
  const [timerRunning, setTimerRunning] = useState<boolean>(false);

  // Wake-up time (understands spaces as ':') + Sleep duration (understands spaces as ':' or decimal hours)
  const defaultHm = useMemo(() => defaultWakeTimeFromDna(dna), [dna]);
  const [wakeTimeHm, setWakeTimeHm] = useState<string>(() => {
    const fromDay = sharedRealDay?.wakeTimeHm ?? initialRealDays?.todayRecord.wakeTimeHm;
    return fromDay ?? loadSavedWakeTime(defaultHm);
  });
  const [sleepDurationInput, setSleepDurationInput] = useState<string>(() => {
    const initialDay = sharedRealDay ?? initialRealDays?.todayRecord;
    if (initialDay && getEffectiveDaySleepHours(initialDay) > 0) {
      return formatSleepDurationHm(getEffectiveDaySleepHours(initialDay));
    }
    return loadSavedSleepDuration(dna.avgSleepHours);
  });
  const [manualHoursAwake, setManualHoursAwake] = useState<number | null>(null);
  const [clockTick, setClockTick] = useState<number>(() => Date.now());

  // Hunger state
  const [hungerLevel, setHungerLevel] = useState<QuickHungerState>('fed');

  // Unified Action + 4 Borg CR10 sliders (0–10 subjective scale from 100%)
  const [actualActionId, setActualActionId] = useState<ActionId>(ActionId.PULSE_WORK);
  const [energyBorg, setEnergyBorg] = useState<number>(6.5);
  const [dailyWillBorg, setDailyWillBorg] = useState<number>(7.0);
  const [burnIntensityBorg, setBurnIntensityBorg] = useState<number>(3.5);
  const [moodBorg, setMoodBorg] = useState<number>(5.0);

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
  const [note, setNote] = useState<string>('');

  // Keep hoursAwake accurate as minutes pass
  useEffect(() => {
    const id = window.setInterval(() => setClockTick(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  const todayDateKey = realDaysSummary?.todayDateKey ?? getTodayDateKey(new Date(clockTick));
  const yesterdayDateKey = useMemo(() => shiftDateKey(todayDateKey, -1), [todayDateKey]);
  const isViewingToday = selectedRealDay.dateKey === todayDateKey;

  const currentLiveSlot = useMemo(() => {
    const now = new Date(clockTick);
    return Math.max(0, Math.min(TICKS_PER_DAY - 1, Math.floor((now.getHours() * 60 + now.getMinutes()) / 15)));
  }, [clockTick]);

  const hoursAwake = useMemo(
    () =>
      manualHoursAwake !== null
        ? manualHoursAwake
        : computeHoursAwakeFromWakeTime(wakeTimeHm, new Date(clockTick)),
    [manualHoursAwake, wakeTimeHm, clockTick]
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
      : Math.min(10, Math.round((burnIntensityBorg * 0.85 + 1.0) * 2) / 2);

  // Sync wakeTimeHm & sleepDurationInput whenever selectedRealDay date changes
  useEffect(() => {
    setSelectedSlots([]);
    if (selectedRealDay.wakeTimeHm) {
      setWakeTimeHm(selectedRealDay.wakeTimeHm);
    }
    const daySleep = getEffectiveDaySleepHours(selectedRealDay);
    if (daySleep > 0) {
      setSleepDurationInput(formatSleepDurationHm(daySleep));
    }
  }, [selectedRealDay.dateKey]); // eslint-disable-line react-hooks/exhaustive-deps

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
      if (selectedRealDay.dateKey === data.realDays.todayDateKey) {
        updateSelectedRealDay(data.realDays.todayRecord);
      }
      onSyncBootstrap?.(data.experiments, data.realDays);
    } catch {
      setApiError('Не удалось подключиться к локальному серверу сохранения (/api/bootstrap).');
    } finally {
      setLoading(false);
    }
  }, [onSyncBootstrap, selectedRealDay.dateKey, updateSelectedRealDay]);

  const hydratedBootstrapRef = useRef<boolean>(Boolean(initialRealDays));

  useEffect(() => {
    if (initialExperiments) {
      setSummary(initialExperiments);
      setLoading(false);
    }
  }, [initialExperiments]);

  useEffect(() => {
    if (initialRealDays) {
      setRealDaysSummary(initialRealDays);
      if (!hydratedBootstrapRef.current) {
        hydratedBootstrapRef.current = true;
        if (
          !sharedRealDay &&
          localRealDay.dateKey === initialRealDays.todayDateKey &&
          localRealDay.stats.loggedSlots === 0
        ) {
          setLocalRealDay(initialRealDays.todayRecord);
        }
        if (initialRealDays.todayRecord.wakeTimeHm) {
          setWakeTimeHm(initialRealDays.todayRecord.wakeTimeHm);
        }
        const todaySleep = getEffectiveDaySleepHours(initialRealDays.todayRecord);
        if (todaySleep > 0) {
          setSleepDurationInput(formatSleepDurationHm(todaySleep));
        }
      }
    }
  }, [initialRealDays, sharedRealDay, localRealDay.dateKey, localRealDay.stats.loggedSlots]);

  useEffect(() => {
    if (!initialExperiments || !initialRealDays) {
      void loadSummary();
    }
  }, [initialExperiments, initialRealDays, loadSummary]);

  const handleSaveDayMeta = useCallback(
    async (
      dateKey: string,
      patch: { wakeTimeHm?: string; sleepHoursOverride?: number | null; dayNote?: string }
    ) => {
      try {
        const res = await fetch(`/api/real-days/day/${encodeURIComponent(dateKey)}/meta`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
        });
        if (!res.ok) return;
        const saved = (await res.json()) as {
          day: RealDayRecord;
          days: RealDayIndexRow[];
          rollingHistory: RollingRealHistorySummary;
        };
        if (saved.day.dateKey === selectedRealDay.dateKey) {
          updateSelectedRealDay(saved.day);
        }
        setRealDaysSummary((prev) => {
          if (!prev) return prev;
          const next = {
            ...prev,
            todayRecord: saved.day.dateKey === prev.todayDateKey ? saved.day : prev.todayRecord,
            days: saved.days,
            rollingHistory: saved.rollingHistory,
          };
          onSyncBootstrap?.(null, next);
          return next;
        });
      } catch {
        // Silent background meta sync
      }
    },
    [selectedRealDay.dateKey, updateSelectedRealDay, onSyncBootstrap]
  );

  // Wake-up time input handlers (space = ':')
  const commitWakeTime = (canonicalHm: string, syncServer = true) => {
    setWakeTimeHm(canonicalHm);
    setManualHoursAwake(null);
    try {
      window.localStorage.setItem(WAKE_TIME_STORAGE_KEY, canonicalHm);
    } catch {
      // Ignore storage errors
    }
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
      try {
        window.localStorage.setItem(WAKE_TIME_STORAGE_KEY, norm);
      } catch {
        // Ignore storage errors
      }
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
    try {
      window.localStorage.setItem(SLEEP_HOURS_STORAGE_KEY, formatted);
    } catch {
      // Ignore storage errors
    }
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
      wakeTimeHm?: string;
      sleepHoursOverride?: number | null;
      dayNote?: string;
      startBorg?: BorgPointInput | null;
      endBorg?: BorgPointInput | null;
    }) => {
      setApiError(null);
      const res = await fetch('/api/real-days/batch-slots', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...params,
          source: 'retroactive',
        }),
      });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string };
        const msg = errBody.error || 'Не удалось сохранить слоты реального дня.';
        setApiError(msg);
        throw new Error(msg);
      }
      const saved = (await res.json()) as {
        day: RealDayRecord;
        days: RealDayIndexRow[];
        rollingHistory: RollingRealHistorySummary;
      };
      if (saved.day.dateKey === selectedRealDay.dateKey) {
        updateSelectedRealDay(saved.day);
      }
      setRealDaysSummary((prev) => {
        const next: RealDaysSummaryResponse = {
          storageDir: 'data/real_days/',
          indexFile: 'data/real_days/daily_stats_index.json',
          gitTracked: true,
          todayDateKey: prev?.todayDateKey ?? getTodayDateKey(),
          todayRecord:
            saved.day.dateKey === (prev?.todayDateKey ?? getTodayDateKey())
              ? saved.day
              : (prev?.todayRecord ?? saved.day),
          days: saved.days,
          rollingHistory: saved.rollingHistory,
        };
        onSyncBootstrap?.(null, next);
        return next;
      });
      if (params.startBorg) {
        await loadSummary();
      }
    },
    [selectedRealDay.dateKey, updateSelectedRealDay, onSyncBootstrap, loadSummary]
  );

  const handleClearRealSlots = useCallback(
    async (dateKey: string, slotIndices: number[]) => {
      setSaving(true);
      setApiError(null);
      try {
        const res = await fetch(`/api/real-days/day/${encodeURIComponent(dateKey)}/slots`, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ slotIndices }),
        });
        if (!res.ok) {
          setApiError('Не удалось очистить выбранные слоты.');
          return;
        }
        const saved = (await res.json()) as {
          day: RealDayRecord;
          days: RealDayIndexRow[];
          rollingHistory: RollingRealHistorySummary;
        };
        updateSelectedRealDay(saved.day);
        setSelectedSlots([]);
        setSaveFeedback(`Очищено слотов: ${slotIndices.length}`);
        setRealDaysSummary((prev) => {
          if (!prev) return prev;
          const next = {
            ...prev,
            todayRecord: saved.day.dateKey === prev.todayDateKey ? saved.day : prev.todayRecord,
            days: saved.days,
            rollingHistory: saved.rollingHistory,
          };
          onSyncBootstrap?.(null, next);
          return next;
        });
      } finally {
        setSaving(false);
      }
    },
    [updateSelectedRealDay, onSyncBootstrap]
  );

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

  // 15-min countdown tick
  useEffect(() => {
    if (!timerRunning) return;
    const id = window.setInterval(() => {
      setSecondsLeft((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(id);
  }, [timerRunning]);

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
          q.id === 'quest_pure_practice_2h'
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

  // Onion-skinning ghost marks from the last 3 check-ins (-15m, -30m, -45m)
  const onionHistory = useMemo(() => {
    const rec = summary?.recentCheckins ?? [];
    const labels = ['−15м', '−30м', '−45м'];
    const opacities = [0.95, 0.55, 0.3];
    const slice = rec.slice(0, 3);
    const buildMarks = (getter: (c: ExperimentCheckin) => number): GhostMark[] =>
      slice.map((c, i) => ({
        label: labels[i],
        value: getter(c),
        opacity: opacities[i],
      }));

    return {
      hasHistory: slice.length > 0,
      energy: buildMarks((c) => c.energyBorg),
      dailyWill: buildMarks((c) => c.dailyWillBorg),
      burn: buildMarks((c) => c.burnIntensityBorg ?? c.resistanceBorg),
      mood: buildMarks((c) => c.moodBorg),
      resistance: buildMarks((c) => c.resistanceBorg),
      craving: buildMarks((c) => c.cravingBorg),
    };
  }, [summary?.recentCheckins]);

  const rollingHistory: RollingRealHistorySummary = useMemo(
    () =>
      realDaysSummary?.rollingHistory ??
      computeRollingHistoryFromRealDays([], dna.avgSleepHours),
    [realDaysSummary?.rollingHistory, dna.avgSleepHours]
  );

  // Live 206-Year Grandmaster PPO Advisor (uses real wakeTimeHm, exact sleepHoursLastNight, hunger & 4 Borg sliders)
  const agent = useMemo(() => MaskablePPOAgent.fromSerializedModel(activeModel), [activeModel]);
  const liveAdvisor = useMemo(() => {
    const parsedWake = parseWakeTimeHm(wakeTimeHm);
    const baseWakeHours = parsedWake !== null ? parsedWake : (dna.preferredSleepStartHour + dna.avgSleepHours) % 24;
    const virtualHour = ((baseWakeHours + hoursAwake) % 24 + 24) % 24;
    const satietyPct = hungerLevel === 'fed' ? 76 : hungerLevel === 'hungry' ? 42 : 20;

    const todayRealStats = selectedRealDay.stats;
    const effectiveWorkToday = todayRealStats.workHours;
    const effectivePracticeToday = todayRealStats.practiceHours;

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
    st.workTodayHours = effectiveWorkToday;
    st.practiceTodayHours = effectivePracticeToday;
    st.lastAction = actualActionId;

    const ev = agent.evaluate(st, config, dna, createRng(77), true);

    const energyPct = borgToPct(energyBorg);
    let recommendedAction = ev.action;
    let stateLabel: string | null = null;
    let rationaleRu = '';

    if (hungerLevel === 'starving') {
      stateLabel = 'Сильный голод';
      rationaleRu =
        'Голод просаживает фокус и провоцирует срывы — спокойно поешь (15–30 мин), и бодрость вернётся.';
    } else if (energyPct <= 45 && (hoursAwake >= 14.0 || (parsedSleepHours < 6.5 && hoursAwake >= 11.5))) {
      recommendedAction = ActionId.SLEEP;
      stateLabel = `Давление сна · ${hoursAwake.toFixed(1)} ч без сна`;
      rationaleRu = `Ты спал ${parsedSleepHours.toFixed(1)} ч и бодрствуешь уже ${hoursAwake.toFixed(1)} ч при бодрости ${energyPct}% — лучше уйти в полноценный сон без экрана.`;
    } else if (energyPct <= 45 && hoursAwake < 11) {
      if (recommendedAction === ActionId.SLEEP) {
        recommendedAction = ActionId.CLEAN_REST;
      }
      stateLabel = `Перегрев ПФК · ${hoursAwake.toFixed(1)} ч без сна`;
      rationaleRu = `Бодрость ${energyPct}%, но без сна всего ${hoursAwake.toFixed(1)} ч — дневной сон собьёт график, лучше 15 мин тихого отдыха без YouTube.`;
    } else if (borgToPct(moodBorg) < 30) {
      rationaleRu = `Настроение ${moodBorg.toFixed(1)}/10 — в таком фоне воля горит быстрее. Сначала сними напряжение чистым отдыхом.`;
    } else if (burnIntensityBorg >= 7.0) {
      rationaleRu = `Жжение бака ${burnIntensityBorg.toFixed(1)}/10 — высокий риск овердрафта и срыва в YouTube. Сделай паузу на чистый отдых.`;
    } else if (dailyWillBorg <= 3.0 && effectiveWorkToday < config.dailyWorkTargetHours - 0.1) {
      rationaleRu = `Субъективный бак ${dailyWillBorg.toFixed(1)}/10: спокойно закрывай норму работы (${config.dailyWorkTargetHours} ч) без штурмов, остальное время отдыхай.`;
    } else if (recommendedAction === ActionId.CHORES || recommendedAction === ActionId.PULSE_CHORES) {
      rationaleRu = 'Пора закрыть приём пищи или бытовой слот, чтобы не провалиться по энергии вечером.';
    } else if (recommendedAction === ActionId.PRACTICE_DEEP || recommendedAction === ActionId.PULSE_WORK) {
      rationaleRu = `Бак ${dailyWillBorg.toFixed(1)}/10 и умеренное трение (${burnIntensityBorg.toFixed(1)}/10) после ${parsedSleepHours.toFixed(1)} ч сна позволяют спокойно взять рабочий/практический слот.`;
    } else {
      rationaleRu = `Оптимальный ход на дистанции до 2 000 ч при баке ${dailyWillBorg.toFixed(1)}/10 и сне ${parsedSleepHours.toFixed(1)} ч.`;
    }

    const lookahead: ActionId[] = [];
    let cur = st;
    const rollRng = createRng(909);
    for (let k = 0; k < 8; k++) {
      const a = k === 0 ? recommendedAction : agent.evaluate(cur, config, dna, rollRng, true).action;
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
    actualActionId,
    selectedRealDay.stats,
    rollingHistory,
  ]);

  const handleAcceptAdvisorMove = () => {
    setActualActionId(liveAdvisor.actionId);
    setSecondsLeft(FIFTEEN_MIN_SEC);
    setTimerRunning(true);
    setSaveFeedback(`Выбран Совет Мастера: «${liveAdvisor.meta.labelRu}» · таймер 15:00 запущен.`);
  };

  // Unified save for multi-slot / selected timeline slots
  const executeBatchSave = async (actionToWrite: ActionId, slotsToWrite: number[]) => {
    if (slotsToWrite.length === 0) return;
    const normWake = normalizeWakeTimeHm(wakeTimeHm) ?? defaultWakeTimeFromDna(dna);
    const currentEndBorg: BorgPointInput = {
      energyBorg,
      dailyWillBorg,
      burnBorg: burnIntensityBorg,
      moodBorg,
    };
    const isMulti = slotsToWrite.length >= 2;
    const startBorgPayload =
      batchBorgMode === 'none'
        ? null
        : isMulti && batchBorgMode === 'interpolate'
          ? blockStartBorg
          : currentEndBorg;
    const endBorgPayload = batchBorgMode === 'none' ? null : currentEndBorg;

    setSaving(true);
    setApiError(null);
    setSaveFeedback(null);
    try {
      await handleSaveBatchSlots({
        dateKey: selectedRealDay.dateKey,
        slotIndices: slotsToWrite,
        actionId: actionToWrite,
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
      setSaveFeedback(
        `Записано ${slotsToWrite.length} сл. (${hours} ч · ${ACTION_META[actionToWrite].shortRu}) в ${selectedRealDay.dateKey}.`
      );
      setSelectedSlots([]);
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
  // - If custom slots are selected on the 96-slot grid (or viewing a past day): saves batch slots to data/real_days/
  // - Otherwise (live today mode): saves 15-min check-in to data/experiments/ AND stamps current 15-min slot in data/real_days/!
  const handleUnifiedSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (selectedSlots.length > 0) {
      await executeBatchSave(actualActionId, selectedSlots);
      return;
    }

    if (!isViewingToday) {
      await executeBatchSave(actualActionId, [currentLiveSlot]);
      return;
    }

    setSaving(true);
    setApiError(null);
    setSaveFeedback(null);

    try {
      const normWake = normalizeWakeTimeHm(wakeTimeHm) ?? defaultWakeTimeFromDna(dna);
      setWakeTimeHm(normWake);

      let sessionToUse = activeSession;
      if (!sessionToUse || sessionToUse.questId !== selectedQuest.id) {
        const existingToday = summary?.sessions.find(
          (s) => s.questId === selectedQuest.id && s.dateKey === summary.todayDateKey && s.status === 'active'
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
            }),
          });
          if (!sessRes.ok) throw new Error('Не удалось создать сессию замеров.');
          const created = (await sessRes.json()) as { session: ExperimentSession };
          sessionToUse = created.session;
          setActiveSession(sessionToUse);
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
          slotIndex: currentLiveSlot,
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
          workDoneTodayHours: selectedRealDay.stats.workHours,
          practiceDoneTodayHours: selectedRealDay.stats.practiceHours,
          note,
        }),
      });

      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error || 'Не удалось сохранить замер.');
      }

      const saved = (await res.json()) as {
        checkin: ExperimentCheckin;
        session: ExperimentSession;
        realDay?: RealDayRecord;
        days?: RealDayIndexRow[];
        rollingHistory?: RollingRealHistorySummary;
      };
      setActiveSession(saved.session);
      if (actualActionId === ActionId.CHORES || actualActionId === ActionId.PULSE_CHORES) {
        setHungerLevel('fed');
      }
      if (saved.realDay) {
        updateSelectedRealDay(saved.realDay);
      }
      setNote('');
      setSecondsLeft(FIFTEEN_MIN_SEC);
      setSaveFeedback(
        `Слот ${slotIndexToHm(currentLiveSlot)} и замер #${saved.session.checkinCount}/${saved.session.targetCheckins} сохранены (${ACTION_META[actualActionId].shortRu}).`
      );
      await loadSummary();
    } catch (err) {
      setApiError(err instanceof Error ? err.message : 'Ошибка сохранения замера.');
    } finally {
      setSaving(false);
    }
  };

  const handleStartQuest = async (quest: DailyCalibrationQuest) => {
    setSelectedQuestId(quest.id);
    setActualActionId(quest.defaultActionId);
    setSaveFeedback(null);
    setApiError(null);

    const existing = summary?.sessions.find(
      (s) => s.questId === quest.id && s.dateKey === summary.todayDateKey && s.status === 'active'
    );
    if (existing) {
      setActiveSession(existing);
      setSecondsLeft(FIFTEEN_MIN_SEC);
      setTimerRunning(true);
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
      setActiveSession(data.session);
      setSecondsLeft(FIFTEEN_MIN_SEC);
      setTimerRunning(true);
      setSaveFeedback(`Модуль «${quest.code}» запущен · таймер 15:00 идёт.`);
      await loadSummary();
    } catch (e) {
      setApiError(e instanceof Error ? e.message : 'Ошибка запуска модуля.');
    }
  };

  const handleDeleteSession = async (sessionId: string) => {
    setApiError(null);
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

  const chartPoints = useMemo(() => {
    const list = summary?.recentCheckins ?? [];
    return [...list].slice(0, 20).reverse();
  }, [summary?.recentCheckins]);

  const calibration = useMemo(
    () =>
      calibratePhysicsFromCheckins(
        summary?.recentCheckins ?? [],
        config.baseWillpowerCap,
        config.firstChipCravingSpike
      ),
    [summary?.recentCheckins, config.baseWillpowerCap, config.firstChipCravingSpike]
  );

  const moodInfo = describeMoodFrom100(borgToPct(moodBorg));
  const daysList = realDaysSummary?.days ?? [];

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

          <div className="flex items-center gap-3">
            <div
              title={`Минимум ${DAILY_CALIBRATION_MIN_HOURS.toFixed(1)} ч · Потолок ${DAILY_CALIBRATION_TARGET_HOURS.toFixed(1)} ч`}
              className="hidden sm:block relative w-32 h-1.5 bg-[#0B0F17] rounded-full overflow-hidden"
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
          <section className="bg-[#131A26] border border-[#2A3B56] rounded-lg p-5 space-y-3.5">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="space-y-1 min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2 text-xs text-[#94A3B8]">
                  <span className="font-semibold text-[#38BDF8]">Совет Мастера (206 вирт. лет)</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">V(s) = {liveAdvisor.criticValue.toFixed(1)}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums text-[#F59E0B]">
                    бак {dailyWillBorg.toFixed(1)}/10
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums text-[#818CF8]">
                    сон {parsedSleepHours.toFixed(1)} ч
                  </span>
                  {liveAdvisor.stateLabel && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-[#CBD5E1] font-medium">{liveAdvisor.stateLabel}</span>
                    </>
                  )}
                </div>

                <div className="flex flex-wrap items-baseline gap-2.5">
                  <span
                    className="text-xl font-bold tracking-tight"
                    style={{ color: liveAdvisor.meta.color }}
                    data-testid="live-ai-recommendation"
                  >
                    {liveAdvisor.meta.labelRu}
                  </span>
                  <span className="text-xs font-mono tabular-nums text-[#94A3B8]">
                    уверенность {liveAdvisor.confidence}%
                  </span>
                </div>

                <p className="text-sm text-[#CBD5E1] leading-relaxed">{liveAdvisor.rationaleRu}</p>
              </div>

              {/* Inline 15-Minute Timer + Primary Accept Advice CTA */}
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <div className="inline-flex items-center gap-1.5 bg-[#0B0F17] border border-[#1E293B] rounded-md px-2.5 py-1.5">
                  <Clock className="w-3.5 h-3.5 text-[#38BDF8]" />
                  <span className="text-xs font-bold font-mono tabular-nums text-[#F8FAFC]">
                    {formatTimer(secondsLeft)}
                  </span>
                  <button
                    type="button"
                    onClick={() => setTimerRunning((r) => !r)}
                    className="ml-1 inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded bg-[#1E293B] text-[#E2E8F0] hover:bg-[#334155] transition-colors cursor-pointer whitespace-nowrap"
                  >
                    {timerRunning ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                    {timerRunning ? 'Пауза' : '15м'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setTimerRunning(false);
                      setSecondsLeft(FIFTEEN_MIN_SEC);
                    }}
                    aria-label="Сбросить 15-минутный таймер"
                    className="p-0.5 text-[#94A3B8] hover:text-white transition-colors cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                  </button>
                </div>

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
                onChangeSelectedSlots={setSelectedSlots}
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

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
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
                      className={`flex items-center justify-between gap-2 px-2.5 py-2 text-xs rounded-md border text-left transition-colors cursor-pointer whitespace-nowrap ${
                        isChosen
                          ? 'bg-[#172234] border-[#38BDF8] text-white font-semibold'
                          : isMaster
                            ? 'bg-[#111C2D] border-[#38BDF8]/40 text-[#E2E8F0] hover:border-[#38BDF8]'
                            : 'bg-[#0B0F17] border-[#1E293B] text-[#CBD5E1] hover:text-white hover:border-[#2A3B56]'
                      }`}
                    >
                      <span className="inline-flex items-center gap-2 min-w-0 truncate">
                        <span
                          className="w-2.5 h-2.5 rounded-xs shrink-0"
                          style={{ backgroundColor: m.color }}
                        />
                        <span className="truncate">{m.shortRu}</span>
                      </span>
                      {isMaster && (
                        <span className="text-[10px] font-mono text-[#38BDF8] shrink-0">★ Мастер</span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Step 3: THE ONLY 4-Slider Borg Section */}
            <div className="pt-4 border-t border-[#1E293B] space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-[#F8FAFC]">
                  3. Ощущения по шкале 0–10 (от своих 100%, без искусственной урезки)
                </span>

                {selectedSlots.length >= 2 ? (
                  <div className="flex items-center gap-1 bg-[#0B0F17] p-0.5 rounded-md border border-[#1E293B]">
                    {(
                      [
                        { id: 'uniform', label: 'На весь блок' },
                        { id: 'interpolate', label: 'Начало → Конец' },
                        { id: 'none', label: 'Без оценок' },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setBatchBorgMode(m.id)}
                        className={`px-2 py-1 text-[11px] rounded transition-colors cursor-pointer whitespace-nowrap ${
                          batchBorgMode === m.id
                            ? 'bg-[#1E293B] text-white font-medium'
                            : 'text-[#94A3B8] hover:text-white'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                ) : (
                  <span className="text-[11px] font-mono text-[#64748B]">
                    {onionHistory.hasHistory ? 'белая риска = −15м' : 'шаг 0.5 · кликай метки'}
                  </span>
                )}
              </div>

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
                        step={0.5}
                        value={blockStartBorg[f.key]}
                        onChange={(e) => {
                          const num = Math.max(0, Math.min(10, Math.round(Number(e.target.value) * 2) / 2));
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

              {(selectedSlots.length < 2 || batchBorgMode !== 'none') && (
                <div className="space-y-4">
                  <BorgSliderField
                    id="borg-energy"
                    label="Бодрость"
                    value={energyBorg}
                    anchors={ENERGY_ANCHORS}
                    accentColor="#6366F1"
                    ghostMarks={onionHistory.energy}
                    onChange={setEnergyBorg}
                  />

                  <BorgSliderField
                    id="borg-daily-will"
                    label="Малый бак воли"
                    value={dailyWillBorg}
                    anchors={DAILY_WILL_ANCHORS}
                    accentColor="#F59E0B"
                    ghostMarks={onionHistory.dailyWill}
                    onChange={setDailyWillBorg}
                  />

                  <BorgSliderField
                    id="borg-burn"
                    label="Жжение бака / тяга в YouTube"
                    value={burnIntensityBorg}
                    anchors={BURN_INTENSITY_ANCHORS}
                    accentColor={burnIntensityBorg >= 7 ? '#EF4444' : '#F97316'}
                    ghostMarks={onionHistory.burn}
                    onChange={setBurnIntensityBorg}
                  />

                  <BorgSliderField
                    id="borg-mood"
                    label={`Настроение (${moodInfo.labelRu.toLowerCase()})`}
                    value={moodBorg}
                    anchors={MOOD_BORG_ANCHORS}
                    accentColor={moodInfo.color}
                    ghostMarks={onionHistory.mood}
                    onChange={setMoodBorg}
                  />
                </div>
              )}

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
            </div>

            {/* THE ONLY Note Input + THE ONLY Primary Save Button */}
            <div className="flex flex-col sm:flex-row gap-2.5 pt-3 border-t border-[#1E293B]">
              <input
                id="ema-note"
                type="text"
                maxLength={500}
                aria-label="Заметка к замеру или дню"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Заметка (необязательно): «проснулся бодрым», «поел — отпустило»..."
                className="flex-1 bg-[#0B0F17] border border-[#232E42] rounded-md px-3 py-2 text-xs text-[#F8FAFC] placeholder:text-[#475569] focus:outline-none focus:border-[#38BDF8]"
              />

              <button
                type="submit"
                disabled={saving}
                data-testid="unified-save-btn"
                className="inline-flex items-center justify-center gap-2 px-5 py-2 text-xs font-semibold rounded-md bg-[#38BDF8] text-[#0B0F17] hover:bg-[#7DD3FC] transition-colors cursor-pointer disabled:opacity-60 whitespace-nowrap shrink-0"
              >
                <Save className="w-4 h-4" />
                {saving
                  ? 'Сохранение...'
                  : selectedSlots.length > 0
                    ? `Записать ${selectedSlots.length} сл. (${(selectedSlots.length * 0.25).toFixed(2)} ч · ${ACTION_META[actualActionId].shortRu})`
                    : isViewingToday
                      ? `Записать слот ${slotIndexToHm(currentLiveSlot)} · ${ACTION_META[actualActionId].shortRu}`
                      : `Записать в ${selectedRealDay.dateKey} · ${ACTION_META[actualActionId].shortRu}`}
              </button>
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

          {/* Card 3: SINGLE Unified Journal & Export */}
          <section className="bg-[#131A26] border border-[#232E42] rounded-lg p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1 bg-[#0B0F17] p-0.5 rounded-md border border-[#1E293B]">
                {(
                  [
                    { id: 'days', label: `Дни (${daysList.length})` },
                    { id: 'checkins', label: `Замеры (${summary?.totalCheckinsAllTime ?? 0})` },
                    { id: 'sessions', label: `Сессии (${summary?.sessions.length ?? 0})` },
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

              <a
                href="/api/real-days/export"
                download="chronos-real-days-stats.json"
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md border border-[#2A3B56] text-[#CBD5E1] hover:text-white hover:bg-[#1E293B] transition-colors whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                JSON
              </a>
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
                          <th className="py-1.5 pl-1.5 text-right font-medium">Пр.</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#1E293B] font-mono tabular-nums">
                        {daysList.slice(0, 12).map((row) => {
                          const isCur = row.dateKey === selectedRealDay.dateKey;
                          const rowSleep = getEffectiveDaySleepHours(row);
                          return (
                            <tr key={row.dateKey} className={isCur ? 'bg-[#172234]' : 'hover:bg-[#161F30]'}>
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
                              <td className="py-1.5 pl-1.5 text-right text-[#38BDF8]">
                                {row.stats.practiceHours.toFixed(1)}ч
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
