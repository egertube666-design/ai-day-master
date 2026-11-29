import { CalibratedDNA, CleanedAnomaly, LogCategory, PawnTrait } from './types';

export interface RawSttRecord {
  activity: string;
  startMs: number;
  endMs: number;
  startedAt: string;
  comment: string;
  categories: string;
  durationMinutes: number;
  category: LogCategory;
}

const LOG_CATEGORIES: LogCategory[] = [
  'PRACTICE',
  'WORK_DEEP',
  'WORK_SHALLOW',
  'CHORES',
  'CLEAN_REST',
  'CHEAP_DOPAMINE',
  'SLEEP',
];

/**
 * Maps Russian/English Simple Time Tracker activity names and category tags
 * into the 7 physiological buckets used by the RL environment.
 */
export function classifyActivity(activityName: string, categoriesCol = ''): LogCategory {
  const a = activityName.trim().toLowerCase();
  const c = categoriesCol.trim().toLowerCase();

  if (a.includes('сон') || a.includes('sleep') || a === 'это сон') {
    return 'SLEEP';
  }
  if (
    a.includes('youtube') ||
    a.includes('игр') ||
    a.includes('game') ||
    a.includes('tiktok') ||
    a.includes('twitch') ||
    a.includes('скролл')
  ) {
    // Distinguish "своя игра" (making own game = deep work) from "игры" (playing games)
    if (a.includes('своя игра') || a.includes('dev')) {
      return 'WORK_DEEP';
    }
    return 'CHEAP_DOPAMINE';
  }
  if (
    a.includes('медитац') ||
    a.includes('манипура') ||
    a.includes('фантом') ||
    a.includes('дхьяна') ||
    a.includes('зеркало') ||
    a.includes('мысли') ||
    a.includes('мудрость') ||
    a.includes('практик') ||
    a.includes('practice')
  ) {
    return 'PRACTICE';
  }
  if (
    a.includes('еда') ||
    a.includes('готовк') ||
    a.includes('посуд') ||
    a.includes('быт') ||
    a.includes('зуб') ||
    a.includes('мыться') ||
    a.includes('магазин') ||
    a.includes('уборк') ||
    a.includes('душ') ||
    a.includes('chores')
  ) {
    return 'CHORES';
  }
  if (
    a.includes('прогулк') ||
    a.includes('массаж') ||
    a.includes('тренировк') ||
    a.includes('отдых') ||
    a.includes('читать чат') ||
    a.includes('walk') ||
    a.includes('rest')
  ) {
    return 'CLEAN_REST';
  }
  if (
    a.includes('shorts') ||
    a.includes('юрий') ||
    a.includes('планирован') ||
    a.includes('расчёт') ||
    c.includes('работа на босса')
  ) {
    return 'WORK_SHALLOW';
  }
  if (
    a.includes('работа') ||
    a.includes('автоматизац') ||
    a.includes('учёб') ||
    a.includes('zennop') ||
    a.includes('ии ') ||
    a.includes('код') ||
    c.includes('работа')
  ) {
    return 'WORK_DEEP';
  }
  return 'CLEAN_REST';
}

/**
 * RFC-4180 aware CSV parser handling UTF-8 BOM and multiline quoted comments.
 */
export function parseCsvRows(csvText: string): string[][] {
  const clean = csvText.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      continue;
    } else if (ch === '\n') {
      row.push(field);
      if (row.some((cell) => cell.trim().length > 0)) {
        rows.push(row);
      }
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.some((cell) => cell.trim().length > 0)) {
      rows.push(row);
    }
  }
  return rows;
}

function parseTimestampMs(raw: string): number {
  const normalized = raw.trim().replace(' ', 'T');
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : NaN;
}

export interface SanitizerLimits {
  minMinutes: number;
  maxPracticeSessionMinutes: number; // > 8h single block = retroactive back-log
  maxSleepMinutes: number; // > 16h = forgotten timer
  maxWalkOrRestMinutes: number; // > 6h = forgotten timer
  maxChoresMinutes: number; // > 6h = forgotten timer
  maxWorkMinutes: number; // > 14h = forgotten timer
  maxBingeMinutes: number; // > 16h = forgotten timer
}

