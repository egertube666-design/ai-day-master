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
  { value: 0, labelRu: '0 · 0% — Пусто / тошнота от усилий', shortRu: '0% Пусто' },
  { value: 2, labelRu: '2 · 20% — На донышке (только быт/отдых)', shortRu: '20%' },
  { value: 4, labelRu: '4 · 40% — Ниже среднего', shortRu: '40%' },
  { value: 5, labelRu: '5 · 50% — Половина бака (обычное утро)', shortRu: '50%' },
  { value: 7, labelRu: '7 · 70% — Хороший плотный заряд', shortRu: '70%' },
  { value: 8.5, labelRu: '8.5 · 85% — Почти полный бак', shortRu: '85%' },
  { value: 10, labelRu: '10 · 100% — Полный максимум воли', shortRu: '100% Макс' },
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

export function roundBorg(val: number): number {
  if (!Number.isFinite(val)) return 5;
  return Math.max(0, Math.min(10, Math.round(val * 20) / 20));
}

export function borgToPct(val: number): number {
  return Math.round(Math.max(0, Math.min(10, val)) * 100) / 10;
}

export interface BorgBlockSpec {
  index: 0 | 1 | 2 | 3;
  minBorg: number;
  maxBorg: number;
  centerBorg: number;
  rangePctLabel: string;
  titleRu: string;
  hintRu: string;
}

export const ENERGY_FOUR_BLOCKS: readonly BorgBlockSpec[] = [
  { index: 0, minBorg: 0, maxBorg: 2.5, centerBorg: 1.25, rangePctLabel: '0–25%', titleRu: 'Сильно устал', hintRu: 'Сонный / туман' },
  { index: 1, minBorg: 2.5, maxBorg: 5.0, centerBorg: 3.75, rangePctLabel: '25–50%', titleRu: 'Немного устал', hintRu: 'Ниже нормы' },
  { index: 2, minBorg: 5.0, maxBorg: 7.5, centerBorg: 6.25, rangePctLabel: '50–75%', titleRu: 'Устал, но бодр', hintRu: 'Рабочая голова' },
  { index: 3, minBorg: 7.5, maxBorg: 10.0, centerBorg: 8.75, rangePctLabel: '75–100%', titleRu: 'Очень бодр', hintRu: 'Свежий / пик' },
];

export const DAILY_WILL_FOUR_BLOCKS: readonly BorgBlockSpec[] = [
  { index: 0, minBorg: 0, maxBorg: 2.5, centerBorg: 1.25, rangePctLabel: '0–25%', titleRu: 'Почти пусто', hintRu: 'На донышке' },
  { index: 1, minBorg: 2.5, maxBorg: 5.0, centerBorg: 3.75, rangePctLabel: '25–50%', titleRu: 'Мало воли', hintRu: 'Половина и ниже' },
  { index: 2, minBorg: 5.0, maxBorg: 7.5, centerBorg: 6.25, rangePctLabel: '50–75%', titleRu: 'Рабочий запас', hintRu: 'Плотный ресурс' },
  { index: 3, minBorg: 7.5, maxBorg: 10.0, centerBorg: 8.75, rangePctLabel: '75–100%', titleRu: 'Полный бак', hintRu: 'Максимум воли' },
];

export const BURN_FOUR_BLOCKS: readonly BorgBlockSpec[] = [
  { index: 0, minBorg: 0, maxBorg: 2.5, centerBorg: 1.25, rangePctLabel: '0–25%', titleRu: 'Легко / в кайф', hintRu: 'Без трения' },
  { index: 1, minBorg: 2.5, maxBorg: 5.0, centerBorg: 3.75, rangePctLabel: '25–50%', titleRu: 'Умеренное трение', hintRu: 'Обычное усилие' },
  { index: 2, minBorg: 5.0, maxBorg: 7.5, centerBorg: 6.25, rangePctLabel: '50–75%', titleRu: 'Заметно жжёт', hintRu: 'Тянет отвлечься' },
  { index: 3, minBorg: 7.5, maxBorg: 10.0, centerBorg: 8.75, rangePctLabel: '75–100%', titleRu: 'Сильный ожог', hintRu: 'Порог стопа / срыва' },
];

