import { ActionId, NUM_ACTIONS, PhysicsConfig } from './types';

/**
 * Scientific Ecological Momentary Assessment (EMA) rating standard:
 * Borg CR10 / 0–10 Numeric Rating Scale (NRS) with 0.5-step increments (21 discrete levels).
 * Maps cleanly x10 onto the simulator's 0..100 physiological scales without cognitive overload.
 */
export interface BorgAnchor {
  value: number;
  labelRu: string;
  shortRu: string;
}

export const BORG_QUICK_VALUES: readonly number[] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

export const MOOD_BORG_ANCHORS: readonly BorgAnchor[] = [
  { value: 0, labelRu: '0 · Злость / ненависть / ярость', shortRu: 'Злость' },
  { value: 1.5, labelRu: '1.5 · Глубокая грусть / отчаяние', shortRu: 'Сильная грусть' },
  { value: 3, labelRu: '3 · Подавленность / тоска', shortRu: 'Подавленность' },
  { value: 4, labelRu: '4 · Грустно-нейтрально (твоя база)', shortRu: 'Грустно-нейтр.' },
  { value: 5.5, labelRu: '5.5 · Ровно / спокойно', shortRu: 'Спокойно' },
  { value: 7, labelRu: '7 · Интерес / лёгкий подъём', shortRu: 'Подъём' },
  { value: 8.5, labelRu: '8.5 · Поток / глубокая радость', shortRu: 'Поток' },
  { value: 10, labelRu: '10 · Экстаз (идеал после 2000ч)', shortRu: 'Экстаз' },
];

export const DAILY_WILL_ANCHORS: readonly BorgAnchor[] = [
  { value: 0, labelRu: '0 · Ноль / тошнота от усилий', shortRu: 'Ноль' },
  { value: 2, labelRu: '2 · На парах (только быт/отдых)', shortRu: 'На парах' },
  { value: 3, labelRu: '3 · ~30% (утро при низкой большой воле)', shortRu: 'Кома ~30%' },
  { value: 5, labelRu: '5 · Средний дневной запас', shortRu: 'Средне' },
  { value: 7.5, labelRu: '7.5 · Уверенный заряд', shortRu: 'Хорошо' },
  { value: 10, labelRu: '10 · Полный 100% утренний бак', shortRu: 'Максимум' },
];

export const ENERGY_ANCHORS: readonly BorgAnchor[] = [
  { value: 0, labelRu: '0 · Рубит в сон', shortRu: 'Сонный' },
  { value: 3, labelRu: '3 · Вялый / туман', shortRu: 'Вялый' },
  { value: 5, labelRu: '5 · Нормально', shortRu: 'Норма' },
  { value: 7.5, labelRu: '7.5 · Свежая голова', shortRu: 'Бодрый' },
  { value: 10, labelRu: '10 · Пик бодрости', shortRu: 'Пик' },
];

export const STRESS_ANCHORS: readonly BorgAnchor[] = [
  { value: 0, labelRu: '0 · Нет совсем', shortRu: 'Нет' },
  { value: 2.5, labelRu: '2.5 · Лёгкий фон', shortRu: 'Фон' },
  { value: 5, labelRu: '5 · Заметно мешает', shortRu: 'Средне' },
  { value: 7.5, labelRu: '7.5 · Сильно давит / тянет сорваться', shortRu: 'Сильно' },
  { value: 10, labelRu: '10 · Невыносимо (порог срыва)', shortRu: 'Предел' },
];

export const BURN_INTENSITY_ANCHORS: readonly BorgAnchor[] = [
  { value: 0, labelRu: '0 · В кайф / идёт само без трения', shortRu: 'В кайф' },
  { value: 2, labelRu: '2 · Лёгкое рабочее усилие', shortRu: 'Легко' },
  { value: 4.5, labelRu: '4.5 · Ощутимое трение / бак тратится', shortRu: 'Трение' },
  { value: 7, labelRu: '7 · Активно жжёт бак / хочется в YouTube', shortRu: 'Жжёт' },
  { value: 9, labelRu: '9 · Сильное жжение / подступает тошнота', shortRu: 'Ожог' },
  { value: 10, labelRu: '10 · Пытка / аварийный стоп', shortRu: 'Стоп' },
];

