# Chronos Twin — Physiological Physics Specification

## 1. Discrete Time Grid & Action Space

- **Tick resolution**: 15 minutes (`96 ticks = 24 hours`).
- **Action space (`NUM_ACTIONS = 9`)**:
  0. `SLEEP` — Restores `Energy` (with circadian alignment bonus near calibrated bedtime) and recharges `Daily_Will`.
  1. `WORK_DEEP` — `1.0x` credit toward daily work quota (default `3.0 h`). Subject to startup friction.
  2. `WORK_SHALLOW` — `0.85x` work credit with reduced resistance growth.
  3. `PRACTICE_DEEP` — Full credit toward the `2,000 h` mastery target; fastest `Habit` growth; high initial willpower cost.
  4. `PULSE_WORK` — **10s practice / 20s shallow work piggyback**: `0.75x` work + `0.33x` practice at `0.25x` willpower cost, modulated by `Pulse_Freshness`. Grants a 45-minute warm-up window reducing `PRACTICE_DEEP` entry friction by `30%`.
  5. `PULSE_CHORES` — Light `10s/20s` awareness pulses during cooking, groceries, eating, and dishes (`0.90x` chores + `0.22x` practice). Acts as a zero-overdraft streak saver during low-tank days.
  6. `CHORES` — Satisfies unavoidable daily maintenance (`~1.65–1.72 h/day` calibrated from well-logged CSV days: cooking, eating, groceries, dishes, hygiene), capped at max 1h continuous block so meals spread naturally across the day.
  7. `CLEAN_REST` — Walk, tea, massage, quiet rest. Clears `Resistance` and `Craving`, slowly heals `Macro_Will` and `Burnout`, and restores `Pulse_Freshness`. Gives only tiny `Daily_Will` relief (capped at 30% of daily ceiling) so the daily willpower tank remains a finite budget reset primarily by sleep.
  8. `CHEAP_DOPAMINE` — YouTube / gaming. Zero willpower recovery; triggers the **First Chip Effect** (`+35 Craving` spike), reinforces persistent `Dopamine_Habit` on heavy binges, and risks spiraling into a forced binge.

## 2. Dual Willpower Tank Hydraulics & YouTube Addiction Detox (`OBS_DIM = 23`)

Calibrated against the user's real 28-day November AI Commissar series (`34.82 h` across `02.11–29.11`, starting from a `100%` motivation tank) and Simple Time Tracker logs (`5.69 h/day` baseline `CHEAP_DOPAMINE` -> `initialDopamineHabit = 0.88`):

1. **Persistent YouTube / Cheap Dopamine Habit (`Dopamine_Habit`, `0..1`)**:
   - Starts high (`~0.88` from CSV) alongside weak practice habit (`0.08`).
   - Suppresses morning `Daily_Will` ceiling (`-11 * dopamineHabit`), raises morning craving floor (`+28 * dopamineHabit`), adds background withdrawal craving while awake, and inflates `PRACTICE_DEEP` willpower cost & resistance by up to `+55%`.
   - **Detox dynamics**: Clean zero-YouTube days decay `Dopamine_Habit` by `-0.024/day` (~35 clean days to drop from `88% -> <5%`); heavy YouTube binges (`> 0.75 h/day`) reinforce it back upward.
   - This forces the RL agent to "win with weak cards" first: close `3.0 h` work, protect the `100%` Macro tank, detox YouTube, and only ramp up deep practice once `Dopamine_Habit` drops and `Habit` grows.
2. **Daily Tank (`Daily_Will`, `0..W_max`)**:
   - Morning ceiling: `W_max = (baseWillpowerCap - 11 * dopamineHabit + habit * habitWillpowerBonus) * sleepFactor * burnoutFactor * comaFactor`.
   - At Day 1 (`Habit = 0.08`, `Dopamine_Habit = 0.88`), `W_max ≈ 30`, safely supporting `3.0 h` work + modest starter practice (`~0.8–1.5 h/day`) without overdraft.