export const MOOD_FOUR_BLOCKS: readonly BorgBlockSpec[] = [
  { index: 0, minBorg: 0, maxBorg: 2.5, centerBorg: 1.25, rangePctLabel: '0–25%', titleRu: 'Злость / грусть', hintRu: 'Тяжёлый эмоциональный спад' },
  { index: 1, minBorg: 2.5, maxBorg: 5.0, centerBorg: 3.75, rangePctLabel: '25–50%', titleRu: 'Грустно-ровно', hintRu: 'Привычная база' },
  { index: 2, minBorg: 5.0, maxBorg: 7.5, centerBorg: 6.25, rangePctLabel: '50–75%', titleRu: 'Спокойно / норм', hintRu: 'Ровный интерес' },
  { index: 3, minBorg: 7.5, maxBorg: 10.0, centerBorg: 8.75, rangePctLabel: '75–100%', titleRu: 'Подъём / поток', hintRu: 'Радость / прорыв' },
];

export function getBorgBlockIndex(value: number): 0 | 1 | 2 | 3 {
  const clamped = Math.max(0, Math.min(10, Number.isFinite(value) ? value : 5));
  if (clamped < 2.5) return 0;
  if (clamped < 5.0) return 1;
  if (clamped < 7.5) return 2;
  return 3;
}

export function getBorgBlockCenter(blockIndex: 0 | 1 | 2 | 3): number {
  return Number((blockIndex * 2.5 + 1.25).toFixed(2));
}

export function hasBorgPrecisionPin(value: number): boolean {
  const idx = getBorgBlockIndex(value);
  return Math.abs(value - getBorgBlockCenter(idx)) > 0.01;
}

export function computeBorgFromBlockFraction(blockIndex: 0 | 1 | 2 | 3, relX01: number): number {
  const clampedRel = Math.max(0, Math.min(1, Number.isFinite(relX01) ? relX01 : 0.5));
  const raw = roundBorg(blockIndex * 2.5 + clampedRel * 2.5);
  const lo = blockIndex * 2.5;
  const hi = blockIndex === 3 ? 10.0 : Number(((blockIndex + 1) * 2.5 - 0.05).toFixed(2));
  return Math.max(lo, Math.min(hi, raw));
}

export type QuestCategory = 'stress_test' | 'baseline_control' | 'detox_probe' | 'ai_copilot' | 'coma_recovery';

export const DAILY_CALIBRATION_TARGET_HOURS = 5.0;
export const DAILY_CALIBRATION_TARGET_CHECKINS = 20; // 20 * 15m = 5.0h daily ceiling
export const DAILY_CALIBRATION_MIN_HOURS = 2.0; // 8 * 15m = 1 completed core block

/**
 * Parses a wake-up time string into fractional hours [0, 24).
 * Accepts colon, space(s), dot, comma, dash, semicolon, or compact 3-4 digits:
 *   "13:20", "13 20", "9 30", "13.20", "13,20", "13-20", "13;20", "1320", "930", "13"
 */
export function parseWakeTimeHm(raw: string): number | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // 1) Separated H and M: colon, space(s), dot, comma, dash, semicolon
  const sepMatch = /^(\d{1,2})[:\s.,;-]+(\d{1,2})$/.exec(trimmed);
  if (sepMatch) {
    const h = Number(sepMatch[1]);
    const min = Number(sepMatch[2]);
    if (!Number.isInteger(h) || !Number.isInteger(min) || h < 0 || h > 23 || min < 0 || min > 59) {
      return null;
    }
    return h + min / 60;
  }

  // 2) Compact 3 or 4 digits ("930" -> 09:30, "1320" -> 13:20)
  const compactMatch = /^(\d{1,2})(\d{2})$/.exec(trimmed);
  if (compactMatch) {
    const h = Number(compactMatch[1]);
    const min = Number(compactMatch[2]);
    if (!Number.isInteger(h) || !Number.isInteger(min) || h < 0 || h > 23 || min < 0 || min > 59) {
      return null;
    }
    return h + min / 60;
  }

  // 3) Bare hour ("13" or "13:" or "13 ")
  const hourOnlyMatch = /^(\d{1,2})[:\s.,;-]?$/.exec(trimmed);
  if (hourOnlyMatch) {
    const h = Number(hourOnlyMatch[1]);
    if (!Number.isInteger(h) || h < 0 || h > 23) {
      return null;
    }
    return h;
  }

  return null;
}

