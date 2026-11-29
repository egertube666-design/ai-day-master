import React, { useRef, useState } from 'react';
import { Download, Upload, RotateCcw, Zap, CheckCircle2, AlertCircle, Cpu } from 'lucide-react';
import { CalibratedDNA, DEFAULT_PHYSICS_CONFIG, PhysicsConfig, SerializedModel } from '../sim/types';
import { validateSerializedModel } from '../rl/ppo';
import { buildPcTrainingPackZip, triggerFileDownload } from '../utils/pcPackExporter';

interface PhysicsPcViewProps {
  config: PhysicsConfig;
  dna: CalibratedDNA;
  activeModel: SerializedModel;
  isTraining: boolean;
  onUpdateConfig: (patch: Partial<PhysicsConfig>) => void;
  onResetConfig: () => void;
  onImportModel: (model: SerializedModel) => void;
  onStartWarmRetrain: () => void;
}

export const PhysicsPcView: React.FC<PhysicsPcViewProps> = ({
  config,
  dna,
  activeModel,
  isTraining,
  onUpdateConfig,
  onResetConfig,
  onImportModel,
  onStartWarmRetrain,
}) => {
  const modelFileRef = useRef<HTMLInputElement | null>(null);
  const [downloadingZip, setDownloadingZip] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const handleDownloadPcPack = async () => {
    setDownloadingZip(true);
    setStatusMsg(null);
    try {
      const blob = await buildPcTrainingPackZip(config, dna, activeModel);
      triggerFileDownload(blob, 'chronos-twin-pc-trainer.zip');
      setStatusMsg({
        kind: 'ok',
        text: 'Пакет chronos-twin-pc-trainer.zip скачан: распакуй и запусти train_pc.bat (Windows) или train_pc.sh (Linux/macOS).',
      });
    } catch {
      setStatusMsg({ kind: 'err', text: 'Не удалось собрать ZIP-архив для ПК.' });
    } finally {
      setDownloadingZip(false);
    }
  };

  const handleExportModelJson = () => {
    const blob = new Blob([JSON.stringify(activeModel, null, 2)], { type: 'application/json' });
    triggerFileDownload(blob, `chronos-model-epoch-${activeModel.epoch}.json`);
    setStatusMsg({
      kind: 'ok',
      text: `Веса модели "${activeModel.name}" экспортированы в JSON.`,
    });
  };

  const handleImportModelFile = async (file: File) => {
    try {
      const text = await file.text();
      const parsed: unknown = JSON.parse(text);
      const res = validateSerializedModel(parsed);
      if (!res.ok) {
        setStatusMsg({ kind: 'err', text: res.error });
        return;
      }
      onImportModel(res.model);
      setStatusMsg({
        kind: 'ok',
        text: `Импортирована модель "${res.model.name}" (Эпоха ${res.model.epoch}, ${res.model.totalStepsTrained.toLocaleString('ru-RU')} шагов, hidden=${res.model.hiddenDim}).`,
      });
    } catch {
      setStatusMsg({
        kind: 'err',
        text: 'Файл не является корректным JSON или повреждён.',
      });
    }
  };

  return (
    <div className="space-y-5">
      {/* PC Local Training Pack & Model Import/Export Hub */}
      <section className="bg-[#131A26] border border-[#232E42] rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-xl font-bold text-[#F8FAFC] flex items-center gap-2">
              <Cpu className="w-5 h-5 text-[#38BDF8]" />
              Физика среды, дообучение и локальный ПК-тренер (.bat)
            </h1>
            <p className="text-sm text-[#94A3B8]">
              Крути параметры биологии под себя, дообучай нейросеть прямо в браузере или выгрузи готовый Python + PyTorch
              пакет для обучения на миллионы виртуальных шагов дома на ПК.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleDownloadPcPack}
              disabled={downloadingZip}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-md bg-[#38BDF8] text-[#0B0F17] hover:bg-[#7DD3FC] transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
            >
              <Download className="w-3.5 h-3.5" />
              {downloadingZip ? 'Собираю ZIP...' : 'Скачать пакет для ПК (.zip + .bat)'}
            </button>

            <input
              ref={modelFileRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleImportModelFile(f);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => modelFileRef.current?.click()}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold rounded-md border border-[#334155] text-[#E2E8F0] hover:bg-[#1E293B] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              Импорт модели (.json)
            </button>

            <button
              type="button"
              onClick={handleExportModelJson}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-md border border-[#232E42] text-[#94A3B8] hover:text-white hover:bg-[#1E293B] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Экспорт весов
            </button>
          </div>
        </div>

        {statusMsg && (
          <div
            role="status"
            className={`flex items-start gap-2 text-xs rounded p-3 border ${
              statusMsg.kind === 'ok'
                ? 'bg-[#064E3B]/35 border-[#10B981]/50 text-[#6EE7B7]'
                : 'bg-[#7F1D1D]/35 border-[#EF4444]/60 text-[#FCA5A5]'
            }`}
          >
            {statusMsg.kind === 'ok' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            )}
            <span>{statusMsg.text}</span>
          </div>
        )}

        {/* What's inside the PC pack */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-3 border-t border-[#1E293B] text-xs">
          <div className="bg-[#0B0F17] border border-[#1E293B] rounded p-3 space-y-1">
            <div className="font-mono text-[#38BDF8] font-semibold">1. train_pc.bat / train_pc.sh</div>
            <p className="text-[#94A3B8]">
              Сам создаст Python venv, поставит PyTorch и запустит 32 параллельных двойника на выбор: 500k / 2M / 8M шагов.
            </p>
          </div>
          <div className="bg-[#0B0F17] border border-[#1E293B] rounded p-3 space-y-1">
            <div className="font-mono text-[#10B981] font-semibold">2. life_env.py + твоя ДНК</div>
            <p className="text-[#94A3B8]">
              1:1 зеркало физики (два бака, кома ЦНС, пульс 10с/20с, быт) вместе с твоими physics_config.json и calibrated_dna.json.
            </p>
          </div>
          <div className="bg-[#0B0F17] border border-[#1E293B] rounded p-3 space-y-1">
            <div className="font-mono text-[#F59E0B] font-semibold">3. trained_policy.json → сюда</div>
            <p className="text-[#94A3B8]">
              Готовые веса Actor-Critic загружаются обратно кнопкой «Импорт модели (.json)» и сразу управляют Колонией и Штурманом.
            </p>
          </div>
        </div>
      </section>

      {/* Physics Tuning Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Column 1: Dual Willpower Tanks & Goals */}
        <section className="bg-[#131A26] border border-[#232E42] rounded-lg p-4 space-y-4">
          <div className="flex items-baseline justify-between">
            <h2 className="text-sm font-semibold text-[#F8FAFC]">Два бака воли, кома ЦНС и обязательства</h2>
            <button
              type="button"
              onClick={onResetConfig}
              className="inline-flex items-center gap-1 text-xs text-[#94A3B8] hover:text-white cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              Сброс
            </button>
          </div>

          <div className="space-y-3.5">
            <ConfigSlider
              id="cfg-work-target"
              label="Обязательная квота работы в сутки"
              value={config.dailyWorkTargetHours}
              min={1}
              max={6}
              step={0.5}
              display={`${config.dailyWorkTargetHours.toFixed(1)} ч`}
              onChange={(v) => onUpdateConfig({ dailyWorkTargetHours: v })}
            />
            <ConfigSlider
              id="cfg-chores-target"
              label="Квота быта (еда, магазин, посуда)"
              value={config.dailyChoresTargetHours}
              min={0.5}
              max={3.5}
              step={0.25}
              display={`${config.dailyChoresTargetHours.toFixed(2)} ч`}
              onChange={(v) => onUpdateConfig({ dailyChoresTargetHours: v })}
            />
            <ConfigSlider
              id="cfg-base-will"
              label="Стартовый потолок суточного бака (Habit = 0)"
              value={config.baseWillpowerCap}
              min={20}
              max={65}
              step={1}
              display={`${config.baseWillpowerCap} ед.`}
              onChange={(v) => onUpdateConfig({ baseWillpowerCap: v })}
            />
            <ConfigSlider
              id="cfg-overdraft"
              label="Штраф овердрафта из Большого бака (кредит)"
              value={config.overdraftMultiplier}
              min={1.2}
              max={3.5}
              step={0.1}
              display={`×${config.overdraftMultiplier.toFixed(1)}`}
              onChange={(v) => onUpdateConfig({ overdraftMultiplier: v })}
            />
            <ConfigSlider
              id="cfg-coma-enter"
              label="Порог входа в кому ЦНС (Большой бак)"
              value={config.comaEnterThreshold}
              min={10}
              max={35}
              step={1}
              display={`<${config.comaEnterThreshold}%`}
              onChange={(v) =>
                onUpdateConfig({
                  comaEnterThreshold: v,
                  comaExitThreshold: Math.max(v + 15, config.comaExitThreshold),
                })
              }
            />
            <ConfigSlider
              id="cfg-coma-exit"
              label="Порог выхода из комы ЦНС (гистерезис)"
              value={config.comaExitThreshold}
              min={30}
              max={65}
              step={1}
              display={`≥${config.comaExitThreshold}%`}
              onChange={(v) => onUpdateConfig({ comaExitThreshold: Math.max(config.comaEnterThreshold + 10, v) })}
            />
          </div>
        </section>

        {/* Column 2: 10s/20s Pulse Mechanics & Anti-Cheat Physics */}
        <section className="bg-[#131A26] border border-[#232E42] rounded-lg p-4 space-y-4">
          <div className="flex items-baseline justify-between">
            <h2 className="text-sm font-semibold text-[#F8FAFC]">Механика шара 10с/20с и физика срывов</h2>
            <span className="text-[11px] font-mono text-[#38BDF8]">
              {config.enablePulseActions ? 'Пульс ВКЛ' : 'Пульс ВЫКЛ'}
            </span>
          </div>

          <div className="space-y-3.5">
            <ConfigSlider
              id="cfg-pulse-prac"
              label="Зачёт практики в режиме 10с/20с"
              value={config.pulsePracticeRate}
              min={0.15}
              max={0.5}
              step={0.01}
              display={`${config.pulsePracticeRate.toFixed(2)}×`}
              onChange={(v) => onUpdateConfig({ pulsePracticeRate: v })}
            />
            <ConfigSlider
              id="cfg-pulse-work"
              label="Зачёт работы в режиме 10с/20с"
              value={config.pulseWorkRate}
              min={0.45}
              max={0.95}
              step={0.05}
              display={`${config.pulseWorkRate.toFixed(2)}×`}
              onChange={(v) => onUpdateConfig({ pulseWorkRate: v })}
            />
            <ConfigSlider
              id="cfg-pulse-decay"
              label="Привыкание к шару (падение свежести за 15м)"
              value={config.pulseHabituationDecay}
              min={0.05}
              max={0.3}
              step={0.01}
              display={`−${Math.round(config.pulseHabituationDecay * 100)}%`}
              onChange={(v) => onUpdateConfig({ pulseHabituationDecay: v })}
            />
            <ConfigSlider
              id="cfg-pulse-warmup"
              label="Скидка на вход в чистую практику после пульса"
              value={config.pulseWarmupDiscount}
              min={0.05}
              max={0.5}
              step={0.05}
              display={`−${Math.round(config.pulseWarmupDiscount * 100)}%`}
              onChange={(v) => onUpdateConfig({ pulseWarmupDiscount: v })}
            />
            <ConfigSlider
              id="cfg-first-chip"
              label="Эффект «первой чипсины» (скачок тяги от YouTube)"
              value={config.firstChipCravingSpike}
              min={15}
              max={55}
              step={1}
              display={`+${config.firstChipCravingSpike}`}
              onChange={(v) => onUpdateConfig({ firstChipCravingSpike: v })}
            />
            <ConfigSlider
              id="cfg-startup-friction"
              label="КПД 1-го 15-минутного слота (налог разгона)"
              value={config.startupFrictionEfficiency}
              min={0.4}
              max={0.9}
              step={0.05}
              display={`${Math.round(config.startupFrictionEfficiency * 100)}%`}
              onChange={(v) => onUpdateConfig({ startupFrictionEfficiency: v })}
            />
          </div>

          <div className="pt-3 border-t border-[#1E293B] flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-[#94A3B8]">
              Изменил правила? Запусти быстрое дообучение, чтобы ИИ адаптировался к новой физике.
            </p>
            <button
              type="button"
              onClick={onStartWarmRetrain}
              disabled={isTraining}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold rounded-md bg-[#10B981] text-[#0B0F17] hover:bg-[#34D399] transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              <Zap className="w-3.5 h-3.5" />
              Дообучить под новые правила
            </button>
          </div>
        </section>
      </div>

      {/* Reference defaults info */}
      <div className="text-xs text-[#64748B] font-mono tabular-nums flex flex-wrap justify-between gap-2 px-1">
        <span>
          Текущая модель: {activeModel.name} · Архитектура: {activeModel.obsDim} → {activeModel.hiddenDim} →{' '}
          {activeModel.hiddenDim} → {activeModel.numActions}
        </span>
        <span>
          Базовые значения: W_max={DEFAULT_PHYSICS_CONFIG.baseWillpowerCap}, Overdraft=×
          {DEFAULT_PHYSICS_CONFIG.overdraftMultiplier}, Pulse={DEFAULT_PHYSICS_CONFIG.pulsePracticeRate}×
        </span>
      </div>
    </div>
  );
};

function ConfigSlider({
  id,
  label,
  value,
  min,
  max,
  step,
  display,
  onChange,
}: {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  display: string;
  onChange: (v: number) => void;
}) {
  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <label htmlFor={id} className="text-[#CBD5E1]">
          {label}
        </label>
        <span className="font-mono tabular-nums text-[#F8FAFC] font-semibold">{display}</span>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full accent-[#38BDF8] cursor-pointer"
      />
    </div>
  );
}
