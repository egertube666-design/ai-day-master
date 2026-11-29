# Chronos Twin — Physiological Physics Specification

## 1. Discrete Time Grid & Action Space

- **Tick resolution**: 15 minutes (`96 ticks = 24 hours`).
- **Action space (`NUM_ACTIONS = 9`)**:
  0. `SLEEP` — Restores `Energy` (circadian alignment bonus near calibrated bedtime), resets acute sadness/anger back toward emotional baseline, and recharges `Daily_Will` strictly once per 24h overnight (capped at `9.5 h/day` to block polyphasic nap farming).
  1. `WORK_DEEP` — `1.0x` credit toward strict daily work quota (`3.0 h`). Subject to startup friction.
  2. `WORK_SHALLOW` — `0.85x` work credit with reduced resistance growth.
  3. `PRACTICE_DEEP` — Full credit toward the `2,000 h` mastery target; fastest `Habit` growth; high initial willpower cost.
  4. `PULSE_WORK` — **10s practice / 20s shallow work piggyback**: `0.75x` work + `0.33x` practice at `0.25x` willpower cost, modulated by `Pulse_Freshness`. Grants a 45-minute warm-up window reducing `PRACTICE_DEEP` entry friction by `30%`. Strictly masked once `workTodayHours >= 3.0 h`.
  5. `PULSE_CHORES` — Light `10s/20s` awareness pulses during cooking, groceries, eating, and dishes (`0.90x` chores + `0.22x` practice). Acts as a zero-overdraft streak saver during low-tank days.
  6. `CHORES` — Satisfies unavoidable daily maintenance (`~1.65–1.72 h/day` calibrated from well-logged CSV days: cooking, eating, groceries, dishes, hygiene), capped at max 1h continuous block so meals spread naturally across the day.
  7. `CLEAN_REST` — Walk, tea, massage, quiet rest. Clears `Resistance` and `Craving`, calms low mood, slowly heals `Macro_Will` and `Burnout`, and restores `Pulse_Freshness`. Gives only tiny `Daily_Will` relief (capped at 30% of daily ceiling).
  8. `CHEAP_DOPAMINE` — YouTube / gaming. Zero willpower recovery; triggers the **First Chip Effect** (`+35 Craving` spike), emotional hangover (`-1.2 mood/tick`), reinforces persistent `Dopamine_Habit` on heavy binges, and risks spiraling into a forced binge.

## 2. Dual Willpower Tanks, Real Nov-29 CNS Coma & YouTube Detox (`OBS_DIM = 26`)

Calibrated against the user's real 28-day November AI Commissar series (`34.82 h` across `02.11–29.11`) and Simple Time Tracker logs (`5.69 h/day` baseline `CHEAP_DOPAMINE` -> `initialDopamineHabit = 0.88`):

1. **Real Current Day-1 Starting Condition (Nov 29)**:
   - After the Nov 10–12 heroic blitz, the user's monthly CNS reserve is currently depleted near zero (`Macro_Will = 12%`, `cnsComa = true`, `Burnout = 42%`, `Habit = 8%`, `Dopamine_Habit = 88%`).
2. **Macro-Coupled Morning Daily Tank (`Daily_Will`, `0..W_max`)**:
   - Directly reflects the body's felt operational willpower ("how much I can handle today without nausea").
   - Morning ceiling scales continuously with `Macro_Will`:
     `macroFactor = cnsComa ? clamp(0.28 + 0.40 * (macroWill/100), 0.28, 0.48) : clamp(0.36 + 0.64 * (macroWill/100), 0.36, 1.0)`
   - While `Macro_Will = 12%` (CNS Coma), morning `Daily_Will` refills to only **~30% of a normal rested morning tank**, not 100%. As `Macro_Will` recovers (`12% -> 45% -> 100%`) and YouTube detoxes, morning capacity expands smoothly.
3. **Monthly CNS Reserve (`Macro_Will`, `0..100`) & Hysteresis**:
   - **Credit Valve (Overdraft)**: Spending willpower when `Daily_Will == 0` draws from `Macro_Will` at `overdraftMultiplier` (`2.2x`).
   - **CNS Coma Hysteresis**: Enters below `20%`; persists until calm zero-overdraft nights and clean rest raise `Macro_Will >= 45%`.
4. **Persistent YouTube / Cheap Dopamine Habit (`Dopamine_Habit`, `0..1`)**:
   - Suppresses morning `Daily_Will` (`-11 * dopamineHabit`), elevates morning craving floor (`+28 * dopamineHabit`), adds waking withdrawal craving, and inflates `PRACTICE_DEEP` willpower cost & resistance by up to `+55%`.
   - Clean zero-YouTube days decay `Dopamine_Habit` by `-0.024/day` (~35 clean days from `88% -> <5%`); heavy binges (`> 0.75 h/day`) reinforce it back upward.

## 3. Biological Satiety, Delayed Digestion & Hard CSV Sleep Rails (`obs[24]`, `obs[25]`)

Derived directly from the user's real Simple Time Tracker CSV (`medianMealGapHours = 4.47 h`, `medianWakeToFirstMealHours = 1.59 h`, `avgSleepHours = 9.0–9.1 h`, `medianAwakeSpanHours = 14.2 h`):

