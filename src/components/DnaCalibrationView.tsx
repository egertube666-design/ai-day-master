import React, { useMemo, useRef, useState } from 'react';
import { Upload, CheckCircle2, AlertTriangle } from 'lucide-react';
import { CalibratedDNA, LogCategory, PhysicsConfig } from '../sim/types';
import { simulateNovemberHydraulics } from '../sim/lifeEnv';

interface DnaCalibrationViewProps {
  dna: CalibratedDNA;
  config: PhysicsConfig;
  onUploadCsv: (csvText: string, fileName: string) => void;
}

const CAT_LABELS: Record<LogCategory, string> = {
  PRACTICE: 'Практика',
  WORK_DEEP: 'Глуб. работа',
  WORK_SHALLOW: 'Рутина',
  CHORES: 'Быт/еда',
  CLEAN_REST: 'Отдых',
  CHEAP_DOPAMINE: 'YouTube/Игры',
  SLEEP: 'Сон',
};

const MATRIX_CATS: LogCategory[] = [
  'CLEAN_REST',
  'CHORES',
  'WORK_SHALLOW',
  'WORK_DEEP',
  'PRACTICE',
  'CHEAP_DOPAMINE',
];

export const DnaCalibrationView: React.FC<DnaCalibrationViewProps> = ({ dna, config, onUploadCsv }) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadStatus, setUploadStatus] = useState<string | null>(null);
  const [novMode, setNovMode] = useState<'actual' | 'compare'>('compare');

  const novSeries = useMemo(() => simulateNovemberHydraulics(config), [config]);
  const actualSum = useMemo(() => novSeries.reduce((s, d) => s + d.actualHours, 0), [novSeries]);
  const adaptiveSum = useMemo(() => novSeries.reduce((s, d) => s + d.adaptivePulseHours, 0), [novSeries]);

  const microCount = dna.cleanedAnomalies.filter((a) => a.reason === 'micro_glitch').length;
  const forgottenTimers = dna.cleanedAnomalies.filter((a) => a.reason === 'forgotten_timer');
  const retroactiveLogs = dna.cleanedAnomalies.filter((a) => a.reason === 'retroactive_practice');

  const handleFile = async (file: File) => {
    try {
      const text = await file.text();
      if (!text.trim()) {
        setUploadStatus('Файл пустой (0 байт). Проверьте фильтр дат при экспорте из Simple Time Tracker.');
        return;
      }
      onUploadCsv(text, file.name);
      setUploadStatus(`Загружено и откалибровано: ${file.name}`);
    } catch {
      setUploadStatus('Не удалось прочитать CSV-файл.');
    }
  };

  return (
    <div className="space-y-5">
      {/* Header & CSV Upload */}
      <section className="bg-[#131A26] border border-[#232E42] rounded-lg p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-xl font-bold text-[#F8FAFC]">ДНК двойника из Simple Time Tracker</h1>
          <p className="text-sm text-[#94A3B8]">
            Источник: <span className="font-mono text-[#E2E8F0]">{dna.sourceName}</span> · Строк:{' '}
            <span className="font-mono tabular-nums text-[#E2E8F0]">{dna.totalRawRows}</span> · Чистых:{' '}
            <span className="font-mono tabular-nums text-[#10B981]">{dna.keptRows}</span> · Отфильтровано аномалий:{' '}
            <span className="font-mono tabular-nums text-[#F59E0B]">{dna.cleanedAnomalies.length}</span>
          </p>
          {uploadStatus && (
            <p className="text-xs text-[#38BDF8] inline-flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5" />
              {uploadStatus}
            </p>
          )}
        </div>

        <div>
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,text/csv"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handleFile(f);
            }}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-md bg-[#38BDF8] text-[#0B0F17] hover:bg-[#7DD3FC] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" />
            Загрузить новый CSV трекера
          </button>
        </div>
      </section>

      {/* Data Hygiene & Sanitizer Audit Strip */}
      <section className="grid grid-cols-1 md:grid-cols-4 gap-3">
        <div className="bg-[#131A26] border border-[#232E42] rounded-lg p-4">
          <div className="text-xs text-[#94A3B8]">Отсечено микро-кликов (&lt;2 мин)</div>
          <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-[#E2E8F0]">{microCount}</div>
          <div className="mt-1 text-xs text-[#64748B]">Случайные нажатия по 1–5 сек</div>
        </div>

        <div className="bg-[#131A26] border border-[#232E42] rounded-lg p-4">
          <div className="text-xs text-[#94A3B8]">Забытые таймеры (сон/прогулка)</div>
          <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-[#F59E0B]">{forgottenTimers.length}</div>
          <div className="mt-1 text-xs text-[#64748B]">
            {forgottenTimers[0]
              ? `Напр.: ${forgottenTimers[0].activity} (${(forgottenTimers[0].durationMinutes / 60).toFixed(1)} ч)`
              : 'Забытых таймеров не найдено'}
          </div>
        </div>

        <div className="bg-[#131A26] border border-[#232E42] rounded-lg p-4">
          <div className="text-xs text-[#94A3B8]">Записи практики задним числом</div>
          <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-[#38BDF8]">
            {dna.retroactivePracticeHours.toFixed(1)} ч
          </div>
          <div className="mt-1 text-xs text-[#64748B]">
            {retroactiveLogs.length} блок(а) &gt;8 ч убраны из физики сессий
          </div>
        </div>

        <div className="bg-[#131A26] border border-[#232E42] rounded-lg p-4">
          <div className="text-xs text-[#94A3B8]">Совмещение (мультитаск в логах)</div>
          <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-[#10B981]">
            {(dna.piggybackOverlapMinutes / 60).toFixed(1)} ч
          </div>
          <div className="mt-1 text-xs text-[#64748B]">
            {dna.piggybackOverlapCount} пересечений практики с делами · Быт {dna.dailyChoresHours} ч/д
          </div>
        </div>
      </section>

      {/* November AI Commissar Dual-Tank Replay */}
      <section className="bg-[#131A26] border border-[#232E42] rounded-lg p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[#F8FAFC]">
              Калибровка двух баков по твоему ноябрю (AI Commissar · 02.11–29.11)
            </h2>
            <p className="text-xs text-[#94A3B8]">
              Факт ноября: <span className="font-mono text-[#F8FAFC]">{actualSum.toFixed(1)} ч</span> (штурм 10–12.11
              пробил Большой бак ниже 20% → 12 дней комы) · Адаптивная с пульсом 10с/20с:{' '}
              <span className="font-mono text-[#38BDF8]">{adaptiveSum.toFixed(1)} ч</span> без срыва
            </p>
          </div>
          <div className="flex items-center gap-1 bg-[#0B0F17] p-1 rounded border border-[#1E293B]">
            <button
              type="button"
              onClick={() => setNovMode('actual')}
              className={`px-3 py-1 text-xs rounded cursor-pointer ${
                novMode === 'actual' ? 'bg-[#1E293B] text-white' : 'text-[#94A3B8]'
              }`}
            >
              Факт + Большой бак
            </button>
            <button
              type="button"
              onClick={() => setNovMode('compare')}
              className={`px-3 py-1 text-xs rounded cursor-pointer ${
                novMode === 'compare' ? 'bg-[#1E293B] text-[#38BDF8]' : 'text-[#94A3B8]'
              }`}
            >
              Сравнить с пульсом 10с/20с
            </button>
          </div>
        </div>

        <svg viewBox="0 0 840 215" className="w-full h-auto bg-[#0B0F17] rounded border border-[#1E293B]">
          {/* Horizontal grid for hours (0..5.5h) */}
          {[0, 1, 2, 3, 4, 5].map((h) => {
            const y = 180 - (h / 5.5) * 155;
            return (
              <g key={h}>
                <line x1="36" y1={y} x2="808" y2={y} stroke={h === 4 ? '#16A34A55' : '#1E293B'} strokeWidth="1" />
                <text x="30" y={y + 3} textAnchor="end" fill="#64748B" fontSize="10" fontFamily="JetBrains Mono">
                  {h}ч
                </text>
              </g>
            );
          })}

          {/* 20% Coma line for Macro Willpower (right axis) */}
          <line
            x1="36"
            y1={180 - (config.comaEnterThreshold / 100) * 155}
            x2="804"
            y2={180 - (config.comaEnterThreshold / 100) * 155}
            stroke="#EF4444"
            strokeWidth="1"
            strokeDasharray="4 4"
            opacity="0.7"
          />
          {[0, 50, 100].map((pct) => {
            const y = 180 - (pct / 100) * 155;
            return (
              <text
                key={pct}
                x="810"
                y={y + 3}
                textAnchor="start"
                fill="#94A3B8"
                fontSize="9"
                fontFamily="JetBrains Mono"
              >
                {pct}%
              </text>
            );
          })}

          {novSeries.map((pt, i) => {
            const bw = 760 / novSeries.length;
            const x = 40 + i * bw;
            const barH = (pt.actualHours / 5.5) * 155;
            const barColor =
              pt.phase === 'blitz'
                ? '#10B981'
                : pt.phase === 'coma'
                  ? '#EF4444'
                  : pt.phase === 'fumes'
                    ? '#F59E0B'
                    : '#3B82F6';
            return (
              <g key={pt.date}>
                <rect
                  x={x + 2}
                  y={180 - barH}
                  width={Math.max(4, bw - 8)}
                  height={Math.max(1, barH)}
                  fill={barColor}
                  opacity="0.82"
                  rx="1"
                />
                {novMode === 'compare' && (
                  <circle
                    cx={x + bw * 0.45}
                    cy={180 - (pt.adaptivePulseHours / 5.5) * 155}
                    r="2.8"
                    fill="#38BDF8"
                  />
                )}
                {i % 3 === 0 && (
                  <text
                    x={x + bw * 0.4}
                    y="198"
                    textAnchor="middle"
                    fill="#64748B"
                    fontSize="9"
                    fontFamily="JetBrains Mono"
                  >
                    {pt.date}
                  </text>
                )}
              </g>
            );
          })}

          {/* Macro Willpower curve overlay */}
          <path
            d={novSeries
              .map((pt, i) => {
                const bw = 760 / novSeries.length;
                const x = 40 + i * bw + bw * 0.45;
                const y = 180 - (pt.macroWillPct / 100) * 155;
                return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
              })
              .join(' ')}
            fill="none"
            stroke="#F8FAFC"
            strokeWidth="2"
          />
        </svg>

        <div className="flex flex-wrap items-center gap-4 text-xs text-[#94A3B8]">
          <span>Белая линия: Большой бак ЦНС (0–100%)</span>
          <span aria-hidden="true">·</span>
          <span className="text-[#FCA5A5]">Красный пунктир: порог комы ({config.comaEnterThreshold}%)</span>
          {novMode === 'compare' && (
            <>
              <span aria-hidden="true">·</span>
              <span className="text-[#38BDF8]">Голубые точки: ровный темп с 10с/20с пульсом</span>
            </>
          )}
        </div>
      </section>

      {/* Hourly Vulnerability Map + Focus Survival Curve */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <section className="bg-[#131A26] border border-[#232E42] rounded-lg p-4 space-y-3">
          <div>
            <h2 className="text-sm font-semibold text-[#F8FAFC]">Часовая карта ловушек (Vulnerability[0..23])</h2>
            <p className="text-xs text-[#94A3B8]">
              Множитель тяги к YouTube и играм по часам суток · Медиана загула: {dna.bingeProfileTicks.medianMinutes} мин
            </p>
          </div>
          <svg viewBox="0 0 560 175" className="w-full h-auto bg-[#0B0F17] rounded border border-[#1E293B]">
            <line x1="28" y1="88" x2="548" y2="88" stroke="#334155" strokeDasharray="3 3" />
            {dna.vulnerabilityByHour.map((v, hr) => {
              const bw = 512 / 24;
              const x = 32 + hr * bw;
              const h = (v / 2.1) * 130;
              const fill = v >= 1.35 ? '#EF4444' : v >= 1.05 ? '#F59E0B' : '#38BDF8';
              return (
                <g key={hr}>
                  <rect x={x + 2} y={148 - h} width={bw - 4} height={h} fill={fill} rx="1" />
                  {hr % 3 === 0 && (
                    <text
                      x={x + bw / 2}
                      y="165"
                      textAnchor="middle"
                      fill="#64748B"
                      fontSize="9"
                      fontFamily="JetBrains Mono"
                    >
                      {String(hr).padStart(2, '0')}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
        </section>

        <section className="bg-[#131A26] border border-[#232E42] rounded-lg p-4 space-y-3">
          <div>
            <h2 className="text-sm font-semibold text-[#F8FAFC]">Кривая выживаемости фокуса</h2>
            <p className="text-xs text-[#94A3B8]">
              Какая доля рабочих и практических подходов доживает до N минут без обрыва
            </p>
          </div>
          <svg viewBox="0 0 560 175" className="w-full h-auto bg-[#0B0F17] rounded border border-[#1E293B]">
            {[0, 0.25, 0.5, 0.75, 1].map((r) => {
              const y = 148 - r * 124;
              return (
                <g key={r}>
                  <line x1="36" y1={y} x2="540" y2={y} stroke="#1E293B" />
                  <text x="30" y={y + 3} textAnchor="end" fill="#64748B" fontSize="9" fontFamily="JetBrains Mono">
                    {Math.round(r * 100)}%
                  </text>
                </g>
              );
            })}
            <path
              d={dna.focusSurvivalCurve
                .map((pt, i) => {
                  const x = 48 + (i / Math.max(1, dna.focusSurvivalCurve.length - 1)) * 480;
                  const y = 148 - pt.rate * 124;
                  return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
                })
                .join(' ')}
              fill="none"
              stroke="#10B981"
              strokeWidth="2.4"
            />
            {dna.focusSurvivalCurve.map((pt, i) => {
              const x = 48 + (i / Math.max(1, dna.focusSurvivalCurve.length - 1)) * 480;
              const y = 148 - pt.rate * 124;
              return (
                <g key={pt.minutes}>
                  <circle cx={x} cy={y} r="3.5" fill="#10B981" />
                  <text x={x} y="165" textAnchor="middle" fill="#64748B" fontSize="9" fontFamily="JetBrains Mono">
                    {pt.minutes}м
                  </text>
                </g>
              );
            })}
          </svg>
        </section>
      </div>

      {/* Transition Friction Matrix & Cleaned Anomalies Preview */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <section className="lg:col-span-7 bg-[#131A26] border border-[#232E42] rounded-lg p-4 space-y-3">
          <div>
            <h2 className="text-sm font-semibold text-[#F8FAFC]">Матрица «трамплинов» (трение перехода A → B)</h2>
            <p className="text-xs text-[#94A3B8]">
              &lt;1.00 — лёгкий трамплин (зелёный) · &gt;1.20 — тяжёлый залипший переход (красный)
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-[11px] border-collapse font-mono tabular-nums">
              <thead>
                <tr className="text-[#94A3B8]">
                  <th className="py-1.5 pr-2 text-left font-sans">Из \ В</th>
                  {MATRIX_CATS.map((c) => (
                    <th key={c} className="py-1.5 px-1.5 text-center font-sans font-medium">
                      {CAT_LABELS[c]}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {MATRIX_CATS.map((fromCat) => (
                  <tr key={fromCat} className="border-t border-[#1E293B]">
                    <td className="py-1.5 pr-2 font-sans text-[#CBD5E1] font-medium">{CAT_LABELS[fromCat]}</td>
                    {MATRIX_CATS.map((toCat) => {
                      const val = dna.transitionFriction[fromCat]?.[toCat] ?? 1.0;
                      const bg =
                        val <= 0.88
                          ? 'bg-[#064E3B]/60 text-[#6EE7B7]'
                          : val >= 1.25
                            ? 'bg-[#7F1D1D]/55 text-[#FCA5A5]'
                            : 'bg-[#0B0F17] text-[#94A3B8]';
                      return (
                        <td key={toCat} className={`py-1.5 px-1.5 text-center border border-[#131A26] ${bg}`}>
                          {val.toFixed(2)}×
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="lg:col-span-5 bg-[#131A26] border border-[#232E42] rounded-lg p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#F8FAFC]">Журнал чистки аномалий CSV</h2>
            <AlertTriangle className="w-4 h-4 text-[#F59E0B]" />
          </div>
          <div className="max-h-[210px] overflow-y-auto divide-y divide-[#1E293B] text-xs">
            {dna.cleanedAnomalies
              .filter((a) => a.reason !== 'micro_glitch')
              .slice(0, 14)
              .map((a, idx) => (
                <div key={`${a.startedAt}-${idx}`} className="py-2 flex items-baseline justify-between gap-2">
                  <div>
                    <div className="text-[#E2E8F0] font-medium">{a.activity}</div>
                    <div className="text-[11px] text-[#64748B] font-mono">{a.startedAt}</div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="font-mono tabular-nums text-[#F59E0B]">
                      {(a.durationMinutes / 60).toFixed(1)} ч
                    </div>
                    <div className="text-[10px] text-[#94A3B8]">
                      {a.reason === 'retroactive_practice' ? 'задним числом' : 'забыт таймер'}
                    </div>
                  </div>
                </div>
              ))}
            {dna.cleanedAnomalies.filter((a) => a.reason !== 'micro_glitch').length === 0 && (
              <div className="py-6 text-center text-[#94A3B8]">Крупных аномалий не обнаружено.</div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
