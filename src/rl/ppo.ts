import {
  ActionId,
  CalibratedDNA,
  NUM_ACTIONS,
  OBS_DIM,
  PhysicsConfig,
  SerializedMLP,
  SerializedModel,
  SimState,
  TICKS_PER_DAY,
  TrainingTelemetryPoint,
} from '../sim/types';
import {
  clamp,
  createInitialState,
  createRng,
  encodeObservation,
  getActionMask,
  RngFn,
  stepEnvironment,
} from '../sim/lifeEnv';

interface AdamState {
  m: Float32Array;
  v: Float32Array;
}

function createAdam(size: number): AdamState {
  return {
    m: new Float32Array(size),
    v: new Float32Array(size),
  };
}

function randn(rng: RngFn): number {
  let u = 0;
  let v = 0;
  while (u === 0) u = rng();
  while (v === 0) v = rng();
  return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
}

/**
 * Pure Float32 2-hidden-layer MLP with Tanh activations, exact backprop, and Adam optimizer.
 * Shares identical architecture (26 -> 48 -> 48 -> out) with the downloadable Python PyTorch trainer.
 */
export class MLP {
  readonly inputDim: number;
  readonly hiddenDim: number;
  readonly outputDim: number;

  w1: Float32Array;
  b1: Float32Array;
  w2: Float32Array;
  b2: Float32Array;
  wOut: Float32Array;
  bOut: Float32Array;

  // Gradient buffers
  private gw1: Float32Array;
  private gb1: Float32Array;
  private gw2: Float32Array;
  private gb2: Float32Array;
  private gwOut: Float32Array;
  private gbOut: Float32Array;

  // Reusable scratch buffers (zero-allocation hot path for fast PPO training)
  private h1Buf: Float32Array;
  private h2Buf: Float32Array;
  private outBuf: Float32Array;
  private dh2Buf: Float32Array;
  private dh1Buf: Float32Array;

  // Adam moments
  private aw1: AdamState;
  private ab1: AdamState;
  private aw2: AdamState;
  private ab2: AdamState;
  private awOut: AdamState;
  private abOut: AdamState;
  private adamStep = 0;

  constructor(inputDim: number, hiddenDim: number, outputDim: number, rng: RngFn, outputScale = 0.05) {
    this.inputDim = inputDim;
    this.hiddenDim = hiddenDim;
    this.outputDim = outputDim;

    this.w1 = new Float32Array(inputDim * hiddenDim);
    this.b1 = new Float32Array(hiddenDim);
    this.w2 = new Float32Array(hiddenDim * hiddenDim);
    this.b2 = new Float32Array(hiddenDim);
    this.wOut = new Float32Array(hiddenDim * outputDim);
    this.bOut = new Float32Array(outputDim);

    const s1 = Math.sqrt(2 / (inputDim + hiddenDim));
    const s2 = Math.sqrt(2 / (hiddenDim + hiddenDim));
    const s3 = outputScale * Math.sqrt(2 / (hiddenDim + outputDim));

    for (let i = 0; i < this.w1.length; i++) this.w1[i] = randn(rng) * s1;
    for (let i = 0; i < this.w2.length; i++) this.w2[i] = randn(rng) * s2;
    for (let i = 0; i < this.wOut.length; i++) this.wOut[i] = randn(rng) * s3;

    this.gw1 = new Float32Array(this.w1.length);
    this.gb1 = new Float32Array(this.b1.length);
    this.gw2 = new Float32Array(this.w2.length);
    this.gb2 = new Float32Array(this.b2.length);
    this.gwOut = new Float32Array(this.wOut.length);
    this.gbOut = new Float32Array(this.bOut.length);

    this.h1Buf = new Float32Array(hiddenDim);
    this.h2Buf = new Float32Array(hiddenDim);
    this.outBuf = new Float32Array(outputDim);
    this.dh2Buf = new Float32Array(hiddenDim);
    this.dh1Buf = new Float32Array(hiddenDim);

    this.aw1 = createAdam(this.w1.length);
    this.ab1 = createAdam(this.b1.length);
    this.aw2 = createAdam(this.w2.length);
    this.ab2 = createAdam(this.b2.length);
    this.awOut = createAdam(this.wOut.length);
    this.abOut = createAdam(this.bOut.length);
  }

