import express from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TICKS_PER_DAY } from './src/sim/types';
import {
  computeDailyQuestsProgress,
  ExperimentCheckin,
  ExperimentSession,
  ExperimentsSummaryResponse,
  getTodayDateKey,
  isValidSafeId,
  normalizeWakeTimeHm,
  validateCheckinPayload,
  validateSessionPayload,
} from './src/sim/experiments';
import {
  applyBatchSlotsToDay,
  clearSlotsOnDay,
  computeRealDayStats,
  computeRollingHistoryFromRealDays,
  createEmptyRealDay,
  extractCalibrationCheckinsFromRealDays,
  hmToSlotIndex,
  isValidDateKey,
  isValidSleepHoursOverride,
  RealDayIndexRow,
  RealDayRecord,
  RealDaysSummaryResponse,
  validateBatchSlotsPayload,
} from './src/sim/realDays';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = 3000;
const EXPERIMENTS_BASE_DIR = path.resolve(__dirname, 'data', 'experiments');
const SESSIONS_DIR = path.resolve(EXPERIMENTS_BASE_DIR, 'sessions');
const CHECKINS_FILE = path.resolve(EXPERIMENTS_BASE_DIR, 'checkins.jsonl');
const DAILY_PROGRESS_FILE = path.resolve(EXPERIMENTS_BASE_DIR, 'daily_quests_progress.json');

const REAL_DAYS_DIR = path.resolve(__dirname, 'data', 'real_days');
const REAL_DAYS_INDEX_FILE = path.resolve(REAL_DAYS_DIR, 'daily_stats_index.json');
const ATTACHED_CSV_FILE = path.resolve(
  __dirname,
  'public',
  'assets',
  'aistudio',
  'stt_records_20261129_220715_7e48f6c4.csv'
);

async function ensureStorageDirs(): Promise<void> {
  await Promise.all([
    fs.mkdir(SESSIONS_DIR, { recursive: true }),
    fs.mkdir(REAL_DAYS_DIR, { recursive: true }),
  ]);
}

function resolveConfinedSessionPath(sessionId: string): string | null {
  if (!isValidSafeId(sessionId)) return null;
  const resolved = path.resolve(SESSIONS_DIR, `${sessionId}.json`);
  if (!resolved.startsWith(SESSIONS_DIR + path.sep)) return null;
  return resolved;
}

function resolveConfinedRealDayPath(dateKey: string): string | null {
  if (!isValidDateKey(dateKey)) return null;
  const resolved = path.resolve(REAL_DAYS_DIR, `${dateKey}.json`);
  if (!resolved.startsWith(REAL_DAYS_DIR + path.sep)) return null;
  return resolved;
}

async function readAllSessions(): Promise<ExperimentSession[]> {
  await ensureStorageDirs();
  const entries = await fs.readdir(SESSIONS_DIR);
  const sessions: ExperimentSession[] = [];
  for (const name of entries) {
    if (!name.endsWith('.json')) continue;
    const idPart = name.slice(0, -5);
    const fullPath = resolveConfinedSessionPath(idPart);
    if (!fullPath) continue;
    try {
      const raw = await fs.readFile(fullPath, 'utf-8');
      const parsed = JSON.parse(raw) as ExperimentSession;
      if (parsed && isValidSafeId(parsed.id)) {
        sessions.push(parsed);
      }
    } catch {
      // Skip unreadable session files
    }
  }
  sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return sessions;
}

async function readAllCheckins(): Promise<ExperimentCheckin[]> {
  await ensureStorageDirs();
  try {
    const raw = await fs.readFile(CHECKINS_FILE, 'utf-8');
    const lines = raw.split('\n').filter((l) => l.trim().length > 0);
    const list: ExperimentCheckin[] = [];
    for (const line of lines) {
      try {
        const item = JSON.parse(line) as ExperimentCheckin;
        if (item && isValidSafeId(item.sessionId)) {
          list.push(item);
        }
      } catch {
        // Ignore malformed JSONL line
      }
    }
    return list;
  } catch {
    return [];
  }
}

