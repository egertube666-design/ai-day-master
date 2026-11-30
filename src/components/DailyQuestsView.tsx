import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  Eye,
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
  MOOD_BORG_ANCHORS,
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
  RealDayIndexRow,
  RealDayRecord,
  RealDaysSummaryResponse,
  RollingRealHistorySummary,
  slotIndexToHm,
} from '../sim/realDays';
import { getTodayDateKey } from '../sim/experiments';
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

type QuickHungerState = 'fed' | 'hungry' | 'starving';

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
    if (raw && parseWakeTimeHm(raw) !== null) return raw;
    return fallbackHm;
  } catch {
    return fallbackHm;
  }
}

function formatNowHm(now: Date = new Date()): string {
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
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

  // Active quest / session (defaults to normal everyday Copilot D-02)
  const [selectedQuestId, setSelectedQuestId] = useState<string>('quest_ai_copilot_live');
  const [activeSession, setActiveSession] = useState<ExperimentSession | null>(null);
  const [showOtherProtocols, setShowOtherProtocols] = useState<boolean>(false);

  // 15-minute EMA countdown timer
  const [secondsLeft, setSecondsLeft] = useState<number>(FIFTEEN_MIN_SEC);
  const [timerRunning, setTimerRunning] = useState<boolean>(false);

  // Exact HH:MM wake-up time + live minute clock refresh
  const defaultHm = useMemo(() => defaultWakeTimeFromDna(dna), [dna]);
  const [wakeTimeHm, setWakeTimeHm] = useState<string>(() => loadSavedWakeTime(defaultHm));
  const [manualHoursAwake, setManualHoursAwake] = useState<number | null>(null);
  const [clockTick, setClockTick] = useState<number>(() => Date.now());

  // Quick meal / hunger indicator so Live Advisor knows whether eating is allowed (<=50% satiety)
  const [hungerLevel, setHungerLevel] = useState<QuickHungerState>('fed');

  // Core 4 human-friendly Borg CR10 sliders (0–10 pure subjective scale from 100%, no forced 30% cut!)
  const [actualActionId, setActualActionId] = useState<ActionId>(ActionId.PULSE_WORK);
  const [energyBorg, setEnergyBorg] = useState<number>(6.5);
  const [dailyWillBorg, setDailyWillBorg] = useState<number>(7.0);
  const [burnIntensityBorg, setBurnIntensityBorg] = useState<number>(3.5);
  const [moodBorg, setMoodBorg] = useState<number>(5.0);

  // Collapsible precision overrides
  const [showAdvanced, setShowAdvanced] = useState<boolean>(false);
  const [customResistanceBorg, setCustomResistanceBorg] = useState<number | null>(null);
  const [customCravingBorg, setCustomCravingBorg] = useState<number | null>(null);
  const [macroWillKnown, setMacroWillKnown] = useState<boolean>(false);
  const [macroWillBorg, setMacroWillBorg] = useState<number>(1.5);
  const [workDoneTodayHours, setWorkDoneTodayHours] = useState<number>(0);
  const [practiceDoneTodayHours, setPracticeDoneTodayHours] = useState<number>(0);
  const [note, setNote] = useState<string>('');

  // Keep hoursAwake accurate automatically as real minutes pass
  useEffect(() => {
    const id = window.setInterval(() => setClockTick(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  const hoursAwake = useMemo(
    () =>
      manualHoursAwake !== null
        ? manualHoursAwake
        : computeHoursAwakeFromWakeTime(wakeTimeHm, new Date(clockTick)),
    [manualHoursAwake, wakeTimeHm, clockTick]
  );

  const resistanceBorg = customResistanceBorg !== null ? customResistanceBorg : burnIntensityBorg;
  const cravingBorg =
    customCravingBorg !== null
      ? customCravingBorg
      : Math.min(10, Math.round((burnIntensityBorg * 0.85 + 1.0) * 2) / 2);

  const handleChangeWakeTime = (nextHm: string) => {
    setWakeTimeHm(nextHm);
    setManualHoursAwake(null);
    const parsed = parseWakeTimeHm(nextHm);
    if (parsed !== null) {
      const h = Math.floor(parsed);
      const m = Math.round((parsed - h) * 60) % 60;
      const canonical = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
      try {
        window.localStorage.setItem(WAKE_TIME_STORAGE_KEY, canonical);
      } catch {
        // Ignore storage errors
      }
    }
  };

  const handleWakeInputRawChange = (raw: string) => {
    const cleaned = raw.replace(/[^\d:]/g, '');
    if (/^\d{4}$/.test(cleaned)) {
      handleChangeWakeTime(`${cleaned.slice(0, 2)}:${cleaned.slice(2, 4)}`);
      return;
    }
    handleChangeWakeTime(cleaned.slice(0, 5));
  };

  const handleWakeInputBlur = () => {
    const parsed = parseWakeTimeHm(wakeTimeHm);
    if (parsed !== null) {
      const h = Math.floor(parsed);
      const m = Math.round((parsed - h) * 60) % 60;
      handleChangeWakeTime(`${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`);
    } else {
      handleChangeWakeTime(defaultWakeTimeFromDna(dna));
    }
  };

  const stepWakeTimeMinutes = (deltaMinutes: number) => {
    const parsed = parseWakeTimeHm(wakeTimeHm);
    const baseMin = parsed !== null ? Math.round(parsed * 60) : 13 * 60;
    const nextMin = ((baseMin + deltaMinutes) % 1440 + 1440) % 1440;
    const h = Math.floor(nextMin / 60);
    const m = nextMin % 60;
    handleChangeWakeTime(`${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`);
  };

  const selectedQuest: DailyCalibrationQuest = useMemo(
    () => DAILY_CALIBRATION_QUESTS.find((q) => q.id === selectedQuestId) ?? DAILY_CALIBRATION_QUESTS[0],
    [selectedQuestId]
  );

  const referenceProbeQuests = useMemo(
    () =>
      DAILY_CALIBRATION_QUESTS.filter(
        (q) => q.id === 'quest_zero_stimulus_2h' || q.id === 'quest_pure_practice_2h'
      ),
    []
  );
  const everydayModeQuests = useMemo(
    () =>
      DAILY_CALIBRATION_QUESTS.filter(
        (q) => q.id === 'quest_ai_copilot_live' || q.id === 'quest_coma_recovery'
      ),
    []
  );
  const fallbackQuests = useMemo(
    () => DAILY_CALIBRATION_QUESTS.filter((q) => q.isSituationalFallback),
    []
  );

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

  // Sync incoming bootstrap props without firing redundant HTTP requests
  useEffect(() => {
    if (initialExperiments) {
      setSummary(initialExperiments);
      setLoading(false);
    }
  }, [initialExperiments]);

  useEffect(() => {
    if (initialRealDays) {
      setRealDaysSummary(initialRealDays);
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
    }
  }, [initialRealDays, sharedRealDay, localRealDay.dateKey, localRealDay.stats.loggedSlots]);

  useEffect(() => {
    if (!initialExperiments || !initialRealDays) {
      loadSummary();
    }
  }, [initialExperiments, initialRealDays, loadSummary]);

  const handleSelectRealDate = useCallback(
    async (dateKey: string) => {
      setApiError(null);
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
        if (data.day.wakeTimeHm) {
          setWakeTimeHm(data.day.wakeTimeHm);
        }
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
              : prev?.todayRecord ?? saved.day,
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
      setApiError(null);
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
    },
    [updateSelectedRealDay, onSyncBootstrap]
  );

  const handleSaveDayMeta = useCallback(
    async (dateKey: string, patch: { wakeTimeHm?: string; dayNote?: string }) => {
      setApiError(null);
      const res = await fetch(`/api/real-days/day/${encodeURIComponent(dateKey)}/meta`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (!res.ok) {
        setApiError('Не удалось сохранить заметку дня.');
        return;
      }
      const saved = (await res.json()) as {
        day: RealDayRecord;
        days: RealDayIndexRow[];
        rollingHistory: RollingRealHistorySummary;
      };
      updateSelectedRealDay(saved.day);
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
    },
    [updateSelectedRealDay, onSyncBootstrap]
  );

  // 15-min countdown tick
  useEffect(() => {
    if (!timerRunning) return;
    const id = window.setInterval(() => {
      setSecondsLeft((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(id);
  }, [timerRunning]);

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

  // Live 206-Year Grandmaster PPO Advisor + 2-hour lookahead (schedule-invariant + rolling 7d history!)
  const agent = useMemo(() => MaskablePPOAgent.fromSerializedModel(activeModel), [activeModel]);
  const liveAdvisor = useMemo(() => {
    const parsedWake = parseWakeTimeHm(wakeTimeHm);
    const baseWakeHours = parsedWake !== null ? parsedWake : (dna.preferredSleepStartHour + dna.avgSleepHours) % 24;
    const virtualHour = ((baseWakeHours + hoursAwake) % 24 + 24) % 24;
    const satietyPct = hungerLevel === 'fed' ? 76 : hungerLevel === 'hungry' ? 42 : 20;

    const todayRealStats = realDaysSummary?.todayRecord.stats;
    const effectiveWorkToday = Math.max(workDoneTodayHours, todayRealStats?.workHours ?? 0);
    const effectivePracticeToday = Math.max(practiceDoneTodayHours, todayRealStats?.practiceHours ?? 0);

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
      initialSleepDebtHours: rollingHistory.rollingSleepDebtHours,
      initialRollingSleepHours: rollingHistory.rollingSleepHours7d,
      initialRollingCleanDayRatio: rollingHistory.rollingCleanDayRatio7d,
      startHour: virtualHour,
    });

    const restedCap = computeRestedDailyWillCap(st.habit, config, st.dopamineHabit);
    if (isUnclippedAdvisor) {
      // Pure 0–10 subjective feeling from 100% (no arbitrary 30% cut!). Auto-ceiling applies only once DB calibrates it.
      st.cnsComa = false;
      const autoRatio = config.morningCapMode === 'auto_db' ? (config.autoMorningCapRatio ?? 1.0) : 1.0;
      st.dailyWill = (dailyWillBorg / 10) * restedCap;
      st.dailyWillCap = Math.max(st.dailyWill, restedCap * autoRatio);
    } else {
      st.dailyWillCap = computeDailyWillCap(
        st.habit,
        st.cnsComa,
        rollingHistory.rollingSleepHours7d || dna.avgSleepHours,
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

    const ranked = ev.probs
      .map((p, idx) => ({ actionId: idx as ActionId, prob: p, allowed: ev.mask[idx] }))
      .filter((x) => x.allowed)
      .sort((a, b) => b.prob - a.prob);

    if (hungerLevel === 'starving') {
      stateLabel = 'Сильный голод · пора поесть';
      rationaleRu = `Голод просаживает фокус и провоцирует срывы — поешь спокойно (15–30 мин), через полчаса пищеварение вернёт бодрость.`;
    } else if (energyPct <= 45 && hoursAwake >= 14.0) {
      recommendedAction = ActionId.SLEEP;
      stateLabel = `Давление сна · ${hoursAwake.toFixed(1)} ч без сна`;
      rationaleRu = `Бодрость ${energyPct}%, и ты без сна уже ${hoursAwake.toFixed(1)} ч — давление сна на пике. Иди на монолитный сон (~${dna.avgSleepHours} ч), чтобы утром перезарядить малый бак воли.`;
    } else if (energyPct <= 45 && hoursAwake < 11) {
      if (recommendedAction === ActionId.SLEEP) {
        recommendedAction = ActionId.CLEAN_REST;
      }
      stateLabel = `Перегрев ПФК · ${hoursAwake.toFixed(1)} ч без сна`;
      rationaleRu = `Бодрость ${energyPct}%, но ты без сна всего ${hoursAwake.toFixed(1)} ч — это перегрев префронталки, а не ночная сонливость. Сон сейчас собьёт режим: лучше 15 мин чистого отдыха без YouTube.`;
    } else if (borgToPct(moodBorg) < 30) {
      rationaleRu = `Острая грусть или злость (${moodBorg.toFixed(1)}/10) — практика сейчас жжёт волю в ×1.7 раза быстрее. Оптимальный ход: сбросить состояние через тихий отдых или сон.`;
    } else if (burnIntensityBorg >= 7.0) {
      rationaleRu = `Жжение бака ${burnIntensityBorg.toFixed(1)}/10 — высокий риск срыва в YouTube и овердрафта ×2.2. Сними перегрев сейчас, чтобы не слить ресурс.`;
    } else if (dailyWillBorg <= 3.0 && effectiveWorkToday < config.dailyWorkTargetHours - 0.1) {
      rationaleRu = `Твой субъективный бак сейчас ${dailyWillBorg.toFixed(1)}/10 (${Math.round(dailyWillBorg * 10)}%): закрывай обязательную норму ${config.dailyWorkTargetHours} ч работы спокойно без штурмов, остальное время восстанавливайся.`;
    } else if (recommendedAction === ActionId.CHORES || recommendedAction === ActionId.PULSE_CHORES) {
      rationaleRu = `Сытость ≤ 50% — самое время закрыть приём пищи (30 мин), чтобы не провалиться по энергии на вечернем слоте.`;
    } else if (recommendedAction === ActionId.CHEAP_DOPAMINE) {
      rationaleRu = `Тяга на пределе — короткий контролируемый слот 15 мин выгоднее, чем многочасовой неконтролируемый загул.`;
    } else if (recommendedAction === ActionId.PRACTICE_DEEP || recommendedAction === ActionId.PULSE_WORK) {
      rationaleRu = `Субъективный бак ${dailyWillBorg.toFixed(1)}/10 (${Math.round(dailyWillBorg * 10)}%) и умеренное жжение (${burnIntensityBorg.toFixed(1)}/10) позволяют спокойно взять этот слот без овердрафта.`;
    } else {
      rationaleRu = `Оценка ценности состояния V(s) = ${ev.value.toFixed(1)}: этот ход даёт максимум часов на дистанции до 2 000 ч при твоих текущих ощущениях (${dailyWillBorg.toFixed(1)}/10).`;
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
      top3: ranked.slice(0, 3),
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
    hungerLevel,
    energyBorg,
    dailyWillBorg,
    burnIntensityBorg,
    resistanceBorg,
    cravingBorg,
    moodBorg,
    macroWillKnown,
    macroWillBorg,
    workDoneTodayHours,
    practiceDoneTodayHours,
    actualActionId,
    realDaysSummary?.todayRecord.stats,
    rollingHistory,
  ]);

  const handleAcceptAdvisorMove = () => {
    setActualActionId(liveAdvisor.actionId);
    setSecondsLeft(FIFTEEN_MIN_SEC);
    setTimerRunning(true);
    setSaveFeedback(`Выбран Совет Мастера: «${liveAdvisor.meta.labelRu}» · таймер 15:00 запущен.`);
  };

  const handleQuickStampCurrentSlot = async (chosenAction: ActionId) => {
    const now = new Date();
    const curSlot = Math.max(0, Math.min(95, Math.floor((now.getHours() * 60 + now.getMinutes()) / 15)));
    const todayKey = realDaysSummary?.todayDateKey ?? getTodayDateKey(now);
    setActualActionId(chosenAction);
    try {
      await handleSaveBatchSlots({
        dateKey: todayKey,
        slotIndices: [curSlot],
        actionId: chosenAction,
        wakeTimeHm,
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
      setSaveFeedback(
        `Слот ${slotIndexToHm(curSlot)} сегодня записан как «${ACTION_META[chosenAction].labelRu}» (доступен в Колонии → Мой реальный день).`
      );
    } catch {
      // Error already shown via apiError
    }
  };

  const handleSelectQuestRow = (quest: DailyCalibrationQuest) => {
    setSelectedQuestId(quest.id);
    setActualActionId(quest.defaultActionId);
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
      setSaveFeedback(`Продолжаем «${quest.code}» (${existing.checkinCount}/${existing.targetCheckins} замеров) · таймер 15:00 запущен.`);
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
      const data = (await res.json()) as { session: ExperimentSession; file: string };
      setActiveSession(data.session);
      setSecondsLeft(FIFTEEN_MIN_SEC);
      setTimerRunning(true);
      setSaveFeedback(`Сессия «${quest.code}» начата · таймер 15:00 запущен.`);
      await loadSummary();
    } catch (e) {
      setApiError(e instanceof Error ? e.message : 'Ошибка создания сессии.');
    }
  };

  const handleSubmitCheckin = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setApiError(null);
    setSaveFeedback(null);

    try {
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
          if (!sessRes.ok) throw new Error('Не удалось создать сессию эксперимента.');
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
          workDoneTodayHours,
          practiceDoneTodayHours,
          note,
        }),
      });

      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error || 'Не удалось сохранить чек-ин.');
      }

      const saved = (await res.json()) as {
        checkin: ExperimentCheckin;
        session: ExperimentSession;
        savedTo: string;
      };
      setActiveSession(saved.session);
      if (actualActionId === ActionId.WORK_DEEP || actualActionId === ActionId.WORK_SHALLOW) {
        setWorkDoneTodayHours((w) => Math.min(12, Number((w + 0.25).toFixed(2))));
      } else if (actualActionId === ActionId.PRACTICE_DEEP || actualActionId === ActionId.PULSE_WORK) {
        setPracticeDoneTodayHours((p) => Math.min(12, Number((p + 0.25).toFixed(2))));
      } else if (actualActionId === ActionId.CHORES || actualActionId === ActionId.PULSE_CHORES) {
        setHungerLevel('fed');
      }
      setNote('');
      setSecondsLeft(FIFTEEN_MIN_SEC);
      setSaveFeedback(
        `Чек-ин #${saved.session.checkinCount}/${saved.session.targetCheckins} сохранён (+15 мин в дневной бюджет, ${formatShortTime(saved.checkin.timestamp)})`
      );
      await loadSummary();
    } catch (err) {
      setApiError(err instanceof Error ? err.message : 'Ошибка сохранения чек-ина.');
    } finally {
      setSaving(false);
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
      setSaveFeedback('Сессия удалена из базы.');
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
  const awakeSpanFromCsv = Number(Math.max(12, 24 - dna.avgSleepHours).toFixed(1));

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

  const renderQuestCard = (q: DailyCalibrationQuest) => {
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
          onClick={() => handleSelectQuestRow(q)}
          className="w-full text-left px-4 py-3 space-y-1 cursor-pointer"
        >
          <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-[#94A3B8]">
            <div className="flex items-center gap-1.5 truncate">
              <span className={isSelected ? 'text-[#38BDF8] font-semibold' : 'text-[#CBD5E1]'}>
                {q.code}
              </span>
              <span aria-hidden="true">·</span>
              <span>{q.durationHours.toFixed(1)} ч</span>
              <span aria-hidden="true">·</span>
              <span
                className={
                  q.isSituationalFallback
                    ? 'text-[#FBBF24]'
                    : q.safeInComa
                      ? 'text-[#6EE7B7]'
                      : 'text-[#FCA5A5]'
                }
              >
                {q.roleBadgeRu.toLowerCase()}
              </span>
            </div>
            <span className="shrink-0 text-[#E2E8F0]">
              {progressCount}/{q.targetCheckins}
            </span>
          </div>

          <div className="text-xs font-semibold text-[#F8FAFC] flex items-center gap-1.5 leading-snug">
            {isDoneToday && <CheckCircle2 className="w-3.5 h-3.5 text-[#10B981] shrink-0" />}
            <span>{q.titleRu}</span>
          </div>
        </button>

        {isSelected && (
          <div className="px-4 pb-3.5 pt-1 space-y-2.5 border-t border-[#1E293B]/70">
            <p className="text-xs text-[#94A3B8] leading-snug">{q.calibratesWhatRu}.</p>
            <ul className="text-[11px] text-[#CBD5E1] space-y-1 list-disc list-inside leading-snug">
              {q.protocolStepsRu.map((step, idx) => (
                <li key={idx}>{step}</li>
              ))}
            </ul>
            <div className="flex items-center justify-between gap-2 pt-1">
              <span className="text-[11px] font-mono tabular-nums text-[#F59E0B]">
                Бонус модуля +{q.xpReward} XP
              </span>
              <button
                type="button"
                onClick={() => handleStartQuest(q)}
                className="px-3.5 py-1.5 text-xs font-semibold rounded-md bg-[#38BDF8] text-[#0B0F17] hover:bg-[#7DD3FC] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {activeForQuest ? 'Продолжить модуль' : 'Запустить модуль'}
              </button>
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      {/* Realistic 5.0-Hour Daily Calibration Budget Bar (Not "5/5 Quests"!) */}
      <div className="bg-[#131A26] border border-[#232E42] rounded-lg px-4 py-3 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#94A3B8]">
            <span className="font-semibold text-[#F8FAFC]">Дневной бюджет калибровки</span>
            <span aria-hidden="true">·</span>
            <span>
              Часы замеров сегодня:{' '}
              <strong
                className="font-mono tabular-nums text-[#10B981]"
                data-testid="daily-calibrated-hours"
              >
                {calibratedHoursToday.toFixed(2)} / {DAILY_CALIBRATION_TARGET_HOURS.toFixed(1)} ч
              </strong>{' '}
              <span className="font-mono tabular-nums text-[#64748B]">
                ({checkinsTodayCount}/{DAILY_CALIBRATION_TARGET_CHECKINS} × 15м)
              </span>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Опыт:{' '}
              <strong className="font-mono tabular-nums text-[#F59E0B]">
                +{summary?.totalXpToday ?? 0} XP
              </strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Всего в базе:{' '}
              <strong
                className="font-mono tabular-nums text-[#38BDF8]"
                data-testid="total-checkins-count"
              >
                {summary?.totalCheckinsAllTime ?? 0}
              </strong>
            </span>
          </div>

          <a
            href="/api/experiments/export"
            download="chronos-experiments-export.json"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-[#2A3B56] text-[#CBD5E1] hover:text-white hover:bg-[#1E293B] transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            Скачать JSON
          </a>
        </div>

        {/* Visual 5.0h Progress Bar with 2.0h Minimum Milestone */}
        <div className="space-y-1">
          <div className="relative h-2 bg-[#0B0F17] border border-[#1E293B] rounded-full overflow-hidden">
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
            {/* 2.0h milestone marker (40% of 5.0h) */}
            <div
              title="Минимум дня: 2.0 ч (1 модуль = 8 замеров)"
              className="absolute top-0 bottom-0 w-[2px] bg-[#64748B]/70"
              style={{ left: '40%' }}
            />
          </div>
          <div className="flex flex-wrap justify-between gap-2 text-[11px] text-[#64748B]">
            <span>
              {calibratedHoursToday >= DAILY_CALIBRATION_TARGET_HOURS
                ? 'Лимит 5.0 ч выполнен — отдыхай от таймеров, данных за сегодня достаточно!'
                : calibratedHoursToday >= DAILY_CALIBRATION_MIN_HOURS
                  ? 'Базовый минимум дня (2.0 ч) закрыт · при желании добери до 5.0 ч'
                  : `Минимум: ${DAILY_CALIBRATION_MIN_HOURS.toFixed(1)} ч (8 замеров) · Максимум дня: ${DAILY_CALIBRATION_TARGET_HOURS.toFixed(1)} ч (остальные ~${Math.max(0, awakeSpanFromCsv - DAILY_CALIBRATION_TARGET_HOURS).toFixed(0)} ч живи свободно без таймеров)`}
            </span>
            <span className="font-mono tabular-nums text-[#94A3B8]">
              закрыто модулей: {summary?.completedQuestIdsToday.length ?? 0} (нужно 1–2, не все 5!)
            </span>
          </div>
        </div>
      </div>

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
          className="px-4 py-2.5 rounded-lg bg-[#064E3B]/40 border border-[#10B981]/60 text-xs text-[#6EE7B7]"
        >
          {saveFeedback}
        </div>
      )}

      {/* Main 2-Column Desktop Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left 4 Columns: Calibration Strategy + Auto-Tank Physics + 2 Optional Reference Probes */}
        <aside className="lg:col-span-4 space-y-4">
          {/* Closed-Loop Physics & Auto-Tank Calibration Card (Primary Everyday Method!) */}
          <section className="bg-[#131A26] border border-[#232E42] rounded-lg p-4 space-y-3">
            <div className="flex items-baseline justify-between gap-2">
              <h2 className="text-sm font-semibold text-[#F8FAFC]">Авто-калибровка физики и бака</h2>
              <span className="text-[11px] font-mono tabular-nums text-[#38BDF8] shrink-0">
                интервалов: {calibration.totalPairs}
              </span>
            </div>

            <p className="text-xs text-[#94A3B8] leading-snug">
              <strong className="text-[#E2E8F0]">Основной способ (90% точности):</strong> просто отмечай реальный день по 15 мин (вживую или выделяя пропущенные слоты ЛКМ). Спец-тесты каждый день не нужны — ИИ сам считает ёмкость и потолок твоего бака по расходу на обычной работе, пульсе и отдыхе.
            </p>

            {/* Real-time Database Metrics for Standard Actions & Morning Tank */}
            <div className="grid grid-cols-2 gap-2 pt-1 text-xs">
              <div className="bg-[#0B0F17] border border-[#1E293B] rounded p-2.5">
                <div className="text-[11px] text-[#94A3B8]">Станд. работа/пульс</div>
                <div className="mt-0.5 font-mono tabular-nums font-semibold text-[#F8FAFC]">
                  {calibration.standardActionPairs} интерв.
                </div>
              </div>
              <div className="bg-[#0B0F17] border border-[#1E293B] rounded p-2.5">
                <div className="text-[11px] text-[#94A3B8]">Оценка 100% бака</div>
                <div className="mt-0.5 font-mono tabular-nums font-semibold text-[#F59E0B]">
                  {calibration.estimatedFullTankHours !== null
                    ? `≈ ${calibration.estimatedFullTankHours} ч`
                    : 'копим базу'}
                </div>
              </div>
              <div className="bg-[#0B0F17] border border-[#1E293B] rounded p-2.5">
                <div className="text-[11px] text-[#94A3B8]">Потолок утра (авто)</div>
                <div className="mt-0.5 font-mono tabular-nums font-semibold text-[#10B981]">
                  {Math.round(calibration.autoMorningCapRatio * 100)}%{' '}
                  <span className="text-[10px] text-[#64748B] font-normal">
                    ({calibration.wakeReadingsCount >= 2 ? `${calibration.wakeReadingsCount} дн.` : 'чистые 100%'})
                  </span>
                </div>
              </div>
              <div className="bg-[#0B0F17] border border-[#1E293B] rounded p-2.5">
                <div className="text-[11px] text-[#94A3B8]">Размечено сегодня</div>
                <div className="mt-0.5 font-mono tabular-nums font-semibold text-[#38BDF8]">
                  {selectedRealDay.stats.loggedHours.toFixed(2)} ч
                </div>
              </div>
            </div>

            {calibration.findingsRu.length > 0 ? (
              <ul className="space-y-1 text-xs text-[#CBD5E1] leading-snug pt-1 border-t border-[#1E293B]">
                {calibration.findingsRu.map((line, i) => (
                  <li key={i}>• {line}</li>
                ))}
              </ul>
            ) : (
              <p className="text-[11px] text-[#64748B] leading-snug">
                Начни с 0–10 по внутренним ощущениям утром (хоть 10/10, хоть 5/10 — без искусственной 30% обрезки). После 2+ подряд идущих замеров или блока «Начало → Конец» на таймлайне появится расчёт твоей ёмкости.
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
                className="px-3.5 py-1.5 text-xs font-semibold rounded-md bg-[#10B981] text-[#0B0F17] hover:bg-[#34D399] transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
              >
                Подогнать и дообучить ИИ
              </button>
            </div>
          </section>

          {/* 2 Optional Clean Reference Probes (Only Critical Isolated Tests Beyond Everyday Logging) */}
          <section className="bg-[#131A26] border border-[#232E42] rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-[#1E293B] space-y-1">
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="text-sm font-semibold text-[#F8FAFC]">2 реперных теста (разово, по желанию)</h2>
                <span className="text-[11px] font-mono tabular-nums text-[#38BDF8]">по 1.5–2 ч</span>
              </div>
              <p className="text-[11px] text-[#94A3B8] leading-snug">
                Помимо обычной разметки дня полезно всего 1–2 раза снять два «чистых» края без примеси быта: чистую статику и чистую практику.
              </p>
            </div>

            <div className="divide-y divide-[#1E293B]">{referenceProbeQuests.map(renderQuestCard)}</div>

            {/* Collapsible Everyday / Fallback Session Modes */}
            <div className="border-t border-[#232E42] bg-[#0E141F]">
              <button
                type="button"
                onClick={() => setShowOtherProtocols((v) => !v)}
                className="w-full px-4 py-2.5 flex items-center justify-between text-xs text-[#94A3B8] hover:text-white transition-colors cursor-pointer"
              >
                <span>Ежедневные режимы сессий (Штурман D-02, Щадящий D-01, лог срыва)</span>
                {showOtherProtocols ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              </button>
              {showOtherProtocols && (
                <div className="divide-y divide-[#1E293B] border-t border-[#1E293B]">
                  {everydayModeQuests.map(renderQuestCard)}
                  {fallbackQuests.map(renderQuestCard)}
                </div>
              )}
            </div>
          </section>
        </aside>

        {/* Right 8 Columns: Live 206y Advisor + Action Choice Menu + 96-Slot LMB Timeline + Fast Check-In */}
        <div className="lg:col-span-8 space-y-4">
          {/* Primary Focal Anchor: Live 206-Year PPO Advisor + Explicit Action Choice Menu */}
          <section className="bg-[#131A26] border border-[#2A3B56] rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="space-y-1.5 min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2 text-xs text-[#94A3B8]">
                  <span className="font-semibold text-[#38BDF8]">Совет Мастера (206 вирт. лет)</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">V(s) = {liveAdvisor.criticValue.toFixed(1)}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums text-[#F59E0B]">
                    бак {dailyWillBorg.toFixed(1)}/10 ({Math.round(dailyWillBorg * 10)}%)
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

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  data-testid="accept-master-advice-btn"
                  onClick={handleAcceptAdvisorMove}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-md bg-[#38BDF8] text-[#0B0F17] hover:bg-[#7DD3FC] transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  Выбрать Совет Мастера · 15м
                </button>
                {onOpenColonyRealMode && (
                  <button
                    type="button"
                    onClick={onOpenColonyRealMode}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md bg-[#0B0F17] border border-[#232E42] text-[#CBD5E1] hover:text-white transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <Eye className="w-3.5 h-3.5 text-[#10B981]" />
                    В Колонии
                  </button>
                )}
              </div>
            </div>

            {/* Explicit Action Choice Menu: Pick Master's Move or Any Action Yourself + 1-Click Stamp Current 15m Slot */}
            <div
              className="bg-[#0B0F17] border border-[#1E293B] rounded-lg p-3.5 space-y-2.5"
              data-testid="action-choice-menu"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-[#F8FAFC]">
                  Меню выбора действия:{' '}
                  <span style={{ color: ACTION_META[actualActionId].color }}>
                    {ACTION_META[actualActionId].labelRu}
                  </span>
                  {actualActionId === liveAdvisor.actionId && (
                    <span className="ml-1.5 text-[11px] font-mono text-[#38BDF8]">(★ совпадает с Мастером)</span>
                  )}
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="stamp-current-slot-btn"
                    onClick={() => void handleQuickStampCurrentSlot(actualActionId)}
                    className="px-2.5 py-1 text-[11px] font-semibold rounded bg-[#10B981] text-[#0B0F17] hover:bg-[#34D399] transition-colors cursor-pointer whitespace-nowrap"
                  >
                    Отметить текущий 15м слот этим действием
                  </button>
                </div>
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
                      onClick={() => setActualActionId(actId)}
                      className={`flex items-center justify-between gap-2 px-2.5 py-2 text-xs rounded-md border text-left transition-colors cursor-pointer ${
                        isChosen
                          ? 'bg-[#172234] border-[#38BDF8] text-white font-semibold'
                          : isMaster
                            ? 'bg-[#111C2D] border-[#38BDF8]/50 text-[#E2E8F0] hover:border-[#38BDF8]'
                            : 'bg-[#131A26] border-[#1E293B] text-[#CBD5E1] hover:text-white hover:border-[#2A3B56]'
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

            {/* Top-3 Probabilities + 2-Hour Lookahead */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-[#1E293B]">
              <div className="space-y-1.5">
                <div className="text-xs text-[#94A3B8]">Топ-3 варианта на ближайшие 15 мин</div>
                <div className="space-y-1.5">
                  {liveAdvisor.top3.map((item) => {
                    const m = ACTION_META[item.actionId];
                    const pct = Math.round(item.prob * 100);
                    return (
                      <div key={item.actionId} className="flex items-center gap-2 text-xs">
                        <span className="w-28 truncate text-[#CBD5E1]">{m.shortRu}</span>
                        <div className="flex-1 h-1.5 bg-[#0B0F17] rounded-sm overflow-hidden">
                          <div
                            className="h-full rounded-sm transition-all duration-150"
                            style={{ width: `${Math.max(2, pct)}%`, backgroundColor: m.color }}
                          />
                        </div>
                        <span className="w-9 text-right font-mono tabular-nums text-[#94A3B8]">{pct}%</span>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="text-xs text-[#94A3B8]">Прогноз на 2 часа (8 × 15 мин)</div>
                <div className="grid grid-cols-8 gap-1">
                  {liveAdvisor.lookahead.map((act, idx) => {
                    const m = ACTION_META[act];
                    return (
                      <div
                        key={idx}
                        title={`+${(idx + 1) * 15} мин: ${m.labelRu}`}
                        className="py-1.5 text-center space-y-1 bg-[#0B0F17] rounded"
                      >
                        <div
                          className="h-1.5 mx-1.5 rounded-xs"
                          style={{ backgroundColor: m.color }}
                        />
                        <div className="text-[10px] font-mono tabular-nums text-[#94A3B8]">
                          +{(idx + 1) * 15}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </section>

          {/* 96-Slot Real-Day LMB Drag-Select Timeline & Multi-Day Git-Tracked Statistics */}
          <RealDayTimelineCard
            todayDateKey={realDaysSummary?.todayDateKey ?? getTodayDateKey()}
            selectedDay={selectedRealDay}
            days={realDaysSummary?.days ?? []}
            rollingHistory={rollingHistory}
            wakeTimeHm={wakeTimeHm}
            avgSleepHours={dna.avgSleepHours}
            recommendedActionId={liveAdvisor.actionId}
            defaultBorg={{
              energyBorg,
              dailyWillBorg,
              burnBorg: burnIntensityBorg,
              moodBorg,
            }}
            onSelectDate={handleSelectRealDate}
            onSaveBatchSlots={handleSaveBatchSlots}
            onClearSlots={handleClearRealSlots}
            onSaveDayMeta={handleSaveDayMeta}
          />

          {/* Fast 4-Slider Onion-Skin Check-In Form */}
          <form
            onSubmit={handleSubmitCheckin}
            className="bg-[#131A26] border border-[#232E42] rounded-lg p-5 space-y-4"
          >
            {/* Header + Inline 15-Min Countdown */}
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#1E293B]">
              <div className="space-y-0.5">
                <div className="text-xs text-[#94A3B8] font-mono tabular-nums">
                  <span className="text-[#38BDF8] font-semibold">{selectedQuest.code}</span>
                  <span aria-hidden="true"> · </span>
                  <span>
                    {activeSession && activeSession.questId === selectedQuest.id
                      ? `сессия ${activeSession.checkinCount}/${activeSession.targetCheckins} замеров`
                      : `${selectedQuest.durationHours.toFixed(1)} ч (${selectedQuest.targetCheckins} × 15м)`}
                  </span>
                </div>
                <h2 className="text-base font-bold text-[#F8FAFC]">{selectedQuest.titleRu}</h2>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <span className="inline-flex items-center gap-1.5 text-sm font-bold font-mono tabular-nums text-[#F8FAFC]">
                  <Clock className="w-3.5 h-3.5 text-[#38BDF8]" />
                  {formatTimer(secondsLeft)}
                </span>
                <button
                  type="button"
                  onClick={() => setTimerRunning((r) => !r)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded-md bg-[#1E293B] text-[#E2E8F0] hover:bg-[#334155] transition-colors cursor-pointer whitespace-nowrap"
                >
                  {timerRunning ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                  {timerRunning ? 'Пауза' : 'Таймер 15м'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTimerRunning(false);
                    setSecondsLeft(FIFTEEN_MIN_SEC);
                  }}
                  aria-label="Сбросить 15-минутный таймер"
                  className="p-1.5 rounded-md border border-[#232E42] text-[#94A3B8] hover:text-white transition-colors cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Exact Wake-Up Time Input + Recent 15m Action + Quick Hunger Context */}
            <div className="grid grid-cols-1 md:grid-cols-12 gap-4 pb-3 border-b border-[#1E293B]">
              <div className="md:col-span-5 space-y-1.5">
                <div className="flex items-baseline justify-between gap-2 text-xs">
                  <label htmlFor="wake-time-input" className="text-[#CBD5E1] font-medium">
                    Во сколько встал сегодня?
                  </label>
                  <span
                    className="font-mono tabular-nums text-[11px] text-[#38BDF8]"
                    data-testid="hours-awake-display"
                  >
                    без сна: {hoursAwake.toFixed(1)} ч
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <input
                    id="wake-time-input"
                    type="text"
                    inputMode="numeric"
                    placeholder="13:00"
                    maxLength={5}
                    aria-label="Время подъёма ЧЧ:ММ (24 часа)"
                    value={wakeTimeHm}
                    onChange={(e) => handleWakeInputRawChange(e.target.value)}
                    onBlur={handleWakeInputBlur}
                    onKeyDown={(e) => {
                      if (e.key === 'ArrowUp') {
                        e.preventDefault();
                        stepWakeTimeMinutes(15);
                      } else if (e.key === 'ArrowDown') {
                        e.preventDefault();
                        stepWakeTimeMinutes(-15);
                      }
                    }}
                    className="w-[4.6rem] bg-[#0B0F17] border border-[#2A3B56] rounded-md px-2.5 py-1.5 text-xs font-mono tabular-nums text-center text-[#F8FAFC] focus:outline-none focus:border-[#38BDF8]"
                  />
                  <button
                    type="button"
                    onClick={() => handleChangeWakeTime(formatNowHm())}
                    className="px-2.5 py-1.5 text-[11px] font-medium rounded-md bg-[#1E293B] text-[#E2E8F0] hover:bg-[#334155] transition-colors cursor-pointer whitespace-nowrap"
                  >
                    Встал сейчас
                  </button>
                  {['12:00', '13:00', '14:30'].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => handleChangeWakeTime(preset)}
                      className={`px-2 py-1.5 text-[11px] font-mono tabular-nums rounded-md transition-colors cursor-pointer ${
                        manualHoursAwake === null && wakeTimeHm === preset
                          ? 'bg-[#1E293B] text-white ring-1 ring-[#38BDF8]'
                          : 'bg-[#0B0F17] text-[#94A3B8] hover:text-white'
                      }`}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
              </div>

              <div className="md:col-span-4 space-y-1.5">
                <label htmlFor="ema-actual-action" className="block text-xs font-medium text-[#CBD5E1]">
                  Что делал последние 15 мин?
                </label>
                <select
                  id="ema-actual-action"
                  value={actualActionId}
                  onChange={(e) => setActualActionId(Number(e.target.value) as ActionId)}
                  className="w-full bg-[#0B0F17] border border-[#232E42] rounded-md px-3 py-1.5 text-xs text-[#F8FAFC] focus:outline-none focus:border-[#38BDF8]"
                >
                  {Array.from({ length: NUM_ACTIONS }, (_, id) => (
                    <option key={id} value={id}>
                      {ACTION_META[id as ActionId].labelRu}
                    </option>
                  ))}
                </select>
              </div>

              <div className="md:col-span-3 space-y-1.5">
                <span className="block text-xs font-medium text-[#CBD5E1]">Голод сейчас</span>
                <div className="grid grid-cols-3 gap-1">
                  {(
                    [
                      { key: 'fed', label: 'Сыт' },
                      { key: 'hungry', label: 'Пора есть' },
                      { key: 'starving', label: 'Голоден' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => setHungerLevel(opt.key)}
                      className={`py-1.5 px-1 text-[11px] font-medium rounded-md transition-colors cursor-pointer truncate ${
                        hungerLevel === opt.key
                          ? opt.key === 'fed'
                            ? 'bg-[#1E293B] text-[#6EE7B7] ring-1 ring-[#10B981]'
                            : 'bg-[#1E293B] text-[#FBBF24] ring-1 ring-[#F59E0B]'
                          : 'bg-[#0B0F17] text-[#94A3B8] hover:text-white'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Onion-Skin Caption */}
            <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs text-[#94A3B8]">
              <span>Отметь 4 ощущения по шкале 0–10 (тяни ползунок или кликни по смысловой метке):</span>
              <span className="text-[11px] font-mono text-[#64748B]">
                {onionHistory.hasHistory
                  ? 'белая риска = −15м · полупрозрачные = −30м / −45м'
                  : 'после 1-го замера на шкалах появятся риски −15м / −30м'}
              </span>
            </div>

            {/* 4 Core Human-Friendly Borg Sliders */}
            <div className="space-y-4">
              <BorgSliderField
                id="borg-energy"
                label={`1. Бодрость (ИИ сам учитывает ${hoursAwake.toFixed(1)} ч без сна)`}
                value={energyBorg}
                anchors={ENERGY_ANCHORS}
                accentColor="#6366F1"
                ghostMarks={onionHistory.energy}
                onChange={setEnergyBorg}
              />

              <BorgSliderField
                id="borg-daily-will"
                label="2. Малый бак воли по ощущениям (0–10 от своих 100%, без искусственной 30% обрезки)"
                value={dailyWillBorg}
                anchors={DAILY_WILL_ANCHORS}
                accentColor="#F59E0B"
                ghostMarks={onionHistory.dailyWill}
                onChange={setDailyWillBorg}
              />

              <BorgSliderField
                id="borg-burn"
                label="3. Сила жжения бака / тяга в YouTube (в кайф ↔ жжётся)"
                value={burnIntensityBorg}
                anchors={BURN_INTENSITY_ANCHORS}
                accentColor={burnIntensityBorg >= 7 ? '#EF4444' : '#F97316'}
                ghostMarks={onionHistory.burn}
                onChange={setBurnIntensityBorg}
              />

              <BorgSliderField
                id="borg-mood"
                label={`4. Настроение (${moodInfo.labelRu.toLowerCase()})`}
                value={moodBorg}
                anchors={MOOD_BORG_ANCHORS}
                accentColor={moodInfo.color}
                ghostMarks={onionHistory.mood}
                onChange={setMoodBorg}
              />
            </div>

            {/* Collapsible Precision Overrides */}
            <div className="pt-2 border-t border-[#1E293B]">
              <button
                type="button"
                onClick={() => setShowAdvanced((v) => !v)}
                className="w-full py-1.5 flex items-center justify-between text-xs text-[#94A3B8] hover:text-[#E2E8F0] transition-colors cursor-pointer"
              >
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <SlidersHorizontal className="w-3.5 h-3.5 text-[#38BDF8]" />
                  Точные параметры (по желанию: работа/практика сегодня, ручные часы без сна, большой резерв)
                </span>
                {showAdvanced ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
              </button>

              {showAdvanced && (
                <div className="pt-3 space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px] text-[#94A3B8]">
                        <span>Работа сегодня</span>
                        <span className="font-mono tabular-nums text-[#10B981]">
                          {workDoneTodayHours.toFixed(2)} / {config.dailyWorkTargetHours.toFixed(1)} ч
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={6}
                        step={0.25}
                        value={workDoneTodayHours}
                        onChange={(e) => setWorkDoneTodayHours(Number(e.target.value))}
                        className="w-full accent-[#10B981] cursor-pointer"
                      />
                    </div>

                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px] text-[#94A3B8]">
                        <span>Практика сегодня</span>
                        <span className="font-mono tabular-nums text-[#38BDF8]">
                          {practiceDoneTodayHours.toFixed(2)} ч
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={8}
                        step={0.25}
                        value={practiceDoneTodayHours}
                        onChange={(e) => setPracticeDoneTodayHours(Number(e.target.value))}
                        className="w-full accent-[#38BDF8] cursor-pointer"
                      />
                    </div>

                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px] text-[#94A3B8]">
                        <span>Часов без сна (ручн.)</span>
                        <span className="font-mono tabular-nums text-[#6366F1]">{hoursAwake.toFixed(1)} ч</span>
                      </div>
                      <input
                        id="test-hours-awake"
                        type="range"
                        min={0}
                        max={20}
                        step={0.5}
                        value={hoursAwake}
                        onChange={(e) => setManualHoursAwake(Number(e.target.value))}
                        className="w-full accent-[#6366F1] cursor-pointer"
                      />
                    </div>
                  </div>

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

                  <div className="space-y-2 pt-2 border-t border-[#1E293B]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-medium text-[#CBD5E1]">Большой месячный резерв ЦНС</span>
                      <label className="inline-flex items-center gap-2 text-xs text-[#94A3B8] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={!macroWillKnown}
                          onChange={(e) => setMacroWillKnown(!e.target.checked)}
                          className="accent-[#38BDF8] cursor-pointer"
                        />
                        Сложно почувствовать (авто-оценка симулятора)
                      </label>
                    </div>
                    {macroWillKnown && (
                      <BorgSliderField
                        id="borg-macro-will"
                        label="Субъективная оценка большого резерва ЦНС"
                        value={macroWillBorg}
                        anchors={DAILY_WILL_ANCHORS}
                        accentColor="#10B981"
                        compact
                        onChange={setMacroWillBorg}
                      />
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Note + Primary Submit */}
            <div className="flex flex-col sm:flex-row gap-2.5 pt-2 border-t border-[#1E293B]">
              <input
                id="ema-note"
                type="text"
                maxLength={500}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Заметка (необязательно): «жгло на 30-й мин», «поел — отпустило»..."
                className="flex-1 bg-[#0B0F17] border border-[#232E42] rounded-md px-3 py-2 text-xs text-[#F8FAFC] placeholder:text-[#475569] focus:outline-none focus:border-[#38BDF8]"
              />

              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center justify-center gap-2 px-5 py-2 text-xs font-semibold rounded-md bg-[#38BDF8] text-[#0B0F17] hover:bg-[#7DD3FC] transition-colors cursor-pointer disabled:opacity-60 whitespace-nowrap shrink-0"
              >
                <Save className="w-4 h-4" />
                {saving ? 'Сохранение...' : 'Записать 15-мин чек-ин'}
              </button>
            </div>
          </form>

          {/* Saved Check-Ins & Sessions Journal */}
          <section className="bg-[#131A26] border border-[#232E42] rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-sm font-semibold text-[#F8FAFC]">Журнал сохранённых замеров</h2>
              <span className="text-xs font-mono text-[#64748B]">
                {loading ? 'Загрузка...' : `${summary?.totalCheckinsAllTime ?? 0} замеров сохранено`}
              </span>
            </div>

            {chartPoints.length >= 2 && (
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#94A3B8]">
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2.5 h-2.5 rounded-xs bg-[#F59E0B]" /> Малый бак
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2.5 h-2.5 rounded-xs bg-[#F97316]" /> Жжение
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2.5 h-2.5 rounded-xs bg-[#38BDF8]" /> Настроение
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2.5 h-2.5 rounded-xs bg-[#6366F1]" /> Бодрость
                  </span>
                </div>
                <MiniBorgChart points={chartPoints} />
              </div>
            )}

            {summary && summary.recentCheckins.length > 0 ? (
              <div className="overflow-x-auto border border-[#1E293B] rounded-md bg-[#0B0F17]">
                <table className="w-full text-xs text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[#1E293B] text-[#94A3B8]">
                      <th className="py-2 px-3 font-medium">Время</th>
                      <th className="py-2 px-2.5 font-medium">Действие</th>
                      <th className="py-2 px-2 text-right font-medium">Бодр.</th>
                      <th className="py-2 px-2 text-right font-medium">Бак</th>
                      <th className="py-2 px-2 text-right font-medium">Жжен.</th>
                      <th className="py-2 px-2 text-right font-medium">Настр.</th>
                      <th className="py-2 px-2.5 font-medium">Совет ИИ</th>
                      <th className="py-2 px-2.5 font-medium">Заметка</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1E293B] font-mono tabular-nums">
                    {summary.recentCheckins.slice(0, 12).map((c) => (
                      <tr key={c.id} className="hover:bg-[#131A26]/60">
                        <td className="py-2 px-3 text-[#94A3B8] whitespace-nowrap">
                          {formatShortTime(c.timestamp)}
                        </td>
                        <td className="py-2 px-2.5 font-sans text-[#E2E8F0] whitespace-nowrap">
                          {ACTION_META[c.actualActionId]?.shortRu ?? c.actualActionId}
                        </td>
                        <td className="py-2 px-2 text-right text-[#818CF8]">{c.energyBorg.toFixed(1)}</td>
                        <td className="py-2 px-2 text-right text-[#F59E0B]">{c.dailyWillBorg.toFixed(1)}</td>
                        <td className="py-2 px-2 text-right text-[#FB923C]">
                          {(c.burnIntensityBorg ?? c.resistanceBorg).toFixed(1)}
                        </td>
                        <td className="py-2 px-2 text-right text-[#38BDF8]">{c.moodBorg.toFixed(1)}</td>
                        <td className="py-2 px-2.5 font-sans text-[#94A3B8] whitespace-nowrap">
                          {c.aiRecommendedActionId !== null
                            ? ACTION_META[c.aiRecommendedActionId]?.shortRu
                            : '—'}
                        </td>
                        <td className="py-2 px-2.5 font-sans text-[#94A3B8] max-w-[160px] truncate">
                          {c.note || '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              !loading && (
                <p className="text-xs text-[#94A3B8]">
                  Пока нет сохранённых чек-инов. Забей время подъёма, отметь 4 шкалы выше и нажми «Записать 15-мин чек-ин».
                </p>
              )
            )}

            {summary && summary.sessions.length > 0 && (
              <div className="pt-2 border-t border-[#1E293B] space-y-2">
                <div className="text-xs text-[#94A3B8]">Сессии ({summary.sessions.length})</div>
                <div className="divide-y divide-[#1E293B]">
                  {summary.sessions.slice(0, 6).map((s) => (
                    <div key={s.id} className="py-2 flex items-center justify-between gap-3 text-xs">
                      <div className="min-w-0">
                        <span className="font-medium text-[#E2E8F0]">{s.title}</span>
                        <span className="text-[#64748B] font-mono tabular-nums ml-2">
                          {s.dateKey} · {s.checkinCount}/{s.targetCheckins} ({(s.checkinCount * 0.25).toFixed(2)} ч)
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleDeleteSession(s.id)}
                        aria-label={`Удалить сессию ${s.title}`}
                        className="p-1 rounded text-[#94A3B8] hover:text-[#FCA5A5] transition-colors cursor-pointer shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>
        </div>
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

      {/* Tactile Onion-Skin Track with Visible Thumb */}
      <div className="relative py-2">
        <div className="relative h-2.5 bg-[#0B0F17] border border-[#1E293B] rounded-full overflow-visible pointer-events-none">
          <div
            className="h-full rounded-full transition-all duration-100"
            style={{ width: `${(value / 10) * 100}%`, backgroundColor: accentColor, opacity: 0.8 }}
          />
          {/* Visible Draggable Handle */}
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

      {/* Human-Friendly Semantic Anchor Buttons (5-8 meaningful labels instead of 11 raw digits) */}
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
                className={`px-2 py-0.5 text-[11px] rounded transition-colors cursor-pointer ${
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
  const w = 600;
  const h = 120;
  const padL = 28;
  const padR = 12;
  const padT = 10;
  const padB = 18;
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
