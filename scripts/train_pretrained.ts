import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { calibrateFromSttCsv } from '../src/sim/csvParser';
import {
  DEFAULT_PHYSICS_CONFIG,
  NUM_ACTIONS,
  SerializedModel,
  TICKS_PER_DAY,
  TrainingTelemetryPoint,
} from '../src/sim/types';
import { DEFAULT_PPO_PARAMS, MaskablePPOAgent, PPOHyperParams } from '../src/rl/ppo';
import { runLifeCampaign } from '../src/rl/campaign';

interface WeightPack {
  aw1: Float32Array;
  ab1: Float32Array;
  aw2: Float32Array;
  ab2: Float32Array;
  awOut: Float32Array;
  abOut: Float32Array;
  cw1: Float32Array;
  cb1: Float32Array;
  cw2: Float32Array;
  cb2: Float32Array;
  cwOut: Float32Array;
  cbOut: Float32Array;
}

interface WorkerDoneMsg {
  type: 'done';
  workerId: number;
  telemetry: TrainingTelemetryPoint;
  weights: WeightPack;
}

interface StageCheckpoint {
  round: number;
  totalSteps: number;
  currentModel: SerializedModel;
  noviceModel: SerializedModel;
  midModel: SerializedModel;
  bestMaster: SerializedModel | null;
  bestMasterScore: number;
  sampledHistory: TrainingTelemetryPoint[];
}

const NUM_WORKERS = 3;
const HIDDEN_DIM = 48;
const STAGE_FILE = path.resolve(process.cwd(), '.tmp_ppo_stage1.json');
const stageArg = process.argv.find((a) => a.startsWith('--stage='));
const stage = stageArg ? Number(stageArg.split('=')[1]) : 0; // 0 = full, 1 = 0->103y, 2 = 103y->206y

const csvPath = path.resolve(
  process.cwd(),
  'public/assets/aistudio/stt_records_20261129_220715_7e48f6c4.csv'
);
const csvText = fs.readFileSync(csvPath, 'utf-8');
const dna = calibrateFromSttCsv(csvText, 'stt_records_20261129_220715.csv');

console.log(
  `Calibrated DNA: raw=${dna.totalRawRows}, kept=${dna.keptRows}, anomalies=${dna.cleanedAnomalies.length}, retroactivePractice=${dna.retroactivePracticeHours}h, dailyChores=${dna.dailyChoresHours}h, avgSleep=${dna.avgSleepHours}h`
);

const config = {
  ...DEFAULT_PHYSICS_CONFIG,
  dailyChoresTargetHours: dna.dailyChoresHours,
};

function getWeights(agent: MaskablePPOAgent): WeightPack {
  return {
    aw1: new Float32Array(agent.actor.w1),
    ab1: new Float32Array(agent.actor.b1),
    aw2: new Float32Array(agent.actor.w2),
    ab2: new Float32Array(agent.actor.b2),
    awOut: new Float32Array(agent.actor.wOut),
    abOut: new Float32Array(agent.actor.bOut),
    cw1: new Float32Array(agent.critic.w1),
    cb1: new Float32Array(agent.critic.b1),
    cw2: new Float32Array(agent.critic.w2),
    cb2: new Float32Array(agent.critic.b2),
    cwOut: new Float32Array(agent.critic.wOut),
    cbOut: new Float32Array(agent.critic.bOut),
  };
}

function averageIntoAgent(agent: MaskablePPOAgent, packs: WeightPack[]) {
  const n = packs.length;
  const invN = 1 / n;
  const keys: [keyof WeightPack, Float32Array][] = [
    ['aw1', agent.actor.w1],
    ['ab1', agent.actor.b1],
    ['aw2', agent.actor.w2],
    ['ab2', agent.actor.b2],
    ['awOut', agent.actor.wOut],
    ['abOut', agent.actor.bOut],
    ['cw1', agent.critic.w1],
    ['cb1', agent.critic.b1],
    ['cw2', agent.critic.w2],
    ['cb2', agent.critic.b2],
    ['cwOut', agent.critic.wOut],
    ['cbOut', agent.critic.bOut],
  ];
  for (const [k, dst] of keys) {
    dst.fill(0);
    for (let w = 0; w < n; w++) {
      const src = packs[w][k];
      for (let i = 0; i < dst.length; i++) dst[i] += src[i];
    }
    for (let i = 0; i < dst.length; i++) dst[i] *= invN;
  }
}

