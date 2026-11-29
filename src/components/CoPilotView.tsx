import React, { useMemo, useState } from 'react';
import { Compass, AlertTriangle, Sparkles, Clock } from 'lucide-react';
import {
  ACTION_META,
  ActionId,
  CalibratedDNA,
  NUM_ACTIONS,
  PhysicsConfig,
  SerializedModel,
  SimState,
  TICKS_PER_DAY,
} from '../sim/types';
import {
  computeDailyWillCap,
  computeRestedDailyWillCap,
  computeStability,
  createInitialState,
  createRng,
  stepEnvironment,
} from '../sim/lifeEnv';
import { describeMoodFrom100 } from '../sim/experiments';
import { MaskablePPOAgent } from '../rl/ppo';

interface CoPilotViewProps {
  activeModel: SerializedModel;
  config: PhysicsConfig;
  dna: CalibratedDNA;
}

interface PresetScenario {
  id: string;
  label: string;
  hour: number;
  sleepHours: number;
  energy: number;
  dailyWill: number;
  macroWill: number;
  cnsComa: boolean;
  resistance: number;
  craving: number;
  mood: number;
  habit: number;
  dopamineHabit: number;
  workDone: number;
  choresDone: number;
  practiceDone: number;
  justExitedYoutube: boolean;
}

const QUICK_SCENARIOS: PresetScenario[] = [
  {
    id: 'now_coma_nov29',
    label: 'Сейчас · Кома ЦНС 12% + YouTube 88%',
    hour: 11,
    sleepHours: 8.5,
    energy: 74,
    dailyWill: 10,
    macroWill: 12,
    cnsComa: true,
    resistance: 18,
    craving: 36,
    mood: 35,
    habit: 0.08,
    dopamineHabit: 0.88,
    workDone: 0,
    choresDone: 0.5,
    practiceDone: 0,
    justExitedYoutube: false,
  },
  {
    id: 'angry_sad',
    label: 'Злость / сильная грусть — что делать?',
    hour: 21,
    sleepHours: 7.0,
    energy: 36,
    dailyWill: 6,
    macroWill: 34,
    cnsComa: true,
    resistance: 58,
    craving: 60,
    mood: 12,
    habit: 0.12,
    dopamineHabit: 0.72,
    workDone: 2.0,
    choresDone: 1.0,
    practiceDone: 0.25,
    justExitedYoutube: false,
  },
  {
    id: 'after_youtube',
    label: 'Только вышел из YouTube',
    hour: 17,
    sleepHours: 8.0,
    energy: 58,
    dailyWill: 10,
    macroWill: 48,
    cnsComa: false,
    resistance: 52,
    craving: 72,
    mood: 28,
    habit: 0.14,
    dopamineHabit: 0.82,
    workDone: 1.5,
    choresDone: 1.0,
    practiceDone: 0.25,
    justExitedYoutube: true,
  },
  {
    id: 'detoxed_master',
    label: 'После детокса (YouTube 5%)',
    hour: 12,
    sleepHours: 8.5,
    energy: 84,
    dailyWill: 58,
    macroWill: 92,
    cnsComa: false,
    resistance: 14,
    craving: 10,
    mood: 68,
    habit: 0.65,
    dopamineHabit: 0.05,
    workDone: 1.0,
    choresDone: 0.5,
    practiceDone: 0.5,
    justExitedYoutube: false,
  },
];

