# Chronos Twin — System Architecture

## Overview

Chronos Twin is a digital-twin Reinforcement Learning (RL) simulator designed to train neural policies (`MaskablePPO`) under realistic human weak-willpower physiology rather than naive calendar-planner assumptions.

Instead of treating the human as a robot with unlimited discipline, the environment models:
- Dual willpower hydraulics (`Daily_Will` short-term tank + `Macro_Will` monthly CNS reserve with overdraft penalty and coma hysteresis).
- Three anti-cheat mechanisms preventing classic RL exploits (`Sleepless Zombie`, `Micro-Twitching`, `Work Abandonment`).
- Piggyback `10s practice / 20s shallow work` pulsing with habituation (`Pulse_Freshness`) and warm-up synergy.
- RimWorld-style forced mental breaks (`Minor`, `Major`, `Extreme`) calibrated from real Simple Time Tracker CSV logs.

## Module Layout

```
src/
├── sim/
│   ├── types.ts              # ActionId (9), OBS_DIM (22), PhysicsConfig, CalibratedDNA, SimState
│   ├── csvParser.ts          # RFC-4180 CSV parser, anomaly sanitizer, 5-table DNA calibrator
│   └── lifeEnv.ts            # Deterministic 15-min physics step, action mask, 22-dim encoder
├── rl/
│   ├── ppo.ts                # Pure Float32 MaskablePPO (22->48->48->9 Actor + Critic, GAE, Adam)
│   ├── trainer.worker.ts     # Non-blocking browser Web Worker PPO trainer (Warm-Start / Scratch)
│   ├── campaign.ts           # Multi-year 2,000-hour life rollout & Heroic Blitz comparator
│   └── pretrainedModels.ts   # Genuine pre-trained checkpoints (Epoch 1, Mid, Master)
├── utils/
│   └── pcPackExporter.ts     # ZIP generator bundling train_pc.bat, PyTorch train_ppo.py, life_env.py
└── components/
    ├── ColonyCanvas.tsx      # 2D HTML5 Canvas RimWorld-style colonist room & 10s/20s pulse aura
    ├── ColonyView.tsx        # Main observatory: Canvas + 24h schedule + Needs/Tanks inspector
    ├── TrainingLabView.tsx   # Live Web Worker PPO trainer, learning curves & 2,000h projection
    ├── DnaCalibrationView.tsx# CSV upload, sanitizer audit, 5 DNA charts, November hydraulics replay
    ├── CoPilotView.tsx       # Live neural advisor ("What should I do in the next 15 minutes?")
    └── PhysicsPcView.tsx     # Live physics sliders, PC .bat ZIP export, Model JSON import/export
```

## Headless Engine & Render Separation

All RL rollouts (`lifeEnv.ts` + `ppo.ts`) are strictly decoupled from React and DOM APIs:
1. **Browser Training**: Runs inside `trainer.worker.ts` using `Float32Array` matrices without blocking 60 FPS UI rendering.
2. **Node.js / Offline Training**: `scripts/train_pretrained.ts` imports the exact same `lifeEnv.ts` and `ppo.ts` modules.
3. **Local PC GPU/CPU Training**: `pcPackExporter.ts` generates a 1:1 Python/PyTorch mirror (`life_env.py` + `train_ppo.py` + `train_pc.bat`) that exports weights in the identical `chronos-ppo-v1` JSON schema for drag-and-drop import back into the web UI.

## Extending for Future AI Agents

- **Adding a new action**: Append to `ActionId` in `src/sim/types.ts`, update `NUM_ACTIONS`, `ACTION_META`, `getActionMask`, `stepEnvironment`, and mirror the branch in `life_env.py` inside `src/utils/pcPackExporter.ts`.
- **Adding an observation feature**: Increment `OBS_DIM` in `src/sim/types.ts`, update `encodeObservation` in `src/sim/lifeEnv.ts`, mirror in `life_env.py`, and re-run `scripts/train_pretrained.ts` so checkpoint input dimensions match.
- **Tuning reward weights**: Reward shaping lives exclusively in `stepEnvironment` (`src/sim/lifeEnv.ts`) and `LifeEnv.step` (`life_env.py`). Never hide physical coefficients inside UI components.