/**
 * Formats fractional clock hours [0, 24) or flexible wake input into canonical "HH:MM".
 */
export function normalizeWakeTimeHm(raw: string): string | null {
  const parsed = parseWakeTimeHm(raw);
  if (parsed === null) return null;
  const totalMin = ((Math.round(parsed * 60) % 1440) + 1440) % 1440;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/**
 * Live input formatter for 24h HH:MM fields:
 * Converts space (and .,;-) immediately into ':' while preserving natural Backspace deletion.
 */
export function formatLiveTimeColonInput(raw: string, prev: string = ''): string {
  // Allow clean Backspace over a trailing ':' (e.g. "13:" -> "13")
  if (prev.endsWith(':') && raw === prev.slice(0, -1)) {
    return raw;
  }

  const allowed = raw.replace(/[^\d:\s.,;-]/g, '');
  const withColon = allowed.replace(/[:\s.,;-]+/g, ':');
  const firstColon = withColon.indexOf(':');

  if (firstColon !== -1) {
    const hPart = withColon.slice(0, firstColon).replace(/\D/g, '').slice(0, 2);
    const mPart = withColon.slice(firstColon + 1).replace(/\D/g, '').slice(0, 2);
    if (!hPart) return '';
    const paddedH = hPart.length === 1 && Number(hPart) <= 9 ? hPart.padStart(2, '0') : hPart;
    return `${paddedH}:${mPart}`;
  }

  const digits = withColon.replace(/\D/g, '');
  if (digits.length >= 4) {
    return `${digits.slice(0, 2)}:${digits.slice(2, 4)}`;
  }
  return digits.slice(0, 4);
}

/**
 * Parses sleep duration into fractional hours [0, 18].
 * Understands space as colon ("8 30" -> 8.5h, "7 45" -> 7.75h),
 * colon ("8:30" -> 8.5h), compact 3-4 digits ("830" -> 8.5h),
 * decimal hours ("8.5" / "8,5" -> 8.5h), and whole hours ("9" -> 9.0h).
 */
export function parseSleepDurationHours(raw: string): number | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // 1) H and M separated by colon, space(s), or semicolon ("8 30", "8:30", "07 45")
  const hmMatch = /^(\d{1,2})[:\s;]+(\d{1,2})$/.exec(trimmed);
  if (hmMatch) {
    const h = Number(hmMatch[1]);
    const min = Number(hmMatch[2]);
    if (!Number.isInteger(h) || !Number.isInteger(min) || h < 0 || h > 18 || min < 0 || min > 59) {
      return null;
    }
    const total = h + min / 60;
    return total <= 18 ? Number(total.toFixed(2)) : null;
  }

  // 2) Decimal hours with dot or comma ("8.5", "8,5", "9.1")
  const decMatch = /^(\d{1,2})[.,](\d{1,2})$/.exec(trimmed);
  if (decMatch) {
    const val = Number(`${decMatch[1]}.${decMatch[2]}`);
    if (!Number.isFinite(val) || val < 0 || val > 18) return null;
    return Number(val.toFixed(2));
  }

  // 3) Compact 3-4 digits ("830" -> 8:30, "1015" -> 10:15)
  const compactMatch = /^(\d{1,2})(\d{2})$/.exec(trimmed);
  if (compactMatch) {
    const h = Number(compactMatch[1]);
    const min = Number(compactMatch[2]);
    if (!Number.isInteger(h) || !Number.isInteger(min) || h < 0 || h > 18 || min < 0 || min > 59) {
      return null;
    }
    const total = h + min / 60;
    return total <= 18 ? Number(total.toFixed(2)) : null;
  }

  // 4) Whole hours ("8" or "8:" or "8 ")
  const wholeMatch = /^(\d{1,2})[:\s.,;]?$/.exec(trimmed);
  if (wholeMatch) {
    const h = Number(wholeMatch[1]);
    if (!Number.isInteger(h) || h < 0 || h > 18) return null;
    return h;
  }

  return null;
}

