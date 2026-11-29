import React, { useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Pause, Play, RotateCcw, StepForward, Upload } from 'lucide-react';
import {
  ACTION_META,
  ActionId,
  CalibratedDNA,
  PhysicsConfig,
  SimState,
  TICKS_PER_DAY,
} from '../sim/types';
import { computeMoodCeiling, computeRestedDailyWillCap, computeStability } from '../sim/lifeEnv';
import { describeMoodFrom100 } from '../sim/experiments';
import { ColonyCanvas } from './ColonyCanvas';

export type BrainPresetId = 'novice' | 'intermediate' | 'master' | 'custom' | 'heroic';

interface ColonyViewProps {
  state: SimState;
  config: PhysicsConfig;
  dna: CalibratedDNA;
  isPlaying: boolean;
  speed: 1 | 10 | 60;
  selectedBrain: BrainPresetId;
  hasCustomModel: boolean;
  activeModelName: string;
  onTogglePlay: () => void;
  onChangeSpeed: (s: 1 | 10 | 60) => void;
  onStepOnce: () => void;
  onResetSim: () => void;
  onSelectBrain: (id: BrainPresetId) => void;
  onUploadCsv?: (csvText: string, fileName: string) => void;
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
  const pct = Math.max(0, Math.min(100, (value / max) * 100));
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

export const ColonyView: React.FC<ColonyViewProps> = ({
  state,
  config,
  dna,
  isPlaying,
  speed,
  selectedBrain,
  hasCustomModel,
  activeModelName,
  onTogglePlay,
  onChangeSpeed,
  onStepOnce,
  onResetSim,
  onSelectBrain,
  onUploadCsv,
}) => {
  const [showTraits, setShowTraits] = useState<boolean>(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const { stability, minorThreshold, majorThreshold, extremeThreshold } = computeStability(state);
  const stabilityState =
    state.breakType !== 'NONE'
      ? { label: `Срыв · ${state.breakType}`, color: '#EF4444' }
      : stability < majorThreshold
        ? { label: 'Крит. риск', color: '#EF4444' }
        : stability < minorThreshold
          ? { label: 'Риск срыва', color: '#F59E0B' }
          : { label: 'Норма', color: '#10B981' };

  const macroStatus = state.cnsComa
    ? 'Кома ЦНС'
    : state.dailyWill <= 0.5
      ? 'Кредит ×2.2'
      : 'Стабилен';

  const restedMorningCap = computeRestedDailyWillCap(state.habit, config, state.dopamineHabit);
  const morningCapPctOfNorm = Math.round((state.dailyWillCap / Math.max(1, restedMorningCap)) * 100);
  const moodCeiling = computeMoodCeiling(
    state.habit,
    state.dopamineHabit,
    state.totalPracticeHours,
    config.goalHours
  );
  const moodInfo = describeMoodFrom100(state.mood);

  const brainOptions: { id: BrainPresetId; label: string }[] = [
    { id: 'master', label: '206 лет: Мастер' },
    { id: 'intermediate', label: 'Эпоха 30' },
    { id: 'novice', label: 'Эпоха 1: Нуб' },
    ...(hasCustomModel ? [{ id: 'custom' as const, label: 'Твоя PPO' }] : []),
    { id: 'heroic', label: 'Штурм 4ч' },
  ];

  const activeActionMeta = ACTION_META[state.lastAction] ?? ACTION_META[ActionId.CLEAN_REST];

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

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
      {/* Left 8 Columns: Playback Toolbar + 2D Room + 24h Schedule + Daily Quotas */}
      <div className="lg:col-span-8 space-y-4">
        {/* Brain Preset Switcher & Simulation Playback Controls */}
        <div className="bg-[#131A26] border border-[#232E42] rounded-lg px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1 bg-[#0B0F17] p-1 rounded-md border border-[#1E293B]">
            {brainOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onSelectBrain(opt.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  selectedBrain === opt.id
                    ? 'bg-[#1E293B] text-white'
                    : 'text-[#94A3B8] hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onTogglePlay}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold rounded-md bg-[#38BDF8] text-[#0B0F17] hover:bg-[#7DD3FC] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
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
                  className={`px-2.5 py-1 text-xs font-mono tabular-nums rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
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
              onClick={onResetSim}
              aria-label="Сбросить симуляцию"
              className="p-1.5 rounded-md border border-[#232E42] text-[#CBD5E1] hover:bg-[#1E293B] transition-colors cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* 2D RimWorld-inspired Colonist Room */}
        <ColonyCanvas state={state} goalHours={config.goalHours} activeModelName={activeModelName} />

        {/* 24-Hour Schedule Strip (96 x 15-min ticks) */}
        <section className="bg-[#131A26] border border-[#232E42] rounded-lg p-4 space-y-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div className="space-y-0.5">
              <h2 className="text-sm font-semibold text-[#F8FAFC]">
                Расписание текущих суток (96 слотов × 15 мин)
              </h2>
              <p className="text-xs text-[#94A3B8]">
                <span>Сейчас: {activeActionMeta.labelRu}</span>
                <span aria-hidden="true"> · </span>
                <span>
                  Срывов сегодня:{' '}
                  <span className="font-mono tabular-nums text-[#E2E8F0]">{state.breaksToday}</span>
                </span>
                <span aria-hidden="true"> · </span>
                <span>
                  Всего срывов:{' '}
                  <span className="font-mono tabular-nums text-[#E2E8F0]">{state.totalBreaks}</span>
                </span>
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
                <span className="w-2.5 h-2.5 rounded-xs bg-[#FBBF24]" />Пульс+еда
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-[#A78BFA]" />Отдых
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-[#EF4444]" />Срыв/YouTube
              </span>
            </div>
          </div>

          <div className="space-y-1">
            <div
              className="grid gap-[1px] h-7 bg-[#0B0F17] p-1 rounded border border-[#1E293B]"
              style={{ gridTemplateColumns: `repeat(${TICKS_PER_DAY}, minmax(0, 1fr))` }}
            >
              {state.todaySchedule.map((act, idx) => {
                const color = act !== null ? ACTION_META[act].color : '#172030';
                const isBreakSlot = state.todayBreakFlags[idx];
                const isCurrent = idx === state.tickInDay;
                return (
                  <div
                    key={idx}
                    title={`${String(Math.floor(idx / 4)).padStart(2, '0')}:${String((idx % 4) * 15).padStart(2, '0')} — ${act !== null ? ACTION_META[act].labelRu : 'впереди'}`}
                    className="h-full relative"
                    style={{
                      backgroundColor: color,
                      opacity: act !== null ? 0.95 : 0.4,
                      outline: isCurrent ? '1px solid #FFFFFF' : 'none',
                    }}
                  >
                    {isBreakSlot && (
                      <div className="absolute bottom-0 left-0 right-0 h-[3px] bg-[#FCA5A5]" />
                    )}
                  </div>
                );
              })}
            </div>
            <div className="flex justify-between text-[10px] font-mono tabular-nums text-[#64748B] px-1">
              <span>00:00</span>
              <span>04:00</span>
              <span>08:00</span>
              <span>12:00</span>
              <span>16:00</span>
              <span>20:00</span>
              <span>24:00</span>
            </div>
          </div>
        </section>

        {/* Single-Elevation 4-Column Daily Quotas Strip */}
        <section className="bg-[#131A26] border border-[#232E42] rounded-lg grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-[#1E293B]">
          <div className="p-3.5">
            <div className="text-xs text-[#94A3B8]">Работа сегодня</div>
            <div className="mt-1 flex items-baseline gap-1.5 font-mono tabular-nums">
              <span className="text-lg font-bold text-[#10B981]">{state.workTodayHours.toFixed(2)} ч</span>
              <span className="text-xs text-[#64748B]">/ {config.dailyWorkTargetHours.toFixed(1)} ч</span>
            </div>
            <div className="mt-1 text-[11px] text-[#94A3B8] font-mono tabular-nums">
              Тревога: {Math.round(state.obligationDebt)}%
            </div>
          </div>

          <div className="p-3.5">
            <div className="text-xs text-[#94A3B8]">Практика сегодня</div>
            <div className="mt-1 flex items-baseline gap-1.5 font-mono tabular-nums">
              <span className="text-lg font-bold text-[#38BDF8]">{state.practiceTodayHours.toFixed(2)} ч</span>
              <span className="text-xs text-[#64748B]">· {state.totalPracticeHours.toFixed(0)} ч</span>
            </div>
            <div className="mt-1 text-[11px] text-[#94A3B8] font-mono tabular-nums">
              Привычка: {Math.round(state.habit * 100)}%
            </div>
          </div>

          <div className="p-3.5">
            <div className="text-xs text-[#94A3B8]">Еда и быт</div>
            <div className="mt-1 flex items-baseline gap-1.5 font-mono tabular-nums">
              <span className="text-lg font-bold text-[#F59E0B]">{state.choresTodayHours.toFixed(2)} ч</span>
              <span className="text-xs text-[#64748B]">/ {config.dailyChoresTargetHours.toFixed(2)} ч</span>
            </div>
            <div className="mt-1 text-[11px] text-[#94A3B8] font-mono tabular-nums">
              Приёмов: {state.mealsToday} · Сон: {state.sleepLastNightHours.toFixed(1)} ч
            </div>
          </div>

          <div className="p-3.5">
            <div className="text-xs text-[#94A3B8]">Стрик и щиты</div>
            <div className="mt-1 flex items-baseline gap-2 font-mono tabular-nums">
              <span className="text-lg font-bold text-[#F8FAFC]">{state.streakDays} дн.</span>
              <span className="text-xs text-[#38BDF8]">щиты {state.streakShields}/3</span>
            </div>
            <div className="mt-1 text-[11px] text-[#94A3B8] font-mono tabular-nums">
              Рекорд: {state.bestStreakDays} дн.
            </div>
          </div>
        </section>
      </div>

      {/* Right 4 Columns: Dual Willpower Tanks + Clean Russian Meters + Collapsible CSV Profile */}
      <aside className="lg:col-span-4 space-y-4">
        {/* Dual Willpower Hydraulics */}
        <section className="bg-[#131A26] border border-[#232E42] rounded-lg p-4 space-y-3.5">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="text-sm font-semibold text-[#F8FAFC]">Два бака силы воли</h2>
            <span className="text-xs font-mono tabular-nums text-[#94A3B8]">
              Овердрафт: {state.overdraftToday.toFixed(1)}
            </span>
          </div>

          <MeterRow
            label="Малый суточный бак"
            value={state.dailyWill}
            max={Math.max(10, restedMorningCap)}
            valueText={`${state.dailyWill.toFixed(1)} / ${Math.round(state.dailyWillCap)}`}
            barColor={state.dailyWill < 4 ? '#EF4444' : state.cnsComa ? '#F97316' : '#F59E0B'}
            statusText={
              state.dailyWill < 4
                ? 'На парах'
                : morningCapPctOfNorm < 85
                  ? `Утро ~${morningCapPctOfNorm}%`
                  : 'Норма'
            }
            ticks={
              morningCapPctOfNorm < 96
                ? [
                    {
                      pct: Math.min(99, morningCapPctOfNorm),
                      label: `Потолок утра из-за большой воли (${morningCapPctOfNorm}% от нормы ${Math.round(restedMorningCap)})`,
                      color: '#38BDF8',
                    },
                  ]
                : undefined
            }
          />

          <MeterRow
            label="Большой резерв ЦНС"
            value={state.macroWill}
            max={100}
            barColor={state.cnsComa ? '#EF4444' : state.macroWill < 40 ? '#F59E0B' : '#10B981'}
            statusText={macroStatus}
            ticks={[
              { pct: config.comaEnterThreshold, label: `Кома <${config.comaEnterThreshold}%`, color: '#EF4444' },
              { pct: config.comaExitThreshold, label: `Выход ≥${config.comaExitThreshold}%`, color: '#38BDF8' },
            ]}
          />
          <div className="flex items-center justify-between text-[11px] text-[#64748B] font-mono tabular-nums">
            <span>Кома &lt;{config.comaEnterThreshold}%</span>
            <span>Норма бака: {Math.round(restedMorningCap)} ед.</span>
            <span>Выход ≥{config.comaExitThreshold}%</span>
          </div>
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
              value={state.energy}
              barColor="#6366F1"
              statusText={
                state.sleepCurrentBlockHours > 0
                  ? `Спит ${state.sleepCurrentBlockHours.toFixed(1)} ч`
                  : `Без сна ${state.hoursAwake.toFixed(1)} ч`
              }
            />
            <MeterRow
              label="Сытость"
              value={state.satiety}
              max={100}
              barColor={state.satiety <= 20 ? '#EF4444' : state.satiety <= 50 ? '#F59E0B' : '#10B981'}
              statusText={
                state.digestionEnergyBuffer > 0.5
                  ? `Перевар. +${Math.round(state.digestionEnergyBuffer)}`
                  : state.satiety <= 20
                    ? 'Голоден'
                    : state.satiety > 50
                      ? 'Сыт (>50%)'
                      : 'Можно поесть'
              }
              ticks={[
                { pct: 20, label: 'Голод ≤20% (принудительная еда)', color: '#EF4444' },
                { pct: 50, label: 'Био-порог еды ≤50% (выше есть нельзя)', color: '#F59E0B' },
              ]}
            />
            <MeterRow
              label="Настроение"
              value={state.mood}
              max={100}
              barColor={moodInfo.color}
              statusText={`${moodInfo.borg.toFixed(1)}/10`}
              ticks={[
                { pct: 30, label: 'Злость/грусть <30% (сброс через сон)', color: '#EF4444' },
                {
                  pct: Math.min(99, Math.round(moodCeiling)),
                  label: `Потолок радости сейчас (${Math.round(moodCeiling)}%)`,
                  color: '#A78BFA',
                },
              ]}
            />
          </div>

          <div className="pt-2.5 border-t border-[#1E293B] space-y-2.5">
            <MeterRow
              label="Сопротивление"
              value={state.resistance}
              barColor={state.resistance > 65 ? '#EF4444' : '#F59E0B'}
            />
            <MeterRow
              label="Тяга к YouTube"
              value={state.craving}
              barColor={state.craving > 60 ? '#EF4444' : '#FB923C'}
            />
            <MeterRow
              label="Привычка практики"
              value={state.habit * 100}
              barColor="#10B981"
            />
            <MeterRow
              label="Зависимость YouTube"
              value={state.dopamineHabit * 100}
              barColor={state.dopamineHabit > 0.45 ? '#EF4444' : state.dopamineHabit > 0.15 ? '#F59E0B' : '#10B981'}
              statusText={state.dopamineHabit <= 0.15 ? 'Снята' : state.dopamineHabit > 0.5 ? 'Детокс' : 'Спад'}
            />
            <MeterRow
              label="Свежесть 10с/20с"
              value={state.pulseFreshness * 100}
              barColor="#38BDF8"
              statusText={state.pulseWarmupTicks > 0 ? 'Разогрев' : undefined}
            />
            <MeterRow
              label="Выгорание"
              value={state.burnout}
              barColor={state.burnout >= 70 ? '#EF4444' : '#94A3B8'}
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
