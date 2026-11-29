import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Activity, Cpu, Square } from 'lucide-react';
import {
  CalibratedDNA,
  DEFAULT_PHYSICS_CONFIG,
  PhysicsConfig,
  SerializedModel,
  SimState,
  TrainingTelemetryPoint,
} from './sim/types';
import { buildFallbackDNA, calibrateFromSttCsv } from './sim/csvParser';
import { createInitialState, createRng, RngFn, stepEnvironment } from './sim/lifeEnv';
import { MaskablePPOAgent, selectHeroicBlitzAction, validateSerializedModel } from './rl/ppo';
import { PRETRAINED_CHECKPOINTS, PRETRAINED_HISTORY } from './rl/pretrainedModels';
import type { WorkerInboundMessage, WorkerOutboundMessage } from './rl/trainer.worker';
import { BrainPresetId, ColonyView } from './components/ColonyView';

const TrainingLabView = lazy(() =>
  import('./components/TrainingLabView').then((m) => ({ default: m.TrainingLabView }))
);
const DnaCalibrationView = lazy(() =>
  import('./components/DnaCalibrationView').then((m) => ({ default: m.DnaCalibrationView }))
);
const CoPilotView = lazy(() =>
  import('./components/CoPilotView').then((m) => ({ default: m.CoPilotView }))
);
const DailyQuestsView = lazy(() =>
  import('./components/DailyQuestsView').then((m) => ({ default: m.DailyQuestsView }))
);
const PhysicsPcView = lazy(() =>
  import('./components/PhysicsPcView').then((m) => ({ default: m.PhysicsPcView }))
);

type TabId = 'colony' | 'quests' | 'training' | 'dna' | 'copilot' | 'physics';

const TABS: { id: TabId; label: string }[] = [
  { id: 'colony', label: 'Колония' },
  { id: 'quests', label: 'Дейлики и Тесты' },
  { id: 'training', label: 'Обучение ИИ' },
  { id: 'dna', label: 'ДНК логов' },
  { id: 'copilot', label: 'Штурман' },
  { id: 'physics', label: 'Физика и ПК' },
];

const ATTACHED_CSV_URL = '/assets/aistudio/stt_records_20261129_220715_7e48f6c4.csv';
const CUSTOM_MODEL_STORAGE_KEY = 'chronos-twin-custom-ppo-v5';

function loadSavedCustomModel(): SerializedModel | null {
  try {
    const raw = window.localStorage.getItem(CUSTOM_MODEL_STORAGE_KEY);
    if (!raw) return null;
    const res = validateSerializedModel(JSON.parse(raw));
    return res.ok ? res.model : null;
  } catch {
    return null;
  }
}

