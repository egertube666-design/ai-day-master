import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Square } from 'lucide-react';
import {
  CalibratedDNA,
  DEFAULT_PHYSICS_CONFIG,
  PhysicsConfig,
  SerializedModel,
  SimState,
  TICKS_PER_DAY,
} from './sim/types';
import { buildFallbackDNA, calibrateFromSttCsv } from './sim/csvParser';
import { ExperimentsSummaryResponse, getTodayDateKey } from './sim/experiments';
import {
  computeRollingHistoryFromRealDays,
  createEmptyRealDay,
  RealDayRecord,
  RealDaysSummaryResponse,
} from './sim/realDays';
import {
  computeDailyWillCap,
  createInitialState,
  createRng,
  RngFn,
  stepEnvironment,
} from './sim/lifeEnv';
import { MaskablePPOAgent, selectHeroicBlitzAction, validateSerializedModel } from './rl/ppo';
import { PRETRAINED_CHECKPOINTS } from './rl/pretrainedModels';
import type { WorkerInboundMessage, WorkerOutboundMessage } from './rl/trainer.worker';
import {
  BrainPresetId,
  ColonyMode,
  ColonyView,
  SimDaySnapshotEntry,
} from './components/ColonyView';
import { DailyQuestsView } from './components/DailyQuestsView';

type TabId = 'colony' | 'quests';

const TABS: { id: TabId; label: string }[] = [
  { id: 'colony', label: 'Колония' },
  { id: 'quests', label: 'Дейлики и Тесты' },
];

const CUSTOM_MODEL_STORAGE_KEY = 'chronos-twin-custom-ppo-v8';
const MAX_SIM_HISTORY_DAYS = 10;

const APP_DEFAULT_CONFIG: PhysicsConfig = {
  ...DEFAULT_PHYSICS_CONFIG,
  morningCapMode: 'auto_db',
  autoMorningCapRatio: 1.0,
};

function buildInitialTwinState(cfg: PhysicsConfig, dnaData: CalibratedDNA): SimState {
  const wakeHour = (dnaData.preferredSleepStartHour + dnaData.avgSleepHours) % 24;
  const isSimComa = (cfg.morningCapMode ?? 'auto_db') === 'sim_coma';
  return createInitialState(cfg, {
    initialHabit: 0.08,
    initialDopamineHabit: dnaData.initialDopamineHabit,
    initialMacroWill: isSimComa ? 12 : 65,
    startHour: wakeHour,
    preFillMorningSleep: {
      bedHour: dnaData.preferredSleepStartHour,
      sleepHours: dnaData.avgSleepHours,
    },
  });
}

function buildInitialHistoryFromState(st: SimState): SimDaySnapshotEntry[] {
  const snaps: (SimState | null)[] = Array(TICKS_PER_DAY).fill(null);
  snaps[st.tickInDay] = st;
  return [{ day: st.day, snapshots: snaps }];
}

