# Chronos Twin — Local PC Training Guide

This guide documents how to run high-throughput **MaskablePPO** neural training locally on a desktop CPU or GPU and transfer trained weights seamlessly between Python (PyTorch) and the Chronos Twin web simulator.

## 1. Exporting the Self-Contained PC Trainer Pack

From the web application, navigate to **Физика и ПК** and click **Скачать пакет для ПК (.zip + .bat)**.

The generated archive (`chronos-twin-pc-trainer.zip`) contains:

- `train_pc.bat` — Windows one-click launcher (creates `.venv`, installs PyTorch + NumPy, prompts for training budget).
- `train_pc.sh` — Linux / macOS launcher.
- `life_env.py` — 1:1 Python mirror of `src/sim/lifeEnv.ts` (dual willpower tanks, CNS Coma hysteresis, 10s/20s pulse piggyback, cognitive saturation, RimWorld mental breaks, chores, and 22-dim observation space).
- `train_ppo.py` — Vectorized PyTorch MaskablePPO Actor-Critic trainer.
- `physics_config.json` — Snapshot of your active `PhysicsConfig` sliders.
- `calibrated_dna.json` — Snapshot of your sanitized Simple Time Tracker behavioral DNA.
- `current_browser_model.json` — Active browser model weights (usable as a warm-start checkpoint).
- `README.md` — Quick-start usage reference.

## 2. Running Locally

### Windows
1. Extract the ZIP archive to a local directory (e.g., `C:\ChronosTwinTrainer`).
2. Double-click `train_pc.bat`.
3. Choose a preset:
   - `[1]` Fast (`500,000` steps ≈ 14 virtual years)
   - `[2]` Standard (`2,000,000` steps ≈ 57 virtual years)
   - `[3]` Deep Mastery (`8,000,000` steps ≈ 228 virtual years, `128x128` hidden MLP)

### Linux / macOS
```bash
chmod +x train_pc.sh
./train_pc.sh 2000000 64
```

### Custom CLI Flags & Warm-Start Fine-Tuning
```bash
python train_ppo.py \
  --config physics_config.json \
  --dna calibrated_dna.json \
  --warm-start current_browser_model.json \
  --steps 1000000 \
  --envs 32 \
  --hidden 48 \
  --out trained_policy.json
```

> **Note on hidden width**: When using `--warm-start`, `--hidden` must match `hiddenDim` inside the checkpoint file (`48` for browser checkpoints, `64` or `128` for PC checkpoints).

## 3. Importing Weights Back into the Web App

1. Open Chronos Twin → **Физика и ПК**.
2. Click **Импорт модели (.json)** and select `trained_policy.json`.
3. `validateSerializedModel()` checks `obsDim === 22`, `numActions === 9`, matching layer tensor lengths, and absence of `NaN`/`Infinity`.
4. Once validated, the imported neural policy immediately becomes active across **Колония** (`Твоя PPO`), **Обучение ИИ**, and **Штурман**.
