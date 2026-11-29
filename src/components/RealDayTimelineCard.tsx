import React, { useEffect, useMemo, useState } from 'react';
import { Calendar, ChevronLeft, ChevronRight, Download, Eraser, Moon, Save } from 'lucide-react';
import { ACTION_META, ActionId, NUM_ACTIONS, TICKS_PER_DAY } from '../sim/types';
import {
  BorgPointInput,
  hmToSlotIndex,
  RealDayIndexRow,
  RealDayRecord,
  RollingRealHistorySummary,
  shiftDateKey,
  slotIndexToHm,
  slotRangeToLabel,
} from '../sim/realDays';

interface RealDayTimelineCardProps {
  todayDateKey: string;
  selectedDay: RealDayRecord;
  days: RealDayIndexRow[];
  rollingHistory: RollingRealHistorySummary;
  wakeTimeHm: string;
  avgSleepHours: number;
  defaultBorg: BorgPointInput;
  onSelectDate: (dateKey: string) => Promise<void> | void;
  onSaveBatchSlots: (params: {
    dateKey: string;
    slotIndices: number[];
    actionId: ActionId;
    wakeTimeHm?: string;
    dayNote?: string;
    startBorg?: BorgPointInput | null;
    endBorg?: BorgPointInput | null;
  }) => Promise<void>;
  onClearSlots: (dateKey: string, slotIndices: number[]) => Promise<void>;
  onSaveDayMeta: (dateKey: string, patch: { wakeTimeHm?: string; dayNote?: string }) => Promise<void>;
}

const HOUR_TICKS = [0, 12, 24, 36, 48, 60, 72, 84];

function buildRange(a: number, b: number): number[] {
  const lo = Math.max(0, Math.min(a, b));
  const hi = Math.min(TICKS_PER_DAY - 1, Math.max(a, b));
  const out: number[] = [];
  for (let i = lo; i <= hi; i++) out.push(i);
  return out;
}