/**
 * Formats fractional sleep hours (e.g. 8.5 -> "8:30", 7.75 -> "7:45") as H:MM.
 */
export function formatSleepDurationHm(hours: number): string {
  const clamped = Math.max(0, Math.min(18, Number.isFinite(hours) ? hours : 0));
  const totalMin = Math.round(clamped * 60);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return `${h}:${String(m).padStart(2, '0')}`;
}

/**
 * Live input formatter for sleep duration:
 * Converts Space or ';' immediately into ':' (so "8 30" types as "8:30"),
 * while also allowing '.' or ',' for decimal entry ("8.5").
 */
export function formatLiveSleepDurationInput(raw: string, prev: string = ''): string {
  if ((prev.endsWith(':') || prev.endsWith('.')) && raw === prev.slice(0, -1)) {
    return raw;
  }
  const cleaned = raw.replace(/[^\d:\s;.,]/g, '').replace(/[\s;]+/g, ':').replace(/,/g, '.');
  const colonIdx = cleaned.indexOf(':');
  if (colonIdx !== -1) {
    const hPart = cleaned.slice(0, colonIdx).replace(/\D/g, '').slice(0, 2);
    const mPart = cleaned.slice(colonIdx + 1).replace(/\D/g, '').slice(0, 2);
    return hPart ? `${hPart}:${mPart}` : '';
  }
  const dotIdx = cleaned.indexOf('.');
  if (dotIdx !== -1) {
    const hPart = cleaned.slice(0, dotIdx).replace(/\D/g, '').slice(0, 2);
    const dPart = cleaned.slice(dotIdx + 1).replace(/\D/g, '').slice(0, 2);
    return hPart ? `${hPart}.${dPart}` : '';
  }
  const digits = cleaned.replace(/\D/g, '');
  if (digits.length >= 3) {
    const h = Number(digits.slice(0, digits.length - 2));
    const m = Number(digits.slice(-2));
    if (h <= 18 && m <= 59) {
      return `${digits.slice(0, digits.length - 2)}:${digits.slice(-2)}`;
    }
  }
  return digits.slice(0, 4);
}

/**
 * Computes hours awake from a wake-up time string and reference Date,
 * wrapping cleanly across midnight (e.g. woke at 13:15, now 02:45 -> 13.5h awake).
 */