async function main() {
  // Warmup: 40 rounds * 3 * 2,048 = 245,760 steps (~7.0 virtual years)
  // Main:   379 rounds * 3 * 6,144 = 6,985,728 steps (~199.4 virtual years)
  // Total:  419 rounds = 7,231,488 steps = 75,328 virtual days ≈ 206.4 virtual years!
  const warmupRounds = 40;
  const totalRounds = 419;
  const midStageRound = 230;

  let masterAgent = new MaskablePPOAgent(HIDDEN_DIM, 20261129);
  let startRound = 1;
  let endRound = totalRounds;
  let totalSteps = 0;
  let sampledHistory: TrainingTelemetryPoint[] = [];
  let epochNovice: SerializedModel | null = null;
  let epochMid: SerializedModel | null = null;
  let bestMaster: SerializedModel | null = null;
  let bestMasterScore = -Infinity;

  if (stage === 1) {
    endRound = midStageRound;
  } else if (stage === 2) {
    const ckpt = JSON.parse(fs.readFileSync(STAGE_FILE, 'utf-8')) as StageCheckpoint;
    masterAgent = MaskablePPOAgent.fromSerializedModel(ckpt.currentModel);
    startRound = ckpt.round + 1;
    endRound = totalRounds;
    totalSteps = ckpt.totalSteps;
    sampledHistory = ckpt.sampledHistory;
    epochNovice = ckpt.noviceModel;
    epochMid = ckpt.midModel;
    bestMaster = ckpt.bestMaster;
    bestMasterScore = ckpt.bestMasterScore;
    console.log(`Resuming Stage 2 from round ${ckpt.round} (${(totalSteps / TICKS_PER_DAY / 365).toFixed(1)}y)`);
  }

  const workerPath = path.resolve(process.cwd(), 'scripts/ppo_worker.ts');
  const workers: Worker[] = [];
  for (let w = 0; w < NUM_WORKERS; w++) {
    workers.push(
      new Worker(workerPath, {
        execArgv: ['--import', 'tsx'],
        workerData: {
          workerId: w,
          seed: 20261129 + w * 9973 + stage * 100003,
          hiddenDim: HIDDEN_DIM,
          config,
          dna,
        },
      })
    );
  }

  const runParallelRound = (params: PPOHyperParams): Promise<WorkerDoneMsg[]> => {
    const weights = getWeights(masterAgent);
    return Promise.all(
      workers.map(
        (worker) =>
          new Promise<WorkerDoneMsg>((resolve, reject) => {
            const onMsg = (msg: WorkerDoneMsg) => {
              worker.off('error', onErr);
              resolve(msg);
            };
            const onErr = (err: Error) => {
              worker.off('message', onMsg);
              reject(err);
            };
            worker.once('message', onMsg);
            worker.once('error', onErr);
            worker.postMessage({ type: 'step', weights, params });
          })
      )
    );
  };

  const t0 = Date.now();

  for (let r = startRound; r <= endRound; r++) {
    const progress = r / totalRounds;
    const isWarmup = r <= warmupRounds;
    const cosLr = 0.14 + 0.86 * 0.5 * (1 + Math.cos(Math.PI * progress));
    const roundParams: PPOHyperParams = {
      ...DEFAULT_PPO_PARAMS,
      rolloutSteps: isWarmup ? 2048 : 6144,
      ppoEpochs: isWarmup ? 2 : 1,
      miniBatchSize: 128,
      learningRate: 0.0028 * cosLr,
      entropyCoef: 0.022 * (0.28 + 0.72 * (1 - progress)),
    };

    const results = await runParallelRound(roundParams);
    averageIntoAgent(
      masterAgent,
      results.map((x) => x.weights)
    );

    totalSteps += NUM_WORKERS * roundParams.rolloutSteps;
    masterAgent.epoch = r;
    masterAgent.totalStepsTrained = totalSteps;

    const meanReward = results.reduce((s, x) => s + x.telemetry.meanReward, 0) / NUM_WORKERS;
    const practicePerDay = results.reduce((s, x) => s + x.telemetry.practicePerDay, 0) / NUM_WORKERS;
    const breaksPerWeek = results.reduce((s, x) => s + x.telemetry.breaksPerWeek, 0) / NUM_WORKERS;
    const workCompletionRate = results.reduce((s, x) => s + x.telemetry.workCompletionRate, 0) / NUM_WORKERS;
    const entropy = results.reduce((s, x) => s + x.telemetry.entropy, 0) / NUM_WORKERS;
    const actionShares = new Array<number>(NUM_ACTIONS).fill(0);
    for (let a = 0; a < NUM_ACTIONS; a++) {
      actionShares[a] = Number(
        (results.reduce((s, x) => s + (x.telemetry.actionShares[a] ?? 0), 0) / NUM_WORKERS).toFixed(3)
      );
    }
    const estDaysTo2000h =
      practicePerDay > 0.15 ? Math.round(config.goalHours / Math.max(0.25, practicePerDay * 1.1)) : 3650;

    masterAgent.lastMetrics = {
      meanReward: Number(meanReward.toFixed(2)),
      meanPracticePerDay: Number(practicePerDay.toFixed(2)),
      meanBreaksPerWeek: Number(breaksPerWeek.toFixed(2)),
      estDaysTo2000h,
      workCompletionRate: Number(workCompletionRate.toFixed(2)),
    };

    const pt: TrainingTelemetryPoint = {
      update: r,
      steps: totalSteps,
      meanReward: masterAgent.lastMetrics.meanReward,
      practicePerDay: masterAgent.lastMetrics.meanPracticePerDay,
      breaksPerWeek: masterAgent.lastMetrics.meanBreaksPerWeek,
      workCompletionRate: masterAgent.lastMetrics.workCompletionRate,
      estDaysTo2000h,
      entropy: Number(entropy.toFixed(3)),
      actionShares,
    };

    if (r === 1 || r % 3 === 0 || r === totalRounds) {
      sampledHistory.push(pt);
    }

    if (r === 1) {
      epochNovice = masterAgent.toSerializedModel('Эпоха 1 · Нуб (начало обучения)');
    }
    if (r === 30) {
      const yrs = (totalSteps / TICKS_PER_DAY / 365).toFixed(1);
      epochMid = masterAgent.toSerializedModel(`Эпоха 30 · Ученик (~${yrs} вирт. лет)`);
    }

    if (r >= 160 && (r % 30 === 0 || r === endRound)) {
      const yrs = Math.round(totalSteps / TICKS_PER_DAY / 365);
      const candidate = masterAgent.toSerializedModel(`Гроссмейстер PPO (Раунд ${r})`);
      const evalNightOwl = runLifeCampaign({ type: 'ppo', model: candidate, deterministic: false }, config, dna, {
        maxDays: 90,
        seed: 1337,
        sampleEveryDays: 30,
        startHour: 13.4,
      });
      const evalMorning = runLifeCampaign({ type: 'ppo', model: candidate, deterministic: false }, config, dna, {
        maxDays: 60,
        seed: 2026,
        sampleEveryDays: 30,
        startHour: 7.5,
      });
      const evalEvening = runLifeCampaign({ type: 'ppo', model: candidate, deterministic: false }, config, dna, {
        maxDays: 60,
        seed: 4096,
        sampleEveryDays: 30,
        startHour: 19.5,
      });
      const avgPrac =
        (evalNightOwl.avgPracticePerDay + evalMorning.avgPracticePerDay + evalEvening.avgPracticePerDay) / 3;
      const avgWork =
        (evalNightOwl.workCompletionRate + evalMorning.workCompletionRate + evalEvening.workCompletionRate) / 3;
      const avgComaDays = (evalNightOwl.comaDays + evalMorning.comaDays + evalEvening.comaDays) / 3;
      const totalBreaksAll = evalNightOwl.totalBreaks + evalMorning.totalBreaks + evalEvening.totalBreaks;
      const sleepHrs = (actionShares[0] ?? 0) * 24;
      const choresHrs = ((actionShares[5] ?? 0) + (actionShares[6] ?? 0)) * 24;
      const sleepPenalty = sleepHrs < 7.8 ? (7.8 - sleepHrs) * 10 : 0;
      const choresPenalty = choresHrs < dna.dailyChoresHours - 0.35 ? (dna.dailyChoresHours - choresHrs) * 8 : 0;
      const scoreComaExit = (d: number | null) => (d !== null ? Math.max(0, 30 - d) * 0.8 : -40);
      const comaEscapeBonus =
        (scoreComaExit(evalNightOwl.comaExitDay) +
          scoreComaExit(evalMorning.comaExitDay) +
          scoreComaExit(evalEvening.comaExitDay)) /
        3;
      const campScore =
        avgPrac * 14 +
        avgWork * 45 +
        comaEscapeBonus -
        avgComaDays * 1.4 -
        totalBreaksAll * 0.35 -
        sleepPenalty -
        choresPenalty +
        meanReward * 0.25;

      if (campScore > bestMasterScore) {
        bestMasterScore = campScore;
        bestMaster = {
          ...candidate,
          name: `Гроссмейстер PPO (${yrs} вирт. лет)`,
        };
      }
      const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
      console.log(
        `[EVAL] Rnd ${String(r).padStart(3)}/${totalRounds} (${yrs}y, ${elapsed}s) | prac(13h/07h/19h)=${evalNightOwl.avgPracticePerDay.toFixed(2)}/${evalMorning.avgPracticePerDay.toFixed(2)}/${evalEvening.avgPracticePerDay.toFixed(2)}h | comaExit=${evalNightOwl.comaExitDay ?? '-'}/${evalMorning.comaExitDay ?? '-'}/${evalEvening.comaExitDay ?? '-'} | work=${Math.round(avgWork * 100)}% | sleep=${sleepHrs.toFixed(1)}h | score=${campScore.toFixed(1)}`
      );
    } else if (r === 1 || r % 45 === 0) {
      const yrs = (totalSteps / TICKS_PER_DAY / 365).toFixed(1);
      const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
      const sleepHrs = (actionShares[0] ?? 0) * 24;
      const choresHrs = ((actionShares[5] ?? 0) + (actionShares[6] ?? 0)) * 24;
      console.log(
        `Rnd ${String(r).padStart(3)}/${totalRounds} (${yrs}y, ${elapsed}s) | rew=${meanReward.toFixed(1)} | prac/d=${practicePerDay.toFixed(2)}h | work=${Math.round(workCompletionRate * 100)}% | sleep=${sleepHrs.toFixed(1)}h | chores=${choresHrs.toFixed(2)}h | breaks/wk=${breaksPerWeek.toFixed(1)} | H=${entropy.toFixed(2)}`
      );
    }
  }

  for (const w of workers) w.postMessage({ type: 'exit' });

  if (stage === 1) {
    const ckpt: StageCheckpoint = {
      round: endRound,
      totalSteps,
      currentModel: masterAgent.toSerializedModel('Stage 1 Checkpoint'),
      noviceModel: epochNovice!,
      midModel: epochMid!,
      bestMaster,
      bestMasterScore,
      sampledHistory,
    };
    fs.writeFileSync(STAGE_FILE, JSON.stringify(ckpt));
    console.log(
      `Stage 1 complete (${(totalSteps / TICKS_PER_DAY / 365).toFixed(1)}y in ${((Date.now() - t0) / 1000).toFixed(1)}s). Saved ${STAGE_FILE}`
    );
    return;
  }

  const totalYears = Math.round(totalSteps / TICKS_PER_DAY / 365);
  const masterModel: SerializedModel = bestMaster
    ? {
        ...bestMaster,
        totalStepsTrained: totalSteps,
        name: `Гроссмейстер PPO (${totalYears} вирт. лет)`,
      }
    : masterAgent.toSerializedModel(`Гроссмейстер PPO (${totalYears} вирт. лет)`);
  const noviceModel = epochNovice!;
  const midModel = epochMid!;

  const campMaster = runLifeCampaign({ type: 'ppo', model: masterModel, deterministic: false }, config, dna, {
    maxDays: 180,
    seed: 777,
  });
  const campNovice = runLifeCampaign({ type: 'ppo', model: noviceModel, deterministic: false }, config, dna, {
    maxDays: 180,
    seed: 777,
  });
  const campHeroic = runLifeCampaign({ type: 'heroic' }, config, dna, {
    maxDays: 180,
    seed: 777,
  });

  const maxWorkDay = Math.max(...campMaster.samples.map((s) => s.workDayHours));
  console.log(
    `\nTrained ${totalSteps.toLocaleString()} steps (~${totalYears} virtual years) — Stage elapsed ${((Date.now() - t0) / 1000).toFixed(1)}s`
  );
  console.log('Novice 180d:', {
    pracDay: campNovice.avgPracticePerDay,
    work: campNovice.workCompletionRate,
    breaks: campNovice.totalBreaks,
    comaDays: campNovice.comaDays,
    daysTo2k: campNovice.daysToGoal,
  });
  console.log('Heroic 180d:', {
    pracDay: campHeroic.avgPracticePerDay,
    work: campHeroic.workCompletionRate,
    breaks: campHeroic.totalBreaks,
    comaDays: campHeroic.comaDays,
    daysTo2k: campHeroic.daysToGoal,
  });
  console.log(`Grandmaster ${totalYears}y PPO 180d:`, {
    pracDay: campMaster.avgPracticePerDay,
    month1Prac: campMaster.month1PracticePerDay,
    detoxedPrac: campMaster.detoxedPracticePerDay,
    comaExitDay: campMaster.comaExitDay,
    detoxDay: campMaster.detoxCompleteDay,
    finalDopa: campMaster.finalDopamineHabit,
    finalHabit: campMaster.finalHabit,
    finalMood: campMaster.finalMood,
    work: campMaster.workCompletionRate,
    maxWorkDay,
    breaks: campMaster.totalBreaks,
    comaDays: campMaster.comaDays,
    daysTo2k: campMaster.daysToGoal,
    actionShares: sampledHistory[sampledHistory.length - 1]?.actionShares,
  });

  const outPath = path.resolve(process.cwd(), 'src/rl/pretrainedModels.ts');
  const tsContent = `// AUTO-GENERATED BY scripts/train_pretrained.ts — GENUINE 4-CORE MASKABLE PPO WEIGHTS
// Trained for ${totalSteps.toLocaleString()} steps (~${totalYears} virtual years) on stt_records_20261129_220715.csv

import { SerializedModel, TrainingTelemetryPoint } from '../sim/types';

export const PRETRAINED_CHECKPOINTS: {
  novice: SerializedModel;
  intermediate: SerializedModel;
  master: SerializedModel;
} = ${JSON.stringify({ novice: noviceModel, intermediate: midModel, master: masterModel })};

export const PRETRAINED_HISTORY: TrainingTelemetryPoint[] = ${JSON.stringify(sampledHistory)};
`;

  fs.writeFileSync(outPath, tsContent, 'utf-8');
  if (fs.existsSync(STAGE_FILE)) fs.unlinkSync(STAGE_FILE);
  console.log(`Saved genuine ${totalYears}-year PPO checkpoints to ${outPath} (${Math.round(tsContent.length / 1024)} KB)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