  forward(x: Float32Array): { h1: Float32Array; h2: Float32Array; out: Float32Array } {
    const H = this.hiddenDim;
    const I = this.inputDim;
    const O = this.outputDim;

    const h1 = this.h1Buf;
    const w1 = this.w1;
    const b1 = this.b1;
    const iLim = I - (I & 3);
    for (let j = 0; j < H; j++) {
      let sum = b1[j];
      const offset = j * I;
      let i = 0;
      for (; i < iLim; i += 4) {
        sum +=
          w1[offset + i] * x[i] +
          w1[offset + i + 1] * x[i + 1] +
          w1[offset + i + 2] * x[i + 2] +
          w1[offset + i + 3] * x[i + 3];
      }
      for (; i < I; i++) sum += w1[offset + i] * x[i];
      h1[j] = Math.tanh(sum);
    }

    const h2 = this.h2Buf;
    const w2 = this.w2;
    const b2 = this.b2;
    const hLim = H - (H & 3);
    for (let j = 0; j < H; j++) {
      let sum = b2[j];
      const offset = j * H;
      let i = 0;
      for (; i < hLim; i += 4) {
        sum +=
          w2[offset + i] * h1[i] +
          w2[offset + i + 1] * h1[i + 1] +
          w2[offset + i + 2] * h1[i + 2] +
          w2[offset + i + 3] * h1[i + 3];
      }
      for (; i < H; i++) sum += w2[offset + i] * h1[i];
      h2[j] = Math.tanh(sum);
    }

    const out = this.outBuf;
    const wOut = this.wOut;
    const bOut = this.bOut;
    for (let k = 0; k < O; k++) {
      let sum = bOut[k];
      const offset = k * H;
      let j = 0;
      for (; j < hLim; j += 4) {
        sum +=
          wOut[offset + j] * h2[j] +
          wOut[offset + j + 1] * h2[j + 1] +
          wOut[offset + j + 2] * h2[j + 2] +
          wOut[offset + j + 3] * h2[j + 3];
      }
      for (; j < H; j++) sum += wOut[offset + j] * h2[j];
      out[k] = sum;
    }

    return { h1, h2, out };
  }

  zeroGrad(): void {
    this.gw1.fill(0);
    this.gb1.fill(0);
    this.gw2.fill(0);
    this.gb2.fill(0);
    this.gwOut.fill(0);
    this.gbOut.fill(0);
  }

  /** Accumulates gradients for a single sample given dLoss/dOut */
  backward(x: Float32Array, h1: Float32Array, h2: Float32Array, dOut: Float32Array): void {
    const H = this.hiddenDim;
    const I = this.inputDim;
    const O = this.outputDim;
    const hLim = H - (H & 3);
    const iLim = I - (I & 3);

    const dh2 = this.dh2Buf;
    dh2.fill(0);
    const wOut = this.wOut;
    const gwOut = this.gwOut;
    const gbOut = this.gbOut;
    for (let k = 0; k < O; k++) {
      const g = dOut[k];
      gbOut[k] += g;
      const offset = k * H;
      let j = 0;
      for (; j < hLim; j += 4) {
        gwOut[offset + j] += g * h2[j];
        dh2[j] += g * wOut[offset + j];
        gwOut[offset + j + 1] += g * h2[j + 1];
        dh2[j + 1] += g * wOut[offset + j + 1];
        gwOut[offset + j + 2] += g * h2[j + 2];
        dh2[j + 2] += g * wOut[offset + j + 2];
        gwOut[offset + j + 3] += g * h2[j + 3];
        dh2[j + 3] += g * wOut[offset + j + 3];
      }
      for (; j < H; j++) {
        gwOut[offset + j] += g * h2[j];
        dh2[j] += g * wOut[offset + j];
      }
    }

    const dh1 = this.dh1Buf;
    dh1.fill(0);
    const w2 = this.w2;
    const gw2 = this.gw2;
    const gb2 = this.gb2;
    for (let j = 0; j < H; j++) {
      const hj = h2[j];
      const dz2 = dh2[j] * (1 - hj * hj);
      gb2[j] += dz2;
      const offset = j * H;
      let i = 0;
      for (; i < hLim; i += 4) {
        gw2[offset + i] += dz2 * h1[i];
        dh1[i] += dz2 * w2[offset + i];
        gw2[offset + i + 1] += dz2 * h1[i + 1];
        dh1[i + 1] += dz2 * w2[offset + i + 1];
        gw2[offset + i + 2] += dz2 * h1[i + 2];
        dh1[i + 2] += dz2 * w2[offset + i + 2];
        gw2[offset + i + 3] += dz2 * h1[i + 3];
        dh1[i + 3] += dz2 * w2[offset + i + 3];
      }
      for (; i < H; i++) {
        gw2[offset + i] += dz2 * h1[i];
        dh1[i] += dz2 * w2[offset + i];
      }
    }

    const gw1 = this.gw1;
    const gb1 = this.gb1;
    for (let j = 0; j < H; j++) {
      const hj = h1[j];
      const dz1 = dh1[j] * (1 - hj * hj);
      gb1[j] += dz1;
      const offset = j * I;
      let i = 0;
      for (; i < iLim; i += 4) {
        gw1[offset + i] += dz1 * x[i];
        gw1[offset + i + 1] += dz1 * x[i + 1];
        gw1[offset + i + 2] += dz1 * x[i + 2];
        gw1[offset + i + 3] += dz1 * x[i + 3];
      }
      for (; i < I; i++) {
        gw1[offset + i] += dz1 * x[i];
      }
    }
  }

