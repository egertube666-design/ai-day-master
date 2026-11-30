export enum ActionId {
  SLEEP = 0,
  WORK_DEEP = 1,
  WORK_SHALLOW = 2,
  PRACTICE_DEEP = 3,
  PULSE_WORK = 4,
  PULSE_CHORES = 5,
  CHORES = 6,
  CLEAN_REST = 7,
  CHEAP_DOPAMINE = 8,
  DHYANA = 9,
}

export const NUM_ACTIONS = 10;
export const OBS_DIM = 30;
export const TICKS_PER_DAY = 96; // 15-minute intervals

export interface ActionMeta {
  id: ActionId;
  key: string;
  labelRu: string;
  shortRu: string;
  station: 'bed' | 'deep_desk' | 'shallow_desk' | 'practice_mat' | 'kitchen' | 'rest_zone' | 'couch';
  color: string;
  descriptionRu: string;
}

export const ACTION_META: Record<ActionId, ActionMeta> = {
  [ActionId.SLEEP]: {
    id: ActionId.SLEEP,
    key: 'SLEEP',
    labelRu: 'Сон',
    shortRu: 'Сон',
    station: 'bed',
    color: '#6366F1',
    descriptionRu: 'Восстанавливает бодрость и суточный бак воли. При циркадном ритме лечит месячный резерв.',
  },
  [ActionId.WORK_DEEP]: {
    id: ActionId.WORK_DEEP,
    key: 'WORK_DEEP',
    labelRu: 'Глубокая работа',
    shortRu: 'Глуб. работа',
    station: 'deep_desk',
    color: '#10B981',
    descriptionRu: 'Закрывает квоту работы 1.0× (код, монтаж, сложные задачи). Налог разгона на 1-м слоте.',
  },
  [ActionId.WORK_SHALLOW]: {
    id: ActionId.WORK_SHALLOW,
    key: 'WORK_SHALLOW',
    labelRu: 'Рутинная работа',
    shortRu: 'Рутина',
    station: 'shallow_desk',
    color: '#34D399',
    descriptionRu: 'Закрывает квоту работы 0.85× с меньшим сопротивлением.',
  },
  [ActionId.PRACTICE_DEEP]: {
    id: ActionId.PRACTICE_DEEP,
    key: 'PRACTICE_DEEP',
    labelRu: 'Чистая практика',
    shortRu: 'Практика',
    station: 'practice_mat',
    color: '#38BDF8',
    descriptionRu: 'Полный зачёт в цель 2 000 ч и быстрый рост привычки. Дорога по воле на старте.',
  },
  [ActionId.PULSE_WORK]: {
    id: ActionId.PULSE_WORK,
    key: 'PULSE_WORK',
    labelRu: 'Пульс 10с/20с + работа',
    shortRu: 'Пульс+работа',
    station: 'shallow_desk',
    color: '#0EA5E9',
    descriptionRu: 'Двойной фарм: 0.75× работы + 0.33× практики за 0.25× воли. Зависит от свежести шара.',
  },
  [ActionId.PULSE_CHORES]: {
    id: ActionId.PULSE_CHORES,
    key: 'PULSE_CHORES',
    labelRu: 'Пульс 10с/20с + еда/быт',
    shortRu: 'Пульс+еда',
    station: 'kitchen',
    color: '#FBBF24',
    descriptionRu: 'Осознанные импульсы во время готовки и еды (0.22× практики, восстанавливает сытость).',
  },
  [ActionId.CHORES]: {
    id: ActionId.CHORES,
    key: 'CHORES',
    labelRu: 'Быт / еда / магазин',
    shortRu: 'Быт и еда',
    station: 'kitchen',
    color: '#F59E0B',
    descriptionRu: 'Приготовить еду, поесть, сходить в магазин, помыть посуду. Снимает бытовой долг.',
  },
  [ActionId.CLEAN_REST]: {
    id: ActionId.CLEAN_REST,
    key: 'CLEAN_REST',
    labelRu: 'Чистый отдых / прогулка',
    shortRu: 'Отдых',
    station: 'rest_zone',
    color: '#A78BFA',
    descriptionRu: 'Прогулка, чай, тишина, массаж. Восстанавливает суточную волю, гасит сопротивление и лечит ЦНС.',
  },
  [ActionId.CHEAP_DOPAMINE]: {
    id: ActionId.CHEAP_DOPAMINE,
    key: 'CHEAP_DOPAMINE',
    labelRu: 'YouTube / Игры',
    shortRu: 'YouTube',
    station: 'couch',
    color: '#EF4444',
    descriptionRu: 'Дешёвый дофамин. Не восстанавливает волю, запускает эффект «первой чипсины» (+35 тяги).',
  },
  [ActionId.DHYANA]: {
    id: ActionId.DHYANA,
    key: 'DHYANA',
    labelRu: 'Дхьяна (медитация)',
    shortRu: 'Дхьяна',
    station: 'practice_mat',
    color: '#D946EF',
    descriptionRu: '30–60 мин/день: в ~92% чистит самскары (временная просадка настроения вплоть до 0), в 5–10% даёт глубокий прорыв и тишину.',
  },
};

