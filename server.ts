import express from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  computeDailyQuestsProgress,
  ExperimentCheckin,
  ExperimentSession,
  ExperimentsSummaryResponse,
  getTodayDateKey,
  isValidSafeId,
  validateCheckinPayload,
  validateSessionPayload,
} from './src/sim/experiments';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = 3000;
const EXPERIMENTS_BASE_DIR = path.resolve(__dirname, 'data', 'experiments');
const SESSIONS_DIR = path.resolve(EXPERIMENTS_BASE_DIR, 'sessions');
const CHECKINS_FILE = path.resolve(EXPERIMENTS_BASE_DIR, 'checkins.jsonl');
const DAILY_PROGRESS_FILE = path.resolve(EXPERIMENTS_BASE_DIR, 'daily_quests_progress.json');

async function ensureStorageDirs(): Promise<void> {
  await fs.mkdir(SESSIONS_DIR, { recursive: true });
}

function resolveConfinedSessionPath(sessionId: string): string | null {
  if (!isValidSafeId(sessionId)) return null;
  const resolved = path.resolve(SESSIONS_DIR, `${sessionId}.json`);
  if (!resolved.startsWith(SESSIONS_DIR + path.sep)) return null;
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

  const app = express();
  app.use(express.json({ limit: '100kb' }));

  // GET summary of saved experiments & daily quests progress
  app.get('/api/experiments/summary', async (_req, res) => {
    try {
      const [sessions, allCheckins] = await Promise.all([readAllSessions(), readAllCheckins()]);
      const progress = await writeDailyProgressFile(sessions);
      const recentCheckins = allCheckins.slice(-120).reverse();

      const payload: ExperimentsSummaryResponse = {
        storageDir: 'data/experiments/',
        todayDateKey: progress.todayDateKey,
        sessions,
        recentCheckins,
        completedQuestIdsToday: progress.completedQuestIdsToday,
        checkinsTodayCount: progress.checkinsTodayCount,
        calibratedHoursToday: progress.calibratedHoursToday,
        dailyTargetHours: progress.dailyTargetHours,
        dailyTargetCheckins: progress.dailyTargetCheckins,
        totalCheckinsAllTime: allCheckins.length,
        totalXpToday: progress.totalXpToday,
      };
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

  // POST append a 15-min Borg CR10 check-in to data/experiments/checkins.jsonl + update session JSON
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
      const nowIso = new Date().toISOString();
      const checkin: ExperimentCheckin = {
        id: `chk_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        timestamp: nowIso,
        ...check.data,
      };

      await fs.appendFile(CHECKINS_FILE, `${JSON.stringify(checkin)}\n`, 'utf-8');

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
          dateKey: getTodayDateKey(),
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
      const [sessions, checkins] = await Promise.all([readAllSessions(), readAllCheckins()]);
      res.setHeader('Content-Disposition', 'attachment; filename="chronos-experiments-export.json"');
      res.json({
        exportedAt: new Date().toISOString(),
        scaleStandard: 'Borg CR10 / 0-10 NRS (0.5 increments)',
        sessions,
        checkins,
      });
    } catch {
      res.status(500).json({ error: 'Ошибка экспорта данных.' });
    }
  });

  // Serve prebuilt dist/ bundle when present (avoids 30+ unbundled Vite module requests that trigger 429 rate limits
  // on preview proxies, and eliminates disabled-HMR WebSocket noise). Falls back to Vite middleware if dist/ is missing.
  const distDir = path.resolve(__dirname, 'dist');
  const distIndexPath = path.resolve(distDir, 'index.html');
  const publicDir = path.resolve(__dirname, 'public');
  const hasDistBuild = await fs
    .access(distIndexPath)
    .then(() => true)
    .catch(() => false);

  if (hasDistBuild && process.env.FORCE_VITE_MIDDLEWARE !== 'true') {
    app.use(express.static(distDir, { maxAge: 0 }));
    app.use(express.static(publicDir, { maxAge: 0 }));
    app.use((req, res, next) => {
      if (req.method !== 'GET' || req.path.startsWith('/api/')) {
        next();
        return;
      }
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
      `[Chronos Twin] Server listening on http://0.0.0.0:${PORT} (mode=${hasDistBuild ? 'bundled-dist' : 'vite-dev'}, experiments -> data/experiments/)`
    );
  });
}

startServer().catch((err) => {
  console.error('[Chronos Twin] Failed to start server:', err);
  process.exit(1);
});