async function readRealDayOrEmpty(dateKey: string): Promise<RealDayRecord> {
  const fullPath = resolveConfinedRealDayPath(dateKey);
  if (!fullPath) {
    return createEmptyRealDay(getTodayDateKey());
  }
  try {
    const raw = await fs.readFile(fullPath, 'utf-8');
    const parsed = JSON.parse(raw) as RealDayRecord;
    if (parsed && isValidDateKey(parsed.dateKey) && Array.isArray(parsed.slots)) {
      const normalizedSlots = Array.from({ length: TICKS_PER_DAY }, (_, i) => parsed.slots[i] ?? null);
      const normWake = typeof parsed.wakeTimeHm === 'string' ? normalizeWakeTimeHm(parsed.wakeTimeHm) : null;
      return {
        dateKey: parsed.dateKey,
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
        wakeTimeHm: normWake,
        sleepHoursOverride: isValidSleepHoursOverride(parsed.sleepHoursOverride)
          ? Number(parsed.sleepHoursOverride.toFixed(2))
          : null,
        dayNote: typeof parsed.dayNote === 'string' ? parsed.dayNote.slice(0, 500) : '',
        slots: normalizedSlots,
        stats: computeRealDayStats(normalizedSlots),
      };
    }
  } catch {
    // Not created yet
  }
  return createEmptyRealDay(dateKey);
}

async function readAllRealDays(): Promise<RealDayRecord[]> {
  await ensureStorageDirs();
  const entries = await fs.readdir(REAL_DAYS_DIR);
  const days: RealDayRecord[] = [];
  for (const name of entries) {
    if (!name.endsWith('.json') || name === 'daily_stats_index.json') continue;
    const dateKey = name.slice(0, -5);
    if (!isValidDateKey(dateKey)) continue;
    const rec = await readRealDayOrEmpty(dateKey);
    days.push(rec);
  }
  days.sort((a, b) => b.dateKey.localeCompare(a.dateKey));
  return days;
}

async function saveRealDayAndRebuildIndex(record: RealDayRecord): Promise<{
  savedFile: string;
  allDays: RealDayRecord[];
  indexRows: RealDayIndexRow[];
}> {
  await ensureStorageDirs();
  const fullPath = resolveConfinedRealDayPath(record.dateKey);
  if (!fullPath) {
    throw new Error('Invalid dateKey path');
  }
  const normalized: RealDayRecord = {
    ...record,
    slots: Array.from({ length: TICKS_PER_DAY }, (_, i) => record.slots[i] ?? null),
    stats: computeRealDayStats(record.slots),
  };
  await fs.writeFile(fullPath, JSON.stringify(normalized, null, 2), 'utf-8');

  const allDays = await readAllRealDays();
  const indexRows: RealDayIndexRow[] = allDays.map((d) => ({
    dateKey: d.dateKey,
    updatedAt: d.updatedAt,
    wakeTimeHm: d.wakeTimeHm,
    sleepHoursOverride: d.sleepHoursOverride ?? null,
    dayNote: d.dayNote,
    stats: d.stats,
  }));
  const rollingHistory = computeRollingHistoryFromRealDays(allDays);
  await fs.writeFile(
    REAL_DAYS_INDEX_FILE,
    JSON.stringify(
      {
        updatedAt: new Date().toISOString(),
        gitTracked: true,
        storageDir: 'data/real_days/',
        rollingHistory,
        days: indexRows,
      },
      null,
      2
    ),
    'utf-8'
  );
  return {
    savedFile: `data/real_days/${record.dateKey}.json`,
    allDays,
    indexRows,
  };
}