  stepAdam(lr: number, batchSize: number, maxGradNorm = 0.5): void {
    this.adamStep++;
    const invBatch = 1 / Math.max(1, batchSize);
    const grads = [this.gw1, this.gb1, this.gw2, this.gb2, this.gwOut, this.gbOut];
    const params = [this.w1, this.b1, this.w2, this.b2, this.wOut, this.bOut];
    const adams = [this.aw1, this.ab1, this.aw2, this.ab2, this.awOut, this.abOut];

    let normSq = 0;
    for (let p = 0; p < grads.length; p++) {
      const g = grads[p];
      for (let i = 0; i < g.length; i++) {
        const scaled = g[i] * invBatch;
        g[i] = scaled;
        normSq += scaled * scaled;
      }
    }
    const norm = Math.sqrt(normSq);
    const clipScale = norm > maxGradNorm ? maxGradNorm / (norm + 1e-8) : 1.0;

    const beta1 = 0.9;
    const beta2 = 0.999;
    const eps = 1e-8;
    const bc1 = 1 - Math.pow(beta1, this.adamStep);
    const bc2 = 1 - Math.pow(beta2, this.adamStep);

    for (let p = 0; p < params.length; p++) {
      const w = params[p];
      const g = grads[p];
      const st = adams[p];
      for (let i = 0; i < w.length; i++) {
        const gi = g[i] * clipScale;
        st.m[i] = beta1 * st.m[i] + (1 - beta1) * gi;
        st.v[i] = beta2 * st.v[i] + (1 - beta2) * gi * gi;
        const mHat = st.m[i] / bc1;
        const vHat = st.v[i] / bc2;
        w[i] -= (lr * mHat) / (Math.sqrt(vHat) + eps);
      }
    }
  }

  toJSON(): SerializedMLP {
    const round4 = (arr: Float32Array) => Array.from(arr, (v) => Math.round(v * 10000) / 10000);
    return {
      inputDim: this.inputDim,
      hiddenDim: this.hiddenDim,
      outputDim: this.outputDim,
      w1: round4(this.w1),
      b1: round4(this.b1),
      w2: round4(this.w2),
      b2: round4(this.b2),
      wOut: round4(this.wOut),
      bOut: round4(this.bOut),
    };
  }

  static fromJSON(data: SerializedMLP): MLP {
    const mlp = new MLP(data.inputDim, data.hiddenDim, data.outputDim, createRng(1));
    mlp.w1.set(data.w1);
    mlp.b1.set(data.b1);
    mlp.w2.set(data.w2);
    mlp.b2.set(data.b2);
    mlp.wOut.set(data.wOut);
    mlp.bOut.set(data.bOut);
    return mlp;
  }
}

export function maskedSoftmax(logits: Float32Array, mask: boolean[], out?: Float32Array): Float32Array {
  let maxLogit = -Infinity;
  for (let i = 0; i < logits.length; i++) {
    if (mask[i] && logits[i] > maxLogit) {
      maxLogit = logits[i];
    }
  }
  const probs = out ?? new Float32Array(logits.length);
  let sum = 0;
  for (let i = 0; i < logits.length; i++) {
    if (!mask[i]) {
      probs[i] = 0;
    } else {
      const e = Math.exp(clamp(logits[i] - maxLogit, -40, 40));
      probs[i] = e;
      sum += e;
    }
  }
  if (sum <= 0) {
    // Uniform over valid actions fallback
    let validCount = 0;
    for (let i = 0; i < logits.length; i++) if (mask[i]) validCount++;
    validCount = validCount || 1;
    for (let i = 0; i < logits.length; i++) {
      probs[i] = mask[i] ? 1 / validCount : 0;
    }
    return probs;
  }
  const invSum = 1 / sum;
  for (let i = 0; i < logits.length; i++) {
    probs[i] *= invSum;
  }
  return probs;
}

export interface PPOHyperParams {
  rolloutSteps: number; // ticks per update (e.g. 768 = 8 days)
  ppoEpochs: number; // 3-4
  miniBatchSize: number; // 64
  learningRate: number; // 3e-3
  gamma: number; // 0.985
  gaeLambda: number; // 0.95
  clipEps: number; // 0.2
  entropyCoef: number; // 0.018
}

export const DEFAULT_PPO_PARAMS: PPOHyperParams = {
  rolloutSteps: 768,
  ppoEpochs: 4,
  miniBatchSize: 64,
  learningRate: 0.0028,
  gamma: 0.985,
  gaeLambda: 0.95,
  clipEps: 0.2,
  entropyCoef: 0.02,
};

export interface PolicyEvalResult {
  action: ActionId;
  probs: number[];
  value: number;
  logProb: number;
  mask: boolean[];
}

export interface PersonalReplaySample {
  obs: Float32Array;
  mask: boolean[];
  action: ActionId;
  /** Signed weight: positive reinforces effective real-day transitions, negative discourages relapses */
  advantageWeight: number;
  targetValue?: number;
}

