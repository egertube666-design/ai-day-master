import React, { useEffect, useMemo, useState } from 'react';
import { Calendar, ChevronLeft, ChevronRight, Download, Eraser, Moon, Save, Sparkles } from 'lucide-react';
import { ACTION_META, ActionId, NUM_ACTIONS, TICKS_PER_DAY } from '../sim/types';
import {
  BorgPointInput,
  findMissedSlotIndices,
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
  recommendedActionId?: ActionId;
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

const QUARTER_DAY_ROWS = [
  { title: 'Ночь · 00:00 – 06:00', offset: 0, endHm: '06:00' },
  { title: 'Утро · 06:00 – 12:00', offset: 24, endHm: '12:00' },
  { title: 'День · 12:00 – 18:00', offset: 48, endHm: '18:00' },
  { title: 'Вечер · 18:00 – 24:00', offset: 72, endHm: '24:00' },
] as const;

function buildRange(a: number, b: number): number[] {
  const lo = Math.max(0, Math.min(a, b));
  const hi = Math.min(TICKS_PER_DAY - 1, Math.max(a, b));
  const out: number[] = [];
  for (let i = lo; i <= hi; i++) out.push(i);
  return out;
}

function mergeUniqueSorted(a: number[], b: number[]): number[] {
  return Array.from(new Set([...a, ...b])).sort((x, y) => x - y);
}

export const RealDayTimelineCard: React.FC<RealDayTimelineCardProps> = ({
  todayDateKey,
  selectedDay,
  days,
  rollingHistory,
  wakeTimeHm,
  avgSleepHours,
  recommendedActionId,
  defaultBorg,
  onSelectDate,
  onSaveBatchSlots,
  onClearSlots,
  onSaveDayMeta,
}) => {
  const [selectedSlots, setSelectedSlots] = useState<number[]>([]);
  const [anchorSlot, setAnchorSlot] = useState<number | null>(null);
  const [dragOrigin, setDragOrigin] = useState<number | null>(null);
  const [dragBaseSelection, setDragBaseSelection] = useState<number[]>([]);
  const [batchActionId, setBatchActionId] = useState<ActionId>(
    recommendedActionId ?? ActionId.PULSE_WORK
  );
  const [instantStampOnActionClick, setInstantStampOnActionClick] = useState<boolean>(false);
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
    const stopDrag = () => {
      setDragOrigin(null);
      setDragBaseSelection([]);
    };
    window.addEventListener('pointerup', stopDrag);
    window.addEventListener('pointercancel', stopDrag);
    return () => {
      window.removeEventListener('pointerup', stopDrag);
      window.removeEventListener('pointercancel', stopDrag);
    };
  }, [dragOrigin]);

  const nowSlot = useMemo(() => {
    if (selectedDay.dateKey !== todayDateKey) return null;
    const now = new Date();
    return Math.max(0, Math.min(TICKS_PER_DAY - 1, Math.floor((now.getHours() * 60 + now.getMinutes()) / 15)));
  }, [selectedDay.dateKey, todayDateKey]);

  const wakeSlot = useMemo(
    () => hmToSlotIndex(selectedDay.wakeTimeHm ?? wakeTimeHm),
    [selectedDay.wakeTimeHm, wakeTimeHm]
  );

  const missedSlotsList = useMemo(() => {
    const upTo = selectedDay.dateKey === todayDateKey ? (nowSlot ?? TICKS_PER_DAY - 1) : TICKS_PER_DAY - 1;
    return findMissedSlotIndices(selectedDay, selectedDay.wakeTimeHm ?? wakeTimeHm, upTo);
  }, [selectedDay, todayDateKey, nowSlot, wakeTimeHm]);

  const missedSet = useMemo(() => new Set(missedSlotsList), [missedSlotsList]);
  const selectedSet = useMemo(() => new Set(selectedSlots), [selectedSlots]);

  const handleCellToggle = (slot: number, shiftKey: boolean) => {
    if (shiftKey && anchorSlot !== null) {
      setSelectedSlots(buildRange(anchorSlot, slot));
      return;
    }
    setAnchorSlot(slot);
    setSelectedSlots((prev) => {
      if (prev.length === 1 && prev[0] === slot) return [];
      if (prev.includes(slot)) return prev.filter((s) => s !== slot);
      return [...prev, slot].sort((a, b) => a - b);
    });
  };

  const handleQuickDuration = (slotsCount: number) => {
    let start = selectedSlots.length > 0 ? selectedSlots[0] : null;
    if (start === null) {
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

  const handleSelectAllMissed = () => {
    if (missedSlotsList.length === 0) {
      handleSelectGapToNow();
      return;
    }
    setAnchorSlot(missedSlotsList[0]);
    setSelectedSlots(missedSlotsList);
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
          `Записан монолитный сон ${(morningSlots.length * 0.25).toFixed(2)} ч (${slotRangeToLabel(morningSlots)}) → data/real_days/${selectedDay.dateKey}.json`
        );
      } else {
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

  const applySlotsWithAction = async (actionToWrite: ActionId) => {
    if (selectedSlots.length === 0) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      await onSaveBatchSlots({
        dateKey: selectedDay.dateKey,
        slotIndices: selectedSlots,
        actionId: actionToWrite,
        wakeTimeHm,
        dayNote: dayNoteDraft,
        startBorg: includeBorg ? startBorg : null,
        endBorg: includeBorg ? endBorg : null,
      });
      const hours = (selectedSlots.length * 0.25).toFixed(2);
      setStatusMsg(
        `Сохранено ${selectedSlots.length} сл. (${hours} ч · ${ACTION_META[actionToWrite].shortRu}) → data/real_days/${selectedDay.dateKey}.json`
      );
      setSelectedSlots([]);
    } finally {
      setBusy(false);
    }
  };

  const handleActionButtonClick = (act: ActionId) => {
    setBatchActionId(act);
    if (instantStampOnActionClick && selectedSlots.length > 0 && !busy) {
      void applySlotsWithAction(act);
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
      aria-label="Хроника реального дня и быстрая разметка пропущенных слотов"
      className="bg-[#131A26] border border-[#232E42] rounded-lg p-5 space-y-4"
    >
      {/* Header + Date Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#1E293B]">
        <div className="space-y-0.5">
          <div className="flex flex-wrap items-center gap-2 text-xs text-[#94A3B8]">
            <h2 className="text-base font-bold text-[#F8FAFC]">
              Хроника дня (96 × 15 мин · зажми ЛКМ и выдели слоты)
            </h2>
            <span aria-hidden="true">·</span>
            <span className="font-mono text-[#6EE7B7]" data-testid="real-day-git-path">
              data/real_days/{selectedDay.dateKey}.json
            </span>
          </div>
          <p className="text-xs text-[#94A3B8]">
            Зажми левую кнопку мыши и протяни по пропущенным блокам (или нажми «Все пропущенные»), затем выбери действие ниже — оно сразу запишется для всех выделенных ячеек.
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
            className={`px-2.5 py-1.5 text-xs rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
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
            className={`px-2.5 py-1.5 text-xs rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              selectedDay.dateKey === todayDateKey
                ? 'bg-[#1E293B] text-white ring-1 ring-[#38BDF8]'
                : 'bg-[#0B0F17] text-[#94A3B8] hover:text-white'
            }`}
          >
            Сегодня
          </button>
        </div>
      </div>

      {/* Quick Missed-Slot & Range Helpers */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={busy}
            onClick={handleStampSleepUntilWake}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#1E1B4B] border border-[#6366F1]/60 text-[#E0E7FF] hover:bg-[#312E81] transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            <Moon className="w-3.5 h-3.5 text-[#818CF8]" />
            Сон до подъёма ({wakeTimeHm})
          </button>
          <button
            type="button"
            onClick={handleSelectAllMissed}
            data-testid="select-all-missed-btn"
            className="px-3 py-1.5 rounded-md bg-[#172234] border border-[#38BDF8]/50 text-[#E2E8F0] hover:bg-[#1E293B] transition-colors whitespace-nowrap shrink-0 cursor-pointer font-medium"
          >
            Все пропущенные ({missedSlotsList.length})
          </button>
          <button
            type="button"
            onClick={handleSelectGapToNow}
            className="px-2.5 py-1.5 rounded-md bg-[#1E293B] text-[#E2E8F0] hover:bg-[#334155] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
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
              className="px-2.5 py-1.5 font-mono rounded-md bg-[#0B0F17] border border-[#232E42] text-[#CBD5E1] hover:text-white hover:border-[#38BDF8] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {b.label}
            </button>
          ))}
          {selectedSlots.length > 0 && (
            <button
              type="button"
              onClick={() => setSelectedSlots([])}
              className="px-2 py-1.5 text-[#94A3B8] hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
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

      {/* 4 Readable 6-Hour Rows (24 wide 15-min blocks per row -> easy LMB drag-select!) */}
      <div className="space-y-2.5 select-none touch-none" data-testid="real-day-96-grid">
        {QUARTER_DAY_ROWS.map((row) => {
          const hourMarkers = Array.from({ length: 6 }, (_, h) => row.offset + h * 4);
          return (
            <div key={row.offset} className="space-y-1">
              <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-[#64748B] px-1">
                <span className="font-sans text-[11px] font-medium text-[#94A3B8]">{row.title}</span>
                <div className="hidden sm:flex items-center gap-6">
                  {hourMarkers.map((t) => (
                    <span key={t}>{slotIndexToHm(t)}</span>
                  ))}
                  <span>{row.endHm}</span>
                </div>
              </div>

              <div className="grid grid-cols-12 sm:grid-cols-24 gap-[3px] bg-[#0B0F17] p-1.5 rounded-md border border-[#1E293B]">
                {Array.from({ length: 24 }, (_, k) => {
                  const slot = row.offset + k;
                  const entry = selectedDay.slots[slot] ?? null;
                  const isSel = selectedSet.has(slot);
                  const isNow = nowSlot === slot;
                  const isWake = wakeSlot === slot;
                  const isMissed = !entry && missedSet.has(slot);
                  const meta = entry ? ACTION_META[entry.actionId] : null;
                  const hm = slotIndexToHm(slot);
                  const isHourStart = slot % 4 === 0;

                  return (
                    <button
                      key={slot}
                      type="button"
                      aria-label={`Слот ${hm} ${meta ? meta.shortRu : isMissed ? 'пропущено' : 'пусто'}`}
                      title={`${hm} — ${
                        meta
                          ? `${meta.labelRu}${
                              entry?.dailyWillBorg !== null && entry?.dailyWillBorg !== undefined
                                ? ` · бак ${entry.dailyWillBorg}/10`
                                : ''
                            }`
                          : isMissed
                            ? 'Пропущенный слот (зажми ЛКМ и выдели)'
                            : 'Не заполнено'
                      }`}
                      onPointerDown={(e) => {
                        if (e.button !== 0) return;
                        e.preventDefault();
                        if (e.shiftKey && anchorSlot !== null) {
                          setSelectedSlots(buildRange(anchorSlot, slot));
                          return;
                        }
                        const additive = e.ctrlKey || e.metaKey;
                        const base = additive ? selectedSlots : [];
                        setDragBaseSelection(base);
                        setDragOrigin(slot);
                        setAnchorSlot(slot);
                        if (!additive && selectedSlots.length === 1 && selectedSlots[0] === slot) {
                          setSelectedSlots([]);
                        } else {
                          setSelectedSlots(mergeUniqueSorted(base, [slot]));
                        }
                      }}
                      onPointerEnter={() => {
                        if (dragOrigin !== null) {
                          const dragged = buildRange(dragOrigin, slot);
                          setSelectedSlots(mergeUniqueSorted(dragBaseSelection, dragged));
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          handleCellToggle(slot, e.shiftKey);
                        }
                      }}
                      style={{
                        backgroundColor: meta ? meta.color : isMissed ? '#1A2438' : '#131B2A',
                        opacity: isSel ? 1 : meta ? 0.92 : isMissed ? 0.9 : 0.65,
                      }}
                      className={`h-7 rounded-[3px] transition-transform cursor-pointer relative flex items-end justify-center pb-0.5 ${
                        isSel
                          ? 'ring-2 ring-white z-10 scale-y-105'
                          : isNow
                            ? 'ring-1 ring-[#38BDF8]'
                            : isWake
                              ? 'ring-1 ring-[#FBBF24]'
                              : isMissed
                                ? 'border border-dashed border-[#38BDF8]/35 hover:border-[#38BDF8]'
                                : 'hover:opacity-100'
                      }`}
                    >
                      {isHourStart && (
                        <span
                          className={`text-[9px] font-mono tabular-nums leading-none pointer-events-none ${
                            meta ? 'text-[#0B0F17] font-bold' : 'text-[#64748B]'
                          }`}
                        >
                          {hm.slice(0, 2)}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      {/* Action Choice Menu for Selected Slots + Optional Start->End Borg Trajectory */}
      <div className="bg-[#0E141F] border border-[#1E293B] rounded-md p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-medium text-[#CBD5E1]">
            Что указать для выделенных слотов:
          </span>
          <label className="inline-flex items-center gap-1.5 text-[11px] text-[#94A3B8] cursor-pointer">
            <input
              type="checkbox"
              checked={instantStampOnActionClick}
              onChange={(e) => setInstantStampOnActionClick(e.target.checked)}
              className="accent-[#38BDF8] cursor-pointer"
            />
            Записывать сразу в 1 клик по кнопке действия
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {recommendedActionId !== undefined && (
            <button
              type="button"
              onClick={() => handleActionButtonClick(recommendedActionId)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer font-semibold ${
                batchActionId === recommendedActionId
                  ? 'bg-[#38BDF8] text-[#0B0F17]'
                  : 'bg-[#172234] border border-[#38BDF8]/60 text-[#38BDF8] hover:bg-[#1E293B]'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              Совет Мастера: {ACTION_META[recommendedActionId].shortRu}
            </button>
          )}

          {Array.from({ length: NUM_ACTIONS }, (_, id) => {
            const act = id as ActionId;
            const m = ACTION_META[act];
            const active = batchActionId === act;
            return (
              <button
                key={act}
                type="button"
                onClick={() => handleActionButtonClick(act)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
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
        <div className="space-y-2 pt-2 border-t border-[#1E293B]">
          <label className="inline-flex items-center gap-2 text-xs text-[#CBD5E1] cursor-pointer">
            <input
              type="checkbox"
              checked={includeBorg}
              onChange={(e) => setIncludeBorg(e.target.checked)}
              className="accent-[#38BDF8] cursor-pointer"
            />
            Указать ощущения в начале → конце блока (0–10 от 100%, чтобы авто-калибровка посчитала расход бака)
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
                        { key: 'dailyWillBorg', label: 'Малый бак (0–10)' },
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
                          className="w-14 bg-[#131A26] border border-[#2A3B56] rounded px-1.5 py-0.5 text-right font-mono tabular-nums text-xs text-[#F8FAFC]"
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
            placeholder="Итог / заметка дня (например: «проснулся на 6/10, 3ч работы пульсом без срыва»)..."
            className="flex-1 bg-[#0B0F17] border border-[#232E42] rounded-md px-3 py-1.5 text-xs text-[#F8FAFC] placeholder:text-[#475569] focus:outline-none focus:border-[#38BDF8]"
          />
          <button
            type="button"
            disabled={busy}
            onClick={handleSaveNoteOnly}
            className="px-3 py-1.5 text-xs font-medium rounded-md border border-[#2A3B56] text-[#CBD5E1] hover:text-white hover:bg-[#1E293B] transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            Сохранить заметку
          </button>
          {selectedSlots.length > 0 && (
            <button
              type="button"
              disabled={busy}
              onClick={handleClearSelected}
              className="inline-flex items-center justify-center gap-1 px-3 py-1.5 text-xs font-medium rounded-md border border-[#7F1D1D] text-[#FCA5A5] hover:bg-[#7F1D1D]/30 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Eraser className="w-3.5 h-3.5" />
              Очистить
            </button>
          )}
          <button
            type="button"
            disabled={busy || selectedSlots.length === 0}
            onClick={() => void applySlotsWithAction(batchActionId)}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-1.5 text-xs font-semibold rounded-md bg-[#38BDF8] text-[#0B0F17] hover:bg-[#7DD3FC] transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap shrink-0"
          >
            <Save className="w-3.5 h-3.5" />
            {selectedSlots.length > 0
              ? `Записать ${selectedSlots.length} сл. (${(selectedSlots.length * 0.25).toFixed(2)} ч · ${ACTION_META[batchActionId].shortRu})`
              : 'Выдели слоты ЛКМ выше'}
          </button>
        </div>

        {statusMsg && (
          <div className="text-xs text-[#6EE7B7] font-mono" role="status" data-testid="real-day-save-status">
            {statusMsg}
          </div>
        )}
      </div>

      {/* Selected Day Breakdown */}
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
            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded border border-[#2A3B56] text-[#CBD5E1] hover:text-white hover:bg-[#1E293B] transition-colors whitespace-nowrap shrink-0"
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
            Пока нет записанных реальных дней. Нажми «Сон до подъёма» или зажми ЛКМ и выдели слоты выше — файл сразу появится в <code className="font-mono text-[#CBD5E1]">data/real_days/</code>.
          </p>
        )}
      </div>
    </section>
  );
};