export function describeMoodFrom100(mood100: number): { labelRu: string; color: string; borg: number } {
  const borg = Math.round((Math.max(0, Math.min(100, mood100)) / 10) * 2) / 2;
  if (mood100 < 18) return { labelRu: 'ЗЛОСТЬ / ГРУСТЬ', color: '#EF4444', borg };
  if (mood100 < 32) return { labelRu: 'ПОДАВЛЕННОСТЬ', color: '#F97316', borg };
  if (mood100 < 48) return { labelRu: 'ГРУСТНО-НЕЙТР.', color: '#94A3B8', borg };
  if (mood100 < 66) return { labelRu: 'СПОКОЙНО', color: '#38BDF8', borg };
  if (mood100 < 85) return { labelRu: 'РАДОСТЬ / ПОТОК', color: '#10B981', borg };
  return { labelRu: 'ЭКСТАЗ', color: '#A78BFA', borg };
}

export function describeAnchor(value: number, anchors: readonly BorgAnchor[]): string {
  let best = anchors[0];
  let bestDist = Infinity;
  for (const a of anchors) {
    const d = Math.abs(a.value - value);
    if (d < bestDist) {
      bestDist = d;
      best = a;
    }
  }
  return best.labelRu;
}

export function borgToPct(val: number): number {
  return Math.round(Math.max(0, Math.min(10, val)) * 10);
}

export type QuestCategory = 'stress_test' | 'baseline_control' | 'detox_probe' | 'ai_copilot' | 'coma_recovery';

export const DAILY_CALIBRATION_TARGET_HOURS = 5.0;
export const DAILY_CALIBRATION_TARGET_CHECKINS = 20; // 20 * 15m = 5.0h daily ceiling
export const DAILY_CALIBRATION_MIN_HOURS = 2.0; // 8 * 15m = 1 completed core block

/**
 * Parses an exact "HH:MM" wake-up time string into fractional hours [0, 24).
 */
export function parseWakeTimeHm(hhmm: string): number | null {
  if (typeof hhmm !== 'string') return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isInteger(h) || !Number.isInteger(min) || h < 0 || h > 23 || min < 0 || min > 59) {
    return null;
  }
  return h + min / 60;
}

/**
 * Computes hours awake from an exact "HH:MM" wake-up time and reference Date,
 * wrapping cleanly across midnight (e.g. woke at 13:15, now 02:45 -> 13.5h awake).
 */
export function computeHoursAwakeFromWakeTime(hhmm: string, now: Date = new Date()): number {
  const wakeHours = parseWakeTimeHm(hhmm);
  if (wakeHours === null) return 0;
  const nowHours = now.getHours() + now.getMinutes() / 60;
  const diff = (nowHours - wakeHours + 24) % 24;
  return Math.max(0, Math.min(22, Math.round(diff * 10) / 10));
}

export interface DailyCalibrationQuest {
  id: string;
  code: string;
  titleRu: string;
  subtitleRu: string;
  roleBadgeRu: string;
  isSituationalFallback?: boolean;
  category: QuestCategory;
  durationHours: number;
  targetCheckins: number; // Strictly durationHours * 4 (1 check-in per 15 min)
  xpReward: number;
  safeInComa: boolean;
  defaultActionId: ActionId;
  protocolStepsRu: string[];
  calibratesWhatRu: string;
}

/**
 * Modular calibration protocols: pick 1–2 modules per day up to the 5.0h (20 check-ins) daily budget
 * (e.g. 3.0h AI Copilot/Coma Work + 2.0h Zero-Stimulus or Practice = 5.0h out of ~14.9h awake).
 * Every quest satisfies targetCheckins === durationHours * 4 (exact 15-min slots).
 */
