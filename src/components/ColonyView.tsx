import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Calendar,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Pause,
  Play,
  Radio,
  RotateCcw,
  StepForward,
  Upload,
} from 'lucide-react';
import {
  ACTION_META,
  ActionId,
  CalibratedDNA,
  MorningCapMode,
  PhysicsConfig,
  SimState,
  TICKS_PER_DAY,
} from '../sim/types';
import {
  computeMoodCeiling,
  computePracticeEaseFactor,
  computeRestedDailyWillCap,
  computeStability,
} from '../sim/lifeEnv';
import { describeMoodFrom100 } from '../sim/experiments';
import {
  RealDayIndexRow,
  RealDayRecord,
  reconstructRealDayStateAtSlot,
  RollingRealHistorySummary,
  shiftDateKey,
  slotIndexToHm,
} from '../sim/realDays';
import { ColonyCanvas } from './ColonyCanvas';

export type BrainPresetId = 'novice' | 'intermediate' | 'master' | 'custom' | 'heroic';
export type ColonyMode = 'sim' | 'real';

export interface SimDaySnapshotEntry {
  day: number;
  snapshots: (SimState | null)[]; // 0..95
}

interface ColonyViewProps {
  colonyMode: ColonyMode;
  onChangeColonyMode: (mode: ColonyMode) => void;
  // Simulation props
  state: SimState;
  simHistoryDays: SimDaySnapshotEntry[];
  config: PhysicsConfig;
  dna: CalibratedDNA;
  isPlaying: boolean;
  speed: 1 | 10 | 60;
  selectedBrain: BrainPresetId;
  hasCustomModel: boolean;
  activeModelName: string;
  onTogglePlay: () => void;
  onPausePlay: () => void;
  onChangeSpeed: (s: 1 | 10 | 60) => void;
  onStepOnce: () => void;
  onResetSim: () => void;
  onSelectBrain: (id: BrainPresetId) => void;
  onUpdateConfig: (patch: Partial<PhysicsConfig>) => void;
  onUploadCsv?: (csvText: string, fileName: string) => void;
  // Real-day props
  todayDateKey: string;
  liveNowMs?: number;
  realDayRecord: RealDayRecord;
  realDaysList: RealDayIndexRow[];
  rollingHistory: RollingRealHistorySummary;
  onSelectRealDate: (dateKey: string) => Promise<void> | void;
  onOpenQuestsTab: () => void;
}

function MeterRow({
  label,
  value,
  max = 100,
  valueText,
  barColor,
  statusText,
  ticks,
}: {
  label: string;
  value: number;
  max?: number;
  valueText?: string;
  barColor: string;
  statusText?: string;
  ticks?: { pct: number; label: string; color: string }[];
}) {
  const pct = Math.max(0, Math.min(100, (value / Math.max(0.01, max)) * 100));
  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="text-[#CBD5E1] font-medium truncate">{label}</span>
        <div className="flex items-baseline gap-1.5 font-mono tabular-nums shrink-0">
          {statusText && (
            <>
              <span className="text-[11px] text-[#94A3B8]">{statusText}</span>
              <span aria-hidden="true" className="text-[#475569]">·</span>
            </>
          )}
          <span className="text-[#F8FAFC] font-semibold">
            {valueText ?? `${Math.round(value)}%`}
          </span>
        </div>
      </div>
      <div className="relative h-2 bg-[#1A2333] rounded-sm overflow-visible">
        <div
          className="h-full rounded-sm transition-all duration-150"
          style={{ width: `${pct}%`, backgroundColor: barColor }}
        />
        {ticks?.map((t) => (
          <div
            key={t.label}
            title={t.label}
            className="absolute top-[-3px] bottom-[-3px] w-[2px]"
            style={{ left: `${t.pct}%`, backgroundColor: t.color }}
          />
        ))}
      </div>
    </div>
  );
}

function getCurrentWallClockSlot(now: Date = new Date()): { slot: number; hm: string } {
  const mins = now.getHours() * 60 + now.getMinutes();
  const slot = Math.max(0, Math.min(TICKS_PER_DAY - 1, Math.floor(mins / 15)));
  const hm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  return { slot, hm };
}