- **Satiety / Hunger Scale (`satiety`, `0..100`, `obs[24]`)**:
  - Decays continuously while awake at `46 / (medianMealGapHours * 4)` per 15-min tick (`~2.57%/tick` for `4.47 h` inter-meal cycle) and slowly during sleep (`0.55%/tick`).
  - **Hard Eating Lock (`satiety > 50%`)**: `CHORES` and `PULSE_CHORES` are strictly masked whenever `satiety > 50%` (except finishing an active 30–45m meal up to `82%`). This prevents front-loading all daily meals into a single morning block and enforces 2–3 naturally spaced meals across the day.
  - **Delayed Post-Meal Energy Restoration**: Eating adds `+28%` satiety per 15-min tick and queues `+7.5` energy into `digestionEnergyBuffer` (`0..24`) with a 1-tick (`15 min`) onset delay (`digestionDelayTicks = 1`). Digestion then smoothly releases `+3.0 energy/tick` over the following `30–75 min` (never an instant energy potion).
  - **Hunger & Starvation Penalty**: Below `20%` satiety, focus efficiency drops (`0.70..1.0x`), resistance rises (`+1.2/tick`), and mood dips. At `<= 8%` satiety, heavy work and practice actions are masked until fed.
- **Hard Biological Sleep Rails (`hoursAwake`, `obs[25]`)**:
  - **Monolithic Sleep Inertia**: Once asleep (`sleepCurrentBlockHours > 0`), the agent is locked to `SLEEP` until completing the core biological block (`targetSleep - 1.25 h`, ~`7.75 h`), preventing micro-nap exploits.
  - **Sleep Window & Awake Ceiling**: Cannot randomly sleep mid-day when wide awake (`hoursAwake < awakeNorm - 3.2 h` and `energy > 34`); forced into `SLEEP` once `hoursAwake >= awakeNorm + 3.3 h` (~`17.5 h`) or `energy <= 6%`; capped at `targetSleep + 1.0 h` (~`10.0 h`).

## 4. Emotional State Scale (`Mood`, `0..100`, `obs[23]`)

- **Sad-neutral baseline**: Default mood sits at `~34–42%` (`computeBaselineMood = clamp(40 + habit*16 - dopamineHabit*8 - (cnsComa ? 6 : 0), 26, 62)`).
- **Acute anger / deep sadness dips (`Mood < 30%`)**: Stress and burnout can trigger sudden emotional dips. Below `30%`, `PRACTICE_DEEP` focus efficiency drops to `0.42..1.0x`, willpower cost & resistance rise up to `+70%`, and mental stability suffers an extra penalty — teaching the RL agent to reset bad mood via **SLEEP** or gentle `CLEAN_REST` rather than forcing practice.
- **Mastery-gated Ecstasy ceiling**: `computeMoodCeiling = clamp(56 + habit*24 + (totalPracticeHours/goalHours)*20 - dopamineHabit*12, 42, 100)`. Ecstasy (`90–100%`) is unreachable on Day 1 (`ceiling ~47%`) and unlocks gradually only after YouTube detox and approaching `2,000 h` of ingrained practice.

## 5. Ecological Momentary Assessment (EMA) Protocol (`data/experiments/`)

- **Scientific Rating Scale**: **Borg CR10 / 0–10 Numeric Rating Scale (NRS)** in `0.5`-step increments (21 discrete levels) with explicit verbal anchors (`0` to `10`), mapping cleanly `x10` onto internal `0..100` simulation states.
- **Optional Macro Reserve**: Because operational daily willpower is felt directly while macro CNS reserve is hard to sense subjectively, `macroWillBorg` is optional (`"Hard to feel — simulator auto-estimate"` by default).
- **Project-Folder Persistence**: 15-minute check-ins and 2–5h daily calibration quests persist directly to `data/experiments/checkins.jsonl`, `data/experiments/sessions/<id>.json`, and `data/experiments/daily_quests_progress.json`.

## 6. Anti-Cheat Locks Against RL Exploits

| Exploit | Physical Countermeasure |
| --- | --- |
| **Sleepless Zombie** | Sleep `< 5.0 h` crushes assimilation (`0.25x`), cuts morning `W_max`, and multiplies resistance buildup by `2.1x`; hard `hoursAwake` ceiling forces sleep past `~17.5 h`. |
| **Polyphasic Nap Farming** | `SLEEP` grants zero per-tick `Daily_Will`, enforces monolithic sleep inertia (`>= 7.75 h`), blocks waking naps before `~11 h` awake, and refills `Daily_Will` strictly once per 24h overnight. |
| **Morning Meal Binge-Stacking** | Eating (`CHORES` / `PULSE_CHORES`) is strictly masked when `satiety > 50%`, and post-meal energy restores gradually `15–75 min` after eating via `digestionEnergyBuffer`. |
| **Micro-Twitching** | First 15-min slot of `WORK_DEEP` / `PRACTICE_DEEP` has `0.65x` startup friction; flow peak (`1.15x`) unlocks on slots 2–4. |
| **Strict 3.0 h Work Cap** | All work actions (`WORK_DEEP`, `WORK_SHALLOW`, `PULSE_WORK`) are strictly masked once `workTodayHours >= 3.0 h`. |
| **Infinite Rest-Willpower Loop** | `CLEAN_REST` caps `Daily_Will` relief at `30%` of ceiling (`+0.45/tick`). |
| **Infinite 10s/20s Banner Spam** | Continuous pulsing decays `Pulse_Freshness` (`1.0 → 0.15`), forcing wave alternation. |
