import React from 'react';
import { Play, Pause, StepForward, RotateCcw, Shield, Flame } from 'lucide-react';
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
}

function MeterRow({
  label,
  value,
  max = 100,
  unit = '%',
  barColor,
  statusText,
  ticks,
}: {
  label: string;
  value: number;
  max?: number;
  unit?: string;
  barColor: string;
  statusText?: string;
  ticks?: { pct: number; label: string; color: string }[];
}) {
  const pct = Math.max(0, Math.min(100, (value / max) * 100));
  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="text-[#CBD5E1] font-medium">{label}</span>
        <div className="flex items-baseline gap-2 font-mono tabular-nums">
          {statusText && <span className="text-[11px] text-[#94A3B8]">{statusText}</span>}
          <span className="text-[#F8FAFC] font-semibold">
            {unit === '%' ? `${Math.round(value)}%` : `${value.toFixed(1)} ${unit}`}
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
}) => {
  const { stability, minorThreshold, majorThreshold, extremeThreshold } = computeStability(state);
  const stabilityState =
    state.breakType !== 'NONE'
      ? { label: `СРЫВ · ${state.breakType}`, color: '#EF4444' }
      : stability < majorThreshold
        ? { label: 'КРИТ. РИСК', color: '#EF4444' }
        : stability < minorThreshold
          ? { label: 'РИСК СРЫВА', color: '#F59E0B' }
          : { label: 'НОРМА', color: '#10B981' };

  const macroStatus = state.cnsComa
    ? 'КОМА ЦНС (выход ≥45%)'
    : state.dailyWill <= 0.5
      ? 'КРЕДИТ ×2.2'
      : 'СТАБИЛЕН';

  const restedMorningCap = computeRestedDailyWillCap(state.habit, config, state.dopamineHabit);
  const morningCapPctOfNorm = Math.round((state.dailyWillCap / Math.max(1, restedMorningCap)) * 100);
  const moodCeiling = computeMoodCeiling(state.habit, state.dopamineHabit, state.totalPracticeHours, config.goalHours);
  const moodInfo = describeMoodFrom100(state.mood);

  const brainOptions: { id: BrainPresetId; label: string }[] = [
    { id: 'novice', label: 'Эпоха 1: Нуб' },
    { id: 'intermediate', label: 'Эпоха 30: Ученик' },
    { id: 'master', label: '206 лет: Гроссмейстер' },
    ...(hasCustomModel ? [{ id: 'custom' as const, label: 'Твоя PPO' }] : []),
    { id: 'heroic', label: 'Штурм 4ч (база)' },
  ];

  const activeActionMeta = ACTION_META[state.lastAction] ?? ACTION_META[ActionId.CLEAN_REST];

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
      {/* Left 65% Interactive Stage + Controls + 24h Schedule */}
      <div className="xl:col-span-8 space-y-4">
        {/* Brain Epoch Selector & Playback Bar */}
        <div className="bg-[#131A26] border border-[#232E42] rounded-lg p-3.5 flex flex-wrap items-center justify-between gap-3">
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

          <div className="flex items-center gap-2">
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
                  className={`px-2.5 py-1 text-xs font-mono tabular-nums rounded transition-colors cursor-pointer ${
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
        <div className="bg-[#131A26] border border-[#232E42] rounded-lg p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-[#F8FAFC]">Расписание текущих суток (96 слотов × 15 мин)</h2>
              <p className="text-xs text-[#94A3B8]">
                Сейчас: {activeActionMeta.labelRu} · Срывов сегодня: <span className="font-mono tabular-nums text-[#E2E8F0]">{state.breaksToday}</span> · Всего срывов: <span className="font-mono tabular-nums text-[#E2E8F0]">{state.totalBreaks}</span>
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
            <div className="grid grid-cols-96 gap-[1px] h-7 bg-[#0B0F17] p-1 rounded border border-[#1E293B]" style={{ gridTemplateColumns: `repeat(${TICKS_PER_DAY}, minmax(0, 1fr))` }}>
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
        </div>

        {/* Daily Quotas Summary Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="bg-[#131A26] border border-[#232E42] rounded-lg p-3.5">
            <div className="text-xs text-[#94A3B8]">Работа сегодня</div>
            <div className="mt-1 flex items-baseline gap-2 font-mono tabular-nums">
              <span className="text-lg font-bold text-[#10B981]">{state.workTodayHours.toFixed(2)} ч</span>
              <span className="text-xs text-[#64748B]">/ {config.dailyWorkTargetHours.toFixed(1)} ч</span>
            </div>
            <div className="mt-1 text-[11px] text-[#94A3B8]">
              Долг тревоги: {Math.round(state.obligationDebt)}%
            </div>
          </div>

          <div className="bg-[#131A26] border border-[#232E42] rounded-lg p-3.5">
            <div className="text-xs text-[#94A3B8]">Практика сегодня</div>
            <div className="mt-1 flex items-baseline gap-2 font-mono tabular-nums">
              <span className="text-lg font-bold text-[#38BDF8]">{state.practiceTodayHours.toFixed(2)} ч</span>
              <span className="text-xs text-[#64748B]">всего {state.totalPracticeHours.toFixed(0)} ч</span>
            </div>
            <div className="mt-1 text-[11px] text-[#94A3B8]">
              Привычка: {Math.round(state.habit * 100)}%
            </div>
          </div>

          <div className="bg-[#131A26] border border-[#232E42] rounded-lg p-3.5">
            <div className="text-xs text-[#94A3B8]">Быт / еда / магазин</div>
            <div className="mt-1 flex items-baseline gap-2 font-mono tabular-nums">
              <span className="text-lg font-bold text-[#F59E0B]">{state.choresTodayHours.toFixed(2)} ч</span>
              <span className="text-xs text-[#64748B]">/ {config.dailyChoresTargetHours.toFixed(2)} ч</span>
            </div>
            <div className="mt-1 text-[11px] text-[#94A3B8]">
              Приёмов пищи: {state.mealsToday} · Сон: {state.sleepLastNightHours.toFixed(1)} ч
            </div>
          </div>

          <div className="bg-[#131A26] border border-[#232E42] rounded-lg p-3.5">
            <div className="text-xs text-[#94A3B8]">Стрик и Щиты</div>
            <div className="mt-1 flex items-baseline gap-3 font-mono tabular-nums">
              <span className="text-lg font-bold text-[#F8FAFC] inline-flex items-center gap-1">
                <Flame className="w-4 h-4 text-[#F59E0B]" />
                {state.streakDays} дн.
              </span>
              <span className="text-xs text-[#38BDF8] inline-flex items-center gap-1">
                <Shield className="w-3.5 h-3.5" />
                {state.streakShields}/3
              </span>
            </div>
            <div className="mt-1 text-[11px] text-[#94A3B8]">
              Рекорд: {state.bestStreakDays} дн.
            </div>
          </div>
        </div>
      </div>

      {/* Right 35% Pawn Inspector: Dual Willpower Tanks + Needs + Traits */}
      <aside className="xl:col-span-4 space-y-4">
        {/* Dual Willpower Hydraulics */}
        <section className="bg-[#131A26] border border-[#232E42] rounded-lg p-4 space-y-4">
          <div className="flex items-baseline justify-between">
            <h2 className="text-sm font-semibold text-[#F8FAFC]">Гидравлика двух баков воли</h2>
            <span className="text-xs font-mono tabular-nums text-[#94A3B8]">
              Овердрафт: {state.overdraftToday.toFixed(1)}
            </span>
          </div>

          <MeterRow
            label="Мелкий суточный бак"
            value={state.dailyWill}
            max={Math.max(10, restedMorningCap)}
            unit={`/ ${Math.round(state.dailyWillCap)} (норма ${Math.round(restedMorningCap)})`}
            barColor={state.dailyWill < 4 ? '#EF4444' : state.cnsComa ? '#F97316' : '#F59E0B'}
            statusText={
              state.dailyWill < 4
                ? 'НА ПАРАХ'
                : morningCapPctOfNorm < 85
                  ? `ПОТОЛОК УТРА ~${morningCapPctOfNorm}%`
                  : 'ДОСТУПЕН'
            }
            ticks={
              morningCapPctOfNorm < 96
                ? [
                    {
                      pct: Math.min(99, morningCapPctOfNorm),
                      label: `Потолок сегодняшнего утра из-за большой воли (${morningCapPctOfNorm}%)`,
                      color: '#38BDF8',
                    },
                  ]
                : undefined
            }
          />

          <MeterRow
            label="Большой месячный резерв ЦНС"
            value={state.macroWill}
            max={100}
            barColor={state.cnsComa ? '#EF4444' : state.macroWill < 40 ? '#F59E0B' : '#10B981'}
            statusText={macroStatus}
            ticks={[
              { pct: config.comaEnterThreshold, label: `Кома <${config.comaEnterThreshold}%`, color: '#EF4444' },
              { pct: config.comaExitThreshold, label: `Выход ≥${config.comaExitThreshold}%`, color: '#38BDF8' },
            ]}
          />
          <div className="flex items-center justify-between text-[11px] text-[#94A3B8] font-mono tabular-nums">
            <span>Кома ЦНС &lt;{config.comaEnterThreshold}%</span>
            <span>Выход из комы ≥{config.comaExitThreshold}%</span>
          </div>
        </section>

        {/* RimWorld Needs & Mental Stability with Break Ticks */}
        <section className="bg-[#131A26] border border-[#232E42] rounded-lg p-4 space-y-3.5">
          <div className="flex items-baseline justify-between">
            <h2 className="text-sm font-semibold text-[#F8FAFC]">Шкалы пешки и засечки срыва</h2>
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
              { pct: extremeThreshold, label: 'Extreme Break (12%)', color: '#DC2626' },
              { pct: majorThreshold, label: 'Major Break YouTube (25%)', color: '#F97316' },
              { pct: minorThreshold, label: 'Minor Break (42%)', color: '#FACC15' },
            ]}
          />
          <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-[#64748B]">
            <span>Extreme 12%</span>
            <span>Major 25%</span>
            <span>Minor 42%</span>
            <span>Зелёная зона</span>
          </div>

          <div className="pt-2 border-t border-[#1E293B] space-y-3">
            <MeterRow
              label="Бодрость (Energy)"
              value={state.energy}
              barColor="#6366F1"
              statusText={
                state.sleepCurrentBlockHours > 0
                  ? `СПИТ ${state.sleepCurrentBlockHours.toFixed(1)} ч`
                  : `БЕЗ СНА ${state.hoursAwake.toFixed(1)} ч`
              }
            />
            <MeterRow
              label="Сытость (Голод)"
              value={state.satiety}
              max={100}
              barColor={state.satiety <= 20 ? '#EF4444' : state.satiety <= 50 ? '#F59E0B' : '#10B981'}
              statusText={
                state.digestionEnergyBuffer > 0.5
                  ? `ПЕРЕВАРИВАНИЕ (+${Math.round(state.digestionEnergyBuffer)} эн.)`
                  : state.satiety <= 20
                    ? 'ГОЛОДЕН'
                    : state.satiety > 50
                      ? 'СЫТ (есть нельзя)'
                      : 'МОЖНО ПОЕСТЬ'
              }
              ticks={[
                { pct: 20, label: 'Голод <20% (штраф к фокусу)', color: '#EF4444' },
                { pct: 50, label: 'Био-порог еды ≤50% (выше есть нельзя)', color: '#F59E0B' },
              ]}
            />
            <MeterRow
              label="Настроение (Mood · Borg)"
              value={state.mood}
              max={100}
              barColor={moodInfo.color}
              statusText={`${moodInfo.labelRu} · ${moodInfo.borg.toFixed(1)}/10`}
              ticks={[
                { pct: 30, label: 'Злость/грусть <30% (сброс через сон)', color: '#EF4444' },
                { pct: Math.min(99, Math.round(moodCeiling)), label: `Потолок радости сейчас (${Math.round(moodCeiling)}%)`, color: '#A78BFA' },
              ]}
            />
            <MeterRow
              label="Сопротивление (Resistance)"
              value={state.resistance}
              barColor={state.resistance > 65 ? '#EF4444' : '#F59E0B'}
            />
            <MeterRow
              label="Тяга дофамина (Craving)"
              value={state.craving}
              barColor={state.craving > 60 ? '#EF4444' : '#FB923C'}
            />
            <MeterRow
              label="Свежесть шара 10с/20с"
              value={state.pulseFreshness * 100}
              barColor="#38BDF8"
              statusText={state.pulseWarmupTicks > 0 ? 'РАЗОГРЕВ −30%' : undefined}
            />
            <MeterRow label="Сила привычки практики" value={state.habit * 100} barColor="#10B981" />
            <MeterRow
              label="Привычка YouTube (зависимость)"
              value={state.dopamineHabit * 100}
              barColor={state.dopamineHabit > 0.45 ? '#EF4444' : state.dopamineHabit > 0.15 ? '#F59E0B' : '#10B981'}
              statusText={state.dopamineHabit <= 0.15 ? 'СНЯТА' : state.dopamineHabit > 0.5 ? 'ДЕТОКС' : 'СПАД'}
            />
            <MeterRow
              label="Выгорание (Burnout)"
              value={state.burnout}
              barColor={state.burnout >= 70 ? '#EF4444' : '#94A3B8'}
            />
          </div>
        </section>

        {/* RimWorld Traits calibrated from real CSV */}
        <section className="bg-[#131A26] border border-[#232E42] rounded-lg p-4 space-y-2.5">
          <div className="flex items-baseline justify-between">
            <h2 className="text-sm font-semibold text-[#F8FAFC]">Черты характера из логов</h2>
            <span className="text-[11px] text-[#94A3B8] font-mono">{dna.keptRows} записей</span>
          </div>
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
                    {t.polarity === 'warning' ? 'РИСК' : t.polarity === 'positive' ? 'БОНУС' : 'РИТМ'}
                  </span>
                </div>
                <p className="text-xs text-[#94A3B8] mt-0.5 leading-snug">{t.detailRu}</p>
              </li>
            ))}
          </ul>
        </section>
      </aside>
    </div>
  );
};