export const DAILY_CALIBRATION_QUESTS: readonly DailyCalibrationQuest[] = [
  {
    id: 'quest_coma_recovery',
    code: 'D-01',
    titleRu: 'Выход из комы ЦНС (работа + тихий отдых)',
    subtitleRu: '3.0 ч · 12 чек-инов · Обязательная работа без штурмов и без YouTube',
    roleBadgeRu: 'ОСНОВА В КОМЕ',
    category: 'coma_recovery',
    durationHours: 3.0,
    targetCheckins: 12,
    xpReward: 150,
    safeInComa: true,
    defaultActionId: ActionId.CLEAN_REST,
    protocolStepsRu: [
      'Отметь стартовый малый бак воли после подъёма (в коме ЦНС обычно ~2–3.5 из 10).',
      'Закрывай рабочие слоты без овердрафта до тошноты, чередуя с 15-мин чистым отдыхом.',
      'Каждые 15 мин фиксируй, как ведёт себя жжение бака без дешёвого дофамина.',
    ],
    calibratesWhatRu: 'Безопасный темп работы и восстановление малого бака в коме ЦНС',
  },
  {
    id: 'quest_ai_copilot_live',
    code: 'D-02',
    titleRu: 'Жить по Штурману ИИ (3 часа в реалтайме)',
    subtitleRu: '3.0 ч · 12 чек-инов · Выполняй ходы 206-летней PPO каждые 15 мин',
    roleBadgeRu: 'ОСНОВНОЙ РЕЖИМ',
    category: 'ai_copilot',
    durationHours: 3.0,
    targetCheckins: 12,
    xpReward: 180,
    safeInComa: true,
    defaultActionId: ActionId.PULSE_WORK,
    protocolStepsRu: [
      'Каждые 15 минут отмечай 4 шкалы состояния — Штурман сразу даёт следующий 15-мин ход.',
      'Нажимай «Принять ход · старт 15м» (или честно отмечай, если сделал другое действие).',
      'Все расхождения между моделью и живой ЦНС сохраняются для подгонки физики.',
    ],
    calibratesWhatRu: 'Точность советов 206-летнего двойника на твоём реальном дне',
  },
  {
    id: 'quest_zero_stimulus_2h',
    code: 'D-03',
    titleRu: 'Тест «2 часа чистой статики» (Zero-Stimulus)',
    subtitleRu: '2.0 ч · 8 чек-инов · Без YouTube, телефона и задач — сброс тяги',
    roleBadgeRu: '+2Ч К ОСНОВЕ',
    category: 'baseline_control',
    durationHours: 2.0,
    targetCheckins: 8,
    xpReward: 120,
    safeInComa: true,
    defaultActionId: ActionId.CLEAN_REST,
    protocolStepsRu: [
      'Убери YouTube, игры и ленты на 2 часа (чай, окно, прогулка, лежание с закрытыми глазами).',
      'Раз в 15 минут отмечай бодрость, малый бак, жжение/тягу и настроение.',
      'Показывает точную минуту, когда скука ломается и дофаминовая тяга идёт вниз.',
    ],
    calibratesWhatRu: 'Реальная скорость спада тяги и восстановления ПФК на чистом отдыхе',
  },
  {
    id: 'quest_pure_practice_2h',
    code: 'D-04',
    titleRu: 'Стресс-тест «2 часа практики подряд»',
    subtitleRu: '2.0 ч · 8 чек-инов · Только вне комы ЦНС · замер ёмкости малого бака',
    roleBadgeRu: 'ТОЛЬКО ВНЕ КОМЫ',
    category: 'stress_test',
    durationHours: 2.0,
    targetCheckins: 8,
    xpReward: 150,
    safeInComa: false,
    defaultActionId: ActionId.PRACTICE_DEEP,
    protocolStepsRu: [
      'Не совмещай в один день с D-01: запускай только когда вышел из комы ЦНС.',
      'Каждые 15 минут фиксируй скорость слива малого бака и рост жжения.',
      'Останови тест сразу при тошноте или злости — это и есть твой реальный порог овердрафта.',
    ],
    calibratesWhatRu: 'Реальная ёмкость малого бака воли и множитель овердрафта на практике',
  },
  {
    id: 'quest_youtube_binge_2h',
    code: 'D-05',
    titleRu: 'Аварийный замер «Залип в YouTube / Игры»',
    subtitleRu: '1.5 ч · 6 чек-инов · Не цель на день! Включай только если уже сорвался',
    roleBadgeRu: 'ПРИ СРЫВЕ',
    isSituationalFallback: true,
    category: 'detox_probe',
    durationHours: 1.5,
    targetCheckins: 6,
    xpReward: 75,
    safeInComa: true,
    defaultActionId: ActionId.CHEAP_DOPAMINE,
    protocolStepsRu: [
      'Специально делать этот квест НЕ нужно — он нужен, только если ты уже открыл YouTube/игры.',
      'Вместо самобичевания сними 4–5 чек-инов во время просмотра: даёт ли это реальный отдых баку.',
      'Сделай финальный чек-ин через 15 минут после закрытия вкладки для замера дофаминового отката.',
    ],
    calibratesWhatRu: 'Сила эффекта «первой чипсины» и тяжесть отката после YouTube',
  },
];

