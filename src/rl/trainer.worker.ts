import { CalibratedDNA, PhysicsConfig, SerializedModel, TrainingTelemetryPoint } from '../sim/types';
import { createRng } from '../sim/lifeEnv';
import { extractPersonalReplaySamplesFromRealDays, RealDayRecord } from '../sim/realDays';
import { DEFAULT_PPO_PARAMS, MaskablePPOAgent, PPOHyperParams } from './ppo';

export type WorkerInboundMessage =
  | {
      type: 'START_TRAIN';
      mode: 'scratch' | 'warm_start';
      initialModel?: SerializedModel;
      totalUpdates: number;
      config: PhysicsConfig;
      dna: CalibratedDNA;
      realDays?: RealDayRecord[];
      params?: Partial<PPOHyperParams>;
      seed?: number;
    }
  | { type: 'STOP_TRAIN' };

export type WorkerOutboundMessage =
  | {
      type: 'PROGRESS';
      point: TrainingTelemetryPoint;
      totalUpdates: number;
      completedUpdates: number;
      snapshotModel?: SerializedModel;
    }
  | {
      type: 'COMPLETE';
      model: SerializedModel;
      history: TrainingTelemetryPoint[];
    }
  | {
      type: 'ERROR';
      message: string;
    };

let stopped = false;

function scorePoint(pt: TrainingTelemetryPoint): number {
  return pt.meanReward + pt.practicePerDay * 3.5 + pt.workCompletionRate * 14 - pt.breaksPerWeek * 1.8;
}

self.onmessage = (event: MessageEvent<WorkerInboundMessage>) => {
  const msg = event.data;
  if (msg.type === 'STOP_TRAIN') {
    stopped = true;
    return;
  }

  if (msg.type === 'START_TRAIN') {
    stopped = false;
    try {
      const seed = msg.seed ?? Date.now() % 100000;
      const rng = createRng(seed);
      const isWarmStart = msg.mode === 'warm_start' && Boolean(msg.initialModel);
      const agent =
        isWarmStart && msg.initialModel
          ? MaskablePPOAgent.fromSerializedModel(msg.initialModel)
          : new MaskablePPOAgent(48, seed);

      // Warm-start uses gentler LR and lower entropy so fine-tuning improves rather than destabilizes policy
      const baseParams: PPOHyperParams = {
        ...DEFAULT_PPO_PARAMS,
        rolloutSteps: msg.totalUpdates >= 200 ? 1536 : 768,
        ppoEpochs: msg.totalUpdates >= 200 ? 3 : 4,
        learningRate: isWarmStart ? DEFAULT_PPO_PARAMS.learningRate * 0.35 : DEFAULT_PPO_PARAMS.learningRate,
        entropyCoef: isWarmStart ? DEFAULT_PPO_PARAMS.entropyCoef * 0.55 : DEFAULT_PPO_PARAMS.entropyCoef,
        ...(msg.params ?? {}),
      };

      const personalReplaySamples =
        msg.realDays && msg.realDays.length > 0
          ? extractPersonalReplaySamplesFromRealDays(msg.realDays, msg.config, msg.dna)
          : [];

      const history: TrainingTelemetryPoint[] = [];
      const recentScores: number[] = [];
      let completed = 0;
      let bestScore = isWarmStart && msg.initialModel
        ? msg.initialModel.metrics.meanReward +
          msg.initialModel.metrics.meanPracticePerDay * 3.5 +
          msg.initialModel.metrics.workCompletionRate * 14 -
          msg.initialModel.metrics.meanBreaksPerWeek * 1.8
        : -Infinity;
      let bestModel: SerializedModel | null = isWarmStart && msg.initialModel ? msg.initialModel : null;

      const runChunk = () => {
        if (stopped || completed >= msg.totalUpdates) {
          const finalLabel = isWarmStart
            ? `Дообученная PPO (Эпоха ${bestModel?.epoch ?? agent.epoch})`
            : `Браузерная PPO (Эпоха ${bestModel?.epoch ?? agent.epoch})`;
          const chosen = bestModel
            ? { ...bestModel, name: finalLabel }
            : agent.toSerializedModel(finalLabel);
          const out: WorkerOutboundMessage = {
            type: 'COMPLETE',
            model: chosen,
            history,
          };
          self.postMessage(out);
          return;
        }

        // Run 4 updates per micro-slice for high throughput while keeping STOP_TRAIN instant
        const chunkEnd = Math.min(msg.totalUpdates, completed + 4);
        while (completed < chunkEnd && !stopped) {
          const frac = completed / Math.max(1, msg.totalUpdates);
          const cosDecay = 0.25 + 0.75 * 0.5 * (1 + Math.cos(Math.PI * frac));
          const stepParams: PPOHyperParams = {
            ...baseParams,
            learningRate: baseParams.learningRate * cosDecay,
            entropyCoef: baseParams.entropyCoef * (0.45 + 0.55 * (1 - frac)),
          };

          const point = agent.trainOneUpdate(msg.config, msg.dna, rng, stepParams);
          if (personalReplaySamples.length >= 2 && completed % 4 === 0) {
            agent.trainOnPersonalReplay(personalReplaySamples, rng, stepParams.learningRate * 0.45);
          }
          history.push(point);
          completed++;

          const s = scorePoint(point);
          recentScores.push(s);
          if (recentScores.length > 5) recentScores.shift();
          const smoothScore = recentScores.reduce((a, b) => a + b, 0) / recentScores.length;

          // Retain peak checkpoint once stabilized (after 4 warm-up updates or at end)
          if ((completed >= 4 || completed === msg.totalUpdates) && smoothScore >= bestScore) {
            bestScore = smoothScore;
            bestModel = agent.toSerializedModel(`Обучение PPO (Эпоха ${agent.epoch})`);
          }

          const emitSnapshot = completed % 12 === 0 || completed === msg.totalUpdates;
          const out: WorkerOutboundMessage = {
            type: 'PROGRESS',
            point,
            totalUpdates: msg.totalUpdates,
            completedUpdates: completed,
            snapshotModel: emitSnapshot
              ? (bestModel ?? agent.toSerializedModel(`Обучение PPO (Эпоха ${agent.epoch})`))
              : undefined,
          };
          self.postMessage(out);
        }

        setTimeout(runChunk, 0);
      };

      runChunk();
    } catch (err) {
      const out: WorkerOutboundMessage = {
        type: 'ERROR',
        message: err instanceof Error ? err.message : 'Ошибка обучения нейросети.',
      };
      self.postMessage(out);
    }
  }
};