export type MentalBreakType = 'NONE' | 'MINOR' | 'MAJOR' | 'EXTREME';

export type LogCategory =
  | 'PRACTICE'
  | 'WORK_DEEP'
  | 'WORK_SHALLOW'
  | 'CHORES'
  | 'CLEAN_REST'
  | 'CHEAP_DOPAMINE'
  | 'SLEEP';

export type MorningCapMode = 'auto_db' | 'unclipped_100' | 'sim_coma';

export interface PhysicsConfig {
  goalHours: number;
  dailyWorkTargetHours: number;
  dailyChoresTargetHours: number;
  dailyDhyanaTargetHours?: number; // Daily minimum Dhyana target in hours (default 0.5h = 30m, sweet spot 30-60m)
  baseWillpowerCap: number; // W_max at Habit=0 (default 38)
  habitWillpowerBonus: number; // extra W_max at Habit=1 (default 34)
  overdraftMultiplier: number; // Macro_Will drain multiplier when Daily_Will == 0 (default 2.2)
  comaEnterThreshold: number; // Macro_Will % to enter CNS Coma (default 20)
  comaExitThreshold: number; // Macro_Will % to exit CNS Coma (default 45)
  startupFrictionEfficiency: number; // First 15-min slot efficiency (default 0.65)
  flowPeakEfficiency: number; // Slots 2..4 flow efficiency (default 1.15)
  pulseWorkRate: number; // Work quota credit per hour in 10s/20s mode (default 0.75)
  pulsePracticeRate: number; // Practice credit per hour in 10s/20s mode (default 0.33)
  pulseWillCostFactor: number; // Willpower cost vs deep practice (default 0.25)
  pulseHabituationDecay: number; // Freshness drop per 15m tick (default 0.14)
  pulseHabituationRecover: number; // Freshness recovery per 15m tick off-pulse (default 0.16)
  pulseWarmupDiscount: number; // Resistance discount on subsequent deep practice (default 0.30)
  firstChipCravingSpike: number; // Craving spike on 15m cheap dopamine (default 35)
  habitHalfLifeDays: number; // Slow inertia half-life (default 28)
  habitFullHours: number; // Cumulative practice hours required for 100% practice habit (default 1700)
  maxPracticeEaseFactor: number; // Continuous ease multiplier at 100% habit vs 0% start (default 3.0 -> 3x easier)
  enablePulseActions: boolean; // Toggle to A/B test whether 10s/20s pulse is OP
  morningCapMode?: MorningCapMode; // 'auto_db' (data-driven, 100% until DB accumulated) | 'unclipped_100' | 'sim_coma'
  autoMorningCapRatio?: number; // 0.30..1.00 auto-estimated morning ceiling from logged standard actions (default 1.0)
}

export const DEFAULT_PHYSICS_CONFIG: PhysicsConfig = {
  goalHours: 2000,
  dailyWorkTargetHours: 3.0,
  dailyChoresTargetHours: 1.75,
  dailyDhyanaTargetHours: 0.5,
  baseWillpowerCap: 38,
  habitWillpowerBonus: 26,
  overdraftMultiplier: 2.2,
  comaEnterThreshold: 20,
  comaExitThreshold: 45,
  startupFrictionEfficiency: 0.65,
  flowPeakEfficiency: 1.15,
  pulseWorkRate: 0.75,
  pulsePracticeRate: 0.33,
  pulseWillCostFactor: 0.25,
  pulseHabituationDecay: 0.14,
  pulseHabituationRecover: 0.16,
  pulseWarmupDiscount: 0.30,
  firstChipCravingSpike: 35,
  habitHalfLifeDays: 28,
  habitFullHours: 1700,
  maxPracticeEaseFactor: 3.0,
  enablePulseActions: true,
  morningCapMode: 'sim_coma',
  autoMorningCapRatio: 1.0,
};