/**
 * Seamlessly upgrades legacy 9-action checkpoints (before ActionId.DHYANA = 9 was added)
 * to 10-action checkpoints by initializing row 9 of actor.wOut/bOut as a calm-meditative
 * blend of PRACTICE_DEEP (55%) and CLEAN_REST (45%).
 */
export function upgradeSerializedModelToCurrentActions(
  raw: Partial<SerializedModel>
): Partial<SerializedModel> {
  if (!raw || typeof raw !== 'object' || !raw.actor) return raw;
  const H = raw.hiddenDim ?? raw.actor.hiddenDim;
  if (
    raw.numActions === 9 &&
    NUM_ACTIONS === 10 &&
    H &&
    Array.isArray(raw.actor.wOut) &&
    raw.actor.wOut.length === 9 * H &&
    Array.isArray(raw.actor.bOut) &&
    raw.actor.bOut.length === 9
  ) {
    const wOut9 = raw.actor.wOut;
    const bOut9 = raw.actor.bOut;
    const dhyanaRow: number[] = new Array(H);
    const pracOffset = ActionId.PRACTICE_DEEP * H;
    const restOffset = ActionId.CLEAN_REST * H;
    for (let j = 0; j < H; j++) {
      const blended = 0.55 * wOut9[pracOffset + j] + 0.45 * wOut9[restOffset + j];
      dhyanaRow[j] = Math.round(blended * 10000) / 10000;
    }
    const dhyanaBias =
      Math.round((0.55 * bOut9[ActionId.PRACTICE_DEEP] + 0.45 * bOut9[ActionId.CLEAN_REST] + 0.08) * 10000) /
      10000;

    return {
      ...raw,
      numActions: NUM_ACTIONS,
      actor: {
        ...raw.actor,
        outputDim: NUM_ACTIONS,
        wOut: [...wOut9, ...dhyanaRow],
        bOut: [...bOut9, dhyanaBias],
      },
    };
  }
  return raw;
}

export class MaskablePPOAgent {
  actor: MLP;
  critic: MLP;
  readonly hiddenDim: number;
  epoch = 0;
  totalStepsTrained = 0;
  lastMetrics: SerializedModel['metrics'] = {
    meanReward: 0,
    meanPracticePerDay: 0,
    meanBreaksPerWeek: 0,
    estDaysTo2000h: 1200,
    workCompletionRate: 0,
  };

  constructor(hiddenDim = 48, seed = 42) {
    const rng = createRng(seed);
    this.hiddenDim = hiddenDim;
    this.actor = new MLP(OBS_DIM, hiddenDim, NUM_ACTIONS, rng, 0.05);
    this.critic = new MLP(OBS_DIM, hiddenDim, 1, rng, 0.1);
  }

  evaluate(
    state: SimState,
    config: PhysicsConfig,
    dna: CalibratedDNA,
    rng: RngFn,
    deterministic = false,
    extraActionMask?: boolean[]
  ): PolicyEvalResult {
    const obs = encodeObservation(state, config, dna);
    const baseMask = getActionMask(state, config, dna);
    const mask = extraActionMask
      ? baseMask.map((allowed, idx) => Boolean(allowed && (extraActionMask[idx] ?? true)))
      : baseMask;
    if (!mask.some(Boolean)) {
      mask[ActionId.CLEAN_REST] = true;
    }
    const { out: logits } = this.actor.forward(obs);
    const { out: valOut } = this.critic.forward(obs);
    const probsArr = maskedSoftmax(logits, mask);

    let chosen = ActionId.CLEAN_REST;
    if (deterministic) {
      let bestP = -1;
      for (let i = 0; i < NUM_ACTIONS; i++) {
        if (mask[i] && probsArr[i] > bestP) {
          bestP = probsArr[i];
          chosen = i as ActionId;
        }
      }
    } else {
      const r = rng();
      let acc = 0;
      let lastValid = ActionId.CLEAN_REST;
      for (let i = 0; i < NUM_ACTIONS; i++) {
        if (!mask[i]) continue;
        lastValid = i as ActionId;
        acc += probsArr[i];
        if (r <= acc) {
          chosen = i as ActionId;
          break;
        }
      }
      if (!mask[chosen]) chosen = lastValid;
    }

    const pChosen = Math.max(1e-8, probsArr[chosen]);
    return {
      action: chosen,
      probs: Array.from(probsArr),
      value: valOut[0],
      logProb: Math.log(pChosen),
      mask,
    };
  }

