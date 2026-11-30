import React, { useMemo, useState } from 'react';
import { Play, Square, Zap, RefreshCw } from 'lucide-react';
import {
  ACTION_META,
  CalibratedDNA,
  NUM_ACTIONS,
  PhysicsConfig,
  SerializedModel,
  TrainingTelemetryPoint,
} from '../sim/types';
import { runLifeCampaign } from '../rl/campaign';

interface TrainingLabViewProps {
  config: PhysicsConfig;
  dna: CalibratedDNA;
  activeModel: SerializedModel;
  noviceModel: SerializedModel;
  masterModel: SerializedModel;
  history: TrainingTelemetryPoint[];
  isTraining: boolean;
  trainProgress: { completed: number; total: number };
  onStartTraining: (mode: 'scratch' | 'warm_start', totalUpdates: number) => void;
  onStopTraining: () => void;
  onUpdateConfig: (patch: Partial<PhysicsConfig>) => void;
  onActivateModel: (model: SerializedModel) => void;
}

export const TrainingLabView: React.FC<TrainingLabViewProps> = ({
  config,
  dna,
  activeModel,
  noviceModel,
  masterModel,
  history,
  isTraining,
  trainProgress,
  onStartTraining,
  onStopTraining,
  onUpdateConfig,
  onActivateModel,
}) => {
  const [updatesCount, setUpdatesCount] = useState<number>(100);
  const virtualYearsTrained = activeModel.totalStepsTrained / 96 / 365;
  const sessionDays = updatesCount >= 200 ? updatesCount * 16 : updatesCount * 8;
  const sessionLabel =
    sessionDays >= 365
      ? `${updatesCount} эпох (~${(sessionDays / 365).toFixed(1)} вирт. лет)`
      : `${updatesCount} эпох (${sessionDays} вирт. дней)`;

  // Run real 180-day campaign comparisons using the actual neural policies vs Heroic Blitz
  const campaigns = useMemo(() => {
    const active = runLifeCampaign({ type: 'ppo', model: activeModel, deterministic: false }, config, dna, {
      maxDays: 180,
      seed: 404,
      sampleEveryDays: 10,
    });
    const novice = runLifeCampaign({ type: 'ppo', model: noviceModel, deterministic: false }, config, dna, {
      maxDays: 180,
      seed: 404,
      sampleEveryDays: 10,
    });
    const heroic = runLifeCampaign({ type: 'heroic' }, config, dna, {
      maxDays: 180,
      seed: 404,
      sampleEveryDays: 10,
    });
    return { active, novice, heroic };
  }, [activeModel, noviceModel, config, dna]);

  const latestPoint = history[history.length - 1];

  // Learning curve SVG coordinates
  const chartW = 640;
  const chartH = 210;
  const padL = 44;
  const padR = 16;
  const padT = 16;
  const padB = 28;
  const innerW = chartW - padL - padR;
  const innerH = chartH - padT - padB;

  const rewardStats = useMemo(() => {
    if (history.length === 0) return { min: -20, max: 60 };
    const vals = history.map((h) => h.meanReward);
    return {
      min: Math.min(-25, Math.floor(Math.min(...vals) - 5)),
      max: Math.max(40, Math.ceil(Math.max(...vals) + 5)),
    };
  }, [history]);

  const rewardPath = useMemo(() => {
    if (history.length < 2) return '';
    return history
      .map((pt, i) => {
        const x = padL + (i / (history.length - 1)) * innerW;
        const y =
          padT +
          innerH -
          ((pt.meanReward - rewardStats.min) / Math.max(1, rewardStats.max - rewardStats.min)) * innerH;
        return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
  }, [history, rewardStats, innerW, innerH]);

  const breaksPath = useMemo(() => {
    if (history.length < 2) return '';
    const maxB = Math.max(20, ...history.map((h) => h.breaksPerWeek));
    return history
      .map((pt, i) => {
        const x = padL + (i / (history.length - 1)) * innerW;
        const y = padT + innerH - (pt.breaksPerWeek / maxB) * innerH;
        return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
  }, [history, innerW, innerH]);

  // 180-day cumulative hours SVG paths
  const maxCampHours = Math.max(
    150,
    campaigns.active.finalPracticeHours,
    campaigns.novice.finalPracticeHours,
    campaigns.heroic.finalPracticeHours
  );

  const buildCampPath = (samples: { day: number; totalPracticeHours: number }[]) => {
    if (samples.length < 2) return '';
    return samples
      .map((s, i) => {
        const x = padL + ((s.day - 1) / 179) * innerW;
        const y = padT + innerH - (s.totalPracticeHours / maxCampHours) * innerH;
        return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
  };

  return (
    <div className="space-y-5">
      {/* Control Deck */}
      <section className="bg-[#131A26] border border-[#232E42] rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-xl font-bold text-[#F8FAFC]">
              Лаборатория обучения MaskablePPO (нейросеть 30 → {activeModel.hiddenDim} → {activeModel.hiddenDim} → 10)
            </h1>
            <p className="text-sm text-[#94A3B8]">
              Настоящее обучение с подкреплением (Actor-Critic + GAE + Adam) в Web Worker без блокировки интерфейса.
              Активный мозг: <span className="text-[#E2E8F0] font-medium">{activeModel.name}</span> · Эпоха{' '}
              <span className="font-mono tabular-nums text-[#38BDF8]">{activeModel.epoch}</span> · Опыт:{' '}
              <span className="font-mono tabular-nums text-[#38BDF8]">
                {virtualYearsTrained >= 1
                  ? `${virtualYearsTrained.toFixed(1)} вирт. лет`
                  : `${Math.round(activeModel.totalStepsTrained / 96)} вирт. дней`}
              </span>{' '}
              ({activeModel.totalStepsTrained.toLocaleString('ru-RU')} шагов)
            </p>
            <p className="text-xs text-[#94A3B8] bg-[#0B0F17] border border-[#1E293B] rounded px-3 py-1.5 inline-block">
              <span className="text-[#10B981] font-semibold">0% вхолостую:</span> 206 вирт. лет — это не одна жизнь, а{' '}
              <span className="font-mono text-[#E2E8F0]">1 296 отдельных забегов</span> по 16–64 дня строго по этапу{' '}
              <span className="font-mono text-[#38BDF8]">0 → 2 000 ч</span> с конечной волей (30% Кома ЦНС · 25% Детокс YouTube · 25% Разгон · 20% Финиш к 2000ч).
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!isTraining ? (
              <>
                <button
                  type="button"
                  onClick={() => onStartTraining('warm_start', updatesCount)}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-md bg-[#38BDF8] text-[#0B0F17] hover:bg-[#7DD3FC] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Zap className="w-3.5 h-3.5" />
                  Дообучить (Warm-Start)
                </button>
                <button
                  type="button"
                  onClick={() => onStartTraining('scratch', updatesCount)}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-md border border-[#334155] text-[#E2E8F0] hover:bg-[#1E293B] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5" />
                  Обучить с нуля
                </button>
                <button
                  type="button"
                  onClick={() => onActivateModel(masterModel)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-[#232E42] text-[#94A3B8] hover:text-white hover:bg-[#1E293B] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Сброс к Гроссмейстеру
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={onStopTraining}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-md bg-[#EF4444] text-white hover:bg-[#DC2626] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Square className="w-3.5 h-3.5" />
                Остановить ({trainProgress.completed}/{trainProgress.total})
              </button>
            )}
          </div>
        </div>

        {/* Training Settings Row */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-3 border-t border-[#1E293B]">
          <div className="space-y-1.5">
            <div className="flex justify-between text-xs">
              <label htmlFor="ppo-updates-select" className="text-[#CBD5E1]">
                Длительность сессии (эпох PPO)
              </label>
              <span className="font-mono tabular-nums text-[#38BDF8]">{sessionLabel}</span>
            </div>
            <div className="flex items-center gap-1 bg-[#0B0F17] p-1 rounded border border-[#1E293B]">
              {[40, 100, 250, 500].map((u) => (
                <button
                  key={u}
                  id={u === updatesCount ? 'ppo-updates-select' : undefined}
                  type="button"
                  onClick={() => setUpdatesCount(u)}
                  disabled={isTraining}
                  className={`flex-1 py-1 text-xs font-mono tabular-nums rounded transition-colors cursor-pointer ${
                    updatesCount === u ? 'bg-[#1E293B] text-white' : 'text-[#94A3B8] hover:text-white'
                  }`}
                >
                  {u}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex justify-between text-xs">
              <span className="text-[#CBD5E1]">Глобальная цель практики</span>
              <span className="font-mono tabular-nums text-[#38BDF8]">{config.goalHours} ч</span>
            </div>
            <div className="flex items-center gap-1 bg-[#0B0F17] p-1 rounded border border-[#1E293B]">
              {[500, 1000, 2000].map((g) => (
                <button
                  key={g}
                  type="button"
                  onClick={() => onUpdateConfig({ goalHours: g })}
                  className={`flex-1 py-1 text-xs font-mono tabular-nums rounded transition-colors cursor-pointer ${
                    config.goalHours === g ? 'bg-[#1E293B] text-white' : 'text-[#94A3B8] hover:text-white'
                  }`}
                >
                  {g} ч
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex justify-between text-xs">
              <span className="text-[#CBD5E1]">Эксперимент: Пульс 10с/20с (Шар)</span>
              <span className="font-mono text-[#38BDF8]">
                {config.enablePulseActions ? 'РАЗРЕШЁН' : 'ОТКЛЮЧЁН'}
              </span>
            </div>
            <div className="flex items-center gap-1 bg-[#0B0F17] p-1 rounded border border-[#1E293B]">
              <button
                type="button"
                onClick={() => onUpdateConfig({ enablePulseActions: true })}
                className={`flex-1 py-1 text-xs font-medium rounded transition-colors cursor-pointer ${
                  config.enablePulseActions ? 'bg-[#1E293B] text-[#38BDF8]' : 'text-[#94A3B8] hover:text-white'
                }`}
              >
                С пульсом 10с/20с
              </button>
              <button
                type="button"
                onClick={() => onUpdateConfig({ enablePulseActions: false })}
                className={`flex-1 py-1 text-xs font-medium rounded transition-colors cursor-pointer ${
                  !config.enablePulseActions ? 'bg-[#1E293B] text-[#F59E0B]' : 'text-[#94A3B8] hover:text-white'
                }`}
              >
                Только чистая практика
              </button>
            </div>
          </div>
        </div>

        {/* Live Progress Bar when training */}
        {isTraining && (
          <div className="space-y-1.5 pt-2">
            <div className="flex justify-between text-xs font-mono tabular-nums">
              <span className="text-[#38BDF8]">Идёт обучение в Web Worker...</span>
              <span className="text-[#E2E8F0]">
                {trainProgress.completed} / {trainProgress.total} эпох (
                {Math.round((trainProgress.completed / Math.max(1, trainProgress.total)) * 100)}%)
              </span>
            </div>
            <div className="h-2 bg-[#0B0F17] rounded overflow-hidden">
              <div
                className="h-full bg-[#38BDF8] transition-all duration-150"
                style={{ width: `${(trainProgress.completed / Math.max(1, trainProgress.total)) * 100}%` }}
              />
            </div>
          </div>
        )}
      </section>

      {/* Two Main Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Chart 1: PPO Learning Curve */}
        <section className="bg-[#131A26] border border-[#232E42] rounded-lg p-4 space-y-3">
          <div className="flex items-baseline justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-[#F8FAFC]">Кривая обучения нейросети PPO</h2>
              <p className="text-xs text-[#94A3B8]">
                Награда за сутки растёт (синяя), число срывов в неделю падает (красная)
              </p>
            </div>
            {latestPoint && (
              <span className="text-xs font-mono tabular-nums text-[#38BDF8]">
                H={latestPoint.entropy.toFixed(2)}
              </span>
            )}
          </div>

          <svg viewBox={`0 0 ${chartW} ${chartH}`} className="w-full h-auto bg-[#0B0F17] rounded border border-[#1E293B]">
            {[0, 0.25, 0.5, 0.75, 1].map((f) => {
              const y = padT + f * innerH;
              const val = rewardStats.max - f * (rewardStats.max - rewardStats.min);
              return (
                <g key={f}>
                  <line x1={padL} y1={y} x2={chartW - padR} y2={y} stroke="#1E293B" strokeWidth="1" />
                  <text x={padL - 6} y={y + 3} textAnchor="end" fill="#64748B" fontSize="10" fontFamily="JetBrains Mono">
                    {val.toFixed(0)}
                  </text>
                </g>
              );
            })}
            {breaksPath && <path d={breaksPath} fill="none" stroke="#EF4444" strokeWidth="1.6" opacity="0.75" />}
            {rewardPath && <path d={rewardPath} fill="none" stroke="#38BDF8" strokeWidth="2.2" />}
            <text x={padL} y={chartH - 8} fill="#64748B" fontSize="10" fontFamily="JetBrains Mono">
              Эпоха {history[0]?.update ?? 1}
            </text>
            <text x={chartW - padR} y={chartH - 8} textAnchor="end" fill="#64748B" fontSize="10" fontFamily="JetBrains Mono">
              Эпоха {history[history.length - 1]?.update ?? history.length}
            </text>
          </svg>
        </section>

        {/* Chart 2: 180-Day Campaign Trajectory vs Baselines */}
        <section className="bg-[#131A26] border border-[#232E42] rounded-lg p-4 space-y-3">
          <div className="flex items-baseline justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-[#F8FAFC]">Дистанция 180 дней: PPO против «Героического штурма»</h2>
              <p className="text-xs text-[#94A3B8]">
                Накопленные часы практики (синяя — активная PPO · оранжевая — Нуб · красная — Штурм 4ч)
              </p>
            </div>
          </div>

          <svg viewBox={`0 0 ${chartW} ${chartH}`} className="w-full h-auto bg-[#0B0F17] rounded border border-[#1E293B]">
            {[0, 0.25, 0.5, 0.75, 1].map((f) => {
              const y = padT + f * innerH;
              const val = maxCampHours * (1 - f);
              return (
                <g key={f}>
                  <line x1={padL} y1={y} x2={chartW - padR} y2={y} stroke="#1E293B" strokeWidth="1" />
                  <text x={padL - 6} y={y + 3} textAnchor="end" fill="#64748B" fontSize="10" fontFamily="JetBrains Mono">
                    {val.toFixed(0)}ч
                  </text>
                </g>
              );
            })}
            <path d={buildCampPath(campaigns.heroic.samples)} fill="none" stroke="#EF4444" strokeWidth="1.8" strokeDasharray="4 3" />
            <path d={buildCampPath(campaigns.novice.samples)} fill="none" stroke="#F59E0B" strokeWidth="1.8" opacity="0.85" />
            <path d={buildCampPath(campaigns.active.samples)} fill="none" stroke="#38BDF8" strokeWidth="2.4" />
            <text x={padL} y={chartH - 8} fill="#64748B" fontSize="10" fontFamily="JetBrains Mono">
              День 1
            </text>
            <text x={chartW - padR} y={chartH - 8} textAnchor="end" fill="#64748B" fontSize="10" fontFamily="JetBrains Mono">
              День 180
            </text>
          </svg>
        </section>
      </div>

      {/* Benchmark Comparison Table + Learned Action Policy Distribution */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <section className="lg:col-span-7 bg-[#131A26] border border-[#232E42] rounded-lg p-4 space-y-3">
          <h2 className="text-sm font-semibold text-[#F8FAFC]">Сравнение стратегий на дистанции {config.goalHours} ч</h2>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left border-collapse">
              <thead>
                <tr className="border-b border-[#232E42] text-[#94A3B8]">
                  <th className="py-2 pr-3 font-medium">Стратегия / Модель</th>
                  <th className="py-2 px-2 text-right font-medium">Практика/день</th>
                  <th className="py-2 px-2 text-right font-medium">Работа 3ч</th>
                  <th className="py-2 px-2 text-right font-medium">Срывы (180д)</th>
                  <th className="py-2 px-2 text-right font-medium">Дни в коме ЦНС</th>
                  <th className="py-2 pl-2 text-right font-medium">Прогноз до {config.goalHours}ч</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E293B] font-mono tabular-nums">
                {[campaigns.active, campaigns.novice, campaigns.heroic].map((c, idx) => (
                  <tr key={c.label} className={idx === 0 ? 'bg-[#172234]' : ''}>
                    <td className="py-2.5 pr-3 font-sans font-medium text-[#F8FAFC]">
                      <div>{c.label}</div>
                      <div className="text-[11px] font-mono text-[#94A3B8]">
                        Мес.1 (кома+детокс): {c.month1PracticePerDay.toFixed(2)} ч/д → после: {c.detoxedPracticePerDay.toFixed(2)} ч/д
                        {c.comaExitDay !== null ? ` · Кома снята на ${c.comaExitDay} д.` : ' · В коме 180д'}
                        {c.detoxCompleteDay ? ` · YouTube снят на ${c.detoxCompleteDay} д.` : ` · YouTube ${Math.round(c.finalDopamineHabit * 100)}%`}
                      </div>
                    </td>
                    <td className="py-2.5 px-2 text-right text-[#38BDF8] font-semibold">
                      {c.avgPracticePerDay.toFixed(2)} ч
                    </td>
                    <td className="py-2.5 px-2 text-right text-[#10B981]">
                      {Math.round(c.workCompletionRate * 100)}%
                    </td>
                    <td className="py-2.5 px-2 text-right text-[#FCA5A5]">{c.totalBreaks}</td>
                    <td className="py-2.5 px-2 text-right text-[#F59E0B]">{c.comaDays} дн.</td>
                    <td className="py-2.5 pl-2 text-right font-semibold text-[#F8FAFC] whitespace-nowrap">
                      {c.daysToGoal >= 3000 ? '>8 лет' : `${c.daysToGoal} дн. (${(c.daysToGoal / 365).toFixed(1)} г)`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="lg:col-span-5 bg-[#131A26] border border-[#232E42] rounded-lg p-4 space-y-3">
          <div className="flex items-baseline justify-between">
            <h2 className="text-sm font-semibold text-[#F8FAFC]">Структура суток обученного агента</h2>
            <span className="text-[11px] font-mono text-[#94A3B8]">доля 24ч</span>
          </div>
          <div className="space-y-2">
            {Array.from({ length: NUM_ACTIONS }, (_, id) => {
              const meta = ACTION_META[id as keyof typeof ACTION_META];
              const share = latestPoint?.actionShares?.[id] ?? 0;
              const hoursPerDay = share * 24;
              return (
                <div key={id} className="space-y-1">
                  <div className="flex justify-between text-xs">
                    <span className="text-[#CBD5E1]">{meta.labelRu}</span>
                    <span className="font-mono tabular-nums text-[#E2E8F0]">
                      {hoursPerDay.toFixed(1)} ч ({Math.round(share * 100)}%)
                    </span>
                  </div>
                  <div className="h-1.5 bg-[#0B0F17] rounded-sm overflow-hidden">
                    <div
                      className="h-full rounded-sm"
                      style={{ width: `${Math.min(100, share * 100)}%`, backgroundColor: meta.color }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
};
