import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Compass,
  Download,
  Flame,
  FolderOpen,
  Play,
  Pause,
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
  BORG_QUICK_VALUES,
  BURN_INTENSITY_ANCHORS,
  BorgAnchor,
  DAILY_CALIBRATION_QUESTS,
  DAILY_WILL_ANCHORS,
  DailyCalibrationQuest,
  calibratePhysicsFromCheckins,
  describeAnchor,
  describeMoodFrom100,
  ENERGY_ANCHORS,
  ExperimentCheckin,
  ExperimentSession,
  ExperimentsSummaryResponse,
  MOOD_BORG_ANCHORS,
  STRESS_ANCHORS,
  borgToPct,
} from '../sim/experiments';
import {
  computeDailyWillCap,
  computeRestedDailyWillCap,
  createInitialState,
  createRng,
  stepEnvironment,
} from '../sim/lifeEnv';
import { MaskablePPOAgent } from '../rl/ppo';

interface DailyQuestsViewProps {
  activeModel: SerializedModel;
  config: PhysicsConfig;
  dna: CalibratedDNA;
  onApplyCalibratedPhysics: (patch: Partial<PhysicsConfig>) => void;
  onRetrainWithCalibratedPhysics: (patch: Partial<PhysicsConfig>) => void;
}

const FIFTEEN_MIN_SEC = 15 * 60;
const WAKE_HOUR_STORAGE_KEY = 'chronos-twin-wake-hour-v1';
const QUICK_WAKE_HOURS = [7, 8, 9, 10, 11, 12, 13, 14] as const;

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

function loadSavedWakeHour(): number {
  try {
    const raw = window.localStorage.getItem(WAKE_HOUR_STORAGE_KEY);
    if (!raw) return 10;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 && n <= 23 ? n : 10;
  } catch {
    return 10;
  }
}

function computeHoursAwakeFromClock(wakeHour: number): number {
  const now = new Date();
  const nowHours = now.getHours() + now.getMinutes() / 60;
  const diff = (nowHours - wakeHour + 24) % 24;
  return Math.max(0, Math.min(22, Math.round(diff * 2) / 2));
}