  /**
   * Fine-tunes actor & critic on interpolated personal real-day samples (advantage-weighted
   * masked policy gradient + value regression) without corrupting unmasked dynamics.
   */
  trainOnPersonalReplay(
    samples: PersonalReplaySample[],
    rng: RngFn,
    learningRate = 0.00075,
    epochs = 2
  ): number {
    if (!samples.length) return 0;
    const valid = samples.filter(
      (s) =>
        s.obs.length === OBS_DIM &&
        s.mask.length === NUM_ACTIONS &&
        s.action >= 0 &&
        s.action < NUM_ACTIONS &&
        Math.abs(s.advantageWeight) > 1e-4
    );
    if (!valid.length) return 0;

    const indices = new Int32Array(valid.length);
    for (let i = 0; i < valid.length; i++) indices[i] = i;
    const probsScratch = new Float32Array(NUM_ACTIONS);
    const dLogits = new Float32Array(NUM_ACTIONS);
    const dVal = new Float32Array(1);
    const miniBatch = Math.min(32, valid.length);
    let updatesRun = 0;

    for (let ep = 0; ep < epochs; ep++) {
      for (let i = valid.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        const tmp = indices[i];
        indices[i] = indices[j];
        indices[j] = tmp;
      }
      for (let start = 0; start < valid.length; start += miniBatch) {
        const end = Math.min(valid.length, start + miniBatch);
        const batchLen = end - start;
        this.actor.zeroGrad();
        let criticCount = 0;
        this.critic.zeroGrad();

        for (let b = start; b < end; b++) {
          const item = valid[indices[b]];
          const effMask = [...item.mask];
          effMask[item.action] = true;
          const { h1: ah1, h2: ah2, out: logits } = this.actor.forward(item.obs);
          const probs = maskedSoftmax(logits, effMask, probsScratch);
          const adv = clamp(item.advantageWeight, -2.5, 2.5);

          for (let k = 0; k < NUM_ACTIONS; k++) {
            if (!effMask[k]) {
              dLogits[k] = 0;
              continue;
            }
            const indicator = k === item.action ? 1 : 0;
            dLogits[k] = -adv * (indicator - probs[k]);
          }
          this.actor.backward(item.obs, ah1, ah2, dLogits);

          if (typeof item.targetValue === 'number' && Number.isFinite(item.targetValue)) {
            const { h1: ch1, h2: ch2, out: vOut } = this.critic.forward(item.obs);
            dVal[0] = (vOut[0] - item.targetValue) * 0.35;
            this.critic.backward(item.obs, ch1, ch2, dVal);
            criticCount++;
          }
        }

        this.actor.stepAdam(learningRate, batchLen, 0.35);
        if (criticCount > 0) {
          this.critic.stepAdam(learningRate, criticCount, 0.35);
        }
        updatesRun++;
      }
    }
    return updatesRun;
  }