export interface CleanedAnomaly {
  activity: string;
  startedAt: string;
  durationMinutes: number;
  reason: 'micro_glitch' | 'forgotten_timer' | 'retroactive_practice';
  category: LogCategory;
}

export interface PawnTrait {
  id: string;
  titleRu: string;
  detailRu: string;
  polarity: 'positive' | 'warning' | 'neutral';
}

export interface CalibratedDNA {
  sourceName: string;
  totalRawRows: number;
  keptRows: number;
  cleanedAnomalies: CleanedAnomaly[];
  retroactivePracticeHours: number;
  totalTrackedDays: number;
  /** Probability/risk multiplier [0.4 .. 2.2] of Cheap Dopamine per hour 0..23 */
  vulnerabilityByHour: number[];
  /** Survival fraction [0..1] of deep focus sessions at 15, 30, 45, 60, 75, 90, 120, 150 min */
  focusSurvivalCurve: { minutes: number; rate: number }[];
  /** Transition friction multiplier from catA to catB (1.0 = neutral, <1 = springboard, >1 = sticky) */
  transitionFriction: Record<LogCategory, Record<LogCategory, number>>;
  /** Average binge length in 15-min ticks for morning/day/night */
  bingeProfileTicks: {
    morning: number;
    day: number;
    night: number;
    medianMinutes: number;
  };
  dailyChoresHours: number;
  avgSleepHours: number;
  preferredSleepStartHour: number;
  /** Biological meal & wake cycles extracted from CSV (hard physiology rails) */
  medianMealGapHours: number; // ~4.47h between meals in user's CSV
  medianMealDurationMin: number; // ~32 min meal+cooking duration
  medianWakeToFirstMealHours: number; // ~1.59h after wake to first meal
  medianAwakeSpanHours: number; // ~14.2h awake between sleeps
  initialDopamineHabit: number; // 0..1 calibrated from daily CHEAP_DOPAMINE hours
  piggybackOverlapMinutes: number;
  piggybackOverlapCount: number;
  categoryHoursPerDay: Record<LogCategory, number>;
  traits: PawnTrait[];
}

export interface SimState {
  day: number;
  tickInDay: number; // 0..95
  // Core physiological scales (0..100) + Habit (0..1) + PulseFreshness (0..1)
  energy: number;
  satiety: number; // 0..100 biological fullness (0 = starving, 50 = eating unlock threshold, 100 = full)
  digestionEnergyBuffer: number; // 0..30 delayed post-meal energy released 15–60 min after eating
  digestionDelayTicks: number; // 15-min digestion onset delay before energy rises
  hoursAwake: number; // continuous hours since last sleep block (drives biological sleep pressure)
  ticksSinceWake: number; // 15-min cells elapsed since waking from last sleep block
  sleepDebtHours: number; // rolling multi-day sleep debt (0..10h, dynamically shifts sleep pressure & recovery length)
  rollingSleepHours: number; // 7-day EMA of daily sleep duration
  rollingPracticeHours: number; // 7-day EMA of daily practice hours
  rollingCleanDayRatio: number; // 0..1 7-day EMA of clean days without relapse/overdraft
  awakeHoursToday: number; // awake hours elapsed in current calendar day (for Day-1 pro-rating under shifted schedules)
  dailyWill: number;
  dailyWillCap: number;
  macroWill: number;
  cnsComa: boolean;
  resistance: number;
  craving: number;
  mood: number; // 0..100 emotional state (0-20 anger/deep sadness, ~38-42 sad-neutral baseline, 90-100 ecstasy unlocked near 2000h)
  habit: number; // 0..1 practice habit strength
  dopamineHabit: number; // 0..1 persistent YouTube/Games addiction strength (takes weeks to detox)
  burnout: number; // 0..100
  pulseFreshness: number; // 0.15..1.0
  // Quotas & debts
  workTodayHours: number;
  practiceTodayHours: number;
  dhyanaTodayHours?: number;
  dhyanaBreakthroughTicks?: number;
  choresTodayHours: number;
  mealsToday: number;
  dopamineTodayHours: number;
  sleepTodayHours: number;
  sleepLastNightHours: number;
  sleepCurrentBlockHours: number;
  obligationDebt: number; // 0..100
  choresDebt: number; // 0..100
  // Streaks & totals
  totalPracticeHours: number;
  streakDays: number;
  bestStreakDays: number;
  streakShields: number; // 0..3
  // Session continuity
  lastAction: ActionId;
  consecutiveSameAction: number;
  pulseWarmupTicks: number; // discount window for deep practice
  // Mental break lock
  breakType: MentalBreakType;
  breakTicksRemaining: number;
  // Daily stats for charts / inspector
  breaksToday: number;
  totalBreaks: number;
  overdraftToday: number;
  todaySchedule: (ActionId | null)[];
  todayBreakFlags: boolean[];
}