export const DEFAULT_SANITIZER_LIMITS: SanitizerLimits = {
  minMinutes: 2,
  maxPracticeSessionMinutes: 480, // 8 hours
  maxSleepMinutes: 960, // 16 hours
  maxWalkOrRestMinutes: 360, // 6 hours
  maxChoresMinutes: 360, // 6 hours
  maxWorkMinutes: 840, // 14 hours
  maxBingeMinutes: 960, // 16 hours
};

/**
 * Parses and cleans a Simple Time Tracker CSV export and extracts the 5 Digital Twin DNA tables.
 */
export function calibrateFromSttCsv(
  csvText: string,
  sourceName = 'stt_records.csv',
  limits: SanitizerLimits = DEFAULT_SANITIZER_LIMITS
): CalibratedDNA {
  const rows = parseCsvRows(csvText);
  if (rows.length < 2) {
    return buildFallbackDNA(sourceName);
  }

  const header = rows[0].map((h) => h.trim().toLowerCase());
  const idxActivity = header.findIndex((h) => h.includes('activity'));
  const idxStart = header.findIndex((h) => h.includes('started'));
  const idxEnd = header.findIndex((h) => h.includes('ended'));
  const idxComment = header.findIndex((h) => h.includes('comment'));
  const idxCategories = header.findIndex((h) => h.includes('categories'));
  const idxDurMin = header.findIndex((h) => h.includes('duration minutes'));

  const cleanedAnomalies: CleanedAnomaly[] = [];
  const validRecords: RawSttRecord[] = [];
  let retroactivePracticeHours = 0;

  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const activity = (r[idxActivity >= 0 ? idxActivity : 0] || '').trim();
    const startedAt = (r[idxStart >= 0 ? idxStart : 1] || '').trim();
    const endedAt = (r[idxEnd >= 0 ? idxEnd : 2] || '').trim();
    const comment = (r[idxComment >= 0 ? idxComment : 3] || '').trim();
    const categories = (r[idxCategories >= 0 ? idxCategories : 4] || '').trim();

    const startMs = parseTimestampMs(startedAt);
    const endMs = parseTimestampMs(endedAt);
    let durationMinutes = Number(r[idxDurMin >= 0 ? idxDurMin : 7]);
    if (!Number.isFinite(durationMinutes) && Number.isFinite(startMs) && Number.isFinite(endMs)) {
      durationMinutes = Math.max(0, Math.round((endMs - startMs) / 60000));
    }
    if (!activity || !Number.isFinite(startMs) || !Number.isFinite(endMs)) continue;

    const category = classifyActivity(activity, categories);

    // 1. Accidental taps / micro-glitches (0..1 min)
    if (durationMinutes < limits.minMinutes) {
      cleanedAnomalies.push({
        activity,
        startedAt,
        durationMinutes,
        reason: 'micro_glitch',
        category,
      });
      continue;
    }

    // 2. Retroactive bulk practice log (e.g., 43.8h meditation logged retroactively)
    if (category === 'PRACTICE' && durationMinutes > limits.maxPracticeSessionMinutes) {
      retroactivePracticeHours += durationMinutes / 60;
      cleanedAnomalies.push({
        activity,
        startedAt,
        durationMinutes,
        reason: 'retroactive_practice',
        category,
      });
      continue;
    }

    // 3. Forgotten stop-timer anomalies (e.g., 34h sleep, 30h walk)
    const maxForCategory =
      category === 'SLEEP'
        ? limits.maxSleepMinutes
        : category === 'CLEAN_REST'
          ? limits.maxWalkOrRestMinutes
          : category === 'CHORES'
            ? limits.maxChoresMinutes
            : category === 'CHEAP_DOPAMINE'
              ? limits.maxBingeMinutes
              : limits.maxWorkMinutes;

    if (durationMinutes > maxForCategory) {
      cleanedAnomalies.push({
        activity,
        startedAt,
        durationMinutes,
        reason: 'forgotten_timer',
        category,
      });
      continue;
    }

    validRecords.push({
      activity,
      startMs,
      endMs,
      startedAt,
      comment,
      categories,
      durationMinutes,
      category,
    });
  }

  if (validRecords.length < 5) {
    return buildFallbackDNA(sourceName, cleanedAnomalies, retroactivePracticeHours);
  }

  validRecords.sort((a, b) => a.startMs - b.startMs);

  // Count distinct active calendar dates
  const activeDates = new Set<string>();
  const categoryTotalMin: Record<LogCategory, number> = {
    PRACTICE: 0,
    WORK_DEEP: 0,
    WORK_SHALLOW: 0,
    CHORES: 0,
    CLEAN_REST: 0,
    CHEAP_DOPAMINE: 0,
    SLEEP: 0,
  };

  // Hourly vulnerability map
  const hourDopamineMin = new Array<number>(24).fill(0);
  const hourAwakeMin = new Array<number>(24).fill(0);

  // Sleep tracking
  const sleepDurations: number[] = [];
  const sleepStartHoursSin: number[] = [];
  const sleepStartHoursCos: number[] = [];

  // Focus sessions (practice + work)
  const focusDurations: number[] = [];

  // Binge durations by period of day
  const bingeMorning: number[] = [];
  const bingeDay: number[] = [];
  const bingeNight: number[] = [];
  const allBinges: number[] = [];

  // Detect simultaneous overlapping piggyback sessions (PRACTICE running alongside WORK/CHORES/REST)
  let piggybackOverlapMinutes = 0;
  let piggybackOverlapCount = 0;

  for (let i = 0; i < validRecords.length; i++) {
    const rec = validRecords[i];
    const startDate = new Date(rec.startMs);
    activeDates.add(rec.startedAt.slice(0, 10));
    categoryTotalMin[rec.category] += rec.durationMinutes;

    const startHour = startDate.getHours();

    if (rec.category === 'SLEEP') {
      if (rec.durationMinutes >= 180) {
        sleepDurations.push(rec.durationMinutes);
        const angle = (startHour / 24) * Math.PI * 2;
        sleepStartHoursSin.push(Math.sin(angle));
        sleepStartHoursCos.push(Math.cos(angle));
      }
    } else {
      // Distribute minutes across hourly buckets
      const spanHours = Math.max(1, Math.ceil(rec.durationMinutes / 60));
      const perHour = rec.durationMinutes / spanHours;
      for (let h = 0; h < spanHours; h++) {
        const hr = (startHour + h) % 24;
        hourAwakeMin[hr] += perHour;
        if (rec.category === 'CHEAP_DOPAMINE') {
          hourDopamineMin[hr] += perHour;
        }
      }
    }

    if (rec.category === 'PRACTICE' || rec.category === 'WORK_DEEP' || rec.category === 'WORK_SHALLOW') {
      focusDurations.push(rec.durationMinutes);
    }

    if (rec.category === 'CHEAP_DOPAMINE') {
      allBinges.push(rec.durationMinutes);
      if (startHour >= 6 && startHour < 13) bingeMorning.push(rec.durationMinutes);
      else if (startHour >= 13 && startHour < 21) bingeDay.push(rec.durationMinutes);
      else bingeNight.push(rec.durationMinutes);
    }

    // Check overlaps with neighbors (piggyback detection)
    if (rec.category === 'PRACTICE') {
      for (let j = Math.max(0, i - 4); j < Math.min(validRecords.length, i + 5); j++) {
        if (i === j) continue;
        const other = validRecords[j];
        if (other.category === 'PRACTICE' || other.category === 'SLEEP') continue;
        const overlapStart = Math.max(rec.startMs, other.startMs);
        const overlapEnd = Math.min(rec.endMs, other.endMs);
        if (overlapEnd - overlapStart >= 3 * 60000) {
          piggybackOverlapMinutes += (overlapEnd - overlapStart) / 60000;
          piggybackOverlapCount++;
          break;
        }
      }
    }
  }

  const totalTrackedDays = Math.max(1, activeDates.size);

  // 1. Hourly Vulnerability Map [0..23] normalized around 1.0 (0.55 .. 1.95)
  // Laplace-smoothed by mean hourly awake minutes so deep-sleep hours (05:00–12:00) don't spike on tiny denominators
  const meanAwakeMin = Math.max(60, hourAwakeMin.reduce((s, v) => s + v, 0) / 24);
  const rawRates = hourAwakeMin.map((awake, h) => hourDopamineMin[h] / (awake + meanAwakeMin * 0.9));
  const meanRate = Math.max(0.02, rawRates.reduce((s, v) => s + v, 0) / 24);
  const vulnerabilityByHour = rawRates.map((r) => {
    const ratio = r / meanRate;
    return Number(Math.max(0.55, Math.min(1.95, 0.55 + ratio * 0.55)).toFixed(2));
  });

  // 2. Focus Survival Curve
  const checkpoints = [15, 30, 45, 60, 75, 90, 120, 150];
  const focusSurvivalCurve = checkpoints.map((minutes) => {
    const survived = focusDurations.filter((d) => d >= minutes).length;
    return {
      minutes,
      rate: focusDurations.length > 0 ? Number((survived / focusDurations.length).toFixed(3)) : 0.5,
    };
  });

  // 3. Transition Friction Matrix (A -> B)
  const transitionCounts: Record<LogCategory, Record<LogCategory, number>> = {} as Record<
    LogCategory,
    Record<LogCategory, number>
  >;
  const fromTotals: Record<LogCategory, number> = {} as Record<LogCategory, number>;
  for (const a of LOG_CATEGORIES) {
    transitionCounts[a] = {} as Record<LogCategory, number>;
    fromTotals[a] = 0;
    for (const b of LOG_CATEGORIES) {
      transitionCounts[a][b] = 0;
    }
  }

  for (let i = 0; i < validRecords.length - 1; i++) {
    const curr = validRecords[i];
    const next = validRecords[i + 1];
    const gapMinutes = (next.startMs - curr.endMs) / 60000;
    if (gapMinutes >= -5 && gapMinutes <= 45) {
      transitionCounts[curr.category][next.category]++;
      fromTotals[curr.category]++;
    }
  }

  const transitionFriction: Record<LogCategory, Record<LogCategory, number>> = {} as Record<
    LogCategory,
    Record<LogCategory, number>
  >;
  for (const a of LOG_CATEGORIES) {
    transitionFriction[a] = {} as Record<LogCategory, number>;
    const denom = Math.max(1, fromTotals[a]);
    for (const b of LOG_CATEGORIES) {
      const prob = transitionCounts[a][b] / denom;
      // High observed transition probability -> lower friction (springboard); low -> higher friction
      let friction = 1.15 - prob * 1.1;
      if (a === 'CHEAP_DOPAMINE' && (b === 'PRACTICE' || b === 'WORK_DEEP')) {
        friction = Math.max(friction, 1.45);
      }
      if (a === 'CLEAN_REST' && b === 'PRACTICE') {
        friction = Math.min(friction, 0.82);
      }
      transitionFriction[a][b] = Number(Math.max(0.65, Math.min(1.8, friction)).toFixed(2));
    }
  }

  // 4. Binge duration profile
  const median = (arr: number[], fallback: number) => {
    if (arr.length === 0) return fallback;
    const sorted = [...arr].sort((x, y) => x - y);
    return sorted[Math.floor(sorted.length / 2)];
  };
  const avg = (arr: number[], fallback: number) =>
    arr.length > 0 ? arr.reduce((s, v) => s + v, 0) / arr.length : fallback;

  const morningMin = avg(bingeMorning, 85);
  const dayMin = avg(bingeDay, 110);
  const nightMin = avg(bingeNight, 155);
  const bingeProfileTicks = {
    morning: Math.max(3, Math.min(14, Math.round(morningMin / 15))),
    day: Math.max(4, Math.min(16, Math.round(dayMin / 15))),
    night: Math.max(5, Math.min(18, Math.round(nightMin / 15))),
    medianMinutes: Math.round(median(allBinges, 95)),
  };

  // 5. Daily Chores Tax & Sleep baseline (computed on well-logged days >= 12h so sparse days don't dilute meals/chores)
  const minutesByDate = new Map<string, number>();
  const catMinutesByDate = new Map<string, Record<LogCategory, number>>();
  for (const rec of validRecords) {
    const dayKey = rec.startedAt.slice(0, 10);
    minutesByDate.set(dayKey, (minutesByDate.get(dayKey) ?? 0) + rec.durationMinutes);
    let recCats = catMinutesByDate.get(dayKey);
    if (!recCats) {
      recCats = {
        PRACTICE: 0,
        WORK_DEEP: 0,
        WORK_SHALLOW: 0,
        CHORES: 0,
        CLEAN_REST: 0,
        CHEAP_DOPAMINE: 0,
        SLEEP: 0,
      };
      catMinutesByDate.set(dayKey, recCats);
    }
    recCats[rec.category] += rec.durationMinutes;
  }

  const wellLoggedDates = Array.from(minutesByDate.entries())
    .filter(([, mins]) => mins >= 720)
    .map(([d]) => d);
  const normDays = wellLoggedDates.length >= 5 ? wellLoggedDates.length : totalTrackedDays;

  const categoryHoursPerDay: Record<LogCategory, number> = {} as Record<LogCategory, number>;
  for (const c of LOG_CATEGORIES) {
    const totalMinForCat =
      wellLoggedDates.length >= 5
        ? wellLoggedDates.reduce((s, d) => s + (catMinutesByDate.get(d)?.[c] ?? 0), 0)
        : categoryTotalMin[c];
    categoryHoursPerDay[c] = Number((totalMinForCat / 60 / normDays).toFixed(2));
  }

  const dailyChoresHours = Number(
    Math.max(1.0, Math.min(3.5, categoryHoursPerDay.CHORES || 1.72)).toFixed(2)
  );
  const avgSleepHours = Number(
    Math.max(6.5, Math.min(10.5, avg(sleepDurations, 540) / 60)).toFixed(1)
  );
  const initialDopamineHabit = Number(
    Math.max(0.25, Math.min(0.92, (categoryHoursPerDay.CHEAP_DOPAMINE || 4.0) / 6.5)).toFixed(2)
  );

  let preferredSleepStartHour = 2;
  if (sleepStartHoursSin.length > 0) {
    const meanSin = sleepStartHoursSin.reduce((s, v) => s + v, 0) / sleepStartHoursSin.length;
    const meanCos = sleepStartHoursCos.reduce((s, v) => s + v, 0) / sleepStartHoursCos.length;
    let angle = Math.atan2(meanSin, meanCos);
    if (angle < 0) angle += Math.PI * 2;
    preferredSleepStartHour = Math.round((angle / (Math.PI * 2)) * 24) % 24;
  }

  // 6. Biological Meal Cycles & Awake Span from real CSV records (hard physiology rails)
  const eatRecords = validRecords.filter((r) => {
    const a = r.activity.toLowerCase();
    return a.includes('еда') || a.includes('eat') || a.includes('food');
  });
  const mealClusterRecords = validRecords.filter((r) => {
    const a = r.activity.toLowerCase();
    return a.includes('еда') || a.includes('готовк') || a.includes('eat') || a.includes('food');
  });
  const mealGapsHours: number[] = [];
  for (let i = 1; i < eatRecords.length; i++) {
    const gapH = (eatRecords[i].startMs - eatRecords[i - 1].endMs) / 3600000;
    if (gapH >= 1.5 && gapH <= 12) mealGapsHours.push(gapH);
  }
  const medianMealGapHours = Number(
    Math.max(3.0, Math.min(7.0, median(mealGapsHours, 4.47))).toFixed(2)
  );
  const mealDurations: number[] = [];
  for (const r of mealClusterRecords) {
    if (r.durationMinutes >= 5 && r.durationMinutes <= 120) {
      mealDurations.push(r.durationMinutes);
    }
  }
  const medianMealDurationMin = Number(
    Math.max(15, Math.min(60, median(mealDurations, 30))).toFixed(1)
  );

  const longSleeps = validRecords.filter((r) => r.category === 'SLEEP' && r.durationMinutes >= 180);
  const wakeToMealHours: number[] = [];
  const awakeSpansHours: number[] = [];
  for (let i = 0; i < longSleeps.length; i++) {
    const wakeMs = longSleeps[i].endMs;
    const firstMeal = eatRecords.find((e) => e.startMs >= wakeMs && e.startMs - wakeMs <= 10 * 3600000);
    if (firstMeal) {
      wakeToMealHours.push((firstMeal.startMs - wakeMs) / 3600000);
    }
    if (i + 1 < longSleeps.length) {
      const awakeH = (longSleeps[i + 1].startMs - wakeMs) / 3600000;
      if (awakeH >= 8 && awakeH <= 24) {
        awakeSpansHours.push(awakeH);
      }
    }
  }
  const medianWakeToFirstMealHours = Number(
    Math.max(0.5, Math.min(4.0, median(wakeToMealHours, 1.59))).toFixed(2)
  );
  const medianAwakeSpanHours = Number(
    Math.max(12.0, Math.min(18.0, median(awakeSpansHours, 14.2))).toFixed(2)
  );

  // Generate RimWorld-style Traits from real log statistics
  const traits: PawnTrait[] = [];

  const peakTrapHour = vulnerabilityByHour.reduce(
    (best, val, h) => (val > vulnerabilityByHour[best] ? h : best),
    0
  );
  const peakMult = vulnerabilityByHour[peakTrapHour];
  traits.push({
    id: 'trap_hour',
    titleRu: `Час-ловушка ${String(peakTrapHour).padStart(2, '0')}:00 (×${peakMult.toFixed(1)})`,
    detailRu: 'Максимальная вероятность срыва в YouTube/Игры по логам трекера.',
    polarity: 'warning',
  });

  const approxWakeHour = Math.round(preferredSleepStartHour + avgSleepHours) % 24;
  if (preferredSleepStartHour >= 1 && preferredSleepStartHour <= 7) {
    traits.push({
      id: 'night_owl',
      titleRu: `Сова · Сон ~${String(preferredSleepStartHour).padStart(2, '0')}:00–${String(approxWakeHour).padStart(2, '0')}:00 (${avgSleepHours} ч)`,
      detailRu: `Циркадный ритм из CSV: пик сна 05:00–13:00, активное окно 14:00–02:00.`,
      polarity: 'neutral',
    });
  } else {
    traits.push({
      id: 'sleep_rhythm',
      titleRu: `Сон ~${String(preferredSleepStartHour).padStart(2, '0')}:00–${String(approxWakeHour).padStart(2, '0')}:00 (${avgSleepHours} ч)`,
      detailRu: 'Калибровано по чистым интервалам сна (без забытых таймеров).',
      polarity: 'neutral',
    });
  }

  if (piggybackOverlapCount >= 5) {
    traits.push({
      id: 'piggyback_native',
      titleRu: `Природный мультитаск (${piggybackOverlapCount} совм.)`,
      detailRu: `Найдено ${(piggybackOverlapMinutes / 60).toFixed(1)} ч практики параллельно с рутиной и едой.`,
      polarity: 'positive',
    });
  }

  const walkToPractice = transitionFriction.CLEAN_REST.PRACTICE;
  if (walkToPractice <= 0.9) {
    traits.push({
      id: 'walk_springboard',
      titleRu: `Трамплин: Отдых → Практика (−${Math.round((1 - walkToPractice) * 100)}%)`,
      detailRu: 'После прогулки и отдыха вход в практику требует меньше воли.',
      polarity: 'positive',
    });
  }

  if (bingeProfileTicks.night >= 8) {
    traits.push({
      id: 'deep_binge',
      titleRu: `Глубокий загул (медиана ${bingeProfileTicks.medianMinutes} мин)`,
      detailRu: 'После первой чипсины YouTube/игр сложно остановиться меньше чем на 1.5–3 часа.',
      polarity: 'warning',
    });
  }

  if (initialDopamineHabit >= 0.5) {
    traits.push({
      id: 'youtube_habit',
      titleRu: `Привычка YouTube ${Math.round(initialDopamineHabit * 100)}% (${categoryHoursPerDay.CHEAP_DOPAMINE.toFixed(1)} ч/д)`,
      detailRu: 'Сильная стартовая дофаминовая тяга: первые 3–5 недель нужно сначала снять её детоксом, прежде чем гнать практику.',
      polarity: 'warning',
    });
  }

  traits.push({
    id: 'meal_sleep_biology',
    titleRu: `Биология: еда каждые ~${medianMealGapHours.toFixed(1)} ч · сон ~${avgSleepHours} ч`,
    detailRu: `Жёсткие рамки из CSV: первый приём через ~${medianWakeToFirstMealHours.toFixed(1)} ч после пробуждения, есть нельзя при сытости >50%, бодрствование ~${medianAwakeSpanHours.toFixed(1)} ч.`,
    polarity: 'neutral',
  });

  return {
    sourceName,
    totalRawRows: rows.length - 1,
    keptRows: validRecords.length,
    cleanedAnomalies,
    retroactivePracticeHours: Number(retroactivePracticeHours.toFixed(1)),
    totalTrackedDays,
    vulnerabilityByHour,
    focusSurvivalCurve,
    transitionFriction,
    bingeProfileTicks,
    dailyChoresHours,
    avgSleepHours,
    preferredSleepStartHour,
    medianMealGapHours,
    medianMealDurationMin,
    medianWakeToFirstMealHours,
    medianAwakeSpanHours,
    initialDopamineHabit,
    piggybackOverlapMinutes: Math.round(piggybackOverlapMinutes),
    piggybackOverlapCount,
    categoryHoursPerDay,
    traits,
  };
}

