import {
  ActionId,
  CalibratedDNA,
  PhysicsConfig,
  SerializedModel,
  SimState,
  TICKS_PER_DAY,
} from '../sim/types';
import { createInitialState, createRng, stepEnvironment } from '../sim/lifeEnv';
import { MaskablePPOAgent, selectHeroicBlitzAction } from './ppo';

export interface CampaignDaySample {
  day: number;
  totalPracticeHours: number;
  practiceDayHours: number;
  workDayHours: number;
  macroWill: number;
  habit: number;
  dopamineHabit: number;
  mood: number;
  cnsComa: boolean;
  breaks: number;
}

export interface CampaignSummary {
  label: string;
  goalHours: number;
  reachedGoal: boolean;
  daysToGoal: number;
  finalPracticeHours: number;
  avgPracticePerDay: number;
  month1PracticePerDay: number;
  detoxedPracticePerDay: number;
  workCompletionRate: number;
  totalBreaks: number;
  comaDays: number;
  comaExitDay: number | null;
  finalHabit: number;
  finalDopamineHabit: number;
  finalMood: number;
  detoxCompleteDay: number | null;
  samples: CampaignDaySample[];
}

/**
 * Runs a full multi-month / multi-year virtual life campaign (up to maxDays or until goalHours)
 * starting from the user's real Nov-29 depleted CNS Coma state (macroWill=12%, YouTube=88%, morning small tank ~30%).
 */
export function runLifeCampaign(
  policy: { type: 'ppo'; model: SerializedModel; deterministic?: boolean } | { type: 'heroic' },
  config: PhysicsConfig,
  dna: CalibratedDNA,
  options?: {
    maxDays?: number;
    seed?: number;
    sampleEveryDays?: number;
    initialMacroWill?: number;
    startHour?: number;
    initialSleepDebtHours?: number;
  }
): CampaignSummary {
  const maxDays = options?.maxDays ?? 730; // up to 2 years
  const sampleEveryDays = options?.sampleEveryDays ?? 10;
  const rng = createRng(options?.seed ?? 1337);
  const agent = policy.type === 'ppo' ? MaskablePPOAgent.fromSerializedModel(policy.model) : null;
  const defaultWakeHour = ((dna.preferredSleepStartHour + dna.avgSleepHours) % 24 + 24) % 24;

  let state: SimState = createInitialState(config, {
    initialHabit: 0.08,
    initialDopamineHabit: dna.initialDopamineHabit,
    initialMacroWill: options?.initialMacroWill ?? 12,
    initialPracticeHours: 34.82,
    initialSleepDebtHours: options?.initialSleepDebtHours ?? 0,
    startHour: options?.startHour ?? defaultWakeHour,
  });

  const samples: CampaignDaySample[] = [];
  let workDaysHit = 0;
  let comaDays = 0;
  let comaExitDay: number | null = state.cnsComa ? null : 0;
  let reachedGoal = false;
  let daysElapsed = 0;
  let month1Practice = 0;
  let month1Days = 0;
  let laterPractice = 0;
  let laterDays = 0;
  let detoxCompleteDay: number | null = null;

  for (let d = 1; d <= maxDays; d++) {
    let dayPractice = 0;
    let dayWork = 0;
    let dayBreaks = 0;

    for (let t = 0; t < TICKS_PER_DAY; t++) {
      let action: ActionId;
      if (agent) {
        const res = agent.evaluate(state, config, dna, rng, policy.type === 'ppo' ? (policy.deterministic ?? false) : false);
        action = res.action;
      } else {
        action = selectHeroicBlitzAction(state, config, dna);
      }
      const step = stepEnvironment(state, action, config, dna, rng);
      dayPractice += step.practiceGained;
      dayWork += step.workGained;
      if (step.breakTriggered !== 'NONE') dayBreaks++;
      state = step.state;
      if (step.done) {
        reachedGoal = true;
        break;
      }
    }

    daysElapsed = d;
    if (d <= 30) {
      month1Practice += dayPractice;
      month1Days++;
    } else {
      laterPractice += dayPractice;
      laterDays++;
    }
    if (detoxCompleteDay === null && state.dopamineHabit <= 0.15) {
      detoxCompleteDay = d;
    }
    if (comaExitDay === null && !state.cnsComa) {
      comaExitDay = d;
    }
    if (dayWork >= config.dailyWorkTargetHours * 0.88) workDaysHit++;
    if (state.cnsComa) comaDays++;

    if (d === 1 || d % sampleEveryDays === 0 || reachedGoal || d === maxDays) {
      samples.push({
        day: d,
        totalPracticeHours: Number(state.totalPracticeHours.toFixed(1)),
        practiceDayHours: Number(dayPractice.toFixed(2)),
        workDayHours: Number(dayWork.toFixed(2)),
        macroWill: Number(state.macroWill.toFixed(1)),
        habit: Number(state.habit.toFixed(3)),
        dopamineHabit: Number(state.dopamineHabit.toFixed(3)),
        mood: Number(state.mood.toFixed(1)),
        cnsComa: state.cnsComa,
        breaks: dayBreaks,
      });
    }

    if (reachedGoal) break;
  }

  const gainedHours = Math.max(0, state.totalPracticeHours - 34.82);
  const avgPracticePerDay = gainedHours / Math.max(1, daysElapsed);
  const month1PracticePerDay = month1Practice / Math.max(1, month1Days);
  const detoxedPracticePerDay = laterDays > 0 ? laterPractice / laterDays : avgPracticePerDay;
  // Project remaining hours using the post-detox pace if detox succeeded, otherwise overall average
  const remainingHours = Math.max(0, config.goalHours - state.totalPracticeHours);
  const steadyRate = laterDays >= 30 ? detoxedPracticePerDay : avgPracticePerDay;
  const projectedDays = reachedGoal
    ? daysElapsed
    : steadyRate > 0.1
      ? Math.round(daysElapsed + remainingHours / steadyRate)
      : 3650;

  return {
    label: policy.type === 'ppo' ? policy.model.name : 'Героический штурм 4ч',
    goalHours: config.goalHours,
    reachedGoal,
    daysToGoal: projectedDays,
    finalPracticeHours: Number(state.totalPracticeHours.toFixed(1)),
    avgPracticePerDay: Number(avgPracticePerDay.toFixed(2)),
    month1PracticePerDay: Number(month1PracticePerDay.toFixed(2)),
    detoxedPracticePerDay: Number(detoxedPracticePerDay.toFixed(2)),
    workCompletionRate: Number((workDaysHit / Math.max(1, daysElapsed)).toFixed(2)),
    totalBreaks: state.totalBreaks,
    comaDays,
    comaExitDay,
    finalHabit: Number(state.habit.toFixed(2)),
    finalDopamineHabit: Number(state.dopamineHabit.toFixed(2)),
    finalMood: Number(state.mood.toFixed(1)),
    detoxCompleteDay,
    samples,
  };
}
