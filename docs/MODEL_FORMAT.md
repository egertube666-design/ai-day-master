# Chronos Twin — Portable Neural Model Format (`chronos-ppo-v1`)

Both the browser TypeScript `MaskablePPOAgent` (`src/rl/ppo.ts`) and the local PC PyTorch trainer (`train_ppo.py`) read and write identical JSON weight files so models can be freely exchanged between PC GPUs, the web simulator, and chat sessions.

## Observation Vector (`OBS_DIM = 22`)

| Index | Feature | Range / Encoding |
| --- | --- | --- |
| 0 | `sin(2π * hour / 24)` | `[-1, 1]` |
| 1 | `cos(2π * hour / 24)` | `[-1, 1]` |
| 2 | `energy / 100` | `[0, 1]` |
| 3 | `dailyWill / 100` | `[0, 1]` |
| 4 | `dailyWillCap / 100` | `[0, 1]` |
| 5 | `macroWill / 100` | `[0, 1]` |
| 6 | `cnsComa` | `0` or `1` |
| 7 | `resistance / 100` | `[0, 1]` |
| 8 | `craving / 100` | `[0, 1]` |
| 9 | `habit` | `[0, 1]` |
| 10 | `burnout / 100` | `[0, 1]` |
| 11 | `pulseFreshness` | `[0.15, 1.0]` |
| 12 | `workTodayHours / workTarget / 1.5` | `[0, 1]` |
| 13 | `practiceTodayHours / 4.0 / 1.5` | `[0, 1]` |
| 14 | `choresTodayHours / choresTarget / 1.5` | `[0, 1]` |
| 15 | `sleepLastNightHours / 10.0 / 1.2` | `[0, 1]` |
| 16 | `obligationDebt / 100` | `[0, 1]` |
| 17 | `choresDebt / 100` | `[0, 1]` |
| 18 | `consecutiveSameAction / 12` | `[0, 1]` |
| 19 | `(vulnerabilityByHour[hour] - 0.5) / 1.5` | `[0, 1]` |
| 20 | `pulseWarmupTicks > 0` | `0` or `1` |
| 21 | `breakTicksRemaining > 0` | `0` or `1` |

## Network Topology

- **Actor MLP**: `Linear(22, H) -> Tanh -> Linear(H, H) -> Tanh -> Linear(H, 9)` (default `H = 48` in browser, supports `48`, `64`, `128`, or `256` from PC PyTorch).
- **Critic MLP**: `Linear(22, H) -> Tanh -> Linear(H, H) -> Tanh -> Linear(H, 1)`.
- **Weight storage order**: Row-major flat arrays matching PyTorch `nn.Linear.weight.detach().cpu().numpy().reshape(-1)` (`[out_features, in_features]`).

## JSON Schema

```json
{
  "formatVersion": "chronos-ppo-v1",
  "name": "PC Master PPO (2M steps)",
  "epoch": 500,
  "totalStepsTrained": 2000000,
  "createdAt": "2026-11-29T12:00:00.000Z",
  "obsDim": 22,
  "numActions": 9,
  "hiddenDim": 64,
  "actor": {
    "inputDim": 22,
    "hiddenDim": 64,
    "outputDim": 9,
    "w1": [...],
    "b1": [...],
    "w2": [...],
    "b2": [...],
    "wOut": [...],
    "bOut": [...]
  },
  "critic": {
    "inputDim": 22,
    "hiddenDim": 64,
    "outputDim": 1,
    "w1": [...],
    "b1": [...],
    "w2": [...],
    "b2": [...],
    "wOut": [...],
    "bOut": [...]
  },
  "metrics": {
    "meanReward": 14.5,
    "meanPracticePerDay": 2.45,
    "meanBreaksPerWeek": 0.4,
    "estDaysTo2000h": 680,
    "workCompletionRate": 0.96
  }
}
```