export interface ExperimentCheckin {
  id: string;
  sessionId: string;
  questId: string;
  timestamp: string;
  elapsedMinutes: number;
  actualActionId: ActionId;
  aiRecommendedActionId: ActionId | null;
  followedAi: boolean | null;
  // Borg CR10 / 0–10 NRS (0.5 increments)
  energyBorg: number;
  dailyWillBorg: number;
  macroWillKnown: boolean;
  macroWillBorg: number | null; // Optional — user often cannot feel macro tank directly
  moodBorg: number;
  resistanceBorg: number;
  cravingBorg: number;
  burnIntensityBorg: number; // 0 = in flow/pleasure, 10 = intense willpower tank burning / urge to flee to YouTube
  workDoneTodayHours: number;
  practiceDoneTodayHours: number;
  note: string;
}

export interface ExperimentSession {
  id: string;
  questId: string;
  title: string;
  startedAt: string;
  updatedAt: string;
  status: 'active' | 'completed';
  targetCheckins: number;
  checkinCount: number;
  dateKey: string; // YYYY-MM-DD
}

export interface ExperimentsSummaryResponse {
  storageDir: string;
  todayDateKey: string;
  sessions: ExperimentSession[];
  recentCheckins: ExperimentCheckin[];
  completedQuestIdsToday: string[];
  checkinsTodayCount: number;
  calibratedHoursToday: number;
  dailyTargetHours: number;
  dailyTargetCheckins: number;
  totalCheckinsAllTime: number;
  totalXpToday: number;
}

const SAFE_ID_RE = /^[a-zA-Z0-9_-]{4,64}$/;

export function isValidSafeId(id: unknown): id is string {
  return typeof id === 'string' && SAFE_ID_RE.test(id);
}

export function isValidBorgScore(v: unknown): v is number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return false;
  if (v < 0 || v > 10) return false;
  // Enforce 0.5-step increments (tolerant of float precision)
  return Math.abs(v * 2 - Math.round(v * 2)) < 1e-6;
}