export function buildFallbackDNA(
  sourceName = 'default_twin.csv',
  cleanedAnomalies: CleanedAnomaly[] = [],
  retroactivePracticeHours = 0
): CalibratedDNA {
  const vulnerabilityByHour = [
    1.55, 1.65, 1.72, 1.6, 1.35, 1.1, 0.9, 0.82, 0.78, 0.85, 0.95, 1.0,
    1.05, 1.12, 1.25, 1.35, 1.22, 1.18, 1.25, 1.38, 1.48, 1.62, 1.68, 1.64,
  ];
  const transitionFriction = {} as Record<LogCategory, Record<LogCategory, number>>;
  for (const a of LOG_CATEGORIES) {
    transitionFriction[a] = {} as Record<LogCategory, number>;
    for (const b of LOG_CATEGORIES) {
      let v = 1.0;
      if (a === 'CHEAP_DOPAMINE' && (b === 'PRACTICE' || b === 'WORK_DEEP')) v = 1.65;
      if (a === 'CLEAN_REST' && b === 'PRACTICE') v = 0.78;
      if (a === 'CHORES' && b === 'PRACTICE') v = 0.88;
      transitionFriction[a][b] = v;
    }
  }

  return {
    sourceName,
    totalRawRows: 0,
    keptRows: 0,
    cleanedAnomalies,
    retroactivePracticeHours,
    totalTrackedDays: 60,
    vulnerabilityByHour,
    focusSurvivalCurve: [
      { minutes: 15, rate: 0.88 },
      { minutes: 30, rate: 0.68 },
      { minutes: 45, rate: 0.51 },
      { minutes: 60, rate: 0.39 },
      { minutes: 75, rate: 0.28 },
      { minutes: 90, rate: 0.21 },
      { minutes: 120, rate: 0.13 },
      { minutes: 150, rate: 0.08 },
    ],
    transitionFriction,
    bingeProfileTicks: {
      morning: 5,
      day: 7,
      night: 11,
      medianMinutes: 98,
    },
    dailyChoresHours: 1.65,
    avgSleepHours: 9.1,
    preferredSleepStartHour: 4,
    medianMealGapHours: 4.47,
    medianMealDurationMin: 30,
    medianWakeToFirstMealHours: 1.59,
    medianAwakeSpanHours: 14.2,
    initialDopamineHabit: 0.88,
    piggybackOverlapMinutes: 940,
    piggybackOverlapCount: 28,
    categoryHoursPerDay: {
      PRACTICE: 1.45,
      WORK_DEEP: 1.3,
      WORK_SHALLOW: 2.1,
      CHORES: 1.75,
      CLEAN_REST: 1.15,
      CHEAP_DOPAMINE: 4.1,
      SLEEP: 9.2,
    },
    traits: [
      {
        id: 'trap_hour',
        titleRu: 'Час-ловушка 01:00 (×1.7)',
        detailRu: 'Ночная тяга к YouTube и играм на пике в 23:00–02:00 перед отбоем.',
        polarity: 'warning',
      },
      {
        id: 'night_owl',
        titleRu: 'Сова · Сон ~04:00–13:00 (9.1 ч)',
        detailRu: 'Циркадный ритм из CSV: пик сна 05:00–13:00, активное окно 14:00–02:00.',
        polarity: 'neutral',
      },
      {
        id: 'walk_springboard',
        titleRu: 'Трамплин: Отдых → Практика (−22%)',
        detailRu: 'Чистый отдых и прогулка снижают трение входа в практику.',
        polarity: 'positive',
      },
      {
        id: 'piggyback_native',
        titleRu: 'Природный мультитаск (10с/20с)',
        detailRu: 'Совмещение микро-импульсов практики с рутиной снижает нагрузку на волю.',
        polarity: 'positive',
      },
    ],
  };
}