function formatHourTick(tick: number): string {
  const norm = ((tick % TICKS_PER_DAY) + TICKS_PER_DAY) % TICKS_PER_DAY;
  const h = Math.floor(norm / 4);
  const m = (norm % 4) * 15;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export const CoPilotView: React.FC<CoPilotViewProps> = ({ activeModel, config, dna }) => {
  const [hour, setHour] = useState(11);
  const [sleepHours, setSleepHours] = useState(8.5);
  const [energy, setEnergy] = useState(74);
  const [satiety, setSatiety] = useState(55);
  const [dailyWill, setDailyWill] = useState(10);
  const [macroWill, setMacroWill] = useState(12);
  const [cnsComa, setCnsComa] = useState(true);
  const [resistance, setResistance] = useState(18);
  const [craving, setCraving] = useState(36);
  const [mood, setMood] = useState(35);
  const [habit, setHabit] = useState(0.08);
  const [dopamineHabit, setDopamineHabit] = useState(dna.initialDopamineHabit);
  const [workDone, setWorkDone] = useState(0);
  const [choresDone, setChoresDone] = useState(0.5);
  const [practiceDone, setPracticeDone] = useState(0);
  const [justExitedYoutube, setJustExitedYoutube] = useState(false);

  const applyPreset = (p: PresetScenario) => {
    setHour(p.hour);
    setSleepHours(p.sleepHours);
    setEnergy(p.energy);
    setDailyWill(p.dailyWill);
    setMacroWill(p.macroWill);
    setCnsComa(p.cnsComa);
    setResistance(p.resistance);
    setCraving(p.craving);
    setMood(p.mood);
    setHabit(p.habit);
    setDopamineHabit(p.dopamineHabit);
    setWorkDone(p.workDone);
    setChoresDone(p.choresDone);
    setPracticeDone(p.practiceDone);
    setJustExitedYoutube(p.justExitedYoutube);
  };

  const agent = useMemo(() => MaskablePPOAgent.fromSerializedModel(activeModel), [activeModel]);

  const probeState: SimState = useMemo(() => {
    const estWakeHour = ((dna.preferredSleepStartHour + Math.round(dna.avgSleepHours)) % 24 + 24) % 24;
    const estHoursAwake = ((hour - estWakeHour) % 24 + 24) % 24;
    const s = createInitialState(config, {
      initialHabit: habit,
      initialDopamineHabit: dopamineHabit,
      initialMacroWill: macroWill,
      initialMood: mood,
      initialSatiety: satiety,
      initialHoursAwake: Math.min(20, estHoursAwake),
      startHour: hour,
    });
    s.sleepLastNightHours = sleepHours;
    s.energy = energy;
    s.satiety = satiety;
    s.macroWill = macroWill;
    s.cnsComa = cnsComa || macroWill < config.comaEnterThreshold;
    s.dailyWillCap = computeDailyWillCap(
      s.habit,
      s.cnsComa,
      s.sleepLastNightHours,
      s.burnout,
      config,
      s.dopamineHabit,
      s.macroWill
    );
    s.dailyWill = Math.min(dailyWill, s.dailyWillCap);
    s.resistance = resistance;
    s.craving = craving;
    s.mood = mood;
    s.workTodayHours = workDone;
    s.choresTodayHours = choresDone;
    s.practiceTodayHours = practiceDone;
    s.lastAction = justExitedYoutube ? ActionId.CHEAP_DOPAMINE : ActionId.CLEAN_REST;
    s.obligationDebt = Math.max(0, (config.dailyWorkTargetHours - workDone) * 14);
    return s;
  }, [
    config,
    dna.preferredSleepStartHour,
    dna.avgSleepHours,
    hour,
    sleepHours,
    energy,
    satiety,
    dailyWill,
    macroWill,
    cnsComa,
    resistance,
    craving,
    mood,
    habit,
    dopamineHabit,
    workDone,
    choresDone,
    practiceDone,
    justExitedYoutube,
  ]);

  const restedMorningCap = useMemo(
    () => computeRestedDailyWillCap(habit, config, dopamineHabit),
    [habit, config, dopamineHabit]
  );
  const moodInfo = useMemo(() => describeMoodFrom100(mood), [mood]);

  const evalResult = useMemo(() => {
    const rng = createRng(777);
    return agent.evaluate(probeState, config, dna, rng, true);
  }, [agent, probeState, config, dna]);

  const stabilityInfo = useMemo(() => computeStability(probeState), [probeState]);

  // 6-hour lookahead (24 x 15-min ticks) using greedy neural rollouts
  const lookahead = useMemo(() => {
    const rng = createRng(2026);
    let cur = probeState;
    const plan: { tick: number; time: string; action: ActionId; broke: boolean }[] = [];
    for (let i = 0; i < 24; i++) {
      const ev = agent.evaluate(cur, config, dna, rng, true);
      const step = stepEnvironment(cur, ev.action, config, dna, rng);
      plan.push({
        tick: cur.tickInDay,
        time: formatHourTick(cur.tickInDay),
        action: step.effectiveAction,
        broke: step.breakTriggered !== 'NONE',
      });
      cur = step.state;
    }
    // Group consecutive identical actions into readable blocks
    const blocks: { startTime: string; endTime: string; minutes: number; action: ActionId; hasBreak: boolean }[] = [];
    for (const slot of plan) {
      const last = blocks[blocks.length - 1];
      if (last && last.action === slot.action && last.hasBreak === slot.broke) {
        last.minutes += 15;
        last.endTime = formatHourTick(slot.tick + 1);
      } else {
        blocks.push({
          startTime: slot.time,
          endTime: formatHourTick(slot.tick + 1),
          minutes: 15,
          action: slot.action,
          hasBreak: slot.broke,
        });
      }
    }
    return { plan, blocks, endState: cur };
  }, [agent, probeState, config, dna]);

  const rankedActions = useMemo(() => {
    return Array.from({ length: NUM_ACTIONS }, (_, id) => ({
      id: id as ActionId,
      prob: evalResult.probs[id] ?? 0,
      allowed: evalResult.mask[id] ?? false,
    })).sort((a, b) => b.prob - a.prob);
  }, [evalResult]);

  const bestMeta = ACTION_META[evalResult.action];
  const vulnNow = dna.vulnerabilityByHour[hour % 24] ?? 1.0;

  const rationale = useMemo(() => {
    if (probeState.mood < 25) {
      return 'Острая грусть или злость (<2.5/10 по Borg): практика сейчас теряет до 58% КПД и стоит на +70% дороже по воле. Лучший сброс — сон или чистый отдых без экрана.';
    }
    if (probeState.cnsComa) {
      return 'Большой бак ЦНС в коме (<20%), поэтому утренний малый бак заряжается лишь на ~30%. Нейросеть избегает героических штурмов, бережёт волю и копит восстановление до порога выхода 45%.';
    }
    if (evalResult.action === ActionId.PULSE_WORK || evalResult.action === ActionId.PULSE_CHORES) {
      return 'Оптимальный «дешёвый» вход: пульс 10с/20с даёт двойной прогресс при 25% трате воли и вешает скидку −30% трения на следующую чистую практику.';
    }
    if (evalResult.action === ActionId.CLEAN_REST) {
      return 'Устойчивость близка к зоне срыва или сопротивление высоко. 15–30 минут чистого отдыха без экрана дешевле, чем 2-часовой откат в YouTube.';
    }
    if (evalResult.action === ActionId.PRACTICE_DEEP) {
      return 'Запас суточной воли и текущая устойчивость позволяют взять чистый слот практики с максимальной отдачей в цель 2 000 ч.';
    }
    if (evalResult.action === ActionId.WORK_DEEP || evalResult.action === ActionId.WORK_SHALLOW) {
      return 'Приоритет — закрыть дневную квоту работы (3ч), чтобы не разгонять долг тревоги, который душит восстановление на отдыхе.';
    }
    if (evalResult.action === ActionId.CHORES) {
      return 'Быт и еда снимают фоновое сопротивление и закрывают обязательную дневную квоту без просадки суточного бака воли.';
    }
    if (evalResult.action === ActionId.SLEEP) {
      return 'Бодрость критически просела или нужно сбросить эмоциональный спад. Продолжение в режиме «зомби» уронит КПД до 30% и гарантирует срыв.';
    }
    return bestMeta.descriptionRu;
  }, [probeState.mood, probeState.cnsComa, evalResult.action, bestMeta.descriptionRu]);

  return (
    <div className="space-y-5">
      {/* Header & Quick Real-Life Situation Presets */}
      <section className="bg-[#131A26] border border-[#232E42] rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-xl font-bold text-[#F8FAFC] flex items-center gap-2">
              <Compass className="w-5 h-5 text-[#38BDF8]" />
              Штурман в реальном времени — «Что делать прямо сейчас?»
            </h1>
            <p className="text-sm text-[#94A3B8]">
              Живой прогон обученной нейросети{' '}
              <span className="text-[#E2E8F0] font-medium">{activeModel.name}</span> по твоему текущему состоянию +
              план на ближайшие 6 часов.
            </p>
          </div>
          <div className="text-right font-mono tabular-nums text-xs text-[#94A3B8]">
            <div>Уязвимость в {String(hour).padStart(2, '0')}:00 — {vulnNow.toFixed(2)}×</div>
            <div>Оценка позиции Critic V(s): {evalResult.value.toFixed(1)}</div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-[#1E293B]">
          <span className="text-xs text-[#94A3B8] mr-1">Быстрые сценарии:</span>
          {QUICK_SCENARIOS.map((sc) => (
            <button
              key={sc.id}
              type="button"
              onClick={() => applyPreset(sc)}
              className="px-3 py-1.5 text-xs font-medium rounded-md border border-[#232E42] bg-[#0B0F17] text-[#CBD5E1] hover:text-white hover:border-[#38BDF8] transition-colors cursor-pointer"
            >
              {sc.label}
            </button>
          ))}
        </div>
      </section>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Left: Current State Inputs */}
        <section className="xl:col-span-5 bg-[#131A26] border border-[#232E42] rounded-lg p-4 space-y-4">
          <h2 className="text-sm font-semibold text-[#F8FAFC]">Твоё состояние прямо сейчас</h2>

          <div className="space-y-3">
            <SliderField
              id="cp-hour"
              label="Текущий час суток"
              value={hour}
              min={0}
              max={23}
              step={1}
              display={`${String(hour).padStart(2, '0')}:00`}
              onChange={setHour}
            />
            <SliderField
              id="cp-sleep"
              label="Сон прошлой ночью"
              value={sleepHours}
              min={3}
              max={11}
              step={0.5}
              display={`${sleepHours.toFixed(1)} ч`}
              onChange={setSleepHours}
            />
            <SliderField
              id="cp-energy"
              label="Бодрость (Energy)"
              value={energy}
              min={5}
              max={100}
              step={1}
              display={`${energy}%`}
              onChange={setEnergy}
            />
            <SliderField
              id="cp-satiety"
              label="Сытость / Голод (есть можно ≤50%)"
              value={satiety}
              min={5}
              max={100}
              step={5}
              display={`${satiety}%${satiety > 50 ? ' · сыт' : satiety <= 20 ? ' · голод!' : ' · можно поесть'}`}
              onChange={setSatiety}
            />
            <SliderField
              id="cp-daily-will"
              label="Мелкий суточный бак воли"
              value={dailyWill}
              min={0}
              max={Math.round(probeState.dailyWillCap)}
              step={1}
              display={`${Math.min(dailyWill, Math.round(probeState.dailyWillCap))} / ${Math.round(probeState.dailyWillCap)} (~${Math.round((probeState.dailyWillCap / Math.max(1, restedMorningCap)) * 100)}% от нормы)`}
              onChange={setDailyWill}
            />
            <SliderField
              id="cp-macro-will"
              label="Большой месячный резерв ЦНС"
              value={macroWill}
              min={0}
              max={100}
              step={1}
              display={`${macroWill}%`}
              onChange={(v) => {
                setMacroWill(v);
                if (v < config.comaEnterThreshold) setCnsComa(true);
                if (v >= config.comaExitThreshold) setCnsComa(false);
              }}
            />
            <SliderField
              id="cp-mood"
              label="Эмоциональное состояние (Borg 0–10)"
              value={mood}
              min={0}
              max={100}
              step={5}
              display={`${moodInfo.borg.toFixed(1)}/10 · ${moodInfo.labelRu}`}
              onChange={setMood}
            />
            <SliderField
              id="cp-resistance"
              label="Накопленное сопротивление (скука)"
              value={resistance}
              min={0}
              max={100}
              step={1}
              display={`${resistance}%`}
              onChange={setResistance}
            />
            <SliderField
              id="cp-craving"
              label="Тяга к YouTube / играм (Craving)"
              value={craving}
              min={0}
              max={100}
              step={1}
              display={`${craving}%`}
              onChange={setCraving}
            />
            <SliderField
              id="cp-habit"
              label="Сила привычки практики"
              value={Math.round(habit * 100)}
              min={0}
              max={100}
              step={5}
              display={`${Math.round(habit * 100)}%`}
              onChange={(v) => setHabit(v / 100)}
            />
            <SliderField
              id="cp-dopa-habit"
              label="Привычка YouTube (зависимость)"
              value={Math.round(dopamineHabit * 100)}
              min={0}
              max={100}
              step={5}
              display={`${Math.round(dopamineHabit * 100)}%`}
              onChange={(v) => setDopamineHabit(v / 100)}
            />
          </div>

          <div className="grid grid-cols-3 gap-2 pt-3 border-t border-[#1E293B]">
            <SliderField
              id="cp-work"
              label="Работа"
              value={workDone}
              min={0}
              max={6}
              step={0.25}
              display={`${workDone.toFixed(2)} ч`}
              onChange={setWorkDone}
            />
            <SliderField
              id="cp-chores"
              label="Быт/еда"
              value={choresDone}
              min={0}
              max={4}
              step={0.25}
              display={`${choresDone.toFixed(2)} ч`}
              onChange={setChoresDone}
            />
            <SliderField
              id="cp-practice"
              label="Практика"
              value={practiceDone}
              min={0}
              max={6}
              step={0.25}
              display={`${practiceDone.toFixed(2)} ч`}
              onChange={setPracticeDone}
            />
          </div>

          <div className="flex flex-wrap gap-2 pt-3 border-t border-[#1E293B]">
            <button
              type="button"
              onClick={() => {
                const next = !justExitedYoutube;
                setJustExitedYoutube(next);
                if (next) setCraving((c) => Math.max(c, 62));
              }}
              className={`px-3 py-1.5 text-xs font-medium rounded-md border transition-colors cursor-pointer ${
                justExitedYoutube
                  ? 'bg-[#7F1D1D]/60 border-[#EF4444] text-[#FCA5A5]'
                  : 'bg-[#0B0F17] border-[#232E42] text-[#94A3B8] hover:text-white'
              }`}
            >
              {justExitedYoutube ? 'Только вышел из YouTube (активно)' : 'Отметить: только вышел из YouTube'}
            </button>

            <button
              type="button"
              onClick={() => {
                const next = !cnsComa;
                setCnsComa(next);
                if (next && macroWill >= config.comaEnterThreshold) setMacroWill(16);
                if (!next && macroWill < config.comaExitThreshold) setMacroWill(55);
              }}
              className={`px-3 py-1.5 text-xs font-medium rounded-md border transition-colors cursor-pointer ${
                cnsComa
                  ? 'bg-[#7F1D1D]/60 border-[#EF4444] text-[#FCA5A5]'
                  : 'bg-[#0B0F17] border-[#232E42] text-[#94A3B8] hover:text-white'
              }`}
            >
              {cnsComa ? 'Режим комы ЦНС (активно)' : 'Включить кому ЦНС'}
            </button>
          </div>
        </section>

        {/* Right: Neural Policy Recommendation + 9-Action Probabilities + 6h Lookahead */}
        <div className="xl:col-span-7 space-y-5">
          {/* Primary Recommendation Card */}
          <section className="bg-[#131A26] border border-[#232E42] rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="space-y-1">
                <div className="text-xs font-medium text-[#94A3B8] flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-[#38BDF8]" />
                  Рекомендация нейросети #1 на ближайшие 15–30 минут
                </div>
                <div
                  className="text-2xl font-bold tracking-tight"
                  style={{ color: bestMeta.color }}
                  data-testid="copilot-best-action"
                >
                  {bestMeta.labelRu}
                </div>
              </div>

              <div className="text-right font-mono tabular-nums">
                <div className="text-xs text-[#94A3B8]">Уверенность Actor</div>
                <div className="text-2xl font-bold text-[#F8FAFC]">
                  {Math.round((evalResult.probs[evalResult.action] ?? 0) * 100)}%
                </div>
              </div>
            </div>

            <p className="text-sm text-[#CBD5E1] leading-relaxed">{rationale}</p>

            {/* Stability Risk Summary */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-3 border-t border-[#1E293B]">
              <div className="bg-[#0B0F17] border border-[#1E293B] rounded p-3">
                <div className="text-[11px] text-[#94A3B8]">Устойчивость сейчас</div>
                <div
                  className="mt-0.5 text-lg font-bold font-mono tabular-nums"
                  style={{
                    color:
                      stabilityInfo.stability < 25
                        ? '#EF4444'
                        : stabilityInfo.stability < 42
                          ? '#F59E0B'
                          : '#10B981',
                  }}
                >
                  {Math.round(stabilityInfo.stability)}%
                </div>
              </div>

              <div className="bg-[#0B0F17] border border-[#1E293B] rounded p-3">
                <div className="text-[11px] text-[#94A3B8]">Потолок суточного бака</div>
                <div className="mt-0.5 text-lg font-bold font-mono tabular-nums text-[#F8FAFC]">
                  {Math.round(probeState.dailyWill)} / {Math.round(probeState.dailyWillCap)}
                </div>
              </div>

              <div className="bg-[#0B0F17] border border-[#1E293B] rounded p-3">
                <div className="text-[11px] text-[#94A3B8]">Прогноз за 6 ч (практика)</div>
                <div className="mt-0.5 text-lg font-bold font-mono tabular-nums text-[#38BDF8]">
                  +{(lookahead.endState.totalPracticeHours - probeState.totalPracticeHours).toFixed(2)} ч
                </div>
              </div>
            </div>

            {stabilityInfo.stability < 42 && (
              <div className="flex items-start gap-2 text-xs text-[#FCA5A5] bg-[#7F1D1D]/25 border border-[#7F1D1D] rounded p-3">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  Внимание: устойчивость ниже порога Minor Break (42%). Попытка «продавить» чистую практику или глубокую
                  работу сейчас имеет высокий риск принудительного отката в YouTube.
                </span>
              </div>
            )}
          </section>

          {/* Softmax Action Distribution */}
          <section className="bg-[#131A26] border border-[#232E42] rounded-lg p-4 space-y-3">
            <div className="flex items-baseline justify-between">
              <h2 className="text-sm font-semibold text-[#F8FAFC]">
                Распределение вероятностей Actor (9 действий)
              </h2>
              <span className="text-[11px] font-mono text-[#94A3B8]">Masked Softmax</span>
            </div>

            <div className="space-y-2">
              {rankedActions.map((item) => {
                const meta = ACTION_META[item.id];
                const pct = Math.round(item.prob * 100);
                return (
                  <div key={item.id} className="space-y-1">
                    <div className="flex items-baseline justify-between gap-2 text-xs">
                      <span className={item.allowed ? 'text-[#E2E8F0] font-medium' : 'text-[#64748B] line-through'}>
                        {meta.labelRu}
                      </span>
                      <span className="font-mono tabular-nums text-[#CBD5E1]">
                        {item.allowed ? `${pct}%` : 'замаскировано'}
                      </span>
                    </div>
                    <div className="h-2 bg-[#0B0F17] rounded-sm overflow-hidden">
                      <div
                        className="h-full rounded-sm transition-all duration-150"
                        style={{
                          width: `${Math.min(100, item.prob * 100)}%`,
                          backgroundColor: item.allowed ? meta.color : '#334155',
                        }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* 6-Hour Greedy Rollout Plan */}
          <section className="bg-[#131A26] border border-[#232E42] rounded-lg p-4 space-y-3">
            <div className="flex items-baseline justify-between">
              <h2 className="text-sm font-semibold text-[#F8FAFC] flex items-center gap-1.5">
                <Clock className="w-4 h-4 text-[#38BDF8]" />
                Оптимальный маршрут на ближайшие 6 часов
              </h2>
              <span className="text-[11px] font-mono text-[#94A3B8]">24 шага × 15 мин</span>
            </div>

            <div className="divide-y divide-[#1E293B]">
              {lookahead.blocks.map((blk, idx) => {
                const meta = ACTION_META[blk.action];
                return (
                  <div key={`${blk.startTime}-${idx}`} className="py-2 flex items-center justify-between gap-3 text-xs">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className="w-2.5 h-2.5 rounded-xs shrink-0"
                        style={{ backgroundColor: meta.color }}
                      />
                      <span className="font-mono tabular-nums text-[#94A3B8] shrink-0">
                        {blk.startTime}–{blk.endTime}
                      </span>
                      <span className="text-[#F8FAFC] font-medium truncate">
                        {meta.labelRu}
                        {blk.hasBreak ? ' (прогнозируемый срыв)' : ''}
                      </span>
                    </div>
                    <span className="font-mono tabular-nums text-[#CBD5E1] shrink-0">{blk.minutes} мин</span>
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};

function SliderField({
  id,
  label,
  value,
  min,
  max,
  step,
  display,
  onChange,
}: {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  display: string;
  onChange: (val: number) => void;
}) {
  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <label htmlFor={id} className="text-[#CBD5E1]">
          {label}
        </label>
        <span className="font-mono tabular-nums text-[#38BDF8] font-semibold">{display}</span>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={Math.min(max, Math.max(min, value))}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full accent-[#38BDF8] cursor-pointer"
      />
    </div>
  );
}