export function getTodayDateKey(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function validateSessionPayload(
  raw: unknown
): { ok: true; data: { id: string; questId: string; title: string; targetCheckins: number; dateKey: string } } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: 'Некорректное тело запроса сессии.' };
  }
  const obj = raw as Record<string, unknown>;
  const questId = typeof obj.questId === 'string' ? obj.questId.trim() : '';
  const quest = DAILY_CALIBRATION_QUESTS.find((q) => q.id === questId);
  if (!quest) {
    return { ok: false, error: 'Неизвестный идентификатор квеста.' };
  }
  const id = isValidSafeId(obj.id) ? obj.id : `sess_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const rawTitle = typeof obj.title === 'string' && obj.title.trim().length > 0 ? obj.title.trim() : quest.titleRu;
  const title = rawTitle.slice(0, 120);
  const targetCheckins =
    typeof obj.targetCheckins === 'number' && Number.isInteger(obj.targetCheckins) && obj.targetCheckins >= 1 && obj.targetCheckins <= 40
      ? obj.targetCheckins
      : quest.targetCheckins;
  const dateKey =
    typeof obj.dateKey === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(obj.dateKey) ? obj.dateKey : getTodayDateKey();

  return {
    ok: true,
    data: { id, questId, title, targetCheckins, dateKey },
  };
}

export function validateCheckinPayload(
  raw: unknown
): { ok: true; data: Omit<ExperimentCheckin, 'id' | 'timestamp'> } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: 'Некорректное тело чек-ина.' };
  }
  const obj = raw as Record<string, unknown>;
  if (!isValidSafeId(obj.sessionId)) {
    return { ok: false, error: 'Некорректный sessionId.' };
  }
  const questId = typeof obj.questId === 'string' ? obj.questId.trim() : '';
  if (!DAILY_CALIBRATION_QUESTS.some((q) => q.id === questId)) {
    return { ok: false, error: 'Неизвестный questId.' };
  }
  const actualActionId = obj.actualActionId;
  if (typeof actualActionId !== 'number' || !Number.isInteger(actualActionId) || actualActionId < 0 || actualActionId >= NUM_ACTIONS) {
    return { ok: false, error: 'Некорректное действие actualActionId.' };
  }
  let aiRecommendedActionId: ActionId | null = null;
  if (obj.aiRecommendedActionId !== null && obj.aiRecommendedActionId !== undefined) {
    if (
      typeof obj.aiRecommendedActionId !== 'number' ||
      !Number.isInteger(obj.aiRecommendedActionId) ||
      obj.aiRecommendedActionId < 0 ||
      obj.aiRecommendedActionId >= NUM_ACTIONS
    ) {
      return { ok: false, error: 'Некорректное aiRecommendedActionId.' };
    }
    aiRecommendedActionId = obj.aiRecommendedActionId as ActionId;
  }

  const elapsedMinutes =
    typeof obj.elapsedMinutes === 'number' && Number.isFinite(obj.elapsedMinutes) && obj.elapsedMinutes >= 0 && obj.elapsedMinutes <= 1440
      ? Math.round(obj.elapsedMinutes)
      : 0;

  if (!isValidBorgScore(obj.energyBorg)) return { ok: false, error: 'energyBorg должен быть от 0 до 10 с шагом 0.5.' };
  if (!isValidBorgScore(obj.dailyWillBorg)) return { ok: false, error: 'dailyWillBorg должен быть от 0 до 10 с шагом 0.5.' };
  if (!isValidBorgScore(obj.moodBorg)) return { ok: false, error: 'moodBorg должен быть от 0 до 10 с шагом 0.5.' };
  if (!isValidBorgScore(obj.resistanceBorg)) return { ok: false, error: 'resistanceBorg должен быть от 0 до 10 с шагом 0.5.' };
  if (!isValidBorgScore(obj.cravingBorg)) return { ok: false, error: 'cravingBorg должен быть от 0 до 10 с шагом 0.5.' };
  const burnIntensityBorg = obj.burnIntensityBorg === undefined ? 0 : obj.burnIntensityBorg;
  if (!isValidBorgScore(burnIntensityBorg)) {
    return { ok: false, error: 'burnIntensityBorg должен быть от 0 до 10 с шагом 0.5.' };
  }
  const workDoneTodayHours =
    typeof obj.workDoneTodayHours === 'number' && Number.isFinite(obj.workDoneTodayHours) && obj.workDoneTodayHours >= 0 && obj.workDoneTodayHours <= 16
      ? Number(obj.workDoneTodayHours.toFixed(2))
      : 0;
  const practiceDoneTodayHours =
    typeof obj.practiceDoneTodayHours === 'number' && Number.isFinite(obj.practiceDoneTodayHours) && obj.practiceDoneTodayHours >= 0 && obj.practiceDoneTodayHours <= 16
      ? Number(obj.practiceDoneTodayHours.toFixed(2))
      : 0;

  const macroWillKnown = Boolean(obj.macroWillKnown);
  let macroWillBorg: number | null = null;
  if (macroWillKnown) {
    if (!isValidBorgScore(obj.macroWillBorg)) {
      return { ok: false, error: 'macroWillBorg должен быть от 0 до 10 с шагом 0.5.' };
    }
    macroWillBorg = obj.macroWillBorg;
  }

  const note = typeof obj.note === 'string' ? obj.note.trim().slice(0, 500) : '';
  const followedAi = aiRecommendedActionId !== null ? actualActionId === aiRecommendedActionId : null;

  return {
    ok: true,
    data: {
      sessionId: obj.sessionId,
      questId,
      elapsedMinutes,
      actualActionId: actualActionId as ActionId,
      aiRecommendedActionId,
      followedAi,
      energyBorg: obj.energyBorg,
      dailyWillBorg: obj.dailyWillBorg,
      macroWillKnown,
      macroWillBorg,
      moodBorg: obj.moodBorg,
      resistanceBorg: obj.resistanceBorg,
      cravingBorg: obj.cravingBorg,
      burnIntensityBorg,
      workDoneTodayHours,
      practiceDoneTodayHours,
      note,
    },
  };
}

export function computeDailyQuestsProgress(
  sessions: ExperimentSession[],
  todayDateKey: string
): {
  completedQuestIdsToday: string[];
  checkinsTodayCount: number;
  calibratedHoursToday: number;
  dailyTargetHours: number;
  dailyTargetCheckins: number;
  totalXpToday: number;
} {
  const completedSet = new Set<string>();
  let checkinsTodayCount = 0;
  for (const s of sessions) {
    if (s.dateKey === todayDateKey) {
      checkinsTodayCount += Math.max(0, s.checkinCount || 0);
      if (s.status === 'completed' || s.checkinCount >= s.targetCheckins) {
        completedSet.add(s.questId);
      }
    }
  }
  const completedQuestIdsToday = Array.from(completedSet);
  const bonusXp = completedQuestIdsToday.reduce((sum, qid) => {
    const q = DAILY_CALIBRATION_QUESTS.find((x) => x.id === qid);
    return sum + (q ? q.xpReward : 0);
  }, 0);
  const totalXpToday = checkinsTodayCount * 10 + bonusXp;
  const calibratedHoursToday = Number((checkinsTodayCount * 0.25).toFixed(2));
  return {
    completedQuestIdsToday,
    checkinsTodayCount,
    calibratedHoursToday,
    dailyTargetHours: DAILY_CALIBRATION_TARGET_HOURS,
    dailyTargetCheckins: DAILY_CALIBRATION_TARGET_CHECKINS,
    totalXpToday,
  };
}

export interface PhysicsCalibrationResult {
  totalPairs: number;
  practicePairs: number;
  restPairs: number;
  youtubePairs: number;
  confidence: 'none' | 'early' | 'ready';
  suggestedPatch: Partial<PhysicsConfig>;
  findingsRu: string[];
}

/**
 * Closed-loop nervous-system calibration:
 * Pairs consecutive 15-minute EMA check-ins within the same session (dt <= 45 min)
 * to fit real willpower drain, zero-stimulus recovery, and YouTube craving spikes
 * back into PhysicsConfig before retraining MaskablePPO.
 */
export function calibratePhysicsFromCheckins(
  checkins: ExperimentCheckin[],
  currentBaseWillpowerCap: number,
  currentFirstChipCravingSpike: number
): PhysicsCalibrationResult {
  // Group by sessionId and sort chronologically
  const bySession = new Map<string, ExperimentCheckin[]>();
  for (const c of checkins) {
    const arr = bySession.get(c.sessionId) ?? [];
    arr.push(c);
    bySession.set(c.sessionId, arr);
  }

  const practiceWillDrops: number[] = [];
  const practiceBurns: number[] = [];
  const restCravingDrops: number[] = [];
  const youtubeCravingSpikes: number[] = [];
  let totalPairs = 0;

  for (const list of bySession.values()) {
    list.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    for (let i = 1; i < list.length; i++) {
      const prev = list[i - 1];
      const curr = list[i];
      const dtMs = Date.parse(curr.timestamp) - Date.parse(prev.timestamp);
      if (Number.isFinite(dtMs) && (dtMs < 0 || dtMs > 45 * 60 * 1000)) continue;
      totalPairs++;

      const willDrop = prev.dailyWillBorg - curr.dailyWillBorg; // positive = willpower drained
      const cravingDelta = curr.cravingBorg - prev.cravingBorg; // positive = craving spiked
      const burn = curr.burnIntensityBorg ?? curr.resistanceBorg;

      if (curr.actualActionId === ActionId.PRACTICE_DEEP || curr.actualActionId === ActionId.PULSE_WORK) {
        practiceWillDrops.push(willDrop);
        practiceBurns.push(burn);
      } else if (curr.actualActionId === ActionId.CLEAN_REST) {
        restCravingDrops.push(-cravingDelta); // positive = craving dropped
      } else if (curr.actualActionId === ActionId.CHEAP_DOPAMINE) {
        youtubeCravingSpikes.push(cravingDelta);
      }
    }
  }

  const suggestedPatch: Partial<PhysicsConfig> = {};
  const findingsRu: string[] = [];

  if (practiceWillDrops.length > 0) {
    const avgDrop = practiceWillDrops.reduce((s, v) => s + v, 0) / practiceWillDrops.length;
    const avgBurn = practiceBurns.reduce((s, v) => s + v, 0) / practiceBurns.length;
    // Reference: ~0.9 Borg drop per 15-min slot corresponds to ~38 baseWillpowerCap.
    const clampedDrop = Math.max(0.35, Math.min(2.2, avgDrop > 0 ? avgDrop : 0.75));
    const estimatedCap = Math.round(Math.max(20, Math.min(60, 38 * (0.9 / clampedDrop))));
    suggestedPatch.baseWillpowerCap = estimatedCap;
    if (avgBurn >= 6.5) {
      suggestedPatch.overdraftMultiplier = Number(Math.min(3.2, 2.2 + (avgBurn - 6.0) * 0.25).toFixed(2));
    }
    findingsRu.push(
      `Практика (${practiceWillDrops.length} интерв.): ср. расход малого бака ${avgDrop.toFixed(2)}/15м, жжение ${avgBurn.toFixed(1)}/10 → ёмкость бака ${currentBaseWillpowerCap} → ${estimatedCap}.`
    );
  }

  if (youtubeCravingSpikes.length > 0) {
    const avgSpike = youtubeCravingSpikes.reduce((s, v) => s + v, 0) / youtubeCravingSpikes.length;
    const estimatedFirstChip = Math.round(Math.max(15, Math.min(55, 22 + Math.max(0, avgSpike) * 8.0)));
    suggestedPatch.firstChipCravingSpike = estimatedFirstChip;
    findingsRu.push(
      `YouTube (${youtubeCravingSpikes.length} интерв.): скачок тяги ${avgSpike >= 0 ? '+' : ''}${avgSpike.toFixed(2)}/15м → эффект «первой чипсины» ${currentFirstChipCravingSpike} → ${estimatedFirstChip}.`
    );
  }

  if (restCravingDrops.length > 0) {
    const avgRestDrop = restCravingDrops.reduce((s, v) => s + v, 0) / restCravingDrops.length;
    findingsRu.push(
      `Чистый отдых (${restCravingDrops.length} интерв.): сброс тяги ${avgRestDrop >= 0 ? '−' : '+'}${Math.abs(avgRestDrop).toFixed(2)}/15м (подтверждает эффективность статики).`
    );
  }

  const confidence: PhysicsCalibrationResult['confidence'] =
    totalPairs === 0 ? 'none' : totalPairs < 6 ? 'early' : 'ready';

  return {
    totalPairs,
    practicePairs: practiceWillDrops.length,
    restPairs: restCravingDrops.length,
    youtubePairs: youtubeCravingSpikes.length,
    confidence,
    suggestedPatch,
    findingsRu,
  };
}

