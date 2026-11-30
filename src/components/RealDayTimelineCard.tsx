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
import { computeLiveSlotCursor } from '../utils/slotTimelineAndChime';

export interface PlannedQuestTimelinePreview {
  code: string;
  titleRu: string;
  slotIndices: number[];
  color: string;
}

export interface RealDayTimelineGridProps {
  todayDateKey: string;
  selectedDay: RealDayRecord;
  wakeTimeHm: string;
  selectedSlots: number[];
  nowMs?: number;
  plannedQuestPreview?: PlannedQuestTimelinePreview | null;
  onChangeSelectedSlots: (slots: number[], meta?: { isAutoSingleSlot?: boolean }) => void;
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
  nowMs,
  plannedQuestPreview = null,
  onChangeSelectedSlots,
  onClearSlots,
  busy = false,
}) => {
  const [anchorSlot, setAnchorSlot] = useState<number | null>(null);
  const [dragOrigin, setDragOrigin] = useState<number | null>(null);
  const [dragBaseSelection, setDragBaseSelection] = useState<number[]>([]);
  const [fallbackNowMs, setFallbackNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    if (nowMs !== undefined) return;
    const id = window.setInterval(() => setFallbackNowMs(Date.now()), 5000);
    return () => window.clearInterval(id);
  }, [nowMs]);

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

  const isToday = selectedDay.dateKey === todayDateKey;
  const effectiveNowMs = nowMs ?? fallbackNowMs;
  const liveCursor = useMemo(() => computeLiveSlotCursor(effectiveNowMs), [effectiveNowMs]);
  const nowSlot = isToday ? liveCursor.nowSlot : null;
  const prevSlot = isToday ? liveCursor.previousCompletedSlot : null;

  const wakeSlot = useMemo(
    () => hmToSlotIndex(selectedDay.wakeTimeHm ?? wakeTimeHm),
    [selectedDay.wakeTimeHm, wakeTimeHm]
  );

  const missedSlotsList = useMemo(() => {
    const upTo = isToday ? Math.max(0, (nowSlot ?? 1) - 1) : TICKS_PER_DAY - 1;
    return findMissedSlotIndices(selectedDay, selectedDay.wakeTimeHm ?? wakeTimeHm, upTo);
  }, [selectedDay, isToday, nowSlot, wakeTimeHm]);

  const missedSet = useMemo(() => new Set(missedSlotsList), [missedSlotsList]);
  const selectedSet = useMemo(() => new Set(selectedSlots), [selectedSlots]);
  const plannedSet = useMemo(
    () => new Set(isToday && plannedQuestPreview ? plannedQuestPreview.slotIndices : []),
    [isToday, plannedQuestPreview]
  );

  const handleCellToggle = (slot: number, shiftKey: boolean) => {
    if (shiftKey && anchorSlot !== null) {
      onChangeSelectedSlots(buildRange(anchorSlot, slot), { isAutoSingleSlot: false });
      return;
    }
    setAnchorSlot(slot);
    if (selectedSlots.length === 1 && selectedSlots[0] === slot) {
      onChangeSelectedSlots([], { isAutoSingleSlot: false });
      return;
    }
    if (selectedSlots.includes(slot)) {
      onChangeSelectedSlots(
        selectedSlots.filter((s) => s !== slot),
        { isAutoSingleSlot: false }
      );
      return;
    }
    onChangeSelectedSlots([...selectedSlots, slot].sort((a, b) => a - b), { isAutoSingleSlot: false });
  };

  const handleSelectGapToNow = () => {
    const targetEnd = isToday ? (prevSlot ?? 0) : TICKS_PER_DAY - 1;
    let start = wakeSlot ?? 0;
    for (let i = targetEnd; i >= 0; i--) {
      if (selectedDay.slots[i]) {
        start = i + 1;
        break;
      }
    }
    if (start > targetEnd) {
      start = Math.max(0, targetEnd);
    }
    setAnchorSlot(start);
    onChangeSelectedSlots(buildRange(start, targetEnd), { isAutoSingleSlot: false });
  };

  const handleSelectAllMissed = () => {
    if (missedSlotsList.length === 0) {
      handleSelectGapToNow();
      return;
    }
    setAnchorSlot(missedSlotsList[0]);
    onChangeSelectedSlots(missedSlotsList, { isAutoSingleSlot: false });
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
        start = nowSlot !== null ? Math.max(0, nowSlot - slotsCount) : 48;
      }
    }
    const end = Math.min(TICKS_PER_DAY - 1, start + slotsCount - 1);
    setAnchorSlot(start);
    onChangeSelectedSlots(buildRange(start, end), { isAutoSingleSlot: false });
  };

  const st = selectedDay.stats;
  const effectiveSleep = getEffectiveDaySleepHours(selectedDay);
  const isPrevSelected = prevSlot !== null && selectedSlots.length === 1 && selectedSlots[0] === prevSlot;
  const isNowSelected = nowSlot !== null && selectedSlots.length === 1 && selectedSlots[0] === nowSlot;

  const singleSelectedEntry =
    selectedSlots.length === 1 ? (selectedDay.slots[selectedSlots[0]] ?? null) : null;

  return (
    <div className="space-y-3">
      {/* Compact Selection Toolbar with Auto-Previous 15m Slot & Current Live Slot */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          {prevSlot !== null && (
            <button
              type="button"
              data-testid="select-prev-slot-btn"
              onClick={() => {
                setAnchorSlot(prevSlot);
                onChangeSelectedSlots([prevSlot], { isAutoSingleSlot: true });
              }}
              className={`px-2.5 py-1.5 rounded-md font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer font-mono tabular-nums ${
                isPrevSelected
                  ? 'bg-[#172C46] text-white ring-1 ring-[#38BDF8]'
                  : 'bg-[#0B0F17] text-[#CBD5E1] hover:text-white hover:bg-[#1E293B]'
              }`}
            >
              Прошлый · {slotRangeToLabel([prevSlot])}
            </button>
          )}

          {nowSlot !== null && (
            <button
              type="button"
              data-testid="select-now-slot-btn"
              onClick={() => {
                setAnchorSlot(nowSlot);
                onChangeSelectedSlots([nowSlot], { isAutoSingleSlot: true });
              }}
              className={`px-2.5 py-1.5 rounded-md font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer font-mono tabular-nums ${
                isNowSelected
                  ? 'bg-[#172C46] text-white ring-1 ring-[#38BDF8]'
                  : 'bg-[#0B0F17] text-[#94A3B8] hover:text-white hover:bg-[#1E293B]'
              }`}
              title={`Текущий идущий слот (${liveCursor.currentHm} — прошло ${Math.floor(liveCursor.minutesIntoSlot)} из 15 мин)`}
            >
              Сейчас · {slotIndexToHm(nowSlot)} ({Math.floor(liveCursor.minutesIntoSlot)}/15м)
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
              {selectedSlots.length > 1 && (
                <button
                  type="button"
                  onClick={() =>
                    onChangeSelectedSlots(prevSlot !== null ? [prevSlot] : [], {
                      isAutoSingleSlot: prevSlot !== null,
                    })
                  }
                  className="px-2 py-1.5 text-[#94A3B8] hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
                >
                  К прошлому 15м
                </button>
              )}
            </>
          )}
        </div>

        <div className="font-mono tabular-nums text-xs" data-testid="selected-slots-summary">
          {selectedSlots.length === 1 ? (
            <span className="text-[#E2E8F0]">
              Выбран:{' '}
              <strong className="text-[#38BDF8] font-semibold">
                {slotRangeToLabel(selectedSlots)}
              </strong>{' '}
              <span className="text-[#94A3B8]">
                ({singleSelectedEntry ? ACTION_META[singleSelectedEntry.actionId].shortRu : 'не записан'})
              </span>
            </span>
          ) : selectedSlots.length > 1 ? (
            <span className="text-[#E2E8F0]">
              Выделено:{' '}
              <strong className="text-[#38BDF8] font-semibold">
                {selectedSlots.length} сл. · {(selectedSlots.length * 0.25).toFixed(2)} ч (
                {slotRangeToLabel(selectedSlots)})
              </strong>
            </span>
          ) : (
            <span className="text-[#94A3B8]">
              Размечено: {st.loggedHours.toFixed(2)} / 24 ч ({st.coveragePct}%)
            </span>
          )}
        </div>
      </div>

      {/* 4 Readable 6-Hour Rows (with proportional white sub-slot live arrow underneath current 15m block) */}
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

            <div className="grid grid-cols-3 sm:grid-cols-6 gap-x-2 gap-y-3 bg-[#0B0F17] px-2 pt-1.5 pb-3 rounded-md">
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

                    <div className="grid grid-cols-4 gap-[3px]">
                      {Array.from({ length: 4 }, (_, q) => {
                        const slot = hourStartSlot + q;
                        const entry = selectedDay.slots[slot] ?? null;
                        const isSel = selectedSet.has(slot);
                        const isNow = nowSlot === slot;
                        const isWake = wakeSlot === slot;
                        const isMissed = !entry && missedSet.has(slot);
                        const isPlannedQuest = !entry && plannedSet.has(slot);
                        const plannedColor = plannedQuestPreview?.color ?? '#D946EF';
                        const meta = entry ? ACTION_META[entry.actionId] : null;
                        const hm = slotIndexToHm(slot);

                        const cellBg = meta
                          ? meta.color
                          : isSel
                            ? '#183B5E'
                            : isMissed
                              ? '#1A2438'
                              : '#151E2E';

                        const hatchedStyle =
                          isPlannedQuest && !meta
                            ? {
                                backgroundImage: `repeating-linear-gradient(135deg, ${plannedColor}48 0px, ${plannedColor}48 3px, rgba(15,23,42,0.88) 3px, rgba(15,23,42,0.88) 7px)`,
                              }
                            : undefined;

                        return (
                          <button
                            key={slot}
                            type="button"
                            data-slot-index={slot}
                            data-selected={isSel ? 'true' : 'false'}
                            data-quest-hatched={isPlannedQuest ? 'true' : undefined}
                            aria-pressed={isSel}
                            aria-label={`Слот ${hm} ${meta ? meta.shortRu : isPlannedQuest ? `план квеста ${plannedQuestPreview?.code}` : isMissed ? 'пропущено' : 'пусто'}${isSel ? ' · выбран' : ''}${isNow ? ` · сейчас ${liveCursor.currentHm}` : ''}${entry?.note ? ` · заметка: ${entry.note}` : ''}`}
                            title={`${slotRangeToLabel([slot])} — ${
                              meta
                                ? `${meta.labelRu}${
                                    entry?.dailyWillBorg !== null && entry?.dailyWillBorg !== undefined
                                      ? ` · бак ${entry.dailyWillBorg}/10`
                                      : ''
                                  }${entry?.note ? ` · «${entry.note}»` : ''}`
                                : isPlannedQuest
                                  ? `План квеста ${plannedQuestPreview?.code}: ${plannedQuestPreview?.titleRu}`
                                  : isMissed
                                    ? 'Пропущенный слот (клик или зажми ЛКМ)'
                                    : 'Не заполнено'
                            }${isNow ? ` · Сейчас ${liveCursor.currentHm} (${liveCursor.minutesIntoSlot.toFixed(1)}/15 мин)` : ''}`}
                            onPointerDown={(e) => {
                              if (e.button !== 0) return;
                              e.preventDefault();
                              if (e.shiftKey && anchorSlot !== null) {
                                onChangeSelectedSlots(buildRange(anchorSlot, slot), {
                                  isAutoSingleSlot: false,
                                });
                                return;
                              }
                              const additive = e.ctrlKey || e.metaKey;
                              const base = additive ? selectedSlots : [];
                              setDragBaseSelection(base);
                              setDragOrigin(slot);
                              setAnchorSlot(slot);
                              if (!additive && selectedSlots.length === 1 && selectedSlots[0] === slot) {
                                onChangeSelectedSlots([], { isAutoSingleSlot: false });
                              } else {
                                onChangeSelectedSlots(mergeUniqueSorted(base, [slot]), {
                                  isAutoSingleSlot: false,
                                });
                              }
                            }}
                            onPointerEnter={() => {
                              if (dragOrigin !== null) {
                                const dragged = buildRange(dragOrigin, slot);
                                onChangeSelectedSlots(mergeUniqueSorted(dragBaseSelection, dragged), {
                                  isAutoSingleSlot: false,
                                });
                              }
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                handleCellToggle(slot, e.shiftKey);
                              }
                            }}
                            style={{
                              backgroundColor: cellBg,
                              ...hatchedStyle,
                              opacity: isSel ? 1 : meta ? 0.94 : isPlannedQuest ? 0.96 : isMissed ? 0.92 : 0.72,
                              ...(isPlannedQuest && !isSel
                                ? { borderColor: `${plannedColor}99` }
                                : {}),
                            }}
                            className={`h-6 rounded-[3px] transition-all duration-100 cursor-pointer relative overflow-visible ${
                              isSel
                                ? meta
                                  ? 'ring-2 ring-white shadow-[0_0_0_2px_#0B0F17,0_0_10px_rgba(255,255,255,0.5)] z-20 scale-y-110'
                                  : 'ring-2 ring-[#38BDF8] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.9),0_0_10px_rgba(56,189,248,0.5)] z-20 scale-y-110'
                                : isWake
                                  ? 'ring-1 ring-[#FBBF24]'
                                  : isNow
                                    ? 'ring-1 ring-white/55'
                                    : isPlannedQuest
                                      ? 'border border-dashed hover:opacity-100'
                                      : isMissed
                                        ? 'border border-dashed border-[#38BDF8]/40 hover:border-[#38BDF8]'
                                        : 'hover:opacity-100'
                            }`}
                          >
                            {/* Unmistakable center target marker on selected slot(s) */}
                            {isSel && (
                              <span
                                aria-hidden="true"
                                data-testid={`selected-slot-pip-${slot}`}
                                className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-1.5 h-1.5 rounded-full bg-white shadow-[0_0_3px_rgba(0,0,0,0.85)] pointer-events-none"
                              />
                            )}

                            {/* Note indicator dot */}
                            {entry?.note && (
                              <span
                                aria-hidden="true"
                                className="absolute top-[2px] right-[2px] w-1 h-1 rounded-full bg-white/95 pointer-events-none"
                              />
                            )}

                            {/* White proportional sub-slot arrow underneath the currently running 15m block (e.g. 5m = 33.3% = 1/3) */}
                            {isNow && (
                              <span
                                aria-hidden="true"
                                data-testid="live-subslot-arrow"
                                data-slot={slot}
                                data-progress-pct={liveCursor.progressPercent}
                                style={{ left: `${liveCursor.progressPercent}%` }}
                                className="absolute bottom-[-8px] -translate-x-1/2 flex flex-col items-center pointer-events-none z-30"
                              >
                                <span className="w-[1.5px] h-[5px] bg-white rounded-full shadow-[0_0_3px_rgba(0,0,0,0.95)]" />
                                <svg
                                  width="8"
                                  height="6"
                                  viewBox="0 0 8 6"
                                  fill="none"
                                  className="-mt-[1px] drop-shadow-[0_1px_2px_rgba(0,0,0,0.95)]"
                                >
                                  <path d="M4 0L8 6H0L4 0Z" fill="#FFFFFF" />
                                </svg>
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
          </div>
        ))}
      </div>

      {/* Legend + Clean Single-Row Daily Totals Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#94A3B8] pt-0.5">
        <div className="flex flex-wrap items-center gap-3">
          {isToday && (
            <span className="inline-flex items-center gap-1.5 font-mono tabular-nums text-[#CBD5E1]">
              <svg width="8" height="6" viewBox="0 0 8 6" fill="none" aria-hidden="true">
                <path d="M4 0L8 6H0L4 0Z" fill="#FFFFFF" />
              </svg>
              <span>
                Сейчас {liveCursor.currentHm} · {Math.floor(liveCursor.minutesIntoSlot)}/15 мин (
                {Math.round(liveCursor.progressPercent)}% слота {slotIndexToHm(liveCursor.nowSlot)})
              </span>
            </span>
          )}
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-[2px] bg-[#183B5E] ring-1 ring-[#38BDF8] inline-flex items-center justify-center">
              <span className="w-1 h-1 rounded-full bg-white" />
            </span>
            <span>Выбранный слот для записи</span>
          </span>
          {isToday && plannedQuestPreview && plannedSet.size > 0 && (
            <span
              className="inline-flex items-center gap-1.5 text-[#E2E8F0]"
              data-testid="planned-quest-hatch-legend"
            >
              <span
                className="w-3 h-2.5 rounded-[2px] border border-dashed"
                style={{
                  borderColor: plannedQuestPreview.color,
                  backgroundImage: `repeating-linear-gradient(135deg, ${plannedQuestPreview.color}66 0px, ${plannedQuestPreview.color}66 2px, rgba(15,23,42,0.9) 2px, rgba(15,23,42,0.9) 5px)`,
                }}
              />
              <span>
                План {plannedQuestPreview.code} ({plannedSet.size} сл. · {(plannedSet.size * 0.25).toFixed(2)} ч)
              </span>
            </span>
          )}
        </div>
        <span className="font-mono tabular-nums text-[#64748B]">
          Покрытие суток: {st.loggedHours.toFixed(2)} / 24 ч ({st.coveragePct}%)
        </span>
      </div>

      <div className="grid grid-cols-4 sm:grid-cols-8 gap-x-3 gap-y-2 pt-2 border-t border-[#1E293B] text-xs">
        {[
          { label: 'Сон', val: `${effectiveSleep.toFixed(2)} ч`, color: '#818CF8' },
          { label: 'Работа', val: `${st.workHours.toFixed(2)} ч`, color: '#10B981' },
          { label: 'Практика', val: `${st.practiceHours.toFixed(2)} ч`, color: '#38BDF8' },
          { label: 'Дхьяна', val: `${(st.dhyanaHours ?? 0).toFixed(2)} ч`, color: '#D946EF' },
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