export function computeHoursAwakeFromWakeTime(hhmm: string, now: Date = new Date()): number {
  const wakeHours = parseWakeTimeHm(hhmm);
  if (wakeHours === null) return 0;
  const nowHours = now.getHours() + now.getMinutes() / 60;
  const diff = (nowHours - wakeHours + 24) % 24;
  if (diff > 20) return 0;
  return Math.max(0, Math.min(20, Math.round(diff * 10) / 10));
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
    titleRu: 'Щадящий режим (обязательная работа + тихий отдых)',
    subtitleRu: '3.0 ч · 12 чек-инов · Если утром субъективный бак низкий (2–4 из 10)',
    roleBadgeRu: 'ПРИ УСТАЛОСТИ',
    category: 'coma_recovery',
    durationHours: 3.0,
    targetCheckins: 12,
    xpReward: 150,
    safeInComa: true,
    defaultActionId: ActionId.CLEAN_REST,
    protocolStepsRu: [
      'Утром оцени стартовый малый бак воли по чистым внутренним ощущениям (0–10 от своих 100%).',
      'Закрывай рабочие слоты без овердрафта до тошноты, чередуя с 15-мин чистым отдыхом.',
      'Каждые 15 мин фиксируй расход бака на стандартных действиях без дешёвого дофамина.',
    ],
    calibratesWhatRu: 'Расход малого бака на стандартной работе и отдыхе в дни низкой бодрости',
  },
  {
    id: 'quest_ai_copilot_live',
    code: 'D-02',
    titleRu: 'Обычный день со Штурманом ИИ (основная калибровка)',
    subtitleRu: '3.0 ч · 12 чек-инов · Выбирай Совет Мастера (206 лет) или своё действие каждые 15 мин',
    roleBadgeRu: 'ОСНОВНОЙ РЕЖИМ',
    category: 'ai_copilot',
    durationHours: 3.0,
    targetCheckins: 12,
    xpReward: 180,
    safeInComa: true,
    defaultActionId: ActionId.PULSE_WORK,
    protocolStepsRu: [
      'Утром выстави свой субъективный бак по 10-балльной шкале (например, 10/10, 7/10 или 5/10).',
      'Выбирай «Совет Мастера (206 вирт. лет)» или отмечай реальное действие кнопкой / выделением слотов ЛКМ.',
      'Симулятор сам посчитает реальную ёмкость бака по расходу на стандартных действиях.',
    ],
    calibratesWhatRu: '90% всей физики: расход бака на работе, пульсе, быте и точность советов Мастера',
  },
  {
    id: 'quest_zero_stimulus_2h',
    code: 'D-03',
    titleRu: 'Реперный тест #1: «2 часа чистой статики без экранов»',
    subtitleRu: '2.0 ч · 8 чек-инов · Сделать 1–2 раза для чистого замера спада тяги',
    roleBadgeRu: 'РЕПЕРНЫЙ ТЕСТ',
    category: 'baseline_control',
    durationHours: 2.0,
    targetCheckins: 8,
    xpReward: 120,
    safeInComa: true,
    defaultActionId: ActionId.CLEAN_REST,
    protocolStepsRu: [
      'Убери YouTube, игры и ленты на 1.5–2 часа (чай, окно, прогулка, лежание с закрытыми глазами).',
      'Раз в 15 минут отмечай бодрость, малый бак, жжение/тягу и настроение.',
      'Даёт чистую скорость восстановления ПФК без примеси рабочих задач.',
    ],
    calibratesWhatRu: 'Чистая скорость спада дофаминовой тяги и восстановления без экранов',
  },
  {
    id: 'quest_pure_practice_2h',
    code: 'D-04',
    titleRu: 'Реперный тест #2: «1.5–2 часа чистой практики подряд»',
    subtitleRu: '2.0 ч · 8 чек-инов · Сделать 1–2 раза в свежий день (утренний бак ≥ 5/10)',
    roleBadgeRu: 'РЕПЕРНЫЙ ТЕСТ',
    category: 'stress_test',
    durationHours: 2.0,
    targetCheckins: 8,
    xpReward: 150,
    safeInComa: false,
    defaultActionId: ActionId.PRACTICE_DEEP,
    protocolStepsRu: [
      'Запускай только в ресурсный день (субъективный бак ≥ 5/10), отдельно от тяжёлой работы.',
      'Каждые 15 минут фиксируй скорость слива малого бака и рост жжения.',
      'Останови сразу при сильном трении — даёт эталонный потолок чистой практики.',
    ],
    calibratesWhatRu: 'Эталонная скорость расхода малого бака на чистой глубокой практике',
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
  {
    id: 'quest_dhyana_daily',
    code: 'D-06',
    titleRu: 'Дхьяна перед сном (30–60 мин)',
    subtitleRu: '0.5–1.0 ч · 2–4 слота · Только когда клонит в сон, нейтрально без откатов',
    roleBadgeRu: 'ПЕРЕД СНОМ 30–60М',
    isSituationalFallback: false,
    category: 'coma_recovery',
    durationHours: 0.5,
    targetCheckins: 2,
    xpReward: 130,
    safeInComa: true,
    defaultActionId: ActionId.DHYANA,
    protocolStepsRu: [
      'Делай дхьяну только когда уже клонит в сон (на обычном дневном бодрствовании делать не нужно).',
      'Минимум 30 минут (2 слота), максимум 1 час (4 слота) в сутки.',
      'Состояние остаётся полностью нейтральным — таким же, с каким зашёл в сессию, без негативных последствий.',
    ],
    calibratesWhatRu: 'Вечернее предсонное окно дхьяны (30–60 мин перед сном)',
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
  return (
    typeof v === 'number' &&
    Number.isFinite(v) &&
    v >= 0 &&
    v <= 10 &&
    Math.abs(v * 20 - Math.round(v * 20)) < 1e-6
  );
}

/**
 * Rule 4 soft storage sanitizer: accepts any finite number in [0, 10] from disk/JSON backups
 * and snaps it cleanly onto the 0.05-step Borg grid instead of dropping user data.
 */
export function coerceSoftBorgScore(v: unknown): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 10) return null;
  return roundBorg(v);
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

  if (!isValidBorgScore(obj.energyBorg)) return { ok: false, error: 'energyBorg должен быть от 0 до 10 (шаг 0.05).' };
  if (!isValidBorgScore(obj.dailyWillBorg)) return { ok: false, error: 'dailyWillBorg должен быть от 0 до 10 (шаг 0.05).' };
  if (!isValidBorgScore(obj.moodBorg)) return { ok: false, error: 'moodBorg должен быть от 0 до 10 (шаг 0.05).' };
  if (!isValidBorgScore(obj.resistanceBorg)) return { ok: false, error: 'resistanceBorg должен быть от 0 до 10 (шаг 0.05).' };
  if (!isValidBorgScore(obj.cravingBorg)) return { ok: false, error: 'cravingBorg должен быть от 0 до 10 (шаг 0.05).' };
  const burnIntensityBorg = obj.burnIntensityBorg === undefined ? 0 : obj.burnIntensityBorg;
  if (!isValidBorgScore(burnIntensityBorg)) {
    return { ok: false, error: 'burnIntensityBorg должен быть от 0 до 10 (шаг 0.05).' };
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
      return { ok: false, error: 'macroWillBorg должен быть от 0 до 10 (шаг 0.05).' };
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
  workPairs: number;
  standardActionPairs: number;
  restPairs: number;
  youtubePairs: number;
  wakeReadingsCount: number;
  estimatedFullTankHours: number | null;
  observedMorningRatio: number | null;
  autoMorningCapRatio: number;
  confidence: 'none' | 'early' | 'ready';
  suggestedPatch: Partial<PhysicsConfig>;
  findingsRu: string[];
}