  /**
   * Executes one full Maskable PPO update (rollout collection across diverse habit regimes + GAE + clipped SGD).
   */
  trainOneUpdate(
    config: PhysicsConfig,
    dna: CalibratedDNA,
    rng: RngFn,
    params: PPOHyperParams = DEFAULT_PPO_PARAMS
  ): TrainingTelemetryPoint {
    const N = params.rolloutSteps;
    const obsBuf: Float32Array[] = new Array(N);
    const maskBuf: boolean[][] = new Array(N);
    const actBuf = new Int32Array(N);
    const logpBuf = new Float32Array(N);
    const rewBuf = new Float32Array(N);
    const valBuf = new Float32Array(N);
    const doneBuf = new Uint8Array(N);

    // Domain-randomized initial state across 4 real life phases so PPO masters:
    // Phase 1 (30%): Real Nov-29 rock-bottom CNS Coma (macroWill 8-22%, morning small tank ~30%, YouTube 65-92%)
    // Phase 2 (25%): Post-coma detoxing (macroWill 45-75%, YouTube 40-80%, low habit)
    // Phase 3 (25%): Mid transition (macroWill 65-95%, fading YouTube 15-45%, growing habit)
    // Phase 4 (20%): Detoxed mastery (macroWill 78-100%, YouTube 0-16%, high habit)
    const regimeRoll = rng();
    const initHabit =
      regimeRoll < 0.3
        ? 0.05 + rng() * 0.12
        : regimeRoll < 0.55
          ? 0.08 + rng() * 0.2
          : regimeRoll < 0.8
            ? 0.28 + rng() * 0.32
            : 0.6 + rng() * 0.32;
    const initDopa =
      regimeRoll < 0.3
        ? Math.max(0.6, dna.initialDopamineHabit - 0.14 + rng() * 0.18)
        : regimeRoll < 0.55
          ? 0.38 + rng() * 0.42
          : regimeRoll < 0.8
            ? 0.15 + rng() * 0.3
            : rng() * 0.16;
    const startMacro =
      regimeRoll < 0.3
        ? 8 + rng() * 14
        : regimeRoll < 0.55
          ? 45 + rng() * 30
          : 70 + rng() * 30;
    const lowMoodRoll = rng();
    const initMood = lowMoodRoll < 0.25 ? 10 + rng() * 18 : undefined;
    // Domain-randomize wake schedule across ALL 24 hours (00:00..23:45) + rolling multi-day sleep debt & momentum
    // so the trained Master PPO never overfits to a fixed wall-clock bedtime!
    const wakeHourBase = rng() * 24;
    const initAwake = rng() * 14.0;
    const startHour = (wakeHourBase + initAwake + 24) % 24;
    const initSleepDebt = rng() < 0.35 ? rng() * 4.5 : 0;
    const initRollingSleep = clamp(dna.avgSleepHours - initSleepDebt * 0.4 + (rng() - 0.5) * 1.2, 6.0, 10.2);
    const initCleanRatio = clamp(initHabit * 0.6 + (1 - initDopa) * 0.35 + (rng() - 0.5) * 0.3, 0.05, 1.0);
    const habitFullHours = Math.max(100, config.habitFullHours ?? 1700);
    const initPracticeHours = Math.max(34.82, initHabit * habitFullHours);
    let state = createInitialState(config, {
      initialHabit: initHabit,
      initialPracticeHours: initPracticeHours,
      initialDopamineHabit: clamp(initDopa, 0, 0.95),
      initialMacroWill: startMacro,
      initialMood: initMood,
      initialSatiety: initAwake < 1.2 ? 62 + rng() * 14 : 32 + rng() * 52,
      initialHoursAwake: initAwake,
      initialSleepDebtHours: initSleepDebt,
      initialRollingSleepHours: initRollingSleep,
      initialRollingCleanDayRatio: initCleanRatio,
      startHour,
    });

    let totalReward = 0;
    let totalPractice = 0;
    let totalBreaks = 0;
    let daysCompleted = 0;
    let workCompletedDays = 0;
    const actionCounts = new Array<number>(NUM_ACTIONS).fill(0);

    const probsScratch = new Float32Array(NUM_ACTIONS);

    for (let t = 0; t < N; t++) {
      const obs = encodeObservation(state, config, dna);
      const mask = getActionMask(state, config, dna);
      const { out: logits } = this.actor.forward(obs);
      const { out: valOut } = this.critic.forward(obs);
      const probs = maskedSoftmax(logits, mask, probsScratch);

      // Sample action
      const r = rng();
      let acc = 0;
      let action = ActionId.CLEAN_REST;
      let lastValid = ActionId.CLEAN_REST;
      for (let a = 0; a < NUM_ACTIONS; a++) {
        if (!mask[a]) continue;
        lastValid = a as ActionId;
        acc += probs[a];
        if (r <= acc) {
          action = a as ActionId;
          break;
        }
      }
      if (!mask[action]) action = lastValid;

      const workBeforeRollover = state.workTodayHours;
      const stepRes = stepEnvironment(state, action, config, dna, rng, true);

      obsBuf[t] = obs;
      maskBuf[t] = mask;
      actBuf[t] = action;
      logpBuf[t] = Math.log(Math.max(1e-8, probs[action]));
      rewBuf[t] = stepRes.reward;
      valBuf[t] = valOut[0];
      doneBuf[t] = stepRes.done ? 1 : 0;

      totalReward += stepRes.reward;
      totalPractice += stepRes.practiceGained;
      if (stepRes.breakTriggered !== 'NONE') totalBreaks++;
      actionCounts[stepRes.effectiveAction]++;

      if (stepRes.dayEnded) {
        daysCompleted++;
        if (workBeforeRollover + stepRes.workGained >= config.dailyWorkTargetHours * 0.9) {
          workCompletedDays++;
        }
      }

      state = stepRes.state;
      if (stepRes.done) {
        state = createInitialState(config, {
          initialDopamineHabit: dna.initialDopamineHabit,
          startHour: rng() * 24,
        });
      }
    }

    // Bootstrap value for last state
    const lastObs = encodeObservation(state, config, dna);
    const lastVal = this.critic.forward(lastObs).out[0];

    // Generalized Advantage Estimation (GAE)
    const advBuf = new Float32Array(N);
    const retBuf = new Float32Array(N);
    let gae = 0;
    for (let t = N - 1; t >= 0; t--) {
      const nextVal = t === N - 1 ? lastVal : valBuf[t + 1];
      const nonTerm = doneBuf[t] ? 0 : 1;
      const delta = rewBuf[t] + params.gamma * nextVal * nonTerm - valBuf[t];
      gae = delta + params.gamma * params.gaeLambda * nonTerm * gae;
      advBuf[t] = gae;
      retBuf[t] = gae + valBuf[t];
    }

    // Normalize advantages
    let advMean = 0;
    for (let i = 0; i < N; i++) advMean += advBuf[i];
    advMean /= N;
    let advVar = 0;
    for (let i = 0; i < N; i++) {
      const d = advBuf[i] - advMean;
      advVar += d * d;
    }
    const advStd = Math.sqrt(advVar / N) + 1e-8;
    for (let i = 0; i < N; i++) {
      advBuf[i] = (advBuf[i] - advMean) / advStd;
    }

    // Mini-batch PPO epochs
    const indices = new Int32Array(N);
    for (let i = 0; i < N; i++) indices[i] = i;

    let entropySum = 0;
    let entropyCount = 0;

    for (let ep = 0; ep < params.ppoEpochs; ep++) {
      // Fisher-Yates shuffle
      for (let i = N - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        const tmp = indices[i];
        indices[i] = indices[j];
        indices[j] = tmp;
      }

      for (let start = 0; start < N; start += params.miniBatchSize) {
        const end = Math.min(N, start + params.miniBatchSize);
        const batchLen = end - start;
        this.actor.zeroGrad();
        this.critic.zeroGrad();

        const dLogits = new Float32Array(NUM_ACTIONS);
        const dVal = new Float32Array(1);

        for (let b = start; b < end; b++) {
          const idx = indices[b];
          const obs = obsBuf[idx];
          const mask = maskBuf[idx];
          const act = actBuf[idx];
          const oldLogp = logpBuf[idx];
          const adv = advBuf[idx];
          const ret = retBuf[idx];

          // Actor forward
          const { h1: ah1, h2: ah2, out: logits } = this.actor.forward(obs);
          const probs = maskedSoftmax(logits, mask, probsScratch);
          const pAct = Math.max(1e-8, probs[act]);
          const logp = Math.log(pAct);
          const ratio = Math.exp(clamp(logp - oldLogp, -10, 10));

          // Clipped surrogate gradient w.r.t. logp
          const clipped =
            (adv > 0 && ratio > 1 + params.clipEps) ||
            (adv < 0 && ratio < 1 - params.clipEps);
          const dSurrDLogp = clipped ? 0 : -ratio * adv;

          // Entropy H = -sum p_i log(p_i), d(-entCoef * H)/dz_k = entCoef * p_k * (log(p_k) + H)
          let entropy = 0;
          for (let k = 0; k < NUM_ACTIONS; k++) {
            if (mask[k] && probs[k] > 1e-8) {
              entropy -= probs[k] * Math.log(probs[k]);
            }
          }
          entropySum += entropy;
          entropyCount++;

          for (let k = 0; k < NUM_ACTIONS; k++) {
            if (!mask[k]) {
              dLogits[k] = 0;
              continue;
            }
            const indicator = k === act ? 1 : 0;
            const dPolicy = dSurrDLogp * (indicator - probs[k]);
            const dEntropy =
              probs[k] > 1e-8
                ? params.entropyCoef * probs[k] * (Math.log(probs[k]) + entropy)
                : 0;
            dLogits[k] = dPolicy + dEntropy;
          }
          this.actor.backward(obs, ah1, ah2, dLogits);

          // Critic forward & MSE gradient
          const { h1: ch1, h2: ch2, out: vOut } = this.critic.forward(obs);
          dVal[0] = (vOut[0] - ret) * 0.5;
          this.critic.backward(obs, ch1, ch2, dVal);
        }

        this.actor.stepAdam(params.learningRate, batchLen, 0.5);
        this.critic.stepAdam(params.learningRate * 1.4, batchLen, 0.5);
      }
    }

    this.epoch++;
    this.totalStepsTrained += N;

    const daysInRollout = Math.max(1, N / TICKS_PER_DAY);
    const practicePerDay = totalPractice / daysInRollout;
    const breaksPerWeek = (totalBreaks / daysInRollout) * 7;
    const workCompletionRate = daysCompleted > 0 ? workCompletedDays / daysCompleted : 0;
    const estDaysTo2000h =
      practicePerDay > 0.15 ? Math.round(config.goalHours / Math.max(0.25, practicePerDay * 1.15)) : 3650;

    this.lastMetrics = {
      meanReward: Number((totalReward / daysInRollout).toFixed(2)),
      meanPracticePerDay: Number(practicePerDay.toFixed(2)),
      meanBreaksPerWeek: Number(breaksPerWeek.toFixed(2)),
      estDaysTo2000h,
      workCompletionRate: Number(workCompletionRate.toFixed(2)),
    };

    return {
      update: this.epoch,
      steps: this.totalStepsTrained,
      meanReward: this.lastMetrics.meanReward,
      practicePerDay: this.lastMetrics.meanPracticePerDay,
      breaksPerWeek: this.lastMetrics.meanBreaksPerWeek,
      workCompletionRate: this.lastMetrics.workCompletionRate,
      estDaysTo2000h,
      entropy: Number((entropySum / Math.max(1, entropyCount)).toFixed(3)),
      actionShares: actionCounts.map((c) => Number((c / N).toFixed(3))),
    };
  }

