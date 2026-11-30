import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Square } from 'lucide-react';
import {
  CalibratedDNA,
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
  hmToSlotIndex,
  mergeRealDayRecords,
  RealDayIndexRow,
  RealDayRecord,
  RealDaysSummaryResponse,
  slotRangeToLabel,
} from './sim/realDays';
import {
  computeDailyWillCap,
  createInitialState,
  createRng,
  RngFn,
  stepEnvironment,
} from './sim/lifeEnv';
import { MaskablePPOAgent, selectHeroicBlitzAction } from './rl/ppo';
import { PRETRAINED_CHECKPOINTS } from './rl/pretrainedModels';
import type { WorkerInboundMessage, WorkerOutboundMessage } from './rl/trainer.worker';
import {
  BrainPresetId,
  ColonyMode,
  ColonyView,
  SimDaySnapshotEntry,
} from './components/ColonyView';
import { DailyQuestsView } from './components/DailyQuestsView';
import {
  buildBackupJsonString,
  DEFAULT_APP_PHYSICS_CONFIG,
  hydrateFromDualStorage,
  loadPersistedState,
  mergeHistorySafely,
  needsDualStateToServerSync,
  PersistedAppState,
  PersistedTabId,
  readRawLocalStorage,
  reconcileStateWithServerBootstrap,
  savePersistedState,
  syncDualStateToServer,
} from './utils/persistenceVault';
import {
  computeLiveSlotCursor,
  playQuarterHourChime,
  shouldTriggerQuarterChime,
  unlockSharedAudioContext,
} from './utils/slotTimelineAndChime';

const TABS: { id: PersistedTabId; label: string }[] = [
  { id: 'colony', label: 'Колония' },
  { id: 'quests', label: 'Дейлики и Тесты' },
];

const MAX_SIM_HISTORY_DAYS = 10;

class NonDestructiveErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: unknown): { hasError: boolean; message: string } {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : 'Ошибка отображения интерфейса.',
    };
  }

  private handleExportSafeBackup = () => {
    try {
      const snapshot = loadPersistedState();
      const jsonStr = buildBackupJsonString(snapshot);
      const blob = new Blob([jsonStr], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `chronos-twin-backup-${getTodayDateKey()}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(url), 2000);
    } catch {
      // Ignore export error
    }
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }
    return (
      <div className="bg-[#131A26] border border-[#EF4444]/60 rounded-lg p-5 space-y-3 text-sm text-[#E2E8F0]">
        <div className="font-semibold text-[#F8FAFC]">
          Произошла ошибка рендера — твои данные в localStorage и IndexedDB полностью сохранены.
        </div>
        <div className="text-xs text-[#94A3B8] font-mono">{this.state.message}</div>
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            type="button"
            onClick={() => this.setState({ hasError: false, message: '' })}
            className="px-3.5 py-1.5 text-xs font-semibold rounded-md bg-[#38BDF8] text-[#0B0F17] hover:bg-[#7DD3FC] cursor-pointer"
          >
            Восстановить экран
          </button>
          <button
            type="button"
            onClick={this.handleExportSafeBackup}
            className="px-3.5 py-1.5 text-xs font-medium rounded-md bg-[#0B0F17] border border-[#2A3B56] text-[#E2E8F0] hover:border-[#38BDF8] cursor-pointer"
          >
            Скачать бэкап (.json)
          </button>
        </div>
      </div>
    );
  }
}

function buildInitialTwinState(cfg: PhysicsConfig, dnaData: CalibratedDNA): SimState {
  const wakeHour = (dnaData.preferredSleepStartHour + dnaData.avgSleepHours) % 24;
  const isSimComa = (cfg.morningCapMode ?? 'auto_db') === 'sim_coma';
  return createInitialState(cfg, {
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

export default function App() {
  // Rule 2: Lazy synchronous read from localStorage BEFORE first render (0ms, zero empty overwrite)
  const initialRawLocalRef = useRef<string | null>(readRawLocalStorage());
  const [persistedState, setPersistedState] = useState<PersistedAppState>(() =>
    loadPersistedState(initialRawLocalRef.current)
  );
  const [isDualHydrated, setIsDualHydrated] = useState<boolean>(false);
  const userMutatedBeforeHydrationRef = useRef<boolean>(false);
  const persistedStateRef = useRef<PersistedAppState>(persistedState);
  persistedStateRef.current = persistedState;
  const lastSavedObjectRef = useRef<PersistedAppState | null>(null);

  const updatePersistedState = useCallback(
    (updater: (prev: PersistedAppState) => PersistedAppState) => {
      userMutatedBeforeHydrationRef.current = true;
      setPersistedState((prev) => {
        const next = updater(prev);
        if (next === prev) return prev;
        // Write synchronously to localStorage (+ async IndexedDB) on the exact user action so reloads/crashes never lose edits
        lastSavedObjectRef.current = next;
        savePersistedState(next);
        return next;
      });
    },
    []
  );

  const activeTab = persistedState.activeTab;
  const colonyMode = persistedState.colonyMode;
  const config = persistedState.physicsConfig;
  const customModel = persistedState.customModel;
  const selectedBrain = persistedState.selectedBrain;

  const setActiveTab = useCallback(
    (tab: PersistedTabId) => {
      updatePersistedState((prev) => (prev.activeTab === tab ? prev : { ...prev, activeTab: tab }));
    },
    [updatePersistedState]
  );

  const setColonyMode = useCallback(
    (mode: ColonyMode) => {
      updatePersistedState((prev) => (prev.colonyMode === mode ? prev : { ...prev, colonyMode: mode }));
    },
    [updatePersistedState]
  );

  const [dna, setDna] = useState<CalibratedDNA>(() => buildFallbackDNA());

  // Colony playback state + multi-day 96-slot snapshot history for rollback/scrubbing
  const [simState, setSimState] = useState<SimState>(() =>
    buildInitialTwinState(persistedState.physicsConfig ?? DEFAULT_APP_PHYSICS_CONFIG, buildFallbackDNA())
  );
  const [simHistoryDays, setSimHistoryDays] = useState<SimDaySnapshotEntry[]>(() =>
    buildInitialHistoryFromState(
      buildInitialTwinState(persistedState.physicsConfig ?? DEFAULT_APP_PHYSICS_CONFIG, buildFallbackDNA())
    )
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
  const [liveNowMs, setLiveNowMs] = useState<number>(() => Date.now());

  // Rule 2: Asynchronous reconciliation with IndexedDB mirror on startup
  useEffect(() => {
    navigator.storage?.persist?.().catch(() => {});
    let cancelled = false;

    hydrateFromDualStorage(initialRawLocalRef.current)
      .then((reconciled) => {
        if (cancelled) return;
        if (reconciled) {
          if (!userMutatedBeforeHydrationRef.current) {
            setPersistedState(reconciled);
          } else {
            setPersistedState((prev) => mergeHistorySafely(reconciled, prev));
          }
        }
        setIsDualHydrated(true);
      })
      .catch(() => {
        if (!cancelled) setIsDualHydrated(true);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  // Rule 2 & Rule 3: Write to Dual-Storage ONLY after hydration completes (or after an explicit user action),
  // skipping if updatePersistedState already wrote this exact state reference synchronously.
  useEffect(() => {
    if (!isDualHydrated && !userMutatedBeforeHydrationRef.current) return;
    if (lastSavedObjectRef.current === persistedState) return;
    lastSavedObjectRef.current = persistedState;
    savePersistedState(persistedState);
  }, [persistedState, isDualHydrated]);

  // Flush Dual-Storage cleanly on tab hide / page unload if hydrated or mutated
  useEffect(() => {
    const flushOnHide = () => {
      if (!isDualHydrated && !userMutatedBeforeHydrationRef.current) return;
      const cur = persistedStateRef.current;
      if (lastSavedObjectRef.current === cur) return;
      lastSavedObjectRef.current = cur;
      savePersistedState(cur);
    };
    window.addEventListener('pagehide', flushOnHide);
    return () => window.removeEventListener('pagehide', flushOnHide);
  }, [isDualHydrated]);

  const todayDateKey = getTodayDateKey(new Date(liveNowMs));

  const selectedRealDay: RealDayRecord = useMemo(() => {
    const dk = persistedState.selectedDateKey || todayDateKey;
    return persistedState.historyByDate[dk] ?? createEmptyRealDay(dk, persistedState.wakeTimeHm);
  }, [persistedState.historyByDate, persistedState.selectedDateKey, persistedState.wakeTimeHm, todayDateKey]);

  const handleUpdateSharedRealDay = useCallback(
    (day: RealDayRecord, opts?: { overwrite?: boolean }) => {
      updatePersistedState((prev) => {
        const existing = prev.historyByDate[day.dateKey];
        const nextDay = existing && !opts?.overwrite ? mergeRealDayRecords(existing, day) : day;
        return {
          ...prev,
          selectedDateKey: day.dateKey,
          historyByDate: {
            ...prev.historyByDate,
            [day.dateKey]: nextDay,
          },
        };
      });
    },
    [updatePersistedState]
  );

  const handleSelectRealDate = useCallback(
    async (dateKey: string) => {
      updatePersistedState((prev) =>
        prev.selectedDateKey === dateKey ? prev : { ...prev, selectedDateKey: dateKey }
      );
      try {
        const res = await fetch(`/api/real-days/day/${encodeURIComponent(dateKey)}`);
        if (!res.ok) return;
        const data = (await res.json()) as { day: RealDayRecord };
        const hasDiskData =
          data.day.stats.loggedSlots > 0 ||
          (data.day.notesLog?.length ?? 0) > 0 ||
          Boolean(data.day.wakeTimeHm) ||
          (data.day.sleepHoursOverride !== null && data.day.sleepHoursOverride !== undefined);
        if (hasDiskData) {
          updatePersistedState((prev) => {
            const existing = prev.historyByDate[data.day.dateKey];
            const merged = existing ? mergeRealDayRecords(existing, data.day) : data.day;
            return {
              ...prev,
              selectedDateKey: dateKey,
              historyByDate: {
                ...prev.historyByDate,
                [dateKey]: merged,
              },
            };
          });
        }
      } catch {
        // Offline / Dual-Storage copy already active in UI
      }
    },
    [updatePersistedState]
  );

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
          }
          if (payload.experiments) {
            setBootstrapExperiments(payload.experiments);
          }
          if (payload.realDays) {
            setBootstrapRealDays(payload.realDays);
          }
          if (payload.realDays || payload.experiments) {
            setPersistedState((prev) =>
              reconcileStateWithServerBootstrap(prev, payload.realDays, payload.experiments)
            );
          }
        }
      )
      .catch(() => {
        // Offline Dual-Storage state already loaded cleanly
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Continuous Automatic Server Project-File Healing:
  // Whenever Dual-Storage is hydrated and `/api/bootstrap` reports missing/older days, slots, or notes on disk
  // (including if the dev-server or Cloud Run container restarted mid-session while the tab remained open!),
  // push Dual-Storage back into `data/real_days/*.json` automatically without a one-shot lock!
  const isSyncingToServerRef = useRef<boolean>(false);
  useEffect(() => {
    if (!isDualHydrated || !bootstrapRealDays || isSyncingToServerRef.current) return;
    const current = persistedStateRef.current;
    if (!needsDualStateToServerSync(current, bootstrapRealDays, bootstrapExperiments)) {
      return;
    }
    isSyncingToServerRef.current = true;
    void syncDualStateToServer(current)
      .then((synced) => {
        if (!synced) return;
        setBootstrapExperiments(synced.experiments);
        setBootstrapRealDays(synced.realDays);
        setPersistedState((prev) =>
          reconcileStateWithServerBootstrap(prev, synced.realDays, synced.experiments)
        );
      })
      .finally(() => {
        isSyncingToServerRef.current = false;
      });
  }, [isDualHydrated, bootstrapRealDays, bootstrapExperiments]);

  // Global 15-Minute Sound Notification & Unlogged Previous-Slot Title Reminder
  const lastQuarterEpochRef = useRef<number | null>(null);
  const lastCountdownDoneEndsAtRef = useRef<number | null>(null);

  const syncDocumentTitleForPreviousSlot = useCallback((nowMs: number) => {
    if (typeof document === 'undefined') return;
    const cursor = computeLiveSlotCursor(nowMs);
    const todayKey = getTodayDateKey(new Date(nowMs));
    const st = persistedStateRef.current;
    const todayRec = st.historyByDate[todayKey];
    const wakeHm = todayRec?.wakeTimeHm ?? st.wakeTimeHm;
    const wakeSlot = hmToSlotIndex(wakeHm ?? '') ?? 0;
    const prevSlot = cursor.previousCompletedSlot;
    const isPrevUnloggedAfterWake =
      cursor.nowSlot > wakeSlot && prevSlot >= wakeSlot && !todayRec?.slots?.[prevSlot];

    const nextTitle = isPrevUnloggedAfterWake
      ? `Отметь ${slotRangeToLabel([prevSlot])} — Chronos Twin`
      : 'Chronos Twin — RL Life Simulator';
    if (document.title !== nextTitle) {
      document.title = nextTitle;
    }
  }, []);

  useEffect(() => {
    syncDocumentTitleForPreviousSlot(Date.now());
  }, [persistedState.historyByDate, persistedState.wakeTimeHm, syncDocumentTitleForPreviousSlot]);

  useEffect(() => {
    const handleGestureUnlock = () => {
      unlockSharedAudioContext();
    };
    window.addEventListener('pointerdown', handleGestureUnlock, { passive: true });
    window.addEventListener('keydown', handleGestureUnlock, { passive: true });

    const evaluateHeartbeat = (nowMs: number) => {
      setLiveNowMs(nowMs);
      const cursor = computeLiveSlotCursor(nowMs);
      const st = persistedStateRef.current;

      if (lastQuarterEpochRef.current === null) {
        lastQuarterEpochRef.current = cursor.quarterEpochIndex;
      } else if (
        shouldTriggerQuarterChime(
          lastQuarterEpochRef.current,
          cursor.quarterEpochIndex,
          st.soundReminderEnabled
        )
      ) {
        lastQuarterEpochRef.current = cursor.quarterEpochIndex;
        playQuarterHourChime(0.75);
        if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
          try {
            new Notification('Chronos Twin · прошли 15 минут', {
              body: `Отметь прошлый блок ${slotRangeToLabel([cursor.previousCompletedSlot])}`,
              tag: 'chronos-quarter-hour-chime',
            });
          } catch {
            // Ignore browser notification restrictions inside iframe
          }
        }
      } else {
        lastQuarterEpochRef.current = cursor.quarterEpochIndex;
      }

      // Also chime once when an active manual 15:00 countdown crosses 00:00
      const ct = st.countdownTimer;
      if (ct.endsAtMs !== null && nowMs >= ct.endsAtMs) {
        if (lastCountdownDoneEndsAtRef.current !== ct.endsAtMs) {
          lastCountdownDoneEndsAtRef.current = ct.endsAtMs;
          if (st.soundReminderEnabled) {
            playQuarterHourChime(0.8);
          }
        }
      }

      syncDocumentTitleForPreviousSlot(nowMs);
    };

    evaluateHeartbeat(Date.now());

    let chimeWorker: Worker | null = null;
    try {
      chimeWorker = new Worker(new URL('./utils/chimeHeartbeat.worker.ts', import.meta.url), {
        type: 'module',
      });
      chimeWorker.onmessage = (ev: MessageEvent<{ type?: string; nowMs?: number }>) => {
        if (ev.data?.type === 'heartbeat') {
          evaluateHeartbeat(ev.data.nowMs ?? Date.now());
        }
      };
    } catch {
      chimeWorker = null;
    }

    const fallbackIntervalId = window.setInterval(() => evaluateHeartbeat(Date.now()), 1000);
    const onVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') {
        evaluateHeartbeat(Date.now());
      }
    };
    document.addEventListener('visibilitychange', onVisibilityOrFocus);
    window.addEventListener('focus', onVisibilityOrFocus);

    return () => {
      window.removeEventListener('pointerdown', handleGestureUnlock);
      window.removeEventListener('keydown', handleGestureUnlock);
      document.removeEventListener('visibilitychange', onVisibilityOrFocus);
      window.removeEventListener('focus', onVisibilityOrFocus);
      window.clearInterval(fallbackIntervalId);
      chimeWorker?.terminate();
    };
  }, [syncDocumentTitleForPreviousSlot]);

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
      updatePersistedState((prev) => (prev.selectedBrain === id ? prev : { ...prev, selectedBrain: id }));
      simRngRef.current = createRng(2026);
      const initial = buildInitialTwinState(config, dna);
      setSimState(initial);
      setSimHistoryDays(buildInitialHistoryFromState(initial));
    },
    [config, dna, updatePersistedState]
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
            const snap = msg.snapshotModel;
            updatePersistedState((prev) => ({
              ...prev,
              customModel: snap,
              selectedBrain: 'custom',
            }));
          }
        } else if (msg.type === 'COMPLETE') {
          setIsTraining(false);
          updatePersistedState((prev) => ({
            ...prev,
            customModel: msg.model,
            selectedBrain: 'custom',
          }));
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
        realDays: Object.values(persistedStateRef.current.historyByDate),
      };
      worker.postMessage(startMsg);
    },
    [activeNeuralModel, config, dna]
  );

  const handleUpdateConfig = useCallback(
    (patch: Partial<PhysicsConfig>) => {
      updatePersistedState((prev) => {
        const nextCfg = { ...prev.physicsConfig, ...patch };
        if (
          patch.morningCapMode !== undefined ||
          patch.autoMorningCapRatio !== undefined ||
          patch.baseWillpowerCap !== undefined
        ) {
          setSimState((cur) => {
            const isComaMode = (nextCfg.morningCapMode ?? 'auto_db') === 'sim_coma';
            const nextMacro = isComaMode ? Math.min(cur.macroWill, 18) : Math.max(cur.macroWill, 65);
            const nextComa = isComaMode ? nextMacro < nextCfg.comaEnterThreshold : false;
            const prevCap = Math.max(1, cur.dailyWillCap);
            const fillRatio = Math.max(0, Math.min(1, cur.dailyWill / prevCap));
            const nextCap = computeDailyWillCap(
              cur.habit,
              nextComa,
              cur.sleepLastNightHours,
              cur.burnout,
              nextCfg,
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
        return {
          ...prev,
          physicsConfig: nextCfg,
        };
      });
    },
    [updatePersistedState]
  );

  const handleUploadCsv = useCallback(
    (csvText: string, fileName: string) => {
      const calibrated = calibrateFromSttCsv(csvText, fileName);
      const nextCfg = {
        ...config,
        dailyChoresTargetHours: calibrated.dailyChoresHours,
      };
      setDna(calibrated);
      updatePersistedState((prev) => ({
        ...prev,
        physicsConfig: nextCfg,
      }));
      simRngRef.current = createRng(2026);
      const initial = buildInitialTwinState(nextCfg, calibrated);
      setSimState(initial);
      setSimHistoryDays(buildInitialHistoryFromState(initial));
    },
    [config, updatePersistedState]
  );

  // Merge server index rows with Dual-Storage days so Colony & Quests always show every day even offline or right after restart
  const combinedRealDaysList: RealDayIndexRow[] = useMemo(() => {
    const byDate = new Map<string, RealDayIndexRow>();
    for (const r of bootstrapRealDays?.days ?? []) {
      byDate.set(r.dateKey, r);
    }
    for (const d of Object.values(persistedState.historyByDate)) {
      const hasData =
        d.stats.loggedSlots > 0 ||
        (d.notesLog?.length ?? 0) > 0 ||
        Boolean(d.wakeTimeHm) ||
        Boolean(d.workDoneForToday) ||
        (d.sleepHoursOverride !== null && d.sleepHoursOverride !== undefined);
      if (!hasData && !byDate.has(d.dateKey)) continue;
      byDate.set(d.dateKey, {
        dateKey: d.dateKey,
        updatedAt: d.updatedAt,
        wakeTimeHm: d.wakeTimeHm,
        sleepHoursOverride: d.sleepHoursOverride ?? null,
        workDoneForToday: Boolean(d.workDoneForToday),
        dayNote: d.dayNote,
        notesCount: (d.notesLog ?? []).length,
        stats: d.stats,
      });
    }
    return Array.from(byDate.values()).sort((a, b) => b.dateKey.localeCompare(a.dateKey));
  }, [bootstrapRealDays?.days, persistedState.historyByDate]);

  const rollingHistory = useMemo(() => {
    const localDays = Object.values(persistedState.historyByDate);
    if (localDays.length > 0) {
      return computeRollingHistoryFromRealDays(localDays, dna.avgSleepHours);
    }
    return (
      bootstrapRealDays?.rollingHistory ??
      computeRollingHistoryFromRealDays([], dna.avgSleepHours)
    );
  }, [persistedState.historyByDate, bootstrapRealDays?.rollingHistory, dna.avgSleepHours]);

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

        <NonDestructiveErrorBoundary>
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
              liveNowMs={liveNowMs}
              realDayRecord={selectedRealDay}
              realDaysList={combinedRealDaysList}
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
              persistedState={persistedState}
              onUpdatePersistedState={updatePersistedState}
              liveNowMs={liveNowMs}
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
                if (rd) setBootstrapRealDays(rd);
                if (exp || rd) {
                  setPersistedState((prev) => reconcileStateWithServerBootstrap(prev, rd, exp));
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
        </NonDestructiveErrorBoundary>
      </main>
    </div>
  );
}
