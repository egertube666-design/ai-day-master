import React, { useEffect, useMemo, useState } from 'react';
import { Eraser } from 'lucide-react';
import { ACTION_META, TICKS_PER_DAY } from '../sim/types';
import {
  findMissedSlotIndices,
  getEffectiveDaySleepHours,
  hmToSlotIndex,
  RealDayRecord,
  slotIndexToHm,
  slotRangeToLabel,
} from '../sim/realDays';

export interface RealDayTimelineGridProps {
  todayDateKey: string;
  selectedDay: RealDayRecord;
  wakeTimeHm: string;
  selectedSlots: number[];
  onChangeSelectedSlots: (slots: number[]) => void;
  onClearSlots: (dateKey: string, slotIndices: number[]) => Promise<void>;
  busy?: boolean;
}

const QUARTER_DAY_ROWS = [
  { label: 'Ночь', range: '00–06', offset: 0, endHm: '06:00' },
  { label: 'Утро', range: '06–12', offset: 24, endHm: '12:00' },
  { label: 'День', range: '12–18', offset: 48, endHm: '18:00' },
  { label: 'Вечер', range: '18–24', offset: 72, endHm: '24:00' },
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

export const RealDayTimelineCard: React.FC<RealDayTimelineGridProps> = ({
  todayDateKey,
  selectedDay,
  wakeTimeHm,
  selectedSlots,
  onChangeSelectedSlots,
  onClearSlots,
  busy = false,
}) => {
  const [anchorSlot, setAnchorSlot] = useState<number | null>(null);
  const [dragOrigin, setDragOrigin] = useState<number | null>(null);
  const [dragBaseSelection, setDragBaseSelection] = useState<number[]>([]);

  useEffect(() => {
    setAnchorSlot(null);
  }, [selectedDay.dateKey]);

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
      onChangeSelectedSlots(buildRange(anchorSlot, slot));
      return;
    }
    setAnchorSlot(slot);
    if (selectedSlots.length === 1 && selectedSlots[0] === slot) {
      onChangeSelectedSlots([]);
      return;
    }
    if (selectedSlots.includes(slot)) {
      onChangeSelectedSlots(selectedSlots.filter((s) => s !== slot));
      return;
    }
    onChangeSelectedSlots([...selectedSlots, slot].sort((a, b) => a - b));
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
    onChangeSelectedSlots(buildRange(start, targetEnd));
  };

  const handleSelectAllMissed = () => {
    if (missedSlotsList.length === 0) {
      handleSelectGapToNow();
      return;
    }
    setAnchorSlot(missedSlotsList[0]);
    onChangeSelectedSlots(missedSlotsList);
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
    onChangeSelectedSlots(buildRange(start, end));
  };

  const st = selectedDay.stats;
  const effectiveSleep = getEffectiveDaySleepHours(selectedDay);

  return (
    <div className="space-y-3">
      {/* Compact Selection Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          {nowSlot !== null && (
            <button
              type="button"
              onClick={() => onChangeSelectedSlots([])}
              className={`px-2.5 py-1.5 rounded-md font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                selectedSlots.length === 0
                  ? 'bg-[#172234] text-[#38BDF8] ring-1 ring-[#38BDF8]/70'
                  : 'bg-[#0B0F17] text-[#94A3B8] hover:text-white'
              }`}
            >
              Сейчас · {slotIndexToHm(nowSlot)}
            </button>
          )}
          <button
            type="button"
            onClick={handleSelectAllMissed}
            data-testid="select-all-missed-btn"
            className="px-2.5 py-1.5 rounded-md bg-[#0B0F17] text-[#E2E8F0] hover:bg-[#1E293B] transition-colors whitespace-nowrap shrink-0 cursor-pointer font-medium"
          >
            Все пропущенные ({missedSlotsList.length})
          </button>
          <button
            type="button"
            onClick={handleSelectGapToNow}
            className="px-2.5 py-1.5 rounded-md bg-[#0B0F17] text-[#CBD5E1] hover:bg-[#1E293B] hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Пробел до сейчас
          </button>
          {[
            { label: '+30м', slots: 2 },
            { label: '+1ч', slots: 4 },
            { label: '+2ч', slots: 8 },
          ].map((b) => (
            <button
              key={b.label}
              type="button"
              onClick={() => handleQuickDuration(b.slots)}
              className="px-2 py-1.5 font-mono tabular-nums rounded-md bg-[#0B0F17] text-[#94A3B8] hover:text-white hover:bg-[#1E293B] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {b.label}
            </button>
          ))}
          {selectedSlots.length > 0 && (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => void onClearSlots(selectedDay.dateKey, selectedSlots)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md text-[#FCA5A5] hover:bg-[#7F1D1D]/30 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
              >
                <Eraser className="w-3.5 h-3.5" />
                Очистить
              </button>
              <button
                type="button"
                onClick={() => onChangeSelectedSlots([])}
                className="px-2 py-1.5 text-[#94A3B8] hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
              >
                Снять ({selectedSlots.length})
              </button>
            </>
          )}
        </div>

        <div className="font-mono tabular-nums text-[#94A3B8]" data-testid="selected-slots-summary">
          {selectedSlots.length > 0
            ? `Выделено: ${selectedSlots.length} сл. · ${(selectedSlots.length * 0.25).toFixed(2)} ч (${slotRangeToLabel(selectedSlots)})`
            : `Размечено: ${st.loggedHours.toFixed(2)} / 24 ч (${st.coveragePct}%)`}
        </div>
      </div>

      {/* 4 Readable 6-Hour Rows (6 aligned hour blocks × 4 quarter-hour slots per row, LMB drag-select) */}
      <div className="space-y-2 select-none touch-none" data-testid="real-day-96-grid">
        {QUARTER_DAY_ROWS.map((row) => (
          <div
            key={row.offset}
            className="sm:grid sm:grid-cols-[52px_minmax(0,1fr)] sm:items-center sm:gap-2.5 space-y-1 sm:space-y-0"
          >
            <div className="flex items-baseline justify-between sm:flex-col sm:justify-center px-0.5 sm:px-0">
              <span className="text-xs font-medium text-[#CBD5E1] leading-tight">{row.label}</span>
              <span className="text-[10px] font-mono tabular-nums text-[#64748B] leading-tight">{row.range}</span>
            </div>

            <div className="grid grid-cols-3 sm:grid-cols-6 gap-x-2 gap-y-2 bg-[#0B0F17] px-2 py-1.5 rounded-md">
              {Array.from({ length: 6 }, (_, h) => {
                const hourStartSlot = row.offset + h * 4;
                const hourHm = slotIndexToHm(hourStartSlot);
                const isLastHourInRow = h === 5;
                const mobileRowEndHm = h === 2 ? slotIndexToHm(row.offset + 12) : null;

                return (
                  <div key={hourStartSlot} className="space-y-1 min-w-0" data-testid={`hour-block-${hourHm}`}>
                    <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-[#94A3B8] leading-none">
                      <span>{hourHm}</span>
                      {isLastHourInRow && <span className="text-[#64748B]">{row.endHm}</span>}
                      {mobileRowEndHm && <span className="sm:hidden text-[#64748B]">{mobileRowEndHm}</span>}
                    </div>

                    <div className="grid grid-cols-4 gap-[2px]">
                      {Array.from({ length: 4 }, (_, q) => {
                        const slot = hourStartSlot + q;
                        const entry = selectedDay.slots[slot] ?? null;
                        const isSel = selectedSet.has(slot);
                        const isNow = nowSlot === slot;
                        const isWake = wakeSlot === slot;
                        const isMissed = !entry && missedSet.has(slot);
                        const meta = entry ? ACTION_META[entry.actionId] : null;
                        const hm = slotIndexToHm(slot);

                        return (
                          <button
                            key={slot}
                            type="button"
                            aria-label={`Слот ${hm} ${meta ? meta.shortRu : isMissed ? 'пропущено' : 'пусто'}${entry?.note ? ` · заметка: ${entry.note}` : ''}`}
                            title={`${hm} — ${
                              meta
                                ? `${meta.labelRu}${
                                    entry?.dailyWillBorg !== null && entry?.dailyWillBorg !== undefined
                                      ? ` · бак ${entry.dailyWillBorg}/10`
                                      : ''
                                  }${entry?.note ? ` · «${entry.note}»` : ''}`
                                : isMissed
                                  ? 'Пропущенный слот (зажми ЛКМ и выдели)'
                                  : 'Не заполнено'
                            }`}
                            onPointerDown={(e) => {
                              if (e.button !== 0) return;
                              e.preventDefault();
                              if (e.shiftKey && anchorSlot !== null) {
                                onChangeSelectedSlots(buildRange(anchorSlot, slot));
                                return;
                              }
                              const additive = e.ctrlKey || e.metaKey;
                              const base = additive ? selectedSlots : [];
                              setDragBaseSelection(base);
                              setDragOrigin(slot);
                              setAnchorSlot(slot);
                              if (!additive && selectedSlots.length === 1 && selectedSlots[0] === slot) {
                                onChangeSelectedSlots([]);
                              } else {
                                onChangeSelectedSlots(mergeUniqueSorted(base, [slot]));
                              }
                            }}
                            onPointerEnter={() => {
                              if (dragOrigin !== null) {
                                const dragged = buildRange(dragOrigin, slot);
                                onChangeSelectedSlots(mergeUniqueSorted(dragBaseSelection, dragged));
                              }
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                handleCellToggle(slot, e.shiftKey);
                              }
                            }}
                            style={{
                              backgroundColor: meta ? meta.color : isMissed ? '#1A2438' : '#151E2E',
                              opacity: isSel ? 1 : meta ? 0.94 : isMissed ? 0.92 : 0.72,
                            }}
                            className={`h-6 rounded-[3px] transition-transform cursor-pointer relative ${
                              isSel
                                ? 'ring-2 ring-white z-10 scale-y-105'
                                : isNow
                                  ? 'ring-1 ring-[#38BDF8]'
                                  : isWake
                                    ? 'ring-1 ring-[#FBBF24]'
                                    : isMissed
                                      ? 'border border-dashed border-[#38BDF8]/40 hover:border-[#38BDF8]'
                                      : 'hover:opacity-100'
                            }`}
                          >
                            {entry?.note && (
                              <span
                                aria-hidden="true"
                                className="absolute top-[2px] right-[2px] w-1 h-1 rounded-full bg-white/95 pointer-events-none"
                              />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      {/* Clean Single-Row Daily Totals Strip (No Nested Card Boxes) */}
      <div className="grid grid-cols-3 sm:grid-cols-7 gap-x-4 gap-y-2 pt-2 border-t border-[#1E293B] text-xs">
        {[
          { label: 'Сон', val: `${effectiveSleep.toFixed(2)} ч`, color: '#818CF8' },
          { label: 'Работа', val: `${st.workHours.toFixed(2)} ч`, color: '#10B981' },
          { label: 'Практика', val: `${st.practiceHours.toFixed(2)} ч`, color: '#38BDF8' },
          { label: 'Еда / быт', val: `${st.mealChoresHours.toFixed(2)} ч (${st.mealsCount}×)`, color: '#F59E0B' },
          { label: 'Отдых', val: `${st.cleanRestHours.toFixed(2)} ч`, color: '#34D399' },
          {
            label: 'YouTube',
            val: `${st.youtubeHours.toFixed(2)} ч`,
            color: st.youtubeHours > 0.5 ? '#FCA5A5' : '#94A3B8',
          },
          { label: 'Покрытие', val: `${st.coveragePct}%`, color: '#E2E8F0' },
        ].map((item) => (
          <div key={item.label} className="min-w-0">
            <div className="text-[11px] text-[#64748B] truncate">{item.label}</div>
            <div className="font-mono tabular-nums font-semibold truncate" style={{ color: item.color }}>
              {item.val}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