export default function App() {
  const [activeTab, setActiveTab] = useState<TabId>('colony');
  const [dna, setDna] = useState<CalibratedDNA>(() => buildFallbackDNA());
  const [config, setConfig] = useState<PhysicsConfig>(() => ({ ...DEFAULT_PHYSICS_CONFIG }));

  // Neural brains
  const [customModel, setCustomModel] = useState<SerializedModel | null>(() => loadSavedCustomModel());
  const [selectedBrain, setSelectedBrain] = useState<BrainPresetId>('master');

  // Colony playback state — starts in user's real Nov-29 CNS Coma state (12% macro reserve, ~30% morning tank, 8% practice habit, 88% YouTube habit)
  const [simState, setSimState] = useState<SimState>(() =>
    createInitialState(DEFAULT_PHYSICS_CONFIG, {
      initialHabit: 0.08,
      initialDopamineHabit: 0.88,
      initialMacroWill: 12,
      startHour: 9,
    })
  );
  const [isPlaying, setIsPlaying] = useState<boolean>(true);
  const [speed, setSpeed] = useState<1 | 10 | 60>(1);
  const simRngRef = useRef<RngFn>(createRng(2026));

  // Web Worker PPO training state
  const workerRef = useRef<Worker | null>(null);
  const [isTraining, setIsTraining] = useState<boolean>(false);
  const [trainProgress, setTrainProgress] = useState<{ completed: number; total: number }>({
    completed: 0,
    total: 0,
  });
  const [trainingHistory, setTrainingHistory] = useState<TrainingTelemetryPoint[]>(
    () => PRETRAINED_HISTORY
  );
  const [workerError, setWorkerError] = useState<string | null>(null);

  // Auto-load user's real attached Simple Time Tracker CSV on mount
  useEffect(() => {
    let cancelled = false;
    fetch(ATTACHED_CSV_URL)
      .then((res) => (res.ok ? res.text() : Promise.reject(new Error('CSV not found'))))
      .then((csvText) => {
        if (cancelled || !csvText.trim()) return;
        const calibrated = calibrateFromSttCsv(csvText, 'stt_records_20261129_220715.csv');
        setDna(calibrated);
        setConfig((prev) => ({
          ...prev,
          dailyChoresTargetHours: calibrated.dailyChoresHours,
        }));
      })
      .catch(() => {
        // Fallback DNA already initialized cleanly
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Resolve active neural model for Training Lab / Co-Pilot / Physics export
  const activeNeuralModel: SerializedModel = useMemo(() => {
    if (selectedBrain === 'custom' && customModel) return customModel;
    if (selectedBrain === 'novice') return PRETRAINED_CHECKPOINTS.novice;
    if (selectedBrain === 'intermediate') return PRETRAINED_CHECKPOINTS.intermediate;
    return customModel ?? PRETRAINED_CHECKPOINTS.master;
  }, [selectedBrain, customModel]);

  // Memoize instantiated PPO agent for the selected colony brain
  const colonyAgent = useMemo(() => {
    if (selectedBrain === 'heroic') return null;
    const model =
      selectedBrain === 'custom' && customModel
        ? customModel
        : selectedBrain === 'novice'
          ? PRETRAINED_CHECKPOINTS.novice
          : selectedBrain === 'intermediate'
            ? PRETRAINED_CHECKPOINTS.intermediate
            : PRETRAINED_CHECKPOINTS.master;
    return MaskablePPOAgent.fromSerializedModel(model);
  }, [selectedBrain, customModel]);

  const activeColonyBrainLabel = useMemo(() => {
    if (selectedBrain === 'heroic') return 'Штурм 4ч (база без RL)';
    if (selectedBrain === 'custom' && customModel) return customModel.name;
    if (selectedBrain === 'novice') return PRETRAINED_CHECKPOINTS.novice.name;
    if (selectedBrain === 'intermediate') return PRETRAINED_CHECKPOINTS.intermediate.name;
    return PRETRAINED_CHECKPOINTS.master.name;
  }, [selectedBrain, customModel]);

  // Single 15-min step executor
  const advanceTicks = useCallback(
    (tickCount: number) => {
      setSimState((prev) => {
        let cur = prev;
        for (let i = 0; i < tickCount; i++) {
          const action = colonyAgent
            ? colonyAgent.evaluate(cur, config, dna, simRngRef.current, false).action
            : selectHeroicBlitzAction(cur, config, dna);
          const res = stepEnvironment(cur, action, config, dna, simRngRef.current);
          cur = res.state;
        }
        return cur;
      });
    },
    [colonyAgent, config, dna]
  );

  // Simulation playback interval (active only when playing & on Colony tab)
  useEffect(() => {
    if (!isPlaying || activeTab !== 'colony') return;
    const intervalMs = speed === 1 ? 650 : speed === 10 ? 130 : 45;
    const ticksPerBeat = speed === 60 ? 3 : 1;
    const timer = window.setInterval(() => {
      advanceTicks(ticksPerBeat);
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [isPlaying, speed, activeTab, advanceTicks]);

  const handleResetSim = useCallback(() => {
    simRngRef.current = createRng(2026);
    setSimState(
      createInitialState(config, {
        initialHabit: 0.08,
        initialDopamineHabit: dna.initialDopamineHabit,
        initialMacroWill: 12,
        startHour: 9,
      })
    );
  }, [config, dna.initialDopamineHabit]);

  const handleSelectBrain = useCallback(
    (id: BrainPresetId) => {
      setSelectedBrain(id);
      simRngRef.current = createRng(2026);
      setSimState(
        createInitialState(config, {
          initialHabit: 0.08,
          initialDopamineHabit: dna.initialDopamineHabit,
          initialMacroWill: 12,
          startHour: 9,
        })
      );
    },
    [config, dna.initialDopamineHabit]
  );

  // Clean up Web Worker on unmount
  useEffect(() => {
    return () => {
      workerRef.current?.terminate();
      workerRef.current = null;
    };
  }, []);

  const handleStopTraining = useCallback(() => {
    if (workerRef.current) {
      const stopMsg: WorkerInboundMessage = { type: 'STOP_TRAIN' };
      workerRef.current.postMessage(stopMsg);
    }
  }, []);

  const handleStartTraining = useCallback(
    (mode: 'scratch' | 'warm_start', totalUpdates: number, configOverride?: PhysicsConfig) => {
      setWorkerError(null);
      if (workerRef.current) {
        workerRef.current.terminate();
      }
      const worker = new Worker(new URL('./rl/trainer.worker.ts', import.meta.url), { type: 'module' });
      workerRef.current = worker;

      setIsTraining(true);
      setTrainProgress({ completed: 0, total: totalUpdates });
      if (mode === 'scratch') {
        setTrainingHistory([]);
      }

      worker.onmessage = (event: MessageEvent<WorkerOutboundMessage>) => {
        const msg = event.data;
        if (msg.type === 'PROGRESS') {
          setTrainProgress({ completed: msg.completedUpdates, total: msg.totalUpdates });
          setTrainingHistory((prev) => [...prev.slice(-240), msg.point]);
          if (msg.snapshotModel) {
            setCustomModel(msg.snapshotModel);
            setSelectedBrain('custom');
          }
        } else if (msg.type === 'COMPLETE') {
          setIsTraining(false);
          setCustomModel(msg.model);
          setSelectedBrain('custom');
          worker.terminate();
          workerRef.current = null;
        } else if (msg.type === 'ERROR') {
          setIsTraining(false);
          setWorkerError(msg.message);
          worker.terminate();
          workerRef.current = null;
        }
      };

      worker.onerror = () => {
        setIsTraining(false);
        setWorkerError('Сбой Web Worker при обучении PPO.');
        worker.terminate();
        workerRef.current = null;
      };

      const startMsg: WorkerInboundMessage = {
        type: 'START_TRAIN',
        mode,
        initialModel: mode === 'warm_start' ? activeNeuralModel : undefined,
        totalUpdates,
        config: configOverride ?? config,
        dna,
        seed: Math.floor(Math.random() * 100000),
      };
      worker.postMessage(startMsg);
    },
    [activeNeuralModel, config, dna]
  );

  const handleUpdateConfig = useCallback((patch: Partial<PhysicsConfig>) => {
    setConfig((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleResetConfig = useCallback(() => {
    setConfig({
      ...DEFAULT_PHYSICS_CONFIG,
      dailyChoresTargetHours: dna.dailyChoresHours,
    });
  }, [dna.dailyChoresHours]);

  const handleUploadCsv = useCallback((csvText: string, fileName: string) => {
    const calibrated = calibrateFromSttCsv(csvText, fileName);
    setDna(calibrated);
    setConfig((prev) => ({
      ...prev,
      dailyChoresTargetHours: calibrated.dailyChoresHours,
    }));
  }, []);

  // Persist custom model in localStorage when trained or imported
  useEffect(() => {
    try {
      if (customModel) {
        window.localStorage.setItem(CUSTOM_MODEL_STORAGE_KEY, JSON.stringify(customModel));
      } else {
        window.localStorage.removeItem(CUSTOM_MODEL_STORAGE_KEY);
      }
    } catch {
      // Ignore storage quota errors
    }
  }, [customModel]);

  const handleImportModel = useCallback((model: SerializedModel) => {
    setCustomModel(model);
    setSelectedBrain('custom');
  }, []);

  const handleActivateModel = useCallback((model: SerializedModel) => {
    if (model === PRETRAINED_CHECKPOINTS.master) {
      setSelectedBrain('master');
      setTrainingHistory(PRETRAINED_HISTORY);
    } else {
      setCustomModel(model);
      setSelectedBrain('custom');
    }
  }, []);

  return (
    <div className="min-h-screen bg-[#0B0F17] text-[#E2E8F0] flex flex-col">
      {/* 3-Zone Top Bar: Wordmark | 5 Single-Line Tabs | 1 Primary CTA */}
      <header className="sticky top-0 z-30 h-14 bg-[#0D131E]/95 backdrop-blur border-b border-[#1E293B]">
        <div className="max-w-[1440px] mx-auto h-full px-4 sm:px-6 flex items-center justify-between gap-4">
          {/* Left: Brand Wordmark */}
          <button
            type="button"
            onClick={() => setActiveTab('colony')}
            className="flex items-center gap-2.5 text-left shrink-0 cursor-pointer"
          >
            <Activity className="w-5 h-5 text-[#38BDF8]" />
            <div className="leading-tight">
              <div className="text-sm font-bold tracking-tight text-[#F8FAFC]">Chronos Twin</div>
              <div className="text-[10px] font-mono text-[#64748B] hidden sm:block">RL LIFE SIMULATOR</div>
            </div>
          </button>

          {/* Center: 5 Single-Line Navigation Tabs */}
          <nav aria-label="Разделы симулятора" className="flex items-center gap-1 overflow-x-auto no-scrollbar">
            {TABS.map((t) => {
              const active = activeTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setActiveTab(t.id)}
                  aria-current={active ? 'page' : undefined}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'bg-[#172234] text-[#F8FAFC]'
                      : 'text-[#94A3B8] hover:text-[#F8FAFC] hover:bg-[#131A26]'
                  }`}
                >
                  {t.label}
                </button>
              );
            })}
          </nav>

          {/* Right: 1 Primary CTA */}
          <div className="shrink-0">
            {isTraining ? (
              <button
                type="button"
                onClick={handleStopTraining}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-md bg-[#EF4444] text-white hover:bg-[#DC2626] transition-colors whitespace-nowrap cursor-pointer"
              >
                <Square className="w-3.5 h-3.5" />
                Стоп ({trainProgress.completed}/{trainProgress.total})
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setActiveTab('training');
                  handleStartTraining('warm_start', 30);
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-md bg-[#38BDF8] text-[#0B0F17] hover:bg-[#7DD3FC] transition-colors whitespace-nowrap cursor-pointer"
              >
                <Cpu className="w-3.5 h-3.5" />
                Обучить ИИ
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto px-4 sm:px-6 py-5">
        {workerError && (
          <div
            role="alert"
            className="mb-4 px-4 py-2.5 rounded-md bg-[#7F1D1D]/40 border border-[#EF4444] text-xs text-[#FCA5A5]"
          >
            {workerError}
          </div>
        )}

        {activeTab === 'colony' && (
          <ColonyView
            state={simState}
            config={config}
            dna={dna}
            isPlaying={isPlaying}
            speed={speed}
            selectedBrain={selectedBrain}
            hasCustomModel={customModel !== null}
            activeModelName={activeColonyBrainLabel}
            onTogglePlay={() => setIsPlaying((p) => !p)}
            onChangeSpeed={setSpeed}
            onStepOnce={() => advanceTicks(1)}
            onResetSim={handleResetSim}
            onSelectBrain={handleSelectBrain}
          />
        )}

        <Suspense
          fallback={
            <div className="bg-[#131A26] border border-[#232E42] rounded-lg p-6 text-xs text-[#94A3B8]">
              Загрузка раздела...
            </div>
          }
        >
          {activeTab === 'quests' && (
            <DailyQuestsView
              activeModel={activeNeuralModel}
              config={config}
              dna={dna}
              onApplyCalibratedPhysics={handleUpdateConfig}
              onRetrainWithCalibratedPhysics={(patch) => {
                const nextConfig = { ...config, ...patch };
                setConfig(nextConfig);
                setActiveTab('training');
                handleStartTraining('warm_start', 60, nextConfig);
              }}
            />
          )}

          {activeTab === 'training' && (
            <TrainingLabView
              config={config}
              dna={dna}
              activeModel={activeNeuralModel}
              noviceModel={PRETRAINED_CHECKPOINTS.novice}
              masterModel={PRETRAINED_CHECKPOINTS.master}
              history={trainingHistory}
              isTraining={isTraining}
              trainProgress={trainProgress}
              onStartTraining={handleStartTraining}
              onStopTraining={handleStopTraining}
              onUpdateConfig={handleUpdateConfig}
              onActivateModel={handleActivateModel}
            />
          )}

          {activeTab === 'dna' && (
            <DnaCalibrationView dna={dna} config={config} onUploadCsv={handleUploadCsv} />
          )}

          {activeTab === 'copilot' && (
            <CoPilotView activeModel={activeNeuralModel} config={config} dna={dna} />
          )}

          {activeTab === 'physics' && (
            <PhysicsPcView
              config={config}
              dna={dna}
              activeModel={activeNeuralModel}
              isTraining={isTraining}
              onUpdateConfig={handleUpdateConfig}
              onResetConfig={handleResetConfig}
              onImportModel={handleImportModel}
              onStartWarmRetrain={() => {
                setActiveTab('training');
                handleStartTraining('warm_start', 30);
              }}
            />
          )}
        </Suspense>
      </main>
    </div>
  );
}