export const ColonyView: React.FC<ColonyViewProps> = ({
  colonyMode,
  onChangeColonyMode,
  state,
  simHistoryDays,
  config,
  dna,
  isPlaying,
  speed,
  selectedBrain,
  hasCustomModel,
  activeModelName,
  onTogglePlay,
  onPausePlay,
  onChangeSpeed,
  onStepOnce,
  onResetSim,
  onSelectBrain,
  onUpdateConfig,
  onUploadCsv,
  todayDateKey,
  liveNowMs,
  realDayRecord,
  realDaysList,
  rollingHistory,
  onSelectRealDate,
  onOpenQuestsTab,
}) => {
  const [showTraits, setShowTraits] = useState<boolean>(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Live wall-clock refresh for "Мой реальный день"
  const [wallClock, setWallClock] = useState<{ slot: number; hm: string }>(() =>
    getCurrentWallClockSlot(liveNowMs !== undefined ? new Date(liveNowMs) : new Date())
  );
  useEffect(() => {
    if (liveNowMs !== undefined) {
      setWallClock(getCurrentWallClockSlot(new Date(liveNowMs)));
    }
  }, [liveNowMs]);
  useEffect(() => {
    const id = window.setInterval(() => setWallClock(getCurrentWallClockSlot()), 5_000);
    return () => window.clearInterval(id);
  }, []);

  // Real-day scrubber state: tracks live wall-clock on today unless user scrubs slider or rolls back date
  const [isRealLiveFollow, setIsRealLiveFollow] = useState<boolean>(true);
  const [realScrubSlot, setRealScrubSlot] = useState<number>(() => wallClock.slot);

  useEffect(() => {
    if (realDayRecord.dateKey === todayDateKey && isRealLiveFollow) {
      setRealScrubSlot(wallClock.slot);
    }
  }, [realDayRecord.dateKey, todayDateKey, isRealLiveFollow, wallClock.slot]);

  // Simulation day rollback & 96-slot scrubber state (null = live simulation head)
  const [simScrubDay, setSimScrubDay] = useState<number | null>(null);
  const [simScrubSlot, setSimScrubSlot] = useState<number | null>(null);

  // Return sim to live head if user presses Play or Reset
  useEffect(() => {
    if (isPlaying) {
      setSimScrubDay(null);
      setSimScrubSlot(null);
    }
  }, [isPlaying]);

  const activeSimDayNum = simScrubDay ?? state.day;
  const activeSimHistoryEntry = useMemo(
    () => simHistoryDays.find((d) => d.day === activeSimDayNum) ?? null,
    [simHistoryDays, activeSimDayNum]
  );

  const displayedSimState: SimState = useMemo(() => {
    if (simScrubDay === null && simScrubSlot === null) return state;
    const entry = simHistoryDays.find((d) => d.day === (simScrubDay ?? state.day));
    if (!entry) return state;
    const targetSlot = simScrubSlot ?? state.tickInDay;
    if (entry.snapshots[targetSlot]) return entry.snapshots[targetSlot]!;
    // Find nearest recorded snapshot in that day
    for (let offset = 1; offset < TICKS_PER_DAY; offset++) {
      if (targetSlot - offset >= 0 && entry.snapshots[targetSlot - offset]) {
        return entry.snapshots[targetSlot - offset]!;
      }
      if (targetSlot + offset < TICKS_PER_DAY && entry.snapshots[targetSlot + offset]) {
        return entry.snapshots[targetSlot + offset]!;
      }
    }
    return state;
  }, [state, simHistoryDays, simScrubDay, simScrubSlot]);

  // Reconstruct real-day state at the scrubbed (or live) 15-min slot
  const effectiveRealSlot =
    realDayRecord.dateKey === todayDateKey && isRealLiveFollow ? wallClock.slot : realScrubSlot;

  const realSnapshot = useMemo(
    () =>
      reconstructRealDayStateAtSlot(
        realDayRecord,
        effectiveRealSlot,
        config,
        dna,
        rollingHistory
      ),
    [realDayRecord, effectiveRealSlot, config, dna, rollingHistory]
  );

  const viewState = colonyMode === 'real' ? realSnapshot.state : displayedSimState;
  const currentScrubSlot = colonyMode === 'real' ? effectiveRealSlot : viewState.tickInDay;

  const handleScrubSliderChange = (nextSlot: number) => {
    const clamped = Math.max(0, Math.min(TICKS_PER_DAY - 1, nextSlot));
    if (colonyMode === 'real') {
      setIsRealLiveFollow(false);
      setRealScrubSlot(clamped);
    } else {
      if (isPlaying) onPausePlay();
      if (simScrubDay === null) setSimScrubDay(state.day);
      setSimScrubSlot(clamped);
    }
  };

  const handleStepSimDayRollback = (delta: number) => {
    if (simHistoryDays.length === 0) return;
    if (isPlaying) onPausePlay();
    const availableDays = simHistoryDays.map((d) => d.day).sort((a, b) => a - b);
    const curDay = simScrubDay ?? state.day;
    const idx = availableDays.indexOf(curDay);
    const nextIdx = idx === -1 ? availableDays.length - 1 : Math.max(0, Math.min(availableDays.length - 1, idx + delta));
    const chosenDay = availableDays[nextIdx];
    setSimScrubDay(chosenDay);
    const dayEntry = simHistoryDays.find((d) => d.day === chosenDay);
    if (dayEntry) {
      let lastNonNull = 0;
      for (let i = TICKS_PER_DAY - 1; i >= 0; i--) {
        if (dayEntry.snapshots[i]) {
          lastNonNull = i;
          break;
        }
      }
      setSimScrubSlot(lastNonNull);
    }
  };

  const handleSelectRealDateAndSync = (dateKey: string) => {
    if (dateKey === todayDateKey) {
      setIsRealLiveFollow(true);
      setRealScrubSlot(wallClock.slot);
    } else {
      setIsRealLiveFollow(false);
      setRealScrubSlot(56); // 14:00 afternoon default on past days
    }
    void onSelectRealDate(dateKey);
  };

  const { stability, minorThreshold, majorThreshold, extremeThreshold } = computeStability(viewState);
  const stabilityState =
    viewState.breakType !== 'NONE'
      ? { label: `Срыв · ${viewState.breakType}`, color: '#EF4444' }
      : stability < majorThreshold
        ? { label: 'Крит. риск', color: '#EF4444' }
        : stability < minorThreshold
          ? { label: 'Риск срыва', color: '#F59E0B' }
          : { label: 'Норма', color: '#10B981' };

  const restedMorningCap = computeRestedDailyWillCap(viewState.habit, config, viewState.dopamineHabit);
  const capMode: MorningCapMode = config.morningCapMode ?? 'auto_db';
  const morningCapPctOfNorm = Math.round((viewState.dailyWillCap / Math.max(1, restedMorningCap)) * 100);
  const subjectiveBorg10 = Math.max(0, Math.min(10, (viewState.dailyWill / Math.max(1, restedMorningCap)) * 10));

  const moodCeiling = computeMoodCeiling(
    viewState.habit,
    viewState.dopamineHabit,
    viewState.totalPracticeHours,
    config.goalHours
  );
  const moodInfo = describeMoodFrom100(viewState.mood);
  const practiceEase = computePracticeEaseFactor(viewState.habit, config);
  const habitPctPrecise = `${(viewState.habit * 100).toFixed(2)}%`;

  const brainOptions: { id: BrainPresetId; label: string }[] = [
    { id: 'master', label: '206 лет: Мастер' },
    { id: 'intermediate', label: 'Эпоха 30' },
    { id: 'novice', label: 'Эпоха 1: Нуб' },
    ...(hasCustomModel ? [{ id: 'custom' as const, label: 'Твоя PPO' }] : []),
    { id: 'heroic', label: 'Штурм 4ч' },
  ];

  const activeActionMeta = ACTION_META[viewState.lastAction] ?? ACTION_META[ActionId.CLEAN_REST];
  const yesterdayKey = useMemo(() => shiftDateKey(todayDateKey, -1), [todayDateKey]);

  const canvasClockLabel =
    colonyMode === 'real'
      ? `${realDayRecord.dateKey} · ${
          realDayRecord.dateKey === todayDateKey && isRealLiveFollow
            ? `${wallClock.hm} (сейчас)`
            : realSnapshot.slotTimeHm
        }`
      : simScrubDay !== null || simScrubSlot !== null
        ? `День ${viewState.day} · ${slotIndexToHm(viewState.tickInDay)} (просмотр)`
        : undefined;

  const canvasBannerLabel =
    colonyMode === 'real'
      ? realSnapshot.slotEntry
        ? `${realSnapshot.slotTimeHm} · ${ACTION_META[realSnapshot.slotEntry.actionId].labelRu}`
        : `${realSnapshot.slotTimeHm} · слот не заполнен`
      : undefined;

  const handleCsvChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !onUploadCsv) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        onUploadCsv(reader.result, file.name);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const minRecordedSimDay = simHistoryDays.length > 0 ? simHistoryDays[0].day : state.day;
  const maxRecordedSimDay = simHistoryDays.length > 0 ? simHistoryDays[simHistoryDays.length - 1].day : state.day;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
      {/* Left 8 Columns: 2-Mode Toolbar + 2D Room + Interactive 96-Slot Scrubber + Daily Quotas */}
      <div className="lg:col-span-8 space-y-4">
        {/* Workspace Toolbar: 2-Mode Switch ("Симуляция ИИ" | "Мой реальный день") + Contextual Controls */}
        <div className="bg-[#131A26] border border-[#232E42] rounded-lg px-3.5 py-2.5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            {/* 2-Mode Colony Switch */}
            <div
              role="group"
              aria-label="Режим отображения колонии"
              className="inline-flex items-center gap-1 bg-[#0B0F17] p-1 rounded-md border border-[#1E293B]"
            >
              <button
                type="button"
                data-testid="colony-mode-sim"
                onClick={() => onChangeColonyMode('sim')}
                className={`px-3 py-1.5 text-xs font-semibold rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  colonyMode === 'sim'
                    ? 'bg-[#38BDF8] text-[#0B0F17]'
                    : 'text-[#94A3B8] hover:text-white'
                }`}
              >
                Симуляция ИИ
              </button>
              <button
                type="button"
                data-testid="colony-mode-real"
                onClick={() => onChangeColonyMode('real')}
                className={`px-3 py-1.5 text-xs font-semibold rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  colonyMode === 'real'
                    ? 'bg-[#10B981] text-[#0B0F17]'
                    : 'text-[#94A3B8] hover:text-white'
                }`}
              >
                Мой реальный день · {wallClock.hm}
              </button>
            </div>

            {colonyMode === 'sim' ? (
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {/* Simulation Day Rollback */}
                <div className="inline-flex items-center gap-1 bg-[#0B0F17] px-1.5 py-1 rounded-md border border-[#1E293B] text-xs font-mono tabular-nums">
                  <button
                    type="button"
                    aria-label="Откатить на предыдущий день симуляции"
                    disabled={activeSimDayNum <= minRecordedSimDay}
                    onClick={() => handleStepSimDayRollback(-1)}
                    className="p-0.5 text-[#CBD5E1] hover:text-white disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                  </button>
                  <span className="px-1 text-[#E2E8F0] whitespace-nowrap">День {viewState.day}</span>
                  <button
                    type="button"
                    aria-label="Следующий день симуляции"
                    disabled={activeSimDayNum >= maxRecordedSimDay}
                    onClick={() => handleStepSimDayRollback(1)}
                    className="p-0.5 text-[#CBD5E1] hover:text-white disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
                  >
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>

                <button
                  type="button"
                  onClick={onTogglePlay}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-md bg-[#38BDF8] text-[#0B0F17] hover:bg-[#7DD3FC] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                  {isPlaying ? 'Пауза' : 'Старт'}
                </button>

                <div className="flex items-center bg-[#0B0F17] p-0.5 rounded-md border border-[#1E293B]">
                  {([1, 10, 60] as const).map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => onChangeSpeed(s)}
                      className={`px-2 py-1 text-xs font-mono tabular-nums rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        speed === s ? 'bg-[#1E293B] text-[#38BDF8]' : 'text-[#94A3B8] hover:text-white'
                      }`}
                    >
                      {s}×
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={onStepOnce}
                  aria-label="Сделать один шаг 15 минут"
                  className="p-1.5 rounded-md border border-[#232E42] text-[#CBD5E1] hover:bg-[#1E293B] transition-colors cursor-pointer"
                >
                  <StepForward className="w-4 h-4" />
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setSimScrubDay(null);
                    setSimScrubSlot(null);
                    onResetSim();
                  }}
                  aria-label="Сбросить симуляцию"
                  className="p-1.5 rounded-md border border-[#232E42] text-[#CBD5E1] hover:bg-[#1E293B] transition-colors cursor-pointer"
                >
                  <RotateCcw className="w-4 h-4" />
                </button>
              </div>
            ) : (
              /* Real-Day Date Rollback & Live Clock Follow Controls */
              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  aria-label="Откатить на предыдущий реальный день"
                  onClick={() => handleSelectRealDateAndSync(shiftDateKey(realDayRecord.dateKey, -1))}
                  className="p-1.5 rounded-md bg-[#0B0F17] border border-[#232E42] text-[#CBD5E1] hover:text-white cursor-pointer"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>

                <div className="relative inline-flex items-center">
                  <Calendar className="w-3.5 h-3.5 text-[#10B981] absolute left-2.5 pointer-events-none" />
                  <input
                    type="date"
                    aria-label="Дата реального дня в Колонии"
                    value={realDayRecord.dateKey}
                    onChange={(e) => {
                      if (e.target.value) handleSelectRealDateAndSync(e.target.value);
                    }}
                    className="pl-8 pr-2 py-1 text-xs font-mono bg-[#0B0F17] border border-[#2A3B56] rounded-md text-[#F8FAFC] focus:outline-none focus:border-[#10B981]"
                  />
                </div>

                <button
                  type="button"
                  aria-label="Следующий реальный день"
                  onClick={() => handleSelectRealDateAndSync(shiftDateKey(realDayRecord.dateKey, 1))}
                  className="p-1.5 rounded-md bg-[#0B0F17] border border-[#232E42] text-[#CBD5E1] hover:text-white cursor-pointer"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>

                <button
                  type="button"
                  onClick={() => handleSelectRealDateAndSync(yesterdayKey)}
                  className={`px-2.5 py-1 text-xs rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    realDayRecord.dateKey === yesterdayKey
                      ? 'bg-[#1E293B] text-white ring-1 ring-[#10B981]'
                      : 'bg-[#0B0F17] text-[#94A3B8] hover:text-white'
                  }`}
                >
                  Вчера
                </button>

                <button
                  type="button"
                  onClick={() => {
                    void onSelectRealDate(todayDateKey);
                    setIsRealLiveFollow(true);
                    setRealScrubSlot(wallClock.slot);
                  }}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    realDayRecord.dateKey === todayDateKey && isRealLiveFollow
                      ? 'bg-[#064E3B] text-[#6EE7B7] ring-1 ring-[#10B981]'
                      : 'bg-[#0B0F17] text-[#94A3B8] hover:text-white'
                  }`}
                >
                  <Radio className="w-3 h-3" />
                  Сейчас ({wallClock.hm})
                </button>

                <button
                  type="button"
                  onClick={onOpenQuestsTab}
                  className="px-2.5 py-1 text-xs font-semibold rounded-md bg-[#172234] border border-[#2A3B56] text-[#38BDF8] hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Разметить слоты →
                </button>
              </div>
            )}
          </div>

          {/* Secondary Strip: Brain Presets (in Sim mode) OR Saved Days Quick Strip (in Real mode) */}
          {colonyMode === 'sim' ? (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#1E293B]">
              <div className="flex flex-wrap items-center gap-1">
                {brainOptions.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      setSimScrubDay(null);
                      setSimScrubSlot(null);
                      onSelectBrain(opt.id);
                    }}
                    className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      selectedBrain === opt.id
                        ? 'bg-[#1E293B] text-white ring-1 ring-[#38BDF8]/60'
                        : 'text-[#94A3B8] hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              {(simScrubDay !== null || simScrubSlot !== null) && (
                <button
                  type="button"
                  onClick={() => {
                    setSimScrubDay(null);
                    setSimScrubSlot(null);
                  }}
                  className="text-xs font-medium text-[#38BDF8] hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Вернуться к текущему шагу симуляции →
                </button>
              )}
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#1E293B] text-xs text-[#94A3B8]">
              <div className="flex flex-wrap items-center gap-2">
                <span>
                  Заполнено за <strong className="font-mono text-[#F8FAFC]">{realDayRecord.dateKey}</strong>:{' '}
                  <strong className="font-mono tabular-nums text-[#10B981]">
                    {realDayRecord.stats.loggedHours.toFixed(2)} / 24.0 ч ({realDayRecord.stats.coveragePct}%)
                  </strong>
                </span>
                {realDaysList.length > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>Быстрый откат:</span>
                    {realDaysList.slice(0, 5).map((d) => (
                      <button
                        key={d.dateKey}
                        type="button"
                        onClick={() => handleSelectRealDateAndSync(d.dateKey)}
                        className={`font-mono tabular-nums px-1.5 py-0.5 rounded transition-colors cursor-pointer ${
                          d.dateKey === realDayRecord.dateKey
                            ? 'bg-[#1E293B] text-[#6EE7B7]'
                            : 'bg-[#0B0F17] text-[#CBD5E1] hover:text-white'
                        }`}
                      >
                        {d.dateKey.slice(5)} ({d.stats.loggedHours.toFixed(1)}ч)
                      </button>
                    ))}
                  </>
                )}
              </div>
              {realDayRecord.wakeTimeHm && (
                <span className="font-mono tabular-nums">подъём {realDayRecord.wakeTimeHm}</span>
              )}
            </div>
          )}
        </div>

        {/* 2D RimWorld-inspired Colonist Room */}
        <ColonyCanvas
          state={viewState}
          goalHours={config.goalHours}
          activeModelName={colonyMode === 'real' ? 'Твой реальный день' : activeModelName}
          customClockLabel={canvasClockLabel}
          customBannerLabel={canvasBannerLabel}
        />

        {/* 24-Hour Schedule Strip (96 x 15-min ticks) WITH Interactive Scrubber Slider! */}
        <section className="bg-[#131A26] border border-[#232E42] rounded-lg p-4 space-y-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div className="space-y-0.5">
              <h2 className="text-sm font-semibold text-[#F8FAFC]">
                Расписание текущих суток (96 слотов × 15 мин)
              </h2>
              <p className="text-xs text-[#94A3B8]" data-testid="colony-schedule-status">
                {colonyMode === 'real' ? (
                  <>
                    <span className="font-mono tabular-nums text-[#E2E8F0] font-semibold">
                      {realSnapshot.slotTimeHm}
                    </span>
                    <span aria-hidden="true"> · </span>
                    <span>
                      {realSnapshot.slotEntry
                        ? `Записано: ${ACTION_META[realSnapshot.slotEntry.actionId].labelRu}`
                        : 'Слот ещё не размечен'}
                    </span>
                    <span aria-hidden="true"> · </span>
                    <span>
                      Размечено к этому часу:{' '}
                      <span className="font-mono tabular-nums text-[#E2E8F0]">
                        {realSnapshot.loggedUpToSlotHours.toFixed(2)} ч
                      </span>
                    </span>
                  </>
                ) : (
                  <>
                    <span className="font-mono tabular-nums text-[#E2E8F0] font-semibold">
                      {slotIndexToHm(viewState.tickInDay)}
                    </span>
                    <span aria-hidden="true"> · </span>
                    <span>Сейчас: {activeActionMeta.labelRu}</span>
                    <span aria-hidden="true"> · </span>
                    <span>
                      Срывов сегодня:{' '}
                      <span className="font-mono tabular-nums text-[#E2E8F0]">{viewState.breaksToday}</span>
                    </span>
                  </>
                )}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#94A3B8]">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-[#6366F1]" />Сон
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-[#10B981]" />Работа
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-[#38BDF8]" />Практика
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-[#0EA5E9]" />Пульс 10с/20с
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-[#F59E0B]" />Еда / быт
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-[#A78BFA]" />Отдых
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-[#D946EF]" />Дхьяна
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-[#EF4444]" />Срыв/YouTube
              </span>
            </div>
          </div>

          {/* 96-Slot Bar + Dedicated Scrubber Slider */}
          <div className="space-y-2">
            <div
              className="grid gap-[1px] h-8 bg-[#0B0F17] p-1 rounded border border-[#1E293B] select-none"
              style={{ gridTemplateColumns: `repeat(${TICKS_PER_DAY}, minmax(0, 1fr))` }}
            >
              {viewState.todaySchedule.map((act, idx) => {
                const color = act !== null ? ACTION_META[act].color : '#172030';
                const isBreakSlot = viewState.todayBreakFlags[idx];
                const isCurrent = idx === currentScrubSlot;
                const isWallNow =
                  colonyMode === 'real' && realDayRecord.dateKey === todayDateKey && idx === wallClock.slot;
                return (
                  <button
                    key={idx}
                    type="button"
                    aria-label={`Перейти к слоту ${slotIndexToHm(idx)}`}
                    onClick={() => handleScrubSliderChange(idx)}
                    title={`${slotIndexToHm(idx)} — ${act !== null ? ACTION_META[act].labelRu : 'не заполнено'}`}
                    className="h-full relative cursor-pointer p-0 border-0 focus:outline-none"
                    style={{
                      backgroundColor: color,
                      opacity: isCurrent ? 1 : act !== null ? 0.92 : 0.42,
                      outline: isCurrent
                        ? '2px solid #FFFFFF'
                        : isWallNow
                          ? '1px solid #10B981'
                          : 'none',
                      zIndex: isCurrent ? 10 : 1,
                    }}
                  >
                    {isBreakSlot && (
                      <span className="absolute bottom-0 left-0 right-0 h-[3px] bg-[#FCA5A5]" />
                    )}
                  </button>
                );
              })}
            </div>

            {/* Smooth Range Slider for Scrubbing the 96 Slots */}
            <div className="flex items-center gap-3 pt-0.5">
              <button
                type="button"
                aria-label="Слот назад (−15 мин)"
                onClick={() => handleScrubSliderChange(currentScrubSlot - 1)}
                className="px-2 py-0.5 text-xs font-mono rounded bg-[#0B0F17] border border-[#232E42] text-[#CBD5E1] hover:text-white cursor-pointer shrink-0"
              >
                −15м
              </button>

              <div className="flex-1 flex flex-col gap-1">
                <input
                  type="range"
                  min={0}
                  max={TICKS_PER_DAY - 1}
                  step={1}
                  aria-label="Прокрутка дня по 96 слотам (15 минут)"
                  data-testid="colony-96-scrubber"
                  value={currentScrubSlot}
                  onChange={(e) => handleScrubSliderChange(Number(e.target.value))}
                  className="w-full accent-[#38BDF8] cursor-pointer"
                />
                <div className="flex justify-between text-[10px] font-mono tabular-nums text-[#64748B]">
                  <span>00:00</span>
                  <span>04:00</span>
                  <span>08:00</span>
                  <span>12:00</span>
                  <span>16:00</span>
                  <span>20:00</span>
                  <span>24:00</span>
                </div>
              </div>

              <button
                type="button"
                aria-label="Слот вперёд (+15 мин)"
                onClick={() => handleScrubSliderChange(currentScrubSlot + 1)}
                className="px-2 py-0.5 text-xs font-mono rounded bg-[#0B0F17] border border-[#232E42] text-[#CBD5E1] hover:text-white cursor-pointer shrink-0"
              >
                +15м
              </button>
            </div>
          </div>
        </section>

        {/* Single-Elevation 4-Column Daily Quotas Strip */}
        <section className="bg-[#131A26] border border-[#232E42] rounded-lg grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-[#1E293B]">
          <div className="p-3.5">
            <div className="text-xs text-[#94A3B8]">
              {colonyMode === 'real' ? `Работа к ${realSnapshot.slotTimeHm}` : 'Работа сегодня'}
            </div>
            <div className="mt-1 flex items-baseline gap-1.5 font-mono tabular-nums">
              <span className="text-lg font-bold text-[#10B981]">{viewState.workTodayHours.toFixed(2)} ч</span>
              <span className="text-xs text-[#64748B]">/ {config.dailyWorkTargetHours.toFixed(1)} ч</span>
            </div>
            <div className="mt-1 text-[11px] text-[#94A3B8] font-mono tabular-nums">
              {colonyMode === 'real'
                ? `За день всего: ${realDayRecord.stats.workHours.toFixed(2)} ч`
                : `Тревога: ${Math.round(viewState.obligationDebt)}%`}
            </div>
          </div>

          <div className="p-3.5">
            <div className="text-xs text-[#94A3B8]">
              {colonyMode === 'real' ? `Практика к ${realSnapshot.slotTimeHm}` : 'Практика сегодня'}
            </div>
            <div className="mt-1 flex items-baseline gap-1.5 font-mono tabular-nums">
              <span className="text-lg font-bold text-[#38BDF8]">{viewState.practiceTodayHours.toFixed(2)} ч</span>
              <span className="text-xs text-[#64748B]">· {viewState.totalPracticeHours.toFixed(1)} ч</span>
            </div>
            <div className="mt-1 text-[11px] text-[#94A3B8] font-mono tabular-nums">
              {colonyMode === 'real'
                ? `${habitPctPrecise} · ×${practiceEase.toFixed(2)} · 7д ${rollingHistory.rollingPracticeHours7d.toFixed(1)}ч`
                : `Привычка: ${habitPctPrecise} · ×${practiceEase.toFixed(2)}`}
            </div>
          </div>

          <div className="p-3.5">
            <div className="text-xs text-[#94A3B8]">Еда и быт</div>
            <div className="mt-1 flex items-baseline gap-1.5 font-mono tabular-nums">
              <span className="text-lg font-bold text-[#F59E0B]">{viewState.choresTodayHours.toFixed(2)} ч</span>
              <span className="text-xs text-[#64748B]">/ {config.dailyChoresTargetHours.toFixed(2)} ч</span>
            </div>
            <div className="mt-1 text-[11px] text-[#94A3B8] font-mono tabular-nums">
              Приёмов: {viewState.mealsToday} · Сон:{' '}
              {colonyMode === 'real'
                ? `${realDayRecord.stats.sleepHours.toFixed(1)} ч`
                : `${viewState.sleepLastNightHours.toFixed(1)} ч`}
            </div>
          </div>

          <div className="p-3.5">
            <div className="text-xs text-[#94A3B8]">
              {colonyMode === 'real' ? 'Чистота и покрытие' : 'Стрик и щиты'}
            </div>
            <div className="mt-1 flex items-baseline gap-2 font-mono tabular-nums">
              {colonyMode === 'real' ? (
                <>
                  <span className="text-lg font-bold text-[#F8FAFC]">{realDayRecord.stats.coveragePct}%</span>
                  <span className="text-xs text-[#6EE7B7]">
                    7д чист.: {Math.round(rollingHistory.rollingCleanDayRatio7d * 100)}%
                  </span>
                </>
              ) : (
                <>
                  <span className="text-lg font-bold text-[#F8FAFC]">{viewState.streakDays} дн.</span>
                  <span className="text-xs text-[#38BDF8]">щиты {viewState.streakShields}/3</span>
                </>
              )}
            </div>
            <div className="mt-1 text-[11px] text-[#94A3B8] font-mono tabular-nums">
              {colonyMode === 'real'
                ? `Долг сна 7д: ${rollingHistory.rollingSleepDebtHours.toFixed(1)} ч`
                : `Рекорд: ${viewState.bestStreakDays} дн.`}
            </div>
          </div>
        </section>
      </div>

      {/* Right 4 Columns: Subjective / Auto-Calibrated Willpower Tank + State Meters + CSV Profile */}
      <aside className="lg:col-span-4 space-y-4">
        {/* Willpower Tank Hydraulics with Subjective / Auto-DB Mode Selector (No Forced 30% Cut!) */}
        <section className="bg-[#131A26] border border-[#232E42] rounded-lg p-4 space-y-3.5">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="text-sm font-semibold text-[#F8FAFC]">Баки силы воли</h2>
            <span className="text-xs font-mono tabular-nums text-[#94A3B8]">
              {colonyMode === 'real'
                ? `${subjectiveBorg10.toFixed(1)} / 10 (${Math.round(subjectiveBorg10 * 10)}%)`
                : `Овердрафт: ${viewState.overdraftToday.toFixed(1)}`}
            </span>
          </div>

          <MeterRow
            label="Малый суточный бак"
            value={viewState.dailyWill}
            max={Math.max(10, restedMorningCap)}
            valueText={
              colonyMode === 'real'
                ? `${subjectiveBorg10.toFixed(1)} / 10`
                : `${viewState.dailyWill.toFixed(1)} / ${Math.round(viewState.dailyWillCap)}`
            }
            barColor={viewState.dailyWill < 4 ? '#EF4444' : '#F59E0B'}
            statusText={
              colonyMode === 'real'
                ? realSnapshot.slotEntry?.dailyWillBorg !== null &&
                  realSnapshot.slotEntry?.dailyWillBorg !== undefined
                  ? 'Твой замер'
                  : 'От 100% базы'
                : capMode === 'sim_coma' && morningCapPctOfNorm < 85
                  ? `Вирт. кома ~${morningCapPctOfNorm}%`
                  : capMode === 'auto_db' && (config.autoMorningCapRatio ?? 1) < 0.96
                    ? `Авто ${Math.round((config.autoMorningCapRatio ?? 1) * 100)}%`
                    : 'Без урезки (100%)'
            }
          />

          {/* Mode Toggle to Remove Hardcoded 30% Clipping or Use Auto-DB Calculation */}
          <div className="space-y-1.5 pt-1 border-t border-[#1E293B]">
            <div className="flex items-center justify-between text-[11px] text-[#94A3B8]">
              <span>Режим утреннего потолка бака:</span>
              <span className="font-mono tabular-nums text-[#CBD5E1]">
                {capMode === 'auto_db'
                  ? `Авто (${Math.round((config.autoMorningCapRatio ?? 1) * 100)}%)`
                  : capMode === 'unclipped_100'
                    ? '100% без урезки'
                    : 'Вирт. кома'}
              </span>
            </div>
            <div className="grid grid-cols-3 gap-1 bg-[#0B0F17] p-1 rounded-md border border-[#1E293B]">
              {(
                [
                  { id: 'auto_db', label: 'Авто по базе' },
                  { id: 'unclipped_100', label: '100% чистый' },
                  { id: 'sim_coma', label: 'Вирт. кома' },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => onUpdateConfig({ morningCapMode: m.id })}
                  className={`py-1 px-1.5 text-[11px] font-medium rounded transition-colors whitespace-nowrap truncate cursor-pointer ${
                    capMode === m.id
                      ? 'bg-[#1E293B] text-white ring-1 ring-[#38BDF8]/60'
                      : 'text-[#94A3B8] hover:text-white'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
            <p className="text-[11px] text-[#64748B] leading-snug">
              Субъективная 30% урезка убрана: утром оцениваешь бак с нуля по 0–10, а «Авто по базе» сам считает реальный потолок по расходу на стандартных действиях.
            </p>
          </div>

          {colonyMode === 'sim' && (
            <MeterRow
              label="Большой резерв ЦНС (в симуляции)"
              value={viewState.macroWill}
              max={100}
              barColor={viewState.cnsComa ? '#EF4444' : viewState.macroWill < 40 ? '#F59E0B' : '#10B981'}
              statusText={viewState.cnsComa ? 'Истощён' : 'Стабилен'}
              ticks={[
                { pct: config.comaEnterThreshold, label: `Порог <${config.comaEnterThreshold}%`, color: '#EF4444' },
                { pct: config.comaExitThreshold, label: `Выход ≥${config.comaExitThreshold}%`, color: '#38BDF8' },
              ]}
            />
          )}
        </section>

        {/* Biological & Psychological Scales */}
        <section className="bg-[#131A26] border border-[#232E42] rounded-lg p-4 space-y-3.5">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="text-sm font-semibold text-[#F8FAFC]">Состояние и привычки</h2>
            <span className="text-xs font-mono font-semibold" style={{ color: stabilityState.color }}>
              {stabilityState.label}
            </span>
          </div>

          <MeterRow
            label="Псих. устойчивость"
            value={stability}
            max={100}
            barColor={stabilityState.color}
            ticks={[
              { pct: extremeThreshold, label: 'Тяжёлый срыв (12%)', color: '#DC2626' },
              { pct: majorThreshold, label: 'Срыв в YouTube (25%)', color: '#F97316' },
              { pct: minorThreshold, label: 'Малый срыв (42%)', color: '#FACC15' },
            ]}
          />

          <div className="pt-2.5 border-t border-[#1E293B] space-y-2.5">
            <MeterRow
              label="Бодрость"
              value={viewState.energy}
              barColor="#6366F1"
              statusText={
                viewState.lastAction === ActionId.SLEEP
                  ? 'Сон'
                  : `Без сна ${viewState.hoursAwake.toFixed(1)} ч`
              }
            />
            <MeterRow
              label="Сытость"
              value={viewState.satiety}
              max={100}
              barColor={viewState.satiety <= 20 ? '#EF4444' : viewState.satiety <= 50 ? '#F59E0B' : '#10B981'}
              statusText={
                viewState.digestionEnergyBuffer > 0.5
                  ? `Перевар. +${Math.round(viewState.digestionEnergyBuffer)}`
                  : viewState.satiety <= 20
                    ? 'Голоден'
                    : viewState.satiety > 50
                      ? 'Сыт (>50%)'
                      : 'Можно поесть'
              }
              ticks={[
                { pct: 20, label: 'Голод ≤20%', color: '#EF4444' },
                { pct: 50, label: 'Био-порог еды ≤50%', color: '#F59E0B' },
              ]}
            />
            <MeterRow
              label="Настроение"
              value={viewState.mood}
              max={100}
              barColor={moodInfo.color}
              statusText={`${moodInfo.borg.toFixed(1)}/10`}
              ticks={[
                { pct: 30, label: 'Злость/грусть <30%', color: '#EF4444' },
                {
                  pct: Math.min(99, Math.round(moodCeiling)),
                  label: `Потолок радости (${Math.round(moodCeiling)}%)`,
                  color: '#A78BFA',
                },
              ]}
            />
          </div>

          <div className="pt-2.5 border-t border-[#1E293B] space-y-2.5">
            <MeterRow
              label="Сопротивление / жжение"
              value={viewState.resistance}
              barColor={viewState.resistance > 65 ? '#EF4444' : '#F59E0B'}
            />
            <MeterRow
              label="Тяга к YouTube"
              value={viewState.craving}
              barColor={viewState.craving > 60 ? '#EF4444' : '#FB923C'}
            />
            <MeterRow
              label={`Привычка практики (${config.habitFullHours}ч)`}
              value={viewState.habit * 100}
              valueText={habitPctPrecise}
              barColor="#10B981"
              statusText={`Лёгкость ×${practiceEase.toFixed(2)}`}
              ticks={[
                { pct: 25, label: '25% (425 ч) — ×1.50 легче', color: '#38BDF8' },
                { pct: 50, label: '50% (850 ч) — ×2.00 легче', color: '#34D399' },
              ]}
            />
            <MeterRow
              label="Зависимость YouTube"
              value={viewState.dopamineHabit * 100}
              barColor={viewState.dopamineHabit > 0.45 ? '#EF4444' : viewState.dopamineHabit > 0.15 ? '#F59E0B' : '#10B981'}
              statusText={viewState.dopamineHabit <= 0.15 ? 'Снята' : viewState.dopamineHabit > 0.5 ? 'Детокс' : 'Спад'}
            />
          </div>
        </section>

        {/* Collapsible CSV Traits & Data Import */}
        <section className="bg-[#131A26] border border-[#232E42] rounded-lg overflow-hidden">
          <button
            type="button"
            onClick={() => setShowTraits((v) => !v)}
            className="w-full px-4 py-3 flex items-center justify-between text-left hover:bg-[#172030] transition-colors cursor-pointer"
          >
            <div>
              <h2 className="text-xs font-semibold text-[#F8FAFC]">Биология и черты из CSV</h2>
              <p className="text-[11px] text-[#94A3B8] font-mono tabular-nums mt-0.5">
                {dna.keptRows} записей · еда ~{dna.medianMealGapHours.toFixed(1)} ч · сон ~{dna.avgSleepHours.toFixed(1)} ч
              </p>
            </div>
            {showTraits ? (
              <ChevronUp className="w-4 h-4 text-[#94A3B8] shrink-0" />
            ) : (
              <ChevronDown className="w-4 h-4 text-[#94A3B8] shrink-0" />
            )}
          </button>

          {showTraits && (
            <div className="px-4 pb-4 pt-2 border-t border-[#1E293B] space-y-3">
              <ul className="divide-y divide-[#1E293B]">
                {dna.traits.map((t) => (
                  <li key={t.id} className="py-2 first:pt-0 last:pb-0">
                    <div className="flex items-baseline justify-between gap-2">
                      <span
                        className={`text-xs font-semibold ${
                          t.polarity === 'warning'
                            ? 'text-[#FCA5A5]'
                            : t.polarity === 'positive'
                              ? 'text-[#6EE7B7]'
                              : 'text-[#CBD5E1]'
                        }`}
                      >
                        {t.titleRu}
                      </span>
                      <span className="text-[10px] font-mono text-[#64748B] shrink-0">
                        {t.polarity === 'warning' ? 'Риск' : t.polarity === 'positive' ? 'Бонус' : 'Ритм'}
                      </span>
                    </div>
                    <p className="text-xs text-[#94A3B8] mt-0.5 leading-snug">{t.detailRu}</p>
                  </li>
                ))}
              </ul>

              {onUploadCsv && (
                <div className="pt-2 border-t border-[#1E293B]">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".csv,text/csv"
                    onChange={handleCsvChange}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-[#2A3B56] text-[#CBD5E1] hover:text-white hover:bg-[#1E293B] transition-colors cursor-pointer"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    Обновить CSV из Simple Time Tracker
                  </button>
                </div>
              )}
            </div>
          )}
        </section>
      </aside>
    </div>
  );
};