export interface StepResult {
  state: SimState;
  reward: number;
  done: boolean;
  effectiveAction: ActionId;
  breakTriggered: MentalBreakType;
  focusEfficiency: number;
  practiceGained: number;
  workGained: number;
  choresGained: number;
  dayEnded: boolean;
}

export interface SerializedMLP {
  inputDim: number;
  hiddenDim: number;
  outputDim: number;
  w1: number[];
  b1: number[];
  w2: number[];
  b2: number[];
  wOut: number[];
  bOut: number[];
}

export interface SerializedModel {
  formatVersion: string;
  name: string;
  epoch: number;
  totalStepsTrained: number;
  createdAt: string;
  obsDim: number;
  numActions: number;
  hiddenDim: number;
  actor: SerializedMLP;
  critic: SerializedMLP;
  metrics: {
    meanReward: number;
    meanPracticePerDay: number;
    meanBreaksPerWeek: number;
    estDaysTo2000h: number;
    workCompletionRate: number;
  };
}

export interface TrainingTelemetryPoint {
  update: number;
  steps: number;
  meanReward: number;
  practicePerDay: number;
  breaksPerWeek: number;
  workCompletionRate: number;
  estDaysTo2000h: number;
  entropy: number;
  actionShares: number[];
}

/** Real 28-day November AI Commissar series extracted from user's screenshot (02.11–29.11, 34.82h) */
export interface NovemberDayRecord {
  date: string;
  actualHours: number;
  phase: 'warmup' | 'blitz' | 'fumes' | 'coma';
}

export const NOVEMBER_COMMISSAR_DATA: NovemberDayRecord[] = [
  { date: '02.11', actualHours: 1.0, phase: 'warmup' },
  { date: '03.11', actualHours: 1.9, phase: 'warmup' },
  { date: '04.11', actualHours: 2.2, phase: 'warmup' },
  { date: '05.11', actualHours: 1.1, phase: 'warmup' },
  { date: '06.11', actualHours: 0.9, phase: 'warmup' },
  { date: '07.11', actualHours: 0.5, phase: 'warmup' },
  { date: '08.11', actualHours: 2.8, phase: 'warmup' },
  { date: '09.11', actualHours: 0.9, phase: 'warmup' },
  { date: '10.11', actualHours: 5.0, phase: 'blitz' },
  { date: '11.11', actualHours: 3.9, phase: 'blitz' },
  { date: '12.11', actualHours: 3.3, phase: 'blitz' },
  { date: '13.11', actualHours: 2.2, phase: 'fumes' },
  { date: '14.11', actualHours: 1.4, phase: 'fumes' },
  { date: '15.11', actualHours: 1.6, phase: 'fumes' },
  { date: '16.11', actualHours: 1.2, phase: 'fumes' },
  { date: '17.11', actualHours: 2.0, phase: 'fumes' },
  { date: '18.11', actualHours: 0.0, phase: 'coma' },
  { date: '19.11', actualHours: 0.0, phase: 'coma' },
  { date: '20.11', actualHours: 0.8, phase: 'coma' },
  { date: '21.11', actualHours: 0.0, phase: 'coma' },
  { date: '22.11', actualHours: 0.1, phase: 'coma' },
  { date: '23.11', actualHours: 0.1, phase: 'coma' },
  { date: '24.11', actualHours: 0.0, phase: 'coma' },
  { date: '25.11', actualHours: 0.0, phase: 'coma' },
  { date: '26.11', actualHours: 1.4, phase: 'coma' },
  { date: '27.11', actualHours: 0.0, phase: 'coma' },
  { date: '28.11', actualHours: 0.0, phase: 'coma' },
  { date: '29.11', actualHours: 0.6, phase: 'coma' },
];