  toSerializedModel(name: string): SerializedModel {
    return {
      formatVersion: 'chronos-ppo-v1',
      name,
      epoch: this.epoch,
      totalStepsTrained: this.totalStepsTrained,
      createdAt: new Date().toISOString(),
      obsDim: OBS_DIM,
      numActions: NUM_ACTIONS,
      hiddenDim: this.hiddenDim,
      actor: this.actor.toJSON(),
      critic: this.critic.toJSON(),
      metrics: { ...this.lastMetrics },
    };
  }

  static fromSerializedModel(model: SerializedModel): MaskablePPOAgent {
    const upgraded = upgradeSerializedModelToCurrentActions(model) as SerializedModel;
    const agent = new MaskablePPOAgent(upgraded.hiddenDim, 1);
    agent.actor = MLP.fromJSON(upgraded.actor);
    agent.critic = MLP.fromJSON(upgraded.critic);
    agent.epoch = upgraded.epoch;
    agent.totalStepsTrained = upgraded.totalStepsTrained;
    agent.lastMetrics = { ...upgraded.metrics };
    return agent;
  }
}

export function validateSerializedModel(raw: unknown): { ok: true; model: SerializedModel } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: 'Файл не является корректным JSON-объектом модели.' };
  }
  const m = upgradeSerializedModelToCurrentActions(raw as Partial<SerializedModel>);
  if (m.obsDim !== OBS_DIM || m.numActions !== NUM_ACTIONS) {
    return {
      ok: false,
      error: `Несовместимая архитектура: ожидается obsDim=${OBS_DIM}, numActions=${NUM_ACTIONS}.`,
    };
  }
  if (!m.actor || !m.critic || !Array.isArray(m.actor.w1) || !Array.isArray(m.actor.wOut)) {
    return { ok: false, error: 'Отсутствуют матрицы весов actor/critic.' };
  }
  const H = m.hiddenDim ?? m.actor.hiddenDim;
  if (!H || m.actor.w1.length !== OBS_DIM * H || m.actor.wOut.length !== H * NUM_ACTIONS) {
    return { ok: false, error: 'Размерности слоёв не совпадают с hiddenDim.' };
  }
  const hasNaN = [...m.actor.w1, ...m.actor.wOut, ...m.critic.wOut].some((v) => !Number.isFinite(v));
  if (hasNaN) {
    return { ok: false, error: 'Обнаружены NaN/Infinity в весах нейросети.' };
  }
  return {
    ok: true,
    model: {
      formatVersion: m.formatVersion || 'chronos-ppo-v1',
      name: m.name || 'Imported PC Model',
      epoch: m.epoch ?? 0,
      totalStepsTrained: m.totalStepsTrained ?? 0,
      createdAt: m.createdAt || new Date().toISOString(),
      obsDim: OBS_DIM,
      numActions: NUM_ACTIONS,
      hiddenDim: H,
      actor: m.actor,
      critic: m.critic,
      metrics: m.metrics || {
        meanReward: 0,
        meanPracticePerDay: 0,
        meanBreaksPerWeek: 0,
        estDaysTo2000h: 900,
        workCompletionRate: 0,
      },
    },
  };
}