function appendStatesToHistory(
  prevHistory: SimDaySnapshotEntry[],
  states: SimState[]
): SimDaySnapshotEntry[] {
  if (states.length === 0) return prevHistory;
  const map = new Map<number, (SimState | null)[]>();
  for (const entry of prevHistory) {
    map.set(entry.day, entry.snapshots.slice());
  }
  for (const st of states) {
    let arr = map.get(st.day);
    if (!arr) {
      arr = Array(TICKS_PER_DAY).fill(null);
      map.set(st.day, arr);
    }
    arr[st.tickInDay] = st;
  }
  const sortedDays = Array.from(map.keys()).sort((a, b) => a - b);
  const keptDays = sortedDays.slice(Math.max(0, sortedDays.length - MAX_SIM_HISTORY_DAYS));
  return keptDays.map((d) => ({ day: d, snapshots: map.get(d)! }));
}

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
  const [colonyMode, setColonyMode] = useState<ColonyMode>('sim');
  const [dna, setDna] = useState<CalibratedDNA>(() => buildFallbackDNA());
  const [config, setConfig] = useState<PhysicsConfig>(() => ({ ...APP_DEFAULT_CONFIG }));

  // Neural brains
  const [customModel, setCustomModel] = useState<SerializedModel | null>(() => loadSavedCustomModel());
  const [selectedBrain, setSelectedBrain] = useState<BrainPresetId>('master');

  // Colony playback state + multi-day 96-slot snapshot history for rollback/scrubbing
  const [simState, setSimState] = useState<SimState>(() =>
    buildInitialTwinState(APP_DEFAULT_CONFIG, buildFallbackDNA())
  );
  const [simHistoryDays, setSimHistoryDays] = useState<SimDaySnapshotEntry[]>(() =>
    buildInitialHistoryFromState(buildInitialTwinState(APP_DEFAULT_CONFIG, buildFallbackDNA()))
  );
  const [isPlaying, setIsPlaying] = useState<boolean>(true);
  const [speed, setSpeed] = useState<1 | 10 | 60>(1);
  const simRngRef = useRef<RngFn>(createRng(2026));

  // Background Web Worker PPO fine-tuning state
  const workerRef = useRef<Worker | null>(null);
  const [isTraining, setIsTraining] = useState<boolean>(false);
  const [trainProgress, setTrainProgress] = useState<{ completed: number; total: number }>({
    completed: 0,
    total: 0,
  });
  const [workerError, setWorkerError] = useState<string | null>(null);
  const [bootstrapExperiments, setBootstrapExperiments] = useState<ExperimentsSummaryResponse | null>(null);
  const [bootstrapRealDays, setBootstrapRealDays] = useState<RealDaysSummaryResponse | null>(null);

  // Shared real-day record + in-memory cache so Colony ("Мой реальный день") and Quests stay in sync
  const [selectedRealDay, setSelectedRealDay] = useState<RealDayRecord>(() =>
    createEmptyRealDay(getTodayDateKey())
  );
  const realDaysCacheRef = useRef<Map<string, RealDayRecord>>(new Map());

  const handleUpdateSharedRealDay = useCallback((day: RealDayRecord) => {
    realDaysCacheRef.current.set(day.dateKey, day);
    setSelectedRealDay(day);
  }, []);

  const handleSelectRealDate = useCallback(async (dateKey: string) => {
    const cached = realDaysCacheRef.current.get(dateKey);
    if (cached) {
      setSelectedRealDay(cached);
    }
    const res = await fetch(`/api/real-days/day/${encodeURIComponent(dateKey)}`);
    if (!res.ok) throw new Error('Не удалось загрузить день');
    const data = (await res.json()) as { day: RealDayRecord };
    realDaysCacheRef.current.set(data.day.dateKey, data.day);
    setSelectedRealDay(data.day);
  }, []);

  // Single unified HTTP request on mount (/api/bootstrap): loads CSV DNA + experiments + 96-slot real days at once
  useEffect(() => {
    let cancelled = false;
    fetch('/api/bootstrap')
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error('Bootstrap HTTP ' + res.status))))
      .then(
        (payload: {
          csvText?: string;
          experiments?: ExperimentsSummaryResponse;
          realDays?: RealDaysSummaryResponse;
        }) => {
          if (cancelled) return;
          if (payload.csvText && payload.csvText.trim().length > 0) {
            const calibrated = calibrateFromSttCsv(payload.csvText, 'stt_records_20261129_220715.csv');
            setDna(calibrated);
            setConfig((prev) => ({
              ...prev,
              dailyChoresTargetHours: calibrated.dailyChoresHours,
            }));
          }
          if (payload.experiments) {
            setBootstrapExperiments(payload.experiments);
          }
          if (payload.realDays) {
            setBootstrapRealDays(payload.realDays);
            realDaysCacheRef.current.set(
              payload.realDays.todayRecord.dateKey,
              payload.realDays.todayRecord
            );
            setSelectedRealDay(payload.realDays.todayRecord);
          }
        }
      )
      .catch(() => {
        // Fallback DNA already initialized cleanly in memory
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Resolve active neural model for Live Advisor & warm-start fine-tuning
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

  // Single or multi 15-min step executor + snapshot recorder
  const advanceTicks = useCallback(
    (tickCount: number) => {
      setSimState((prev) => {
        let cur = prev;
        const stepped: SimState[] = [];
        for (let i = 0; i < tickCount; i++) {
          const action = colonyAgent
            ? colonyAgent.evaluate(cur, config, dna, simRngRef.current, false).action
            : selectHeroicBlitzAction(cur, config, dna);
          const res = stepEnvironment(cur, action, config, dna, simRngRef.current);
          cur = res.state;
          stepped.push(cur);
        }
        setSimHistoryDays((prevHist) => appendStatesToHistory(prevHist, stepped));
        return cur;
      });
    },
    [colonyAgent, config, dna]
  );

  // Simulation playback interval (active only when playing in Sim mode on Colony tab)
  useEffect(() => {
    if (!isPlaying || activeTab !== 'colony' || colonyMode !== 'sim') return;
    const intervalMs = speed === 1 ? 650 : speed === 10 ? 130 : 45;
    const ticksPerBeat = speed === 60 ? 3 : 1;
    const timer = window.setInterval(() => {
      advanceTicks(ticksPerBeat);
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [isPlaying, speed, activeTab, colonyMode, advanceTicks]);

  const handleResetSim = useCallback(() => {
    simRngRef.current = createRng(2026);
    const initial = buildInitialTwinState(config, dna);
    setSimState(initial);
    setSimHistoryDays(buildInitialHistoryFromState(initial));
  }, [config, dna]);

  const handleSelectBrain = useCallback(
    (id: BrainPresetId) => {
      setSelectedBrain(id);
      simRngRef.current = createRng(2026);
      const initial = buildInitialTwinState(config, dna);
      setSimState(initial);
      setSimHistoryDays(buildInitialHistoryFromState(initial));
    },
    [config, dna]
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

      worker.onmessage = (event: MessageEvent<WorkerOutboundMessage>) => {
        const msg = event.data;
        if (msg.type === 'PROGRESS') {
          setTrainProgress({ completed: msg.completedUpdates, total: msg.totalUpdates });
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
    setConfig((prev) => {
      const next = { ...prev, ...patch };
      if (patch.morningCapMode !== undefined || patch.autoMorningCapRatio !== undefined || patch.baseWillpowerCap !== undefined) {
        setSimState((cur) => {
          const isComaMode = (next.morningCapMode ?? 'auto_db') === 'sim_coma';
          const nextMacro = isComaMode ? Math.min(cur.macroWill, 18) : Math.max(cur.macroWill, 65);
          const nextComa = isComaMode ? nextMacro < next.comaEnterThreshold : false;
          const prevCap = Math.max(1, cur.dailyWillCap);
          const fillRatio = Math.max(0, Math.min(1, cur.dailyWill / prevCap));
          const nextCap = computeDailyWillCap(
            cur.habit,
            nextComa,
            cur.sleepLastNightHours,
            cur.burnout,
            next,
            cur.dopamineHabit,
            nextMacro
          );
          return {
            ...cur,
            macroWill: nextMacro,
            cnsComa: nextComa,
            dailyWillCap: nextCap,
            dailyWill: Number((nextCap * fillRatio).toFixed(2)),
          };
        });
      }
      return next;
    });
  }, []);

  const handleUploadCsv = useCallback(
    (csvText: string, fileName: string) => {
      const calibrated = calibrateFromSttCsv(csvText, fileName);
      const nextCfg = {
        ...config,
        dailyChoresTargetHours: calibrated.dailyChoresHours,
      };
      setDna(calibrated);
      setConfig(nextCfg);
      simRngRef.current = createRng(2026);
      const initial = buildInitialTwinState(nextCfg, calibrated);
      setSimState(initial);
      setSimHistoryDays(buildInitialHistoryFromState(initial));
    },
    [config]
  );

  // Persist custom model in localStorage when trained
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

  const rollingHistory = useMemo(
    () =>
      bootstrapRealDays?.rollingHistory ??
      computeRollingHistoryFromRealDays([], dna.avgSleepHours),
    [bootstrapRealDays?.rollingHistory, dna.avgSleepHours]
  );

  const todayDateKey = bootstrapRealDays?.todayDateKey ?? getTodayDateKey();

  return (
    <div className="min-h-screen bg-[#0B0F17] text-[#E2E8F0] flex flex-col">
      {/* Strict 3-Zone Top Bar: 1-Line Brand | 2 Clean Tabs (Колония / Дейлики и Тесты) | 1 Action */}
      <header className="sticky top-0 z-30 h-14 bg-[#0D131E]/95 backdrop-blur border-b border-[#1E293B]">
        <div className="max-w-[1440px] mx-auto h-full px-4 sm:px-6 flex items-center justify-between gap-8">
          {/* Zone 1: Single-line Brand Wordmark */}
          <button
            type="button"
            onClick={() => setActiveTab('colony')}
            className="text-base font-bold tracking-tight text-[#F8FAFC] hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Chronos Twin
          </button>

          {/* Zone 2: Minimal 2-Tab Navigation */}
          <nav aria-label="Разделы симулятора" className="flex items-center gap-6 h-full">
            {TABS.map((t) => {
              const active = activeTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setActiveTab(t.id)}
                  aria-current={active ? 'page' : undefined}
                  className={`relative h-full inline-flex items-center px-1 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active ? 'text-[#F8FAFC]' : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                  }`}
                >
                  {t.label}
                  {active && (
                    <span className="absolute bottom-0 left-0 right-0 h-[2px] bg-[#38BDF8] rounded-t" />
                  )}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Single Primary Action (Background Warm-Start Fine-Tune / Stop) */}
          <div className="shrink-0">
            {isTraining ? (
              <button
                type="button"
                onClick={handleStopTraining}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold rounded-md bg-[#EF4444] text-white hover:bg-[#DC2626] transition-colors whitespace-nowrap shrink-0 cursor-pointer font-mono tabular-nums"
              >
                <Square className="w-3.5 h-3.5" />
                Стоп · {trainProgress.completed}/{trainProgress.total}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => handleStartTraining('warm_start', 30)}
                className="px-4 py-1.5 text-xs font-semibold rounded-md bg-[#172234] border border-[#2A3B56] text-[#E2E8F0] hover:border-[#38BDF8] hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Дообучить ИИ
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
            colonyMode={colonyMode}
            onChangeColonyMode={setColonyMode}
            state={simState}
            simHistoryDays={simHistoryDays}
            config={config}
            dna={dna}
            isPlaying={isPlaying}
            speed={speed}
            selectedBrain={selectedBrain}
            hasCustomModel={customModel !== null}
            activeModelName={activeColonyBrainLabel}
            onTogglePlay={() => setIsPlaying((p) => !p)}
            onPausePlay={() => setIsPlaying(false)}
            onChangeSpeed={setSpeed}
            onStepOnce={() => advanceTicks(1)}
            onResetSim={handleResetSim}
            onSelectBrain={handleSelectBrain}
            onUpdateConfig={handleUpdateConfig}
            onUploadCsv={handleUploadCsv}
            todayDateKey={todayDateKey}
            realDayRecord={selectedRealDay}
            realDaysList={bootstrapRealDays?.days ?? []}
            rollingHistory={rollingHistory}
            onSelectRealDate={handleSelectRealDate}
            onOpenQuestsTab={() => setActiveTab('quests')}
          />
        )}

        {activeTab === 'quests' && (
          <DailyQuestsView
            activeModel={activeNeuralModel}
            config={config}
            dna={dna}
            isTraining={isTraining}
            trainProgress={trainProgress}
            initialExperiments={bootstrapExperiments}
            initialRealDays={bootstrapRealDays}
            sharedRealDay={selectedRealDay}
            onChangeSharedRealDay={handleUpdateSharedRealDay}
            onSelectSharedRealDate={handleSelectRealDate}
            onOpenColonyRealMode={() => {
              setColonyMode('real');
              setActiveTab('colony');
            }}
            onSyncBootstrap={(exp, rd) => {
              if (exp) setBootstrapExperiments(exp);
              if (rd) {
                setBootstrapRealDays(rd);
                realDaysCacheRef.current.set(rd.todayRecord.dateKey, rd.todayRecord);
              }
            }}
            onApplyCalibratedPhysics={handleUpdateConfig}
            onRetrainWithCalibratedPhysics={(patch) => {
              const nextConfig = { ...config, ...patch };
              handleUpdateConfig(patch);
              handleStartTraining('warm_start', 60, nextConfig);
            }}
          />
        )}
      </main>
    </div>
  );
}
