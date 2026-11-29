import { parentPort, workerData } from 'node:worker_threads';
import { CalibratedDNA, PhysicsConfig } from '../src/sim/types';
import { createRng } from '../src/sim/lifeEnv';
import { MaskablePPOAgent, PPOHyperParams } from '../src/rl/ppo';

interface InitData {
  workerId: number;
  seed: number;
  hiddenDim: number;
  config: PhysicsConfig;
  dna: CalibratedDNA;
}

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

interface StepMsg {
  type: 'step';
  weights: WeightPack;
  params: PPOHyperParams;
}

const init = workerData as InitData;
const rng = createRng(init.seed);
const agent = new MaskablePPOAgent(init.hiddenDim, init.seed);

function loadWeights(w: WeightPack) {
  agent.actor.w1.set(w.aw1);
  agent.actor.b1.set(w.ab1);
  agent.actor.w2.set(w.aw2);
  agent.actor.b2.set(w.ab2);
  agent.actor.wOut.set(w.awOut);
  agent.actor.bOut.set(w.abOut);
  agent.critic.w1.set(w.cw1);
  agent.critic.b1.set(w.cb1);
  agent.critic.w2.set(w.cw2);
  agent.critic.b2.set(w.cb2);
  agent.critic.wOut.set(w.cwOut);
  agent.critic.bOut.set(w.cbOut);
}

function exportWeights(): WeightPack {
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

parentPort!.on('message', (msg: StepMsg | { type: 'exit' }) => {
  if (msg.type === 'exit') {
    process.exit(0);
  }
  loadWeights(msg.weights);
  const pt = agent.trainOneUpdate(init.config, init.dna, rng, msg.params);
  parentPort!.postMessage({
    type: 'done',
    workerId: init.workerId,
    telemetry: pt,
    weights: exportWeights(),
  });
});