/**
 * Transparent non-RL baseline: "Heroic 4h Blitz" (like forcing 4h = 100% in AI Commissar).
 * Used strictly as a benchmark to compare against the trained MaskablePPO neural network.
 */
export function selectHeroicBlitzAction(
  state: SimState,
  config: PhysicsConfig,
  dna?: Pick<CalibratedDNA, 'avgSleepHours' | 'medianAwakeSpanHours' | 'preferredSleepStartHour'>
): ActionId {
  const mask = getActionMask(state, config, dna);
  if (state.breakTicksRemaining > 0) {
    return mask[ActionId.CHEAP_DOPAMINE] ? ActionId.CHEAP_DOPAMINE : ActionId.CLEAN_REST;
  }
  if (
    mask[ActionId.SLEEP] &&
    (state.energy < 28 ||
      (state.lastAction === ActionId.SLEEP && state.sleepCurrentBlockHours > 0) ||
      state.hoursAwake >= 14.25)
  ) {
    return ActionId.SLEEP;
  }
  // Eat when genuinely hungry (satiety <= 45% and eating is unlocked)
  if (state.satiety <= 45 && mask[ActionId.CHORES]) {
    return ActionId.CHORES;
  }
  // In deep CNS coma, heroic grinder can barely push 1-2 slots before collapsing into rest
  if (state.cnsComa && state.resistance > 48) {
    return ActionId.CLEAN_REST;
  }
  // Heroic 4h Blitz mindset: aggressively push pure practice first (like 10.11–12.11) up to 4h, then brute-force work
  if (state.practiceTodayHours < 2.0 && mask[ActionId.PRACTICE_DEEP]) {
    return ActionId.PRACTICE_DEEP;
  }
  if (state.workTodayHours < config.dailyWorkTargetHours && mask[ActionId.WORK_DEEP]) {
    return ActionId.WORK_DEEP;
  }
  if (state.practiceTodayHours < 4.0 && mask[ActionId.PRACTICE_DEEP]) {
    return ActionId.PRACTICE_DEEP;
  }
  return mask[ActionId.CLEAN_REST] ? ActionId.CLEAN_REST : (mask.findIndex(Boolean) as ActionId);
}