async function ensureRealDaysIndexSeeded(): Promise<void> {
  await ensureStorageDirs();
  const exists = await fs
    .access(REAL_DAYS_INDEX_FILE)
    .then(() => true)
    .catch(() => false);
  if (!exists) {
    const allDays = await readAllRealDays();
    const indexRows: RealDayIndexRow[] = allDays.map((d) => ({
      dateKey: d.dateKey,
      updatedAt: d.updatedAt,
      wakeTimeHm: d.wakeTimeHm,
      sleepHoursOverride: d.sleepHoursOverride ?? null,
      dayNote: d.dayNote,
      stats: d.stats,
    }));
    const rollingHistory = computeRollingHistoryFromRealDays(allDays);
    await fs.writeFile(
      REAL_DAYS_INDEX_FILE,
      JSON.stringify(
        {
          updatedAt: new Date().toISOString(),
          gitTracked: true,
          storageDir: 'data/real_days/',
          rollingHistory,
          days: indexRows,
        },
        null,
        2
      ),
      'utf-8'
    );
  }
}

async function buildExperimentsSummaryPayload(): Promise<ExperimentsSummaryResponse> {
  const [sessions, allCheckins, allRealDays] = await Promise.all([
    readAllSessions(),
    readAllCheckins(),
    readAllRealDays(),
  ]);
  const progress = await writeDailyProgressFile(sessions);
  const retroCheckins = extractCalibrationCheckinsFromRealDays(allRealDays);
  const combinedRecent = [...allCheckins, ...retroCheckins]
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp))
    .slice(-160)
    .reverse();

  return {
    storageDir: 'data/experiments/',
    todayDateKey: progress.todayDateKey,
    sessions,
    recentCheckins: combinedRecent,
    completedQuestIdsToday: progress.completedQuestIdsToday,
    checkinsTodayCount: progress.checkinsTodayCount,
    calibratedHoursToday: progress.calibratedHoursToday,
    dailyTargetHours: progress.dailyTargetHours,
    dailyTargetCheckins: progress.dailyTargetCheckins,
    totalCheckinsAllTime: allCheckins.length,
    totalXpToday: progress.totalXpToday,
  };
}

async function buildRealDaysSummaryPayload(): Promise<RealDaysSummaryResponse> {
  const todayDateKey = getTodayDateKey();
  const [allDays, todayRecord] = await Promise.all([readAllRealDays(), readRealDayOrEmpty(todayDateKey)]);
  const indexRows: RealDayIndexRow[] = allDays.map((d) => ({
    dateKey: d.dateKey,
    updatedAt: d.updatedAt,
    wakeTimeHm: d.wakeTimeHm,
    sleepHoursOverride: d.sleepHoursOverride ?? null,
    dayNote: d.dayNote,
    stats: d.stats,
  }));
  return {
    storageDir: 'data/real_days/',
    indexFile: 'data/real_days/daily_stats_index.json',
    gitTracked: true,
    todayDateKey,
    todayRecord,
    days: indexRows,
    rollingHistory: computeRollingHistoryFromRealDays(allDays),
  };
}

async function writeDailyProgressFile(sessions: ExperimentSession[]) {
  const todayDateKey = getTodayDateKey();
  const progress = computeDailyQuestsProgress(sessions, todayDateKey);
  await fs.writeFile(
    DAILY_PROGRESS_FILE,
    JSON.stringify(
      {
        updatedAt: new Date().toISOString(),
        todayDateKey,
        completedQuestIdsToday: progress.completedQuestIdsToday,
        checkinsTodayCount: progress.checkinsTodayCount,
        calibratedHoursToday: progress.calibratedHoursToday,
        dailyTargetHours: progress.dailyTargetHours,
        dailyTargetCheckins: progress.dailyTargetCheckins,
        totalXpToday: progress.totalXpToday,
        totalSessions: sessions.length,
      },
      null,
      2
    ),
    'utf-8'
  );
  return { ...progress, todayDateKey };
}