export const RealDayTimelineCard: React.FC<RealDayTimelineCardProps> = ({
  todayDateKey,
  selectedDay,
  days,
  rollingHistory,
  wakeTimeHm,
  avgSleepHours,
  defaultBorg,
  onSelectDate,
  onSaveBatchSlots,
  onClearSlots,
  onSaveDayMeta,
}) => {
  const [selectedSlots, setSelectedSlots] = useState<number[]>([]);
  const [anchorSlot, setAnchorSlot] = useState<number | null>(null);
  const [dragOrigin, setDragOrigin] = useState<number | null>(null);
  const [batchActionId, setBatchActionId] = useState<ActionId>(ActionId.PULSE_WORK);
  const [includeBorg, setIncludeBorg] = useState<boolean>(false);
  const [startBorg, setStartBorg] = useState<BorgPointInput>(defaultBorg);
  const [endBorg, setEndBorg] = useState<BorgPointInput>(defaultBorg);
  const [dayNoteDraft, setDayNoteDraft] = useState<string>(selectedDay.dayNote ?? '');
  const [busy, setBusy] = useState<boolean>(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  useEffect(() => {
    setDayNoteDraft(selectedDay.dayNote ?? '');
    setSelectedSlots([]);
    setAnchorSlot(null);
  }, [selectedDay.dateKey, selectedDay.dayNote]);

  useEffect(() => {
    if (dragOrigin === null) return;
    const stopDrag = () => setDragOrigin(null);
    window.addEventListener('pointerup', stopDrag);
    return () => window.removeEventListener('pointerup', stopDrag);
  }, [dragOrigin]);

  const nowSlot = useMemo(() => {
    if (selectedDay.dateKey !== todayDateKey) return null;
    const now = new Date();
    return Math.max(0, Math.min(TICKS_PER_DAY - 1, Math.floor((now.getHours() * 60 + now.getMinutes()) / 15)));
  }, [selectedDay.dateKey, todayDateKey]);

  const wakeSlot = useMemo(() => hmToSlotIndex(selectedDay.wakeTimeHm ?? wakeTimeHm), [selectedDay.wakeTimeHm, wakeTimeHm]);

  const selectedSet = useMemo(() => new Set(selectedSlots), [selectedSlots]);

  const handleCellClick = (slot: number, shiftKey: boolean) => {
    if (shiftKey && anchorSlot !== null) {
      setSelectedSlots(buildRange(anchorSlot, slot));
      return;
    }
    setAnchorSlot(slot);
    setSelectedSlots((prev) => {
      if (prev.length === 1 && prev[0] === slot) return [];
      if (prev.includes(slot) && prev.length > 1) {
        return prev.filter((s) => s !== slot);
      }
      return [...prev, slot].sort((a, b) => a - b);
    });
  };

  const handleQuickDuration = (slotsCount: number) => {
    let start = selectedSlots.length > 0 ? selectedSlots[0] : null;
    if (start === null) {
      // Find first unlogged slot after wakeSlot, or last logged slot + 1
      let lastLogged = -1;
      for (let i = TICKS_PER_DAY - 1; i >= 0; i--) {
        if (selectedDay.slots[i]) {
          lastLogged = i;
          break;
        }
      }
      if (lastLogged >= 0 && lastLogged + 1 < TICKS_PER_DAY) {
        start = lastLogged + 1;
      } else if (wakeSlot !== null) {
        start = wakeSlot;
      } else {
        start = nowSlot !== null ? Math.max(0, nowSlot - slotsCount + 1) : 48;
      }
    }
    const end = Math.min(TICKS_PER_DAY - 1, start + slotsCount - 1);
    setAnchorSlot(start);
    setSelectedSlots(buildRange(start, end));
  };

  const handleSelectGapToNow = () => {
    const targetEnd = nowSlot ?? TICKS_PER_DAY - 1;
    let start = wakeSlot ?? 0;
    for (let i = targetEnd; i >= 0; i--) {
      if (selectedDay.slots[i]) {
        start = i + 1;
        break;
      }
    }
    if (start > targetEnd) {
      start = Math.max(0, targetEnd - 3);
    }
    setAnchorSlot(start);
    setSelectedSlots(buildRange(start, targetEnd));
  };

  const handleStampSleepUntilWake = async () => {
    const wSlot = hmToSlotIndex(wakeTimeHm) ?? 52;
    const totalSleepSlots = Math.max(24, Math.min(42, Math.round(avgSleepHours * 4)));
    setBusy(true);
    setStatusMsg(null);
    try {
      if (wSlot >= totalSleepSlots) {
        const morningSlots = buildRange(wSlot - totalSleepSlots, wSlot - 1);
        await onSaveBatchSlots({
          dateKey: selectedDay.dateKey,
          slotIndices: morningSlots,
          actionId: ActionId.SLEEP,
          wakeTimeHm,
          startBorg: null,
          endBorg: null,
        });
        setStatusMsg(
          `Записан монолитный сон ${(morningSlots.length * 0.25).toFixed(2)} ч (${slotRangeToLabel(morningSlots)}) в data/real_days/${selectedDay.dateKey}.json`
        );
      } else {
        // Cross-midnight sleep: evening slots on previous calendar day + morning slots on selectedDay
        const morningSlots = wSlot > 0 ? buildRange(0, wSlot - 1) : [];
        const prevEveningCount = totalSleepSlots - morningSlots.length;
        const prevDateKey = shiftDateKey(selectedDay.dateKey, -1);
        const prevSlots = buildRange(TICKS_PER_DAY - prevEveningCount, TICKS_PER_DAY - 1);
        if (prevSlots.length > 0) {
          await onSaveBatchSlots({
            dateKey: prevDateKey,
            slotIndices: prevSlots,
            actionId: ActionId.SLEEP,
            startBorg: null,
            endBorg: null,
          });
        }
        if (morningSlots.length > 0) {
          await onSaveBatchSlots({
            dateKey: selectedDay.dateKey,
            slotIndices: morningSlots,
            actionId: ActionId.SLEEP,
            wakeTimeHm,
            startBorg: null,
            endBorg: null,
          });
        }
        setStatusMsg(
          `Записан сон через полночь (${(totalSleepSlots * 0.25).toFixed(2)} ч до ${wakeTimeHm}) в ${prevDateKey}.json и ${selectedDay.dateKey}.json`
        );
      }
    } finally {
      setBusy(false);
    }
  };

  const handleApplyBatch = async () => {
    if (selectedSlots.length === 0) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      await onSaveBatchSlots({
        dateKey: selectedDay.dateKey,
        slotIndices: selectedSlots,
        actionId: batchActionId,
        wakeTimeHm,
        dayNote: dayNoteDraft,
        startBorg: includeBorg ? startBorg : null,
        endBorg: includeBorg ? endBorg : null,
      });
      const hours = (selectedSlots.length * 0.25).toFixed(2);
      setStatusMsg(
        `Сохранено ${selectedSlots.length} слотов (${hours} ч · ${ACTION_META[batchActionId].shortRu}) → data/real_days/${selectedDay.dateKey}.json`
      );
      setSelectedSlots([]);
    } finally {
      setBusy(false);
    }
  };

  const handleClearSelected = async () => {
    if (selectedSlots.length === 0) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      await onClearSlots(selectedDay.dateKey, selectedSlots);
      setStatusMsg(`Очищено слотов: ${selectedSlots.length}`);
      setSelectedSlots([]);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveNoteOnly = async () => {
    setBusy(true);
    setStatusMsg(null);
    try {
      await onSaveDayMeta(selectedDay.dateKey, { wakeTimeHm, dayNote: dayNoteDraft });
      setStatusMsg(`Заметка дня сохранена в data/real_days/${selectedDay.dateKey}.json`);
    } finally {
      setBusy(false);
    }
  };

  const st = selectedDay.stats;
  const yesterdayKey = useMemo(() => shiftDateKey(todayDateKey, -1), [todayDateKey]);

  return (
    <section
      aria-label="Хроника реального дня и статистика по дням"
      className="bg-[#131A26] border border-[#232E42] rounded-lg p-5 space-y-4"
    >
      {/* Header + Date Switcher + Git-Tracked File Badge */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#1E293B]">
        <div className="space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-bold text-[#F8FAFC]">
              Хроника реального дня (96 × 15 мин · запись задним числом)
            </h2>
            <span
              className="px-2 py-0.5 text-[11px] font-mono rounded bg-[#0B0F17] border border-[#1E293B] text-[#6EE7B7]"
              data-testid="real-day-git-path"
            >
              data/real_days/{selectedDay.dateKey}.json · в Git
            </span>
          </div>
          <p className="text-xs text-[#94A3B8]">
            Выделяй сразу несколько 15-минутных блоков мышкой (тяни или Shift+клик), если заполняешь день задним числом. Все файлы лежат вне .gitignore и пушатся в репозиторий.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => onSelectDate(shiftDateKey(selectedDay.dateKey, -1))}
            aria-label="Предыдущий день"
            className="p-1.5 rounded-md bg-[#0B0F17] border border-[#232E42] text-[#CBD5E1] hover:text-white cursor-pointer"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <label className="sr-only" htmlFor="real-day-date-picker">
            Дата реального дня
          </label>
          <div className="relative inline-flex items-center">
            <Calendar className="w-3.5 h-3.5 text-[#38BDF8] absolute left-2.5 pointer-events-none" />
            <input
              id="real-day-date-picker"
              type="date"
              value={selectedDay.dateKey}
              onChange={(e) => {
                if (e.target.value) onSelectDate(e.target.value);
              }}
              className="pl-8 pr-2.5 py-1.5 text-xs font-mono bg-[#0B0F17] border border-[#2A3B56] rounded-md text-[#F8FAFC] focus:outline-none focus:border-[#38BDF8]"
            />
          </div>
          <button
            type="button"
            onClick={() => onSelectDate(shiftDateKey(selectedDay.dateKey, 1))}
            aria-label="Следующий день"
            className="p-1.5 rounded-md bg-[#0B0F17] border border-[#232E42] text-[#CBD5E1] hover:text-white cursor-pointer"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => onSelectDate(yesterdayKey)}
            className={`px-2.5 py-1.5 text-xs rounded-md transition-colors cursor-pointer ${
              selectedDay.dateKey === yesterdayKey
                ? 'bg-[#1E293B] text-white ring-1 ring-[#38BDF8]'
                : 'bg-[#0B0F17] text-[#94A3B8] hover:text-white'
            }`}
          >
            Вчера
          </button>
          <button
            type="button"
            onClick={() => onSelectDate(todayDateKey)}
            className={`px-2.5 py-1.5 text-xs rounded-md transition-colors cursor-pointer ${
              selectedDay.dateKey === todayDateKey
                ? 'bg-[#1E293B] text-white ring-1 ring-[#38BDF8]'
                : 'bg-[#0B0F17] text-[#94A3B8] hover:text-white'
            }`}
          >
            Сегодня
          </button>
        </div>
      </div>

      {/* Quick Retroactive Range Helpers */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={busy}
            onClick={handleStampSleepUntilWake}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#1E1B4B] border border-[#6366F1]/60 text-[#E0E7FF] hover:bg-[#312E81] transition-colors cursor-pointer disabled:opacity-50"
          >
            <Moon className="w-3.5 h-3.5 text-[#818CF8]" />
            Сон до подъёма ({wakeTimeHm})
          </button>
          <button
            type="button"
            onClick={handleSelectGapToNow}
            className="px-2.5 py-1.5 rounded-md bg-[#1E293B] text-[#E2E8F0] hover:bg-[#334155] transition-colors cursor-pointer"
          >
            Пробел до сейчас
          </button>
          {[
            { label: '+30м', slots: 2 },
            { label: '+1ч', slots: 4 },
            { label: '+2ч', slots: 8 },
            { label: '+3ч', slots: 12 },
          ].map((b) => (
            <button
              key={b.label}
              type="button"
              onClick={() => handleQuickDuration(b.slots)}
              className="px-2.5 py-1.5 font-mono rounded-md bg-[#0B0F17] border border-[#232E42] text-[#CBD5E1] hover:text-white hover:border-[#38BDF8] transition-colors cursor-pointer"
            >
              {b.label}
            </button>
          ))}
          {selectedSlots.length > 0 && (
            <button
              type="button"
              onClick={() => setSelectedSlots([])}
              className="px-2 py-1.5 text-[#94A3B8] hover:text-white cursor-pointer"
            >
              Сбросить ({selectedSlots.length})
            </button>
          )}
        </div>

        <div className="font-mono tabular-nums text-[#94A3B8]" data-testid="selected-slots-summary">
          {selectedSlots.length > 0
            ? `Выбрано: ${selectedSlots.length} сл. (${(selectedSlots.length * 0.25).toFixed(2)} ч · ${slotRangeToLabel(selectedSlots)})`
            : `Покрытие дня: ${st.loggedHours.toFixed(2)} / 24.0 ч (${st.coveragePct}%)`}
        </div>
      </div>

      {/* 96-Slot Interactive 15-Minute Timeline Grid (2 rows of 48 slots: 00:00–12:00 and 12:00–24:00) */}
      <div className="space-y-2 select-none" data-testid="real-day-96-grid">
        {[
          { title: '00:00 – 12:00', offset: 0 },
          { title: '12:00 – 24:00', offset: 48 },
        ].map((half) => (
          <div key={half.offset} className="space-y-1">
            <div className="flex justify-between text-[10px] font-mono text-[#64748B] px-0.5">
              {HOUR_TICKS.filter((t) => t >= half.offset && t < half.offset + 48).map((t) => (
                <span key={t}>{slotIndexToHm(t)}</span>
              ))}
              <span>{half.offset === 0 ? '12:00' : '24:00'}</span>
            </div>
            <div className="grid grid-cols-24 sm:grid-cols-48 gap-[2px] bg-[#0B0F17] p-1.5 rounded-md border border-[#1E293B]">
              {Array.from({ length: 48 }, (_, k) => {
                const slot = half.offset + k;
                const entry = selectedDay.slots[slot] ?? null;
                const isSel = selectedSet.has(slot);
                const isNow = nowSlot === slot;
                const isWake = wakeSlot === slot;
                const meta = entry ? ACTION_META[entry.actionId] : null;
                const hm = slotIndexToHm(slot);

                return (
                  <button
                    key={slot}
                    type="button"
                    aria-label={`Слот ${hm} ${meta ? meta.shortRu : 'пусто'}`}
                    title={`${hm} — ${meta ? `${meta.labelRu}${entry?.dailyWillBorg !== null && entry?.dailyWillBorg !== undefined ? ` (бак ${entry.dailyWillBorg})` : ''}` : 'не заполнено'}`}
                    onPointerDown={(e) => {
                      if (e.shiftKey && anchorSlot !== null) {
                        setSelectedSlots(buildRange(anchorSlot, slot));
                        return;
                      }
                      setDragOrigin(slot);
                      setAnchorSlot(slot);
                      setSelectedSlots((prev) =>
                        prev.length === 1 && prev[0] === slot ? [] : [slot]
                      );
                    }}
                    onPointerEnter={() => {
                      if (dragOrigin !== null) {
                        setSelectedSlots(buildRange(dragOrigin, slot));
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handleCellClick(slot, e.shiftKey);
                      }
                    }}
                    style={{
                      backgroundColor: meta ? meta.color : '#161F2E',
                      opacity: isSel ? 1 : meta ? 0.88 : 0.65,
                    }}
                    className={`h-6 rounded-[2px] transition-transform cursor-pointer relative ${
                      isSel
                        ? 'ring-2 ring-white z-10 scale-y-110'
                        : isNow
                          ? 'ring-1 ring-[#38BDF8]'
                          : isWake
                            ? 'ring-1 ring-[#FBBF24]'
                            : 'hover:opacity-100'
                    }`}
                  />
                );
              })}
            </div>
          </div>
        ))}
      </div>

      {/* Action Picker + Optional Start->End Borg Trajectory + Batch Save */}
      <div className="bg-[#0E141F] border border-[#1E293B] rounded-md p-3.5 space-y-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {Array.from({ length: NUM_ACTIONS }, (_, id) => {
            const act = id as ActionId;
            const m = ACTION_META[act];
            const active = batchActionId === act;
            return (
              <button
                key={act}
                type="button"
                onClick={() => setBatchActionId(act)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs rounded-md transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#1E293B] text-white font-semibold ring-1 ring-[#38BDF8]'
                    : 'bg-[#0B0F17] text-[#94A3B8] hover:text-[#E2E8F0]'
                }`}
              >
                <span className="w-2.5 h-2.5 rounded-xs shrink-0" style={{ backgroundColor: m.color }} />
                {m.shortRu}
              </button>
            );
          })}
        </div>

        {/* Optional Start->End Borg Interpolation for Retroactive Calibration */}
        <div className="space-y-2 pt-1 border-t border-[#1E293B]">
          <label className="inline-flex items-center gap-2 text-xs text-[#CBD5E1] cursor-pointer">
            <input
              type="checkbox"
              checked={includeBorg}
              onChange={(e) => setIncludeBorg(e.target.checked)}
              className="accent-[#38BDF8] cursor-pointer"
            />
            Указать ощущения в начале → конце блока (0–10, для авто-калибровки расхода воли задним числом)
          </label>

          {includeBorg && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
              {(
                [
                  { title: 'В начале блока', val: startBorg, setVal: setStartBorg, prefix: 'start' },
                  { title: 'В конце блока', val: endBorg, setVal: setEndBorg, prefix: 'end' },
                ] as const
              ).map((side) => (
                <div key={side.prefix} className="bg-[#0B0F17] border border-[#1E293B] rounded p-2.5 space-y-2">
                  <div className="text-[11px] font-semibold text-[#94A3B8]">{side.title}</div>
                  <div className="grid grid-cols-2 gap-2 text-[11px]">
                    {(
                      [
                        { key: 'energyBorg', label: 'Бодрость' },
                        { key: 'dailyWillBorg', label: 'Малый бак' },
                        { key: 'burnBorg', label: 'Жжение' },
                        { key: 'moodBorg', label: 'Настроение' },
                      ] as const
                    ).map((f) => (
                      <label key={f.key} className="flex items-center justify-between gap-1.5 text-[#CBD5E1]">
                        <span>{f.label}</span>
                        <input
                          type="number"
                          min={0}
                          max={10}
                          step={0.5}
                          aria-label={`${side.title} ${f.label}`}
                          value={side.val[f.key]}
                          onChange={(e) => {
                            const num = Math.max(0, Math.min(10, Math.round(Number(e.target.value) * 2) / 2));
                            side.setVal({ ...side.val, [f.key]: Number.isFinite(num) ? num : 0 });
                          }}
                          className="w-14 bg-[#131A26] border border-[#2A3B56] rounded px-1.5 py-0.5 text-right font-mono text-xs text-[#F8FAFC]"
                        />
                      </label>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Save / Clear / Day Note Row */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 pt-1">
          <input
            type="text"
            maxLength={500}
            aria-label="Заметка реального дня"
            value={dayNoteDraft}
            onChange={(e) => setDayNoteDraft(e.target.value)}
            placeholder="Итог / заметка дня (например: «сдвинул подъём на 15:00, закрыл 3ч работы пульсом»)..."
            className="flex-1 bg-[#0B0F17] border border-[#232E42] rounded-md px-3 py-1.5 text-xs text-[#F8FAFC] placeholder:text-[#475569] focus:outline-none focus:border-[#38BDF8]"
          />
          <button
            type="button"
            disabled={busy}
            onClick={handleSaveNoteOnly}
            className="px-3 py-1.5 text-xs font-medium rounded-md border border-[#2A3B56] text-[#CBD5E1] hover:text-white hover:bg-[#1E293B] transition-colors cursor-pointer whitespace-nowrap"
          >
            Сохранить заметку
          </button>
          {selectedSlots.length > 0 && (
            <button
              type="button"
              disabled={busy}
              onClick={handleClearSelected}
              className="inline-flex items-center justify-center gap-1 px-3 py-1.5 text-xs font-medium rounded-md border border-[#7F1D1D] text-[#FCA5A5] hover:bg-[#7F1D1D]/30 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Eraser className="w-3.5 h-3.5" />
              Очистить
            </button>
          )}
          <button
            type="button"
            disabled={busy || selectedSlots.length === 0}
            onClick={handleApplyBatch}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-1.5 text-xs font-semibold rounded-md bg-[#38BDF8] text-[#0B0F17] hover:bg-[#7DD3FC] transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
          >
            <Save className="w-3.5 h-3.5" />
            {selectedSlots.length > 0
              ? `Записать ${selectedSlots.length} сл. (${(selectedSlots.length * 0.25).toFixed(2)} ч)`
              : 'Выдели слоты выше'}
          </button>
        </div>

        {statusMsg && (
          <div className="text-xs text-[#6EE7B7] font-mono" role="status" data-testid="real-day-save-status">
            {statusMsg}
          </div>
        )}
      </div>

      {/* Selected Day Breakdown + Rolling 7-Day Real History (Fed into Live 206y PPO Advisor) */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2 text-xs">
        {[
          { label: 'Сон за день', val: `${st.sleepHours.toFixed(2)} ч`, color: '#818CF8' },
          { label: 'Работа (эфф.)', val: `${st.workHours.toFixed(2)} ч`, color: '#10B981' },
          { label: 'Практика (эфф.)', val: `${st.practiceHours.toFixed(2)} ч`, color: '#38BDF8' },
          { label: 'Еда / быт', val: `${st.mealChoresHours.toFixed(2)} ч (${st.mealsCount}×)`, color: '#F59E0B' },
          { label: 'Чистый отдых', val: `${st.cleanRestHours.toFixed(2)} ч`, color: '#34D399' },
          { label: 'YouTube / срыв', val: `${st.youtubeHours.toFixed(2)} ч`, color: st.youtubeHours > 0.5 ? '#FCA5A5' : '#94A3B8' },
          { label: 'Заполнено', val: `${st.loggedHours.toFixed(1)} ч (${st.coveragePct}%)`, color: '#E2E8F0' },
        ].map((item) => (
          <div key={item.label} className="bg-[#0B0F17] border border-[#1E293B] rounded-md px-2.5 py-2 space-y-0.5">
            <div className="text-[11px] text-[#64748B] truncate">{item.label}</div>
            <div className="font-mono tabular-nums font-semibold" style={{ color: item.color }}>
              {item.val}
            </div>
          </div>
        ))}
      </div>

      {/* Multi-Day Rolling Summary + Per-Day Table */}
      <div className="pt-3 border-t border-[#1E293B] space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#94A3B8]">
            <span className="font-semibold text-[#F8FAFC]">Статистика по дням (история для ИИ)</span>
            <span aria-hidden="true">·</span>
            <span>
              Ср. сон 7д:{' '}
              <strong className="font-mono tabular-nums text-[#818CF8]">
                {rollingHistory.rollingSleepHours7d.toFixed(1)} ч
              </strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Долг сна:{' '}
              <strong className="font-mono tabular-nums text-[#F59E0B]">
                {rollingHistory.rollingSleepDebtHours.toFixed(1)} ч
              </strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Практика 7д:{' '}
              <strong className="font-mono tabular-nums text-[#38BDF8]">
                {rollingHistory.rollingPracticeHours7d.toFixed(2)} ч/д
              </strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Чистые дни:{' '}
              <strong className="font-mono tabular-nums text-[#6EE7B7]">
                {Math.round(rollingHistory.rollingCleanDayRatio7d * 100)}%
              </strong>
            </span>
          </div>

          <a
            href="/api/real-days/export"
            download="chronos-real-days-stats.json"
            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded border border-[#2A3B56] text-[#CBD5E1] hover:text-white hover:bg-[#1E293B] transition-colors whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            Экспорт всех дней JSON
          </a>
        </div>

        {days.length > 0 ? (
          <div className="overflow-x-auto border border-[#1E293B] rounded-md bg-[#0B0F17]">
            <table className="w-full text-xs text-left border-collapse">
              <thead>
                <tr className="border-b border-[#1E293B] text-[#94A3B8]">
                  <th className="py-2 px-3 font-medium">Дата</th>
                  <th className="py-2 px-2 font-medium">Подъём</th>
                  <th className="py-2 px-2 text-right font-medium">Сон</th>
                  <th className="py-2 px-2 text-right font-medium">Работа</th>
                  <th className="py-2 px-2 text-right font-medium">Практ.</th>
                  <th className="py-2 px-2 text-right font-medium">Еда</th>
                  <th className="py-2 px-2 text-right font-medium">YouTube</th>
                  <th className="py-2 px-2 text-right font-medium">Покр.</th>
                  <th className="py-2 px-3 font-medium">Заметка дня</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E293B] font-mono tabular-nums">
                {days.slice(0, 14).map((row) => {
                  const isCurrent = row.dateKey === selectedDay.dateKey;
                  return (
                    <tr
                      key={row.dateKey}
                      className={isCurrent ? 'bg-[#172234]' : 'hover:bg-[#131A26]/60'}
                    >
                      <td className="py-1.5 px-3 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => onSelectDate(row.dateKey)}
                          className={`underline-offset-2 hover:underline cursor-pointer ${
                            isCurrent ? 'text-[#38BDF8] font-bold' : 'text-[#E2E8F0]'
                          }`}
                        >
                          {row.dateKey}
                        </button>
                      </td>
                      <td className="py-1.5 px-2 text-[#94A3B8]">{row.wakeTimeHm ?? '—'}</td>
                      <td className="py-1.5 px-2 text-right text-[#818CF8]">{row.stats.sleepHours.toFixed(1)}ч</td>
                      <td className="py-1.5 px-2 text-right text-[#10B981]">{row.stats.workHours.toFixed(2)}ч</td>
                      <td className="py-1.5 px-2 text-right text-[#38BDF8]">{row.stats.practiceHours.toFixed(2)}ч</td>
                      <td className="py-1.5 px-2 text-right text-[#F59E0B]">{row.stats.mealChoresHours.toFixed(1)}ч</td>
                      <td className="py-1.5 px-2 text-right text-[#FCA5A5]">{row.stats.youtubeHours.toFixed(2)}ч</td>
                      <td className="py-1.5 px-2 text-right text-[#CBD5E1]">{row.stats.coveragePct}%</td>
                      <td className="py-1.5 px-3 font-sans text-[#94A3B8] max-w-[200px] truncate">
                        {row.dayNote || '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-xs text-[#94A3B8]">
            Пока нет записанных реальных дней. Нажми «Сон до подъёма» или выдели слоты на шкале выше — первый файл сразу появится в <code className="font-mono text-[#CBD5E1]">data/real_days/</code>.
          </p>
        )}
      </div>
    </section>
  );
};