/**
 * Closed-loop nervous-system calibration:
 * Pairs consecutive 15-minute EMA check-ins within the same session (dt <= 45 min)
 * across BOTH everyday standard actions (work, pulse, chores, rest) AND reference probes
 * to fit real willpower drain, full-tank hours, automatic morning ceiling (no hardcoded 30% cut!),
 * and YouTube craving spikes back into PhysicsConfig before retraining MaskablePPO.
 */
export function calibratePhysicsFromCheckins(
  checkins: ExperimentCheckin[],
  currentBaseWillpowerCap: number,
  currentFirstChipCravingSpike: number
): PhysicsCalibrationResult {
  // Group by sessionId and sort chronologically
  const bySession = new Map<string, ExperimentCheckin[]>();
  // Also track earliest check-in per calendar day to measure observed morning subjective starting level
  const earliestByDay = new Map<string, ExperimentCheckin>();

  for (const c of checkins) {
    const arr = bySession.get(c.sessionId) ?? [];
    arr.push(c);
    bySession.set(c.sessionId, arr);

    const dayKey = c.timestamp.slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(dayKey)) {
      const existing = earliestByDay.get(dayKey);
      // Prefer earliest waking reading, or a wake-up reading recorded on the final block of sleep if no earlier waking reading exists
      if (!existing) {
        earliestByDay.set(dayKey, c);
      } else if (existing.actualActionId === ActionId.SLEEP && c.actualActionId !== ActionId.SLEEP) {
        if (c.timestamp.localeCompare(existing.timestamp) <= 0 || existing.dailyWillBorg === c.dailyWillBorg) {
          earliestByDay.set(dayKey, c);
        }
      } else if (c.actualActionId !== ActionId.SLEEP && c.timestamp.localeCompare(existing.timestamp) < 0) {
        earliestByDay.set(dayKey, c);
      }
    }
  }

  const practiceWillDrops: number[] = [];
  const practiceBurns: number[] = [];
  const workOnlyNormalizedDrops: number[] = [];
  const allStandardNormalizedDrops: { dayKey: string; normDrop: number }[] = [];
  const restCravingDrops: number[] = [];
  const youtubeCravingSpikes: number[] = [];
  let workPairsCount = 0;
  let totalPairs = 0;

  for (const list of bySession.values()) {
    list.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    for (let i = 1; i < list.length; i++) {
      const prev = list[i - 1];
      const curr = list[i];
      const dtMs = Date.parse(curr.timestamp) - Date.parse(prev.timestamp);
      if (Number.isFinite(dtMs) && (dtMs < 0 || dtMs > 45 * 60 * 1000)) continue;
      totalPairs++;

      const willDrop = prev.dailyWillBorg - curr.dailyWillBorg; // positive = willpower drained on 0..10 scale
      const cravingDelta = curr.cravingBorg - prev.cravingBorg; // positive = craving spiked
      const burn = curr.burnIntensityBorg ?? curr.resistanceBorg;
      const dayKey = curr.timestamp.slice(0, 10);

      if (curr.actualActionId === ActionId.PRACTICE_DEEP || curr.actualActionId === ActionId.PULSE_WORK) {
        practiceWillDrops.push(willDrop);
        practiceBurns.push(burn);
        if (curr.actualActionId === ActionId.PULSE_WORK) {
          workPairsCount++;
        }
        const weight = curr.actualActionId === ActionId.PRACTICE_DEEP ? 1.0 : 0.65;
        allStandardNormalizedDrops.push({ dayKey, normDrop: willDrop / weight });
      } else if (curr.actualActionId === ActionId.WORK_DEEP || curr.actualActionId === ActionId.WORK_SHALLOW) {
        workPairsCount++;
        const weight = curr.actualActionId === ActionId.WORK_DEEP ? 0.85 : 0.55;
        const normDrop = willDrop / weight;
        workOnlyNormalizedDrops.push(normDrop);
        allStandardNormalizedDrops.push({ dayKey, normDrop });
      } else if (curr.actualActionId === ActionId.CLEAN_REST) {
        restCravingDrops.push(-cravingDelta); // positive = craving dropped
      } else if (curr.actualActionId === ActionId.CHEAP_DOPAMINE) {
        youtubeCravingSpikes.push(cravingDelta);
      }
    }
  }

  const suggestedPatch: Partial<PhysicsConfig> = {};
  const findingsRu: string[] = [];
  let estimatedFullTankHours: number | null = null;

  if (practiceWillDrops.length > 0) {
    const avgDrop = practiceWillDrops.reduce((s, v) => s + v, 0) / practiceWillDrops.length;
    const avgBurn = practiceBurns.reduce((s, v) => s + v, 0) / practiceBurns.length;
    // Reference: ~0.9 Borg drop per 15-min slot corresponds to ~38 baseWillpowerCap (~2.8h pure practice on 10/10 tank).
    const clampedDrop = Math.max(0.35, Math.min(2.2, avgDrop > 0 ? avgDrop : 0.75));
    const estimatedCap = Math.round(Math.max(20, Math.min(60, 38 * (0.9 / clampedDrop))));
    estimatedFullTankHours = Number((10 / (clampedDrop * 4)).toFixed(1));
    suggestedPatch.baseWillpowerCap = estimatedCap;
    if (avgBurn >= 6.5) {
      suggestedPatch.overdraftMultiplier = Number(Math.min(3.2, 2.2 + (avgBurn - 6.0) * 0.25).toFixed(2));
    }
    findingsRu.push(
      `Практика/Пульс (${practiceWillDrops.length} интерв.): ср. расход бака ${avgDrop.toFixed(2)}/15м (100% бака ≈ ${estimatedFullTankHours} ч), жжение ${avgBurn.toFixed(1)}/10 → ёмкость ${currentBaseWillpowerCap} → ${estimatedCap}.`
    );
  } else if (workOnlyNormalizedDrops.length > 0) {
    // Calibrate directly from standard daily work even when 0 solo practice sessions were run!
    const avgNormDrop = workOnlyNormalizedDrops.reduce((s, v) => s + v, 0) / workOnlyNormalizedDrops.length;
    const clampedDrop = Math.max(0.35, Math.min(2.2, avgNormDrop > 0 ? avgNormDrop : 0.7));
    const estimatedCap = Math.round(Math.max(20, Math.min(60, 38 * (0.9 / clampedDrop))));
    estimatedFullTankHours = Number((10 / (clampedDrop * 0.7 * 4)).toFixed(1));
    suggestedPatch.baseWillpowerCap = estimatedCap;
    findingsRu.push(
      `Стандартная работа (${workOnlyNormalizedDrops.length} интерв.): расход бака ${(clampedDrop * 0.7).toFixed(2)}/15м (100% бака ≈ ${estimatedFullTankHours} ч работы) → ёмкость ${currentBaseWillpowerCap} → ${estimatedCap}.`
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

  // Automatic Morning Ceiling Estimation from multi-day database (NO hardcoded 30% cut!)
  const wakeEntries = Array.from(earliestByDay.values());
  const wakeReadingsCount = wakeEntries.length;
  let observedMorningRatio: number | null = null;
  let autoMorningCapRatio = 1.0; // Default 100% unclipped until multi-day data proves otherwise!

  if (wakeReadingsCount >= 2) {
    const avgWakeBorg = wakeEntries.reduce((s, c) => s + c.dailyWillBorg, 0) / wakeReadingsCount;
    observedMorningRatio = Number(Math.max(0.3, Math.min(1.0, avgWakeBorg / 10)).toFixed(2));

    // Also compare recent-day drain speed vs multi-day baseline drain speed on standard actions
    let drainSpeedFactor = 1.0;
    if (allStandardNormalizedDrops.length >= 4) {
      const sortedDays = Array.from(earliestByDay.keys()).sort();
      const latestDay = sortedDays[sortedDays.length - 1];
      const allPos = allStandardNormalizedDrops.map((d) => Math.max(0.2, d.normDrop));
      const baselineDrain = allPos.reduce((s, v) => s + v, 0) / allPos.length;
      const latestDrops = allStandardNormalizedDrops
        .filter((d) => d.dayKey === latestDay)
        .map((d) => Math.max(0.2, d.normDrop));
      if (latestDrops.length >= 2 && baselineDrain > 0.05) {
        const recentDrain = latestDrops.reduce((s, v) => s + v, 0) / latestDrops.length;
        drainSpeedFactor = Math.max(0.55, Math.min(1.15, baselineDrain / recentDrain));
      }
    }

    autoMorningCapRatio = Number(Math.max(0.3, Math.min(1.0, observedMorningRatio * drainSpeedFactor)).toFixed(2));
    suggestedPatch.morningCapMode = 'auto_db';
    suggestedPatch.autoMorningCapRatio = autoMorningCapRatio;
    findingsRu.push(
      `Авто-потолок утра (${wakeReadingsCount} дн. в базе): ср. старт ${(observedMorningRatio * 10).toFixed(1)}/10 → эффективный утренний бак ${Math.round(autoMorningCapRatio * 100)}% без ручных констант.`
    );
  }

  const confidence: PhysicsCalibrationResult['confidence'] =
    totalPairs === 0 ? 'none' : totalPairs < 6 ? 'early' : 'ready';

  return {
    totalPairs,
    practicePairs: practiceWillDrops.length,
    workPairs: workPairsCount,
    standardActionPairs: allStandardNormalizedDrops.length,
    restPairs: restCravingDrops.length,
    youtubePairs: youtubeCravingSpikes.length,
    wakeReadingsCount,
    estimatedFullTankHours,
    observedMorningRatio,
    autoMorningCapRatio,
    confidence,
    suggestedPatch,
    findingsRu,
  };
}