async function startServer() {
  await ensureStorageDirs();
  await ensureRealDaysIndexSeeded();

  // Cache attached CSV in memory so /api/bootstrap responds in <2ms without extra HTTP roundtrips
  let cachedCsvText = '';
  try {
    cachedCsvText = await fs.readFile(ATTACHED_CSV_FILE, 'utf-8');
  } catch {
    cachedCsvText = '';
  }

  const app = express();
  app.use(express.json({ limit: '100kb' }));

  // Unified single-request bootstrap endpoint: delivers CSV DNA + experiments + 96-slot real-day stats
  // in ONE HTTP request so preview proxies never hit "Rate exceeded." request-burst limits!
  app.get('/api/bootstrap', async (_req, res) => {
    try {
      const [experiments, realDays] = await Promise.all([
        buildExperimentsSummaryPayload(),
        buildRealDaysSummaryPayload(),
      ]);
      res.json({
        csvText: cachedCsvText,
        experiments,
        realDays,
      });
    } catch {
      res.status(500).json({ error: 'Ошибка начальной загрузки данных (/api/bootstrap).' });
    }
  });

  // GET summary of saved experiments & daily quests progress
  app.get('/api/experiments/summary', async (_req, res) => {
    try {
      const payload = await buildExperimentsSummaryPayload();
      res.json(payload);
    } catch {
      res.status(500).json({ error: 'Не удалось прочитать папку data/experiments/.' });
    }
  });

  // POST create or resume an experiment session
  app.post('/api/experiments/session', async (req, res) => {
    const check = validateSessionPayload(req.body);
    if (!check.ok) {
      res.status(400).json({ error: check.error });
      return;
    }
    const sessionPath = resolveConfinedSessionPath(check.data.id);
    if (!sessionPath) {
      res.status(400).json({ error: 'Недопустимый идентификатор сессии.' });
      return;
    }

    try {
      await ensureStorageDirs();
      const nowIso = new Date().toISOString();
      const session: ExperimentSession = {
        id: check.data.id,
        questId: check.data.questId,
        title: check.data.title,
        startedAt: nowIso,
        updatedAt: nowIso,
        status: 'active',
        targetCheckins: check.data.targetCheckins,
        checkinCount: 0,
        dateKey: check.data.dateKey,
      };
      await fs.writeFile(sessionPath, JSON.stringify(session, null, 2), 'utf-8');
      const sessions = await readAllSessions();
      await writeDailyProgressFile(sessions);
      res.status(201).json({ session, file: `data/experiments/sessions/${session.id}.json` });
    } catch {
      res.status(500).json({ error: 'Ошибка записи файла сессии.' });
    }
  });

  // POST append a 15-min Borg CR10 check-in to data/experiments/checkins.jsonl + auto-stamp data/real_days/YYYY-MM-DD.json
  app.post('/api/experiments/checkin', async (req, res) => {
    const check = validateCheckinPayload(req.body);
    if (!check.ok) {
      res.status(400).json({ error: check.error });
      return;
    }

    const sessionPath = resolveConfinedSessionPath(check.data.sessionId);
    if (!sessionPath) {
      res.status(400).json({ error: 'Недопустимый sessionId.' });
      return;
    }

    try {
      await ensureStorageDirs();
      const now = new Date();
      const nowIso = now.toISOString();
      const todayKey = getTodayDateKey(now);
      const checkin: ExperimentCheckin = {
        id: `chk_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        timestamp: nowIso,
        ...check.data,
      };

      await fs.appendFile(CHECKINS_FILE, `${JSON.stringify(checkin)}\n`, 'utf-8');

      // Also stamp the target 15-min slot in data/real_days/YYYY-MM-DD.json so real-day statistics stay unified!
      const rawBody = (req.body ?? {}) as Record<string, unknown>;
      const targetDateKey = isValidDateKey(rawBody.dateKey) ? rawBody.dateKey : todayKey;
      const nowHm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      const liveSlotIdx =
        typeof rawBody.slotIndex === 'number' &&
        Number.isInteger(rawBody.slotIndex) &&
        rawBody.slotIndex >= 0 &&
        rawBody.slotIndex < TICKS_PER_DAY
          ? rawBody.slotIndex
          : (hmToSlotIndex(nowHm) ?? 0);
      const normWake =
        typeof rawBody.wakeTimeHm === 'string' && rawBody.wakeTimeHm.trim()
          ? normalizeWakeTimeHm(rawBody.wakeTimeHm)
          : undefined;
      const normSleep = isValidSleepHoursOverride(rawBody.sleepHoursOverride)
        ? Number(rawBody.sleepHoursOverride.toFixed(2))
        : undefined;

      const existingDay = await readRealDayOrEmpty(targetDateKey);
      const updatedDay = applyBatchSlotsToDay(
        existingDay,
        {
          dateKey: targetDateKey,
          slotIndices: [liveSlotIdx],
          actionId: check.data.actualActionId,
          source: 'live',
          wakeTimeHm: normWake !== null ? normWake : undefined,
          sleepHoursOverride: normSleep,
          dayNote: check.data.note ? check.data.note : undefined,
          startBorg: {
            energyBorg: check.data.energyBorg,
            dailyWillBorg: check.data.dailyWillBorg,
            burnBorg: check.data.burnIntensityBorg,
            moodBorg: check.data.moodBorg,
          },
          endBorg: {
            energyBorg: check.data.energyBorg,
            dailyWillBorg: check.data.dailyWillBorg,
            burnBorg: check.data.burnIntensityBorg,
            moodBorg: check.data.moodBorg,
          },
        },
        nowIso
      );
      const { allDays, indexRows } = await saveRealDayAndRebuildIndex(updatedDay);

      // Update or initialize session metadata file
      let session: ExperimentSession;
      try {
        const existingRaw = await fs.readFile(sessionPath, 'utf-8');
        session = JSON.parse(existingRaw) as ExperimentSession;
        session.checkinCount = (session.checkinCount || 0) + 1;
        session.updatedAt = nowIso;
        if (session.checkinCount >= session.targetCheckins) {
          session.status = 'completed';
        }
      } catch {
        session = {
          id: check.data.sessionId,
          questId: check.data.questId,
          title: check.data.questId,
          startedAt: nowIso,
          updatedAt: nowIso,
          status: 'active',
          targetCheckins: 8,
          checkinCount: 1,
          dateKey: todayKey,
        };
      }
      await fs.writeFile(sessionPath, JSON.stringify(session, null, 2), 'utf-8');
      const sessions = await readAllSessions();
      const progress = await writeDailyProgressFile(sessions);

      res.status(201).json({
        checkin,
        session,
        completedQuestIdsToday: progress.completedQuestIdsToday,
        totalXpToday: progress.totalXpToday,
        savedTo: 'data/experiments/checkins.jsonl',
        realDayFile: `data/real_days/${targetDateKey}.json`,
        realDay: updatedDay,
        days: indexRows,
        rollingHistory: computeRollingHistoryFromRealDays(allDays),
      });
    } catch {
      res.status(500).json({ error: 'Ошибка сохранения чек-ина в data/experiments/.' });
    }
  });

  // DELETE a saved session and its associated check-ins
  app.delete('/api/experiments/session/:id', async (req, res) => {
    const id = req.params.id;
    const sessionPath = resolveConfinedSessionPath(id);
    if (!sessionPath) {
      res.status(400).json({ error: 'Некорректный ID сессии.' });
      return;
    }

    try {
      await fs.rm(sessionPath, { force: true });
      const allCheckins = await readAllCheckins();
      const remaining = allCheckins.filter((c) => c.sessionId !== id);
      const serialized = remaining.length > 0 ? `${remaining.map((c) => JSON.stringify(c)).join('\n')}\n` : '';
      await fs.writeFile(CHECKINS_FILE, serialized, 'utf-8');
      const sessions = await readAllSessions();
      await writeDailyProgressFile(sessions);
      res.json({ deletedId: id, remainingCheckins: remaining.length });
    } catch {
      res.status(500).json({ error: 'Не удалось удалить сессию.' });
    }
  });

  // GET download full experiment dataset as JSON
  app.get('/api/experiments/export', async (_req, res) => {
    try {
      const [sessions, checkins, realDays] = await Promise.all([
        readAllSessions(),
        readAllCheckins(),
        readAllRealDays(),
      ]);
      res.setHeader('Content-Disposition', 'attachment; filename="chronos-experiments-export.json"');
      res.json({
        exportedAt: new Date().toISOString(),
        scaleStandard: 'Borg CR10 / 0-10 NRS (0.5 increments)',
        sessions,
        checkins,
        realDays,
        rollingHistory: computeRollingHistoryFromRealDays(realDays),
      });
    } catch {
      res.status(500).json({ error: 'Ошибка экспорта данных.' });
    }
  });

  // --- REAL-DAY 96-SLOT STATISTICS ROUTES (Git-tracked in data/real_days/) ---

  app.get('/api/real-days/summary', async (_req, res) => {
    try {
      const payload = await buildRealDaysSummaryPayload();
      res.json(payload);
    } catch {
      res.status(500).json({ error: 'Не удалось загрузить статистику реальных дней.' });
    }
  });

  app.get('/api/real-days/day/:dateKey', async (req, res) => {
    const dateKey = req.params.dateKey;
    if (!resolveConfinedRealDayPath(dateKey)) {
      res.status(400).json({ error: 'Некорректная дата (ожидается YYYY-MM-DD).' });
      return;
    }
    try {
      const day = await readRealDayOrEmpty(dateKey);
      res.json({ day, file: `data/real_days/${dateKey}.json` });
    } catch {
      res.status(500).json({ error: 'Не удалось прочитать файл дня.' });
    }
  });

  app.post('/api/real-days/batch-slots', async (req, res) => {
    const check = validateBatchSlotsPayload(req.body);
    if (!check.ok) {
      res.status(400).json({ error: check.error });
      return;
    }
    if (!resolveConfinedRealDayPath(check.data.dateKey)) {
      res.status(400).json({ error: 'Недопустимая дата файла.' });
      return;
    }

    try {
      const existing = await readRealDayOrEmpty(check.data.dateKey);
      const updated = applyBatchSlotsToDay(existing, check.data);
      const { savedFile, allDays, indexRows } = await saveRealDayAndRebuildIndex(updated);
      res.status(201).json({
        day: updated,
        savedFile,
        days: indexRows,
        rollingHistory: computeRollingHistoryFromRealDays(allDays),
      });
    } catch {
      res.status(500).json({ error: 'Не удалось сохранить слоты в data/real_days/.' });
    }
  });

  app.patch('/api/real-days/day/:dateKey/meta', async (req, res) => {
    const dateKey = req.params.dateKey;
    if (!resolveConfinedRealDayPath(dateKey)) {
      res.status(400).json({ error: 'Некорректная дата (ожидается YYYY-MM-DD).' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    let wakeTimeHm: string | null | undefined = undefined;
    if (body.wakeTimeHm !== undefined) {
      if (body.wakeTimeHm === null || body.wakeTimeHm === '') {
        wakeTimeHm = null;
      } else if (typeof body.wakeTimeHm === 'string') {
        const normalized = normalizeWakeTimeHm(body.wakeTimeHm);
        if (!normalized) {
          res.status(400).json({ error: 'Время подъёма должно быть в формате ЧЧ:ММ или ЧЧ ММ.' });
          return;
        }
        wakeTimeHm = normalized;
      } else {
        res.status(400).json({ error: 'Время подъёма должно быть в формате ЧЧ:ММ.' });
        return;
      }
    }

    let sleepHoursOverride: number | null | undefined = undefined;
    if (body.sleepHoursOverride !== undefined) {
      if (body.sleepHoursOverride === null) {
        sleepHoursOverride = null;
      } else if (isValidSleepHoursOverride(body.sleepHoursOverride)) {
        sleepHoursOverride = Number(body.sleepHoursOverride.toFixed(2));
      } else {
        res.status(400).json({ error: 'Длительность сна должна быть от 0 до 18 часов.' });
        return;
      }
    }

    const dayNote = typeof body.dayNote === 'string' ? body.dayNote.trim().slice(0, 500) : undefined;

    try {
      const existing = await readRealDayOrEmpty(dateKey);
      const updated: RealDayRecord = {
        ...existing,
        updatedAt: new Date().toISOString(),
        wakeTimeHm: wakeTimeHm !== undefined ? wakeTimeHm : existing.wakeTimeHm,
        sleepHoursOverride:
          sleepHoursOverride !== undefined ? sleepHoursOverride : (existing.sleepHoursOverride ?? null),
        dayNote: dayNote !== undefined ? dayNote : existing.dayNote,
      };
      const { savedFile, allDays, indexRows } = await saveRealDayAndRebuildIndex(updated);
      res.json({
        day: updated,
        savedFile,
        days: indexRows,
        rollingHistory: computeRollingHistoryFromRealDays(allDays),
      });
    } catch {
      res.status(500).json({ error: 'Не удалось сохранить параметры дня.' });
    }
  });

  app.delete('/api/real-days/day/:dateKey/slots', async (req, res) => {
    const dateKey = req.params.dateKey;
    if (!resolveConfinedRealDayPath(dateKey)) {
      res.status(400).json({ error: 'Некорректная дата (ожидается YYYY-MM-DD).' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const rawSlots = body.slotIndices;
    if (!Array.isArray(rawSlots) || rawSlots.length === 0 || rawSlots.length > TICKS_PER_DAY) {
      res.status(400).json({ error: 'Укажите слоты для очистки (1..96).' });
      return;
    }
    const validIndices = rawSlots.filter(
      (n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < TICKS_PER_DAY
    );
    if (validIndices.length === 0) {
      res.status(400).json({ error: 'Некорректные индексы слотов.' });
      return;
    }

    try {
      const existing = await readRealDayOrEmpty(dateKey);
      const updated = clearSlotsOnDay(existing, validIndices);
      const { savedFile, allDays, indexRows } = await saveRealDayAndRebuildIndex(updated);
      res.json({
        day: updated,
        savedFile,
        days: indexRows,
        rollingHistory: computeRollingHistoryFromRealDays(allDays),
      });
    } catch {
      res.status(500).json({ error: 'Не удалось очистить слоты дня.' });
    }
  });

  app.get('/api/real-days/export', async (_req, res) => {
    try {
      const [realDays, sessions, checkins] = await Promise.all([
        readAllRealDays(),
        readAllSessions(),
        readAllCheckins(),
      ]);
      res.setHeader('Content-Disposition', 'attachment; filename="chronos-real-days-stats.json"');
      res.json({
        exportedAt: new Date().toISOString(),
        storageDir: 'data/real_days/',
        gitTracked: true,
        rollingHistory: computeRollingHistoryFromRealDays(realDays),
        realDays,
        sessions,
        checkins,
      });
    } catch {
      res.status(500).json({ error: 'Ошибка экспорта статистики по дням.' });
    }
  });

  // Serve prebuilt dist/ single-bundle when present so browser load takes <= 4 HTTP requests total!
  const distDir = path.resolve(__dirname, 'dist');
  const distIndexPath = path.resolve(distDir, 'index.html');
  const publicDir = path.resolve(__dirname, 'public');
  const hasDistBuild = await fs
    .access(distIndexPath)
    .then(() => true)
    .catch(() => false);

  if (hasDistBuild && process.env.FORCE_VITE_MIDDLEWARE !== 'true') {
    app.use(
      '/assets',
      express.static(path.resolve(distDir, 'assets'), {
        maxAge: '1h',
        etag: true,
      })
    );
    app.use(express.static(distDir, { index: false, maxAge: 0, etag: true }));
    app.use(express.static(publicDir, { maxAge: '10m', etag: true }));
    app.use((req, res, next) => {
      if (req.method !== 'GET' || req.path.startsWith('/api/')) {
        next();
        return;
      }
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(distIndexPath);
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, allowedHosts: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(
      `[Chronos Twin] Server listening on http://0.0.0.0:${PORT} (mode=${hasDistBuild ? 'single-bundle-dist' : 'vite-dev'}, real-days -> data/real_days/)`
    );
  });
}

startServer().catch((err) => {
  console.error('[Chronos Twin] Failed to start server:', err);
  process.exit(1);
});