3. **Monthly CNS Reserve (`Macro_Will`, `0..100`, starts at `100%`)**:
   - Untouched while `Daily_Will > 0`.
   - **Credit Valve (Overdraft)**: Every unit of willpower cost spent when `Daily_Will == 0` draws from `Macro_Will` at `overdraftMultiplier` (`2.2x`). Attempting a 3-day `4–5 h` blitz on Day 1 drains `Macro_Will` from `100%` below `20%`.
   - **CNS Coma Hysteresis**: If `Macro_Will < 20%`, `cnsComa = true`, cutting morning `W_max` to `28%`. Coma persists until calm rest and zero-overdraft nights raise `Macro_Will >= 45%`.

## 3. Anti-Cheat Locks Against RL Exploits

| Exploit | Physical Countermeasure |
| --- | --- |
| **Sleepless Zombie** (3h sleep, 16h practice) | Sleep `< 5.0 h` crushes assimilation (`Focus_Eff → 0.25x`), cuts morning `W_max`, and multiplies resistance buildup by `2.1x`. Healthy sleep window aligns to CSV baseline (`~8.0–9.5 h`). |
| **Micro-Twitching** (15m practice / 15m rest loop) | First 15-min slot of `WORK_DEEP` or `PRACTICE_DEEP` suffers `Startup Friction` (`0.65x`); flow peak (`1.15x`) unlocks on consecutive slots 2–4. |
| **Infinite Rest-Willpower Loop** | `CLEAN_REST` clears resistance/craving but caps `Daily_Will` recovery at `30%` of ceiling (`+0.45/tick`), preventing infinite Day-1 practice grinding. |
| **Work Abandonment** (skipping 3h paid work) | Daily work deficit accumulates `Obligation_Debt`, which blocks `CLEAN_REST` recovery (`0.45x`) and throttles practice credit above debt `55%`. |
| **Strict Work Quota Cap** (inventing >3h work for cheap pulse) | Once `workTodayHours >= dailyWorkTargetHours` (default `3.0 h`), all work actions (`WORK_DEEP`, `WORK_SHALLOW`, `PULSE_WORK`) are strictly masked off for the remainder of the day, and work credit is clamped to remaining quota. |
| **Infinite 10s/20s Banner Spam** | Continuous pulsing decays `Pulse_Freshness` (`1.0 → 0.15`), forcing wave-like alternation (`45–60 min pulse -> off -> pulse`). |

## 4. Forced Mental Breaks (RimWorld Mechanic)

Mental stability is computed every demanding tick:
`stability = clamp(50 + 0.82 * dailyWill + 0.16 * macroWill - (0.58 * resistance + 0.48 * craving + 0.22 * burnout), 0, 100)`

- **Minor Break (`stability < 42`)**: 2–4 ticks (`30–60 min`) forced distraction.
- **Major Break (`stability < 25`)**: 5–16 ticks (`1.25–4.0 h`) YouTube/Games binge sampled from the user's time-of-day CSV binge profile.
- **Extreme Break (`burnout >= 72` & `obligationDebt >= 45`)**: Rest of the day locked exclusively to `CLEAN_REST`, `CHORES`, or `SLEEP`.

## 5. CSV Sanitization Rules

When calibrating from Simple Time Tracker (`stt_records_*.csv`):
- **Micro-glitches**: Entries `< 2 min` (accidental taps) are removed.
- **Retroactive bulk practice**: Single `PRACTICE` entries `> 8 hours` (e.g., `43.8 h` back-logged meditation) are excluded from session dynamics and Markov transitions, while reported separately in the Data Hygiene summary.
- **Forgotten stop-timers**: `SLEEP > 16 h` (e.g., `34 h`), `CLEAN_REST/Walk > 6 h`, `CHORES > 6 h`, `WORK > 14 h`, and `CHEAP_DOPAMINE > 16 h` are filtered out.
- **Simultaneous overlaps**: Overlapping `PRACTICE` + `WORK_SHALLOW`/`CHORES` intervals are preserved and counted to quantify natural piggyback multitasking.