export const DailyQuestsView: React.FC<DailyQuestsViewProps> = ({
  activeModel,
  config,
  dna,
  onApplyCalibratedPhysics,
  onRetrainWithCalibratedPhysics,
}) => {
  const [summary, setSummary] = useState<ExperimentsSummaryResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [apiError, setApiError] = useState<string | null>(null);
  const [saveFeedback, setSaveFeedback] = useState<string | null>(null);
  const [saving, setSaving] = useState<boolean>(false);

  // Active quest / session
  const [selectedQuestId, setSelectedQuestId] = useState<string>(DAILY_CALIBRATION_QUESTS[0].id);
  const [activeSession, setActiveSession] = useState<ExperimentSession | null>(null);

  // 15-minute EMA countdown timer
  const [secondsLeft, setSecondsLeft] = useState<number>(FIFTEEN_MIN_SEC);
  const [timerRunning, setTimerRunning] = useState<boolean>(false);

  // Wake time (set once per day -> auto-computes hours awake so no extra sleepiness slider is needed)
  const [wakeHour, setWakeHour] = useState<number>(() => loadSavedWakeHour());
  const [manualHoursAwake, setManualHoursAwake] = useState<number | null>(null);

  // Core 4 human-friendly Borg CR10 sliders (0–10, 0.5 increments)
  const [actualActionId, setActualActionId] = useState<ActionId>(ActionId.CLEAN_REST);
  const [energyBorg, setEnergyBorg] = useState<number>(6.0);
  const [dailyWillBorg, setDailyWillBorg] = useState<number>(3.0); // ~30% realistic morning tank in CNS Coma
  const [burnIntensityBorg, setBurnIntensityBorg] = useState<number>(4.5); // 0 = in flow, 10 = intense tank burn / YouTube urge
  const [moodBorg, setMoodBorg] = useState<number>(4.0); // Sad-neutral baseline

  // Collapsible precision overrides (hidden by default to keep 15-min check-ins effortless!)
  const [showAdvanced, setShowAdvanced] = useState<boolean>(false);
  const [customResistanceBorg, setCustomResistanceBorg] = useState<number | null>(null);
  const [customCravingBorg, setCustomCravingBorg] = useState<number | null>(null);
  const [macroWillKnown, setMacroWillKnown] = useState<boolean>(false); // Default: hard to feel directly
  const [macroWillBorg, setMacroWillBorg] = useState<number>(1.5);
  const [workDoneTodayHours, setWorkDoneTodayHours] = useState<number>(0);
  const [practiceDoneTodayHours, setPracticeDoneTodayHours] = useState<number>(0);
  const [note, setNote] = useState<string>('');

  const hoursAwake = useMemo(
    () => (manualHoursAwake !== null ? manualHoursAwake : computeHoursAwakeFromClock(wakeHour)),
    [manualHoursAwake, wakeHour]
  );

  // Auto-derive resistance & craving from burnIntensityBorg unless manually overridden
  const resistanceBorg = customResistanceBorg !== null ? customResistanceBorg : burnIntensityBorg;
  const cravingBorg =
    customCravingBorg !== null
      ? customCravingBorg
      : Math.min(10, Math.round((burnIntensityBorg * 0.85 + 1.0) * 2) / 2);

  const handleSelectWakeHour = (h: number) => {
    setWakeHour(h);
    setManualHoursAwake(null);
    try {
      window.localStorage.setItem(WAKE_HOUR_STORAGE_KEY, String(h));
    } catch {
      // Ignore storage errors
    }
  };

  const selectedQuest: DailyCalibrationQuest = useMemo(
    () => DAILY_CALIBRATION_QUESTS.find((q) => q.id === selectedQuestId) ?? DAILY_CALIBRATION_QUESTS[0],
    [selectedQuestId]
  );

  const loadSummary = useCallback(async () => {
    setLoading(true);
    setApiError(null);
    try {
      const res = await fetch('/api/experiments/summary');
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = (await res.json()) as ExperimentsSummaryResponse;
      setSummary(data);
    } catch {
      setApiError('Не удалось подключиться к локальному серверу сохранения (/api/experiments/summary).');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadSummary();
  }, [loadSummary]);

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

  // Live 206-Year Grandmaster PPO Advisor + 2-hour lookahead + Wake-Hours PFC vs Sleep Pressure diagnosis
  const agent = useMemo(() => MaskablePPOAgent.fromSerializedModel(activeModel), [activeModel]);
  const liveAdvisor = useMemo(() => {
    // Map hoursAwake onto the twin's circadian clock relative to preferredSleepStartHour:
    // ~15.5h awake aligns right at bedtime; ~5h awake aligns in the middle of the active day!
    const idealAwakeSpan = Math.max(13, 24 - dna.avgSleepHours);
    const virtualHour =
      ((Math.round(dna.preferredSleepStartHour - idealAwakeSpan + hoursAwake) % 24) + 24) % 24;

    const estMacro = macroWillKnown ? borgToPct(macroWillBorg) : 12;
    const st = createInitialState(config, {
      initialHabit: 0.08,
      initialDopamineHabit: dna.initialDopamineHabit,
      initialMacroWill: estMacro,
      initialMood: borgToPct(moodBorg),
      initialHoursAwake: hoursAwake,
      startHour: virtualHour,
    });

    const restedCap = computeRestedDailyWillCap(st.habit, config, st.dopamineHabit);
    st.dailyWillCap = computeDailyWillCap(
      st.habit,
      st.cnsComa,
      8.0,
      st.burnout,
      config,
      st.dopamineHabit,
      st.macroWill
    );
    st.energy = borgToPct(energyBorg);
    // Map Borg 0-10 small tank relative to a normal 100% rested tank (so 3.0 ≈ 30% of rested norm!)
    st.dailyWill = Math.min(st.dailyWillCap, (dailyWillBorg / 10) * restedCap);
    st.resistance = borgToPct(resistanceBorg);
    st.craving = borgToPct(cravingBorg);
    st.mood = borgToPct(moodBorg);
    st.workTodayHours = workDoneTodayHours;
    st.practiceTodayHours = practiceDoneTodayHours;
    st.lastAction = actualActionId;

    const ev = agent.evaluate(st, config, dna, createRng(77), true);

    // Smart sleep-pressure vs PFC-overheat disambiguation (from user's wake hours + energy!)
    const energyPct = borgToPct(energyBorg);
    let recommendedAction = ev.action;
    let sleepVsPfcBadge: { label: string; color: string } | null = null;
    let rationaleRu = '';

    const ranked = ev.probs
      .map((p, idx) => ({ actionId: idx as ActionId, prob: p, allowed: ev.mask[idx] }))
      .filter((x) => x.allowed)
      .sort((a, b) => b.prob - a.prob);

    if (energyPct <= 45 && hoursAwake >= 14.5) {
      recommendedAction = ActionId.SLEEP;
      sleepVsPfcBadge = { label: `ДАВЛЕНИЕ СНА (${hoursAwake}ч без сна)`, color: '#6366F1' };
      rationaleRu = `Бодрость ${energyPct}%, и ты без сна уже ${hoursAwake} ч — давление сна на пике. Однозначно в кровать на монолитный сон, иначе завтра малый бак урежется вдвое.`;
    } else if (energyPct <= 45 && hoursAwake < 11) {
      if (recommendedAction === ActionId.SLEEP) {
        recommendedAction = ActionId.CLEAN_REST;
      }
      sleepVsPfcBadge = { label: `ПЕРЕГРЕВ ПФК (${hoursAwake}ч без сна)`, color: '#A78BFA' };
      rationaleRu = `Бодрость ${energyPct}%, но ты без сна всего ${hoursAwake} ч — это не ночная сонливость, а перегрев ПФК. Сон сейчас собьёт режим: лучше 15 мин чистого отдыха (чай / статика) без YouTube.`;
    } else if (borgToPct(moodBorg) < 30) {
      rationaleRu = `Острая грусть или злость (${moodBorg.toFixed(1)}/10) — практика сейчас жжёт волю в ×1.7 раза быстрее. Оптимальный ход: сбросить состояние через сон или тихий отдых.`;
    } else if (burnIntensityBorg >= 7.0) {
      rationaleRu = `Жжение бака ${burnIntensityBorg.toFixed(1)}/10 — высокий риск срыва в YouTube и овердрафта ×2.2. Мастер советует снять перегрев сейчас, чтобы спасти большой резерв ЦНС.`;
    } else if (st.cnsComa && workDoneTodayHours < config.dailyWorkTargetHours - 0.1) {
      rationaleRu = `Режим выхода из комы ЦНС (малый бак ~${Math.round((st.dailyWillCap / Math.max(1, restedCap)) * 100)}% от нормы): закрывай ровно ${config.dailyWorkTargetHours}ч работы без штурмов, а остаток времени восстанавливайся.`;
    } else if (recommendedAction === ActionId.CHEAP_DOPAMINE) {
      rationaleRu = `Тяга на пределе — Мастер считает, что короткий контролируемый слот 15 мин выгоднее, чем многочасовой неконтролируемый срыв.`;
    } else if (recommendedAction === ActionId.PRACTICE_DEEP || recommendedAction === ActionId.PULSE_WORK) {
      rationaleRu = `Бак воли (${dailyWillBorg.toFixed(1)}/10) и низкое жжение (${burnIntensityBorg.toFixed(1)}/10) позволяют набить полезный слот практики без кредита в большой резерв.`;
    } else {
      rationaleRu = `Оценка критика V(s) = ${ev.value.toFixed(1)}: этот ход даёт максимум часов на дистанции 0 → 2000ч при твоих текущих баках.`;
    }

    // 2-hour lookahead (8 x 15m ticks) rolled forward with 206y PPO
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
      sleepVsPfcBadge,
      rationaleRu,
    };
  }, [
    agent,
    config,
    dna,
    hoursAwake,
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
  ]);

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
      setSaveFeedback(`Сессия создана в ${data.file}`);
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
      // Auto-increment today's work or practice hours by 0.25h when recording that slot
      if (actualActionId === ActionId.WORK_DEEP || actualActionId === ActionId.WORK_SHALLOW) {
        setWorkDoneTodayHours((w) => Math.min(12, Number((w + 0.25).toFixed(2))));
      } else if (actualActionId === ActionId.PRACTICE_DEEP || actualActionId === ActionId.PULSE_WORK) {
        setPracticeDoneTodayHours((p) => Math.min(12, Number((p + 0.25).toFixed(2))));
      }
      setNote('');
      setSecondsLeft(FIFTEEN_MIN_SEC);
      setSaveFeedback(
        `Чек-ин #${saved.session.checkinCount} сохранён в ${saved.savedTo} (${formatShortTime(saved.checkin.timestamp)})`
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
      setSaveFeedback('Сессия и её чек-ины удалены из data/experiments/.');
      await loadSummary();
    } catch (err) {
      setApiError(err instanceof Error ? err.message : 'Ошибка удаления.');
    }
  };

  const completedTodaySet = useMemo(
    () => new Set(summary?.completedQuestIdsToday ?? []),
    [summary?.completedQuestIdsToday]
  );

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

  return (
    <div className="space-y-5">
      {/* Header & Storage Banner */}
      <section className="bg-[#131A26] border border-[#232E42] rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-xl font-bold text-[#F8FAFC] flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-[#38BDF8]" />
              Дейлики калибровки и Живой Штурман (Borg CR10 · 4 ползунка)
            </h1>
            <p className="text-sm text-[#94A3B8]">
              Быстрая 15-минутная отметка по 4 главным шкалам с призрачными отметками прошлых чек-инов (Onion-Skin:{' '}
              <span className="font-mono text-[#E2E8F0]">−15м / −30м / −45м</span>). 206-летний Мастер PPO сразу
              рассчитывает лучший ход и пишет телеметрию в{' '}
              <span className="font-mono text-[#38BDF8]">data/experiments/</span> для переобучения.
            </p>
          </div>

          <a
            href="/api/experiments/export"
            download="chronos-experiments-export.json"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-md border border-[#334155] text-[#E2E8F0] hover:bg-[#1E293B] transition-colors whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            Скачать JSON-дамп
          </a>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-3 border-t border-[#1E293B]">
          <div className="bg-[#0B0F17] border border-[#1E293B] rounded p-3">
            <div className="text-[11px] text-[#94A3B8]">Дейликов сегодня</div>
            <div className="mt-0.5 text-lg font-bold font-mono tabular-nums text-[#10B981]">
              {summary?.completedQuestIdsToday.length ?? 0} / {DAILY_CALIBRATION_QUESTS.length}
            </div>
          </div>
          <div className="bg-[#0B0F17] border border-[#1E293B] rounded p-3">
            <div className="text-[11px] text-[#94A3B8]">Опыт за сегодня</div>
            <div className="mt-0.5 text-lg font-bold font-mono tabular-nums text-[#F59E0B]">
              +{summary?.totalXpToday ?? 0} XP
            </div>
          </div>
          <div className="bg-[#0B0F17] border border-[#1E293B] rounded p-3">
            <div className="text-[11px] text-[#94A3B8]">Всего 15-мин замеров</div>
            <div
              className="mt-0.5 text-lg font-bold font-mono tabular-nums text-[#38BDF8]"
              data-testid="total-checkins-count"
            >
              {summary?.totalCheckinsAllTime ?? 0}
            </div>
          </div>
          <div className="bg-[#0B0F17] border border-[#1E293B] rounded p-3">
            <div className="text-[11px] text-[#94A3B8] flex items-center gap-1">
              <FolderOpen className="w-3 h-3" /> Папка проекта
            </div>
            <div className="mt-0.5 text-xs font-mono text-[#E2E8F0] truncate">
              {summary?.storageDir ?? 'data/experiments/'}
            </div>
          </div>
        </div>

        {apiError && (
          <div
            role="alert"
            className="px-3.5 py-2.5 rounded bg-[#7F1D1D]/40 border border-[#EF4444] text-xs text-[#FCA5A5]"
          >
            {apiError}
          </div>
        )}
        {saveFeedback && (
          <div
            role="status"
            className="px-3.5 py-2.5 rounded bg-[#064E3B]/40 border border-[#10B981]/60 text-xs text-[#6EE7B7]"
          >
            {saveFeedback}
          </div>
        )}
      </section>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Left: Genshin-Style Daily Calibration Quests (5 columns) */}
        <section className="xl:col-span-5 space-y-3">
          <div className="flex items-baseline justify-between px-1">
            <h2 className="text-sm font-semibold text-[#F8FAFC]">Ежедневные квесты-эксперименты (2–5 ч)</h2>
            <span className="text-[11px] font-mono text-[#94A3B8]">{summary?.todayDateKey ?? 'сегодня'}</span>
          </div>

          <div className="space-y-3">
            {DAILY_CALIBRATION_QUESTS.map((q) => {
              const isSelected = q.id === selectedQuest.id;
              const isDoneToday = completedTodaySet.has(q.id);
              const activeForQuest = summary?.sessions.find(
                (s) => s.questId === q.id && s.dateKey === summary.todayDateKey
              );
              const progressCount = activeForQuest?.checkinCount ?? 0;

              return (
                <article
                  key={q.id}
                  className={`bg-[#131A26] border rounded-lg p-4 space-y-2.5 transition-colors ${
                    isSelected ? 'border-[#38BDF8]' : 'border-[#232E42]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2 text-[11px] font-mono">
                        <span className="text-[#38BDF8] font-semibold">{q.code}</span>
                        <span className="text-[#94A3B8]">
                          {q.durationHours} ч · {q.targetCheckins} чек-инов
                        </span>
                        <span className="text-[#F59E0B]">+{q.xpReward} XP</span>
                      </div>
                      <h3 className="text-sm font-semibold text-[#F8FAFC] flex items-center gap-1.5">
                        {isDoneToday && <CheckCircle2 className="w-4 h-4 text-[#10B981] shrink-0" />}
                        {q.titleRu}
                      </h3>
                    </div>
                    <span
                      className={`text-[10px] font-mono px-2 py-0.5 rounded shrink-0 ${
                        q.safeInComa
                          ? 'bg-[#064E3B]/50 text-[#6EE7B7] border border-[#10B981]/40'
                          : 'bg-[#7F1D1D]/40 text-[#FCA5A5] border border-[#EF4444]/40'
                      }`}
                    >
                      {q.safeInComa ? 'БЕЗОПАСНО В КОМЕ' : 'ПОСЛЕ КОМЫ'}
                    </span>
                  </div>

                  <p className="text-xs text-[#94A3B8]">{q.subtitleRu}</p>

                  <div className="text-[11px] text-[#CBD5E1] bg-[#0B0F17] border border-[#1E293B] rounded px-2.5 py-1.5">
                    Калибрует: <span className="text-[#94A3B8]">{q.calibratesWhatRu}</span>
                  </div>

                  <div className="flex items-center justify-between gap-3 pt-1">
                    <div className="text-[11px] font-mono tabular-nums text-[#94A3B8]">
                      Прогресс сегодня:{' '}
                      <span className="text-[#F8FAFC]">
                        {progressCount}/{q.targetCheckins}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleStartQuest(q)}
                      className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                        isSelected
                          ? 'bg-[#38BDF8] text-[#0B0F17] hover:bg-[#7DD3FC]'
                          : 'bg-[#1E293B] text-[#E2E8F0] hover:bg-[#334155]'
                      }`}
                    >
                      {activeForQuest ? 'Продолжить тест' : 'Начать тест'}
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        </section>

        {/* Right: Live 206y Grandmaster Advisor + Fast 4-Slider Onion-Skin Runner + Log (7 columns) */}
        <div className="xl:col-span-7 space-y-5">
          {/* Real-Time 206-Year Grandmaster Live Decision Card */}
          <section className="bg-[#131A26] border border-[#38BDF8]/40 rounded-lg p-5 space-y-3.5">
            <p className="text-xs text-[#94A3B8] italic leading-snug border-l-2 border-[#38BDF8]/60 pl-3">
              «Прожил эту временную петлю 206+ виртуальных лет, десятки тысяч раз сгорел, сорвался, выгорел, проверил
              миллионы комбинаций — и вернулся к тебе из будущего с готовым ответом, что именно нужно сделать в ближайшие
              15 минут.»
            </p>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1 min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
                  <span className="inline-flex items-center gap-1 text-[#38BDF8] font-semibold">
                    <Compass className="w-3.5 h-3.5" />
                    МАСТЕР PPO (206 ЛЕТ) В РЕАЛТАЙМЕ
                  </span>
                  <span className="text-[#64748B]">V(s) = {liveAdvisor.criticValue.toFixed(1)}</span>
                  {liveAdvisor.sleepVsPfcBadge && (
                    <span
                      className="px-1.5 py-0.5 rounded text-[10px] font-semibold"
                      style={{
                        backgroundColor: `${liveAdvisor.sleepVsPfcBadge.color}22`,
                        color: liveAdvisor.sleepVsPfcBadge.color,
                      }}
                    >
                      {liveAdvisor.sleepVsPfcBadge.label}
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-baseline gap-2.5">
                  <span
                    className="text-xl font-bold"
                    style={{ color: liveAdvisor.meta.color }}
                    data-testid="live-ai-recommendation"
                  >
                    {liveAdvisor.meta.labelRu}
                  </span>
                  <span className="text-xs font-mono tabular-nums text-[#94A3B8]">
                    уверенность {liveAdvisor.confidence}%
                  </span>
                </div>

                <p className="text-xs text-[#CBD5E1] leading-relaxed">{liveAdvisor.rationaleRu}</p>
              </div>

              <button
                type="button"
                onClick={() => setActualActionId(liveAdvisor.actionId)}
                className="px-3.5 py-2 text-xs font-semibold rounded-md bg-[#38BDF8] text-[#0B0F17] hover:bg-[#7DD3FC] transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                Иду делать это
              </button>
            </div>

            {/* Top-3 Probabilities + 2-Hour Lookahead Strip */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2.5 border-t border-[#1E293B]">
              <div className="space-y-1.5">
                <div className="text-[10px] font-mono uppercase tracking-wider text-[#64748B]">
                  Топ-3 варианта нейросети
                </div>
                <div className="space-y-1">
                  {liveAdvisor.top3.map((item) => {
                    const m = ACTION_META[item.actionId];
                    const pct = Math.round(item.prob * 100);
                    return (
                      <div key={item.actionId} className="flex items-center gap-2 text-[11px]">
                        <span className="w-28 truncate text-[#CBD5E1]">{m.shortRu}</span>
                        <div className="flex-1 h-1.5 bg-[#0B0F17] rounded-sm overflow-hidden">
                          <div
                            className="h-full rounded-sm transition-all duration-150"
                            style={{ width: `${Math.max(2, pct)}%`, backgroundColor: m.color }}
                          />
                        </div>
                        <span className="w-8 text-right font-mono tabular-nums text-[#94A3B8]">{pct}%</span>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="text-[10px] font-mono uppercase tracking-wider text-[#64748B]">
                  План на ближайшие 2 часа (8 × 15 мин)
                </div>
                <div className="grid grid-cols-8 gap-1">
                  {liveAdvisor.lookahead.map((act, idx) => {
                    const m = ACTION_META[act];
                    return (
                      <div
                        key={idx}
                        title={`+${(idx + 1) * 15}м: ${m.labelRu}`}
                        className="rounded border border-[#1E293B] bg-[#0B0F17] px-1 py-1.5 text-center space-y-1"
                      >
                        <div
                          className="h-1.5 rounded-xs mx-auto"
                          style={{ backgroundColor: m.color }}
                        />
                        <div className="text-[9px] font-mono text-[#94A3B8]">+{(idx + 1) * 15}</div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </section>

          {/* Fast 4-Slider Onion-Skin Check-In Form */}
          <form
            onSubmit={handleSubmitCheckin}
            className="bg-[#131A26] border border-[#232E42] rounded-lg p-5 space-y-4"
          >
            <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-[#1E293B]">
              <div className="space-y-1 flex-1 min-w-[220px]">
                <div className="text-[11px] font-mono text-[#38BDF8]">
                  АКТИВНЫЙ ТЕСТ · {selectedQuest.code}
                  {activeSession ? ` · Чек-ин ${activeSession.checkinCount}/${activeSession.targetCheckins}` : ''}
                </div>
                <h2 className="text-base font-bold text-[#F8FAFC]">{selectedQuest.titleRu}</h2>
                <ul className="text-xs text-[#94A3B8] space-y-0.5 list-disc list-inside">
                  {selectedQuest.protocolStepsRu.map((step, i) => (
                    <li key={i}>{step}</li>
                  ))}
                </ul>
              </div>

              {/* 15-Minute Countdown Timer */}
              <div className="bg-[#0B0F17] border border-[#1E293B] rounded-lg p-3 min-w-[165px] space-y-2">
                <div className="flex items-center justify-between text-[11px] text-[#94A3B8]">
                  <span className="inline-flex items-center gap-1">
                    <Clock className="w-3.5 h-3.5 text-[#38BDF8]" />
                    Таймер 15м
                  </span>
                  <span className="font-mono text-[#64748B]">EMA</span>
                </div>
                <div className="text-2xl font-bold font-mono tabular-nums text-[#F8FAFC] text-center">
                  {formatTimer(secondsLeft)}
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setTimerRunning((r) => !r)}
                    className="flex-1 inline-flex items-center justify-center gap-1 py-1 text-xs font-semibold rounded bg-[#1E293B] text-[#E2E8F0] hover:bg-[#334155] cursor-pointer"
                  >
                    {timerRunning ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                    {timerRunning ? 'Пауза' : 'Старт'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setTimerRunning(false);
                      setSecondsLeft(FIFTEEN_MIN_SEC);
                    }}
                    aria-label="Сбросить 15-минутный таймер"
                    className="p-1.5 rounded border border-[#232E42] text-[#94A3B8] hover:text-white cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>

            {/* 1-Tap Context Row: Wake Time (auto-calculates hours awake) + What did you do? */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 bg-[#0B0F17] border border-[#1E293B] rounded-lg p-3">
              <div className="space-y-1.5">
                <div className="flex items-baseline justify-between text-xs">
                  <span className="text-[#CBD5E1] font-medium">Во сколько встал сегодня?</span>
                  <span className="font-mono text-[11px] text-[#38BDF8]" data-testid="hours-awake-display">
                    без сна: {hoursAwake} ч
                  </span>
                </div>
                <div className="flex flex-wrap gap-1">
                  {QUICK_WAKE_HOURS.map((h) => {
                    const active = manualHoursAwake === null && wakeHour === h;
                    return (
                      <button
                        key={h}
                        type="button"
                        onClick={() => handleSelectWakeHour(h)}
                        className={`px-2 py-1 text-[11px] font-mono tabular-nums rounded border transition-colors cursor-pointer ${
                          active
                            ? 'border-[#38BDF8] bg-[#172234] text-white font-semibold'
                            : 'border-[#1E293B] bg-[#131A26] text-[#94A3B8] hover:text-white'
                        }`}
                      >
                        {String(h).padStart(2, '0')}:00
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="ema-actual-action" className="block text-xs font-medium text-[#CBD5E1]">
                  Что делал последние 15 мин?
                </label>
                <select
                  id="ema-actual-action"
                  value={actualActionId}
                  onChange={(e) => setActualActionId(Number(e.target.value) as ActionId)}
                  className="w-full bg-[#131A26] border border-[#232E42] rounded-md px-3 py-1.5 text-xs text-[#F8FAFC] focus:outline-none focus:border-[#38BDF8]"
                >
                  {Array.from({ length: NUM_ACTIONS }, (_, id) => (
                    <option key={id} value={id}>
                      {ACTION_META[id as ActionId].labelRu}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Onion-Skin Legend when past marks exist */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#94A3B8]">
              <span>4 главных ощущения (клик по цифре или ползунку):</span>
              <span className="font-mono text-[10px] text-[#64748B]">
                {onionHistory.hasHistory
                  ? 'Onion-Skin: белая метка = −15м · полупрозрачные = −30м / −45м'
                  : 'После 1-го чек-ина на шкалах появятся призрачные метки −15м / −30м'}
              </span>
            </div>

            {/* 4 Core Human-Friendly Borg CR10 Sliders with Onion-Skinning */}
            <div className="space-y-4">
              <BorgSliderField
                id="borg-energy"
                label={`1. Бодрость (без лишнего ползунка сна — ИИ сам учтёт ${hoursAwake}ч без сна)`}
                value={energyBorg}
                anchors={ENERGY_ANCHORS}
                accentColor="#6366F1"
                ghostMarks={onionHistory.energy}
                onChange={setEnergyBorg}
              />

              <BorgSliderField
                id="borg-daily-will"
                label="2. Малый бак воли на сегодня («сколько ещё потяну без тошноты»)"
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
                icon={<Flame className="w-3.5 h-3.5 text-[#F97316] shrink-0" />}
                onChange={setBurnIntensityBorg}
              />

              <BorgSliderField
                id="borg-mood"
                label={`4. Настроение (${moodInfo.labelRu})`}
                value={moodBorg}
                anchors={MOOD_BORG_ANCHORS}
                accentColor={moodInfo.color}
                ghostMarks={onionHistory.mood}
                onChange={setMoodBorg}
              />
            </div>

            {/* Collapsible Precision Overrides (Collapsed by default so 15-min check-in stays effortless) */}
            <div className="border border-[#1E293B] rounded-lg bg-[#0B0F17] overflow-hidden">
              <button
                type="button"
                onClick={() => setShowAdvanced((v) => !v)}
                className="w-full px-3.5 py-2.5 flex items-center justify-between text-xs text-[#94A3B8] hover:text-[#E2E8F0] transition-colors cursor-pointer"
              >
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <SlidersHorizontal className="w-3.5 h-3.5 text-[#38BDF8]" />
                  Точные параметры (по желанию: работа/практика сегодня, часы без сна, большой бак ЦНС)
                </span>
                {showAdvanced ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
              </button>

              {showAdvanced && (
                <div className="px-3.5 pb-4 pt-2 border-t border-[#1E293B] space-y-4">
                  {/* Today's hours + test wake hours */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px] text-[#94A3B8]">
                        <span>Работа сегодня</span>
                        <span className="font-mono text-[#10B981]">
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
                        <span className="font-mono text-[#38BDF8]">{practiceDoneTodayHours.toFixed(2)} ч</span>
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
                        <span>Тест: часов без сна</span>
                        <span className="font-mono text-[#6366F1]">{hoursAwake} ч</span>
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

                  {/* Optional Separate Resistance / Craving */}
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

                  {/* Optional Macro Willpower */}
                  <div className="space-y-2 pt-2 border-t border-[#1E293B]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-medium text-[#CBD5E1]">
                        Большой месячный резерв ЦНС
                      </span>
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

            {/* Optional short note + Save button */}
            <div className="space-y-3 pt-2 border-t border-[#1E293B]">
              <input
                id="ema-note"
                type="text"
                maxLength={500}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Короткая заметка (необязательно): «жгло на 30-й мин», «поспал — злость ушла»..."
                className="w-full bg-[#0B0F17] border border-[#232E42] rounded-md px-3 py-2 text-xs text-[#F8FAFC] placeholder:text-[#475569] focus:outline-none focus:border-[#38BDF8]"
              />

              <button
                type="submit"
                disabled={saving}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold rounded-md bg-[#38BDF8] text-[#0B0F17] hover:bg-[#7DD3FC] transition-colors cursor-pointer disabled:opacity-60"
              >
                <Save className="w-4 h-4" />
                {saving ? 'Сохраняю на диск...' : 'Записать 15-мин чек-ин в data/experiments/'}
              </button>
            </div>
          </form>

          {/* Closed-Loop Physics Calibration -> Retrain PPO */}
          <section className="bg-[#131A26] border border-[#232E42] rounded-lg p-4 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1">
                <h2 className="text-sm font-semibold text-[#F8FAFC]">
                  Замкнутый цикл: подгонка физики под твою ЦНС → переобучение PPO
                </h2>
                <p className="text-xs text-[#94A3B8]">
                  Чтобы двойник был версией именно тебя, а не ботом из выдуманной игры, прогони 15-минутные замеры
                  (практика / статика / YouTube) — симулятор сам вычислит твои реальные скорости расхода и восстановления.
                </p>
              </div>
              <span className="text-[11px] font-mono text-[#38BDF8] shrink-0">
                Пар замеров: {calibration.totalPairs}
              </span>
            </div>

            {calibration.findingsRu.length > 0 ? (
              <ul className="space-y-1 text-xs text-[#CBD5E1] bg-[#0B0F17] border border-[#1E293B] rounded p-3">
                {calibration.findingsRu.map((line, i) => (
                  <li key={i} className="leading-snug">
                    • {line}
                  </li>
                ))}
              </ul>
            ) : (
              <div className="text-xs text-[#64748B] bg-[#0B0F17] border border-[#1E293B] rounded p-3">
                Нужно минимум 2 чек-ина подряд в одной сессии (разница ≤ 45 мин), чтобы измерить реальные сдвиги твоей
                нервной системы.
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={Object.keys(calibration.suggestedPatch).length === 0}
                onClick={() => {
                  onApplyCalibratedPhysics(calibration.suggestedPatch);
                  setSaveFeedback('Физика симулятора обновлена по твоим реальным 15-мин замерам!');
                }}
                className="px-3 py-1.5 text-xs font-semibold rounded-md border border-[#334155] text-[#E2E8F0] hover:bg-[#1E293B] transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
              >
                Применить к физике
              </button>
              <button
                type="button"
                disabled={Object.keys(calibration.suggestedPatch).length === 0}
                onClick={() => onRetrainWithCalibratedPhysics(calibration.suggestedPatch)}
                className="px-3.5 py-1.5 text-xs font-semibold rounded-md bg-[#10B981] text-[#0B0F17] hover:bg-[#34D399] transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
              >
                Подогнать физику и дообучить PPO
              </button>
            </div>
          </section>

          {/* Mini SVG Trajectory + Saved Sessions & Check-Ins Log */}
          <section className="bg-[#131A26] border border-[#232E42] rounded-lg p-4 space-y-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-[#F8FAFC]">Журнал сохранённых замеров (data/experiments/)</h2>
                <p className="text-xs text-[#94A3B8]">
                  Файлы лежат на диске в <span className="font-mono text-[#CBD5E1]">data/experiments/checkins.jsonl</span>{' '}
                  и <span className="font-mono text-[#CBD5E1]">sessions/*.json</span> — переживают перезагрузку.
                </p>
              </div>
              {loading && <span className="text-[11px] font-mono text-[#94A3B8]">Загрузка...</span>}
            </div>

            {chartPoints.length >= 2 && (
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#94A3B8]">
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2.5 h-2.5 rounded-xs bg-[#F59E0B]" /> Малый бак
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2.5 h-2.5 rounded-xs bg-[#F97316]" /> Жжение бака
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

            {/* Saved Sessions */}
            {summary && summary.sessions.length > 0 ? (
              <div className="space-y-2">
                <div className="text-xs font-medium text-[#CBD5E1]">Сохранённые сессии ({summary.sessions.length})</div>
                <div className="divide-y divide-[#1E293B] border border-[#1E293B] rounded-md bg-[#0B0F17]">
                  {summary.sessions.slice(0, 8).map((s) => (
                    <div key={s.id} className="px-3 py-2 flex items-center justify-between gap-3 text-xs">
                      <div className="min-w-0">
                        <div className="font-medium text-[#F8FAFC] truncate">{s.title}</div>
                        <div className="text-[11px] font-mono text-[#94A3B8]">
                          {s.dateKey} · чек-инов: {s.checkinCount}/{s.targetCheckins} ·{' '}
                          {s.status === 'completed' ? 'выполнен' : 'в процессе'}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleDeleteSession(s.id)}
                        aria-label={`Удалить сессию ${s.title}`}
                        className="p-1.5 rounded text-[#94A3B8] hover:text-[#FCA5A5] hover:bg-[#7F1D1D]/30 transition-colors cursor-pointer shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              !loading && (
                <div className="text-xs text-[#64748B] bg-[#0B0F17] border border-[#1E293B] rounded p-3">
                  Пока нет сохранённых замеров. Выбери квест слева, сдвинь 4 ползунка и нажми «Записать 15-мин чек-ин» —
                  файл сразу появится в <span className="font-mono text-[#94A3B8]">data/experiments/</span>.
                </div>
              )
            )}

            {/* Recent Check-Ins Table */}
            {summary && summary.recentCheckins.length > 0 && (
              <div className="space-y-2">
                <div className="text-xs font-medium text-[#CBD5E1]">
                  Последние 15-минутные чек-ины ({summary.recentCheckins.length})
                </div>
                <div className="overflow-x-auto border border-[#1E293B] rounded-md bg-[#0B0F17]">
                  <table className="w-full text-[11px] text-left border-collapse">
                    <thead>
                      <tr className="border-b border-[#1E293B] text-[#94A3B8]">
                        <th className="py-2 px-2.5 font-medium">Время</th>
                        <th className="py-2 px-2 font-medium">Действие</th>
                        <th className="py-2 px-2 text-right font-medium">Бодр.</th>
                        <th className="py-2 px-2 text-right font-medium">Бак</th>
                        <th className="py-2 px-2 text-right font-medium">Жжен.</th>
                        <th className="py-2 px-2 text-right font-medium">Настр.</th>
                        <th className="py-2 px-2 font-medium">Совет ИИ</th>
                        <th className="py-2 px-2 font-medium">Заметка</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#1E293B] font-mono tabular-nums">
                      {summary.recentCheckins.slice(0, 12).map((c) => (
                        <tr key={c.id}>
                          <td className="py-1.5 px-2.5 text-[#94A3B8] whitespace-nowrap">
                            {formatShortTime(c.timestamp)}
                          </td>
                          <td className="py-1.5 px-2 font-sans text-[#E2E8F0] whitespace-nowrap">
                            {ACTION_META[c.actualActionId]?.shortRu ?? c.actualActionId}
                          </td>
                          <td className="py-1.5 px-2 text-right text-[#818CF8]">{c.energyBorg.toFixed(1)}</td>
                          <td className="py-1.5 px-2 text-right text-[#F59E0B]">{c.dailyWillBorg.toFixed(1)}</td>
                          <td className="py-1.5 px-2 text-right text-[#FB923C]">
                            {(c.burnIntensityBorg ?? c.resistanceBorg).toFixed(1)}
                          </td>
                          <td className="py-1.5 px-2 text-right text-[#38BDF8]">{c.moodBorg.toFixed(1)}</td>
                          <td className="py-1.5 px-2 font-sans text-[#94A3B8] whitespace-nowrap">
                            {c.aiRecommendedActionId !== null
                              ? ACTION_META[c.aiRecommendedActionId]?.shortRu
                              : '—'}
                          </td>
                          <td className="py-1.5 px-2 font-sans text-[#94A3B8] max-w-[160px] truncate">
                            {c.note || '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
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
  icon,
  compact = false,
  onChange,
}: {
  id: string;
  label: string;
  value: number;
  anchors: readonly BorgAnchor[];
  accentColor: string;
  ghostMarks?: GhostMark[];
  icon?: React.ReactNode;
  compact?: boolean;
  onChange: (val: number) => void;
}) {
  const prevMark = ghostMarks && ghostMarks.length > 0 ? ghostMarks[0] : null;
  const delta = prevMark !== null ? Number((value - prevMark.value).toFixed(1)) : null;

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
        <label htmlFor={id} className="text-[#E2E8F0] font-medium inline-flex items-center gap-1.5">
          {icon}
          {label}
        </label>
        <div className="flex items-baseline gap-2 font-mono tabular-nums">
          {delta !== null && (
            <span
              className={`text-[10px] px-1.5 py-0.5 rounded ${
                delta === 0
                  ? 'bg-[#1E293B] text-[#94A3B8]'
                  : delta > 0
                    ? 'bg-[#064E3B]/50 text-[#6EE7B7]'
                    : 'bg-[#7F1D1D]/40 text-[#FCA5A5]'
              }`}
              data-testid={`${id}-onion-delta`}
            >
              {delta === 0 ? 'как −15м' : `${delta > 0 ? '+' : ''}${delta.toFixed(1)} от −15м`}
            </span>
          )}
          <span className="text-[11px] text-[#94A3B8] hidden sm:inline">{describeAnchor(value, anchors)}</span>
          <span className="font-bold text-sm" style={{ color: accentColor }}>
            {value.toFixed(1)}
          </span>
        </div>
      </div>

      {/* Onion-Skin Track Container */}
      <div className="relative pt-1 pb-2">
        {/* Background track with Onion-Skin ghost markers (-15m, -30m, -45m) */}
        <div className="relative h-2 bg-[#0B0F17] border border-[#1E293B] rounded-full overflow-visible pointer-events-none">
          <div
            className="h-full rounded-full transition-all duration-100"
            style={{ width: `${(value / 10) * 100}%`, backgroundColor: accentColor, opacity: 0.75 }}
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

        {/* Native accessible range slider overlaid cleanly */}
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

      {/* 1-Tap Numeric Borg Buttons (0..10) */}
      {!compact && (
        <div className="grid grid-cols-11 gap-1 pt-0.5">
          {BORG_QUICK_VALUES.map((v) => {
            const active = Math.abs(value - v) < 0.01;
            const wasPrev = prevMark !== null && Math.abs(prevMark.value - v) < 0.26;
            return (
              <button
                key={v}
                type="button"
                onClick={() => onChange(v)}
                className={`py-0.5 text-[10px] font-mono tabular-nums rounded border transition-colors cursor-pointer relative ${
                  active
                    ? 'border-[#38BDF8] bg-[#172234] text-white font-semibold'
                    : wasPrev
                      ? 'border-[#64748B] bg-[#0B0F17] text-[#CBD5E1]'
                      : 'border-[#1E293B] bg-[#0B0F17] text-[#64748B] hover:text-[#CBD5E1]'
                }`}
              >
                {v}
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
  const h = 130;
  const padL = 28;
  const padR = 12;
  const padT = 10;
  const padB = 20;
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
