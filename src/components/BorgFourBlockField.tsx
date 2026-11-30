import React from 'react';
import {
  BorgBlockSpec,
  borgToPct,
  computeBorgFromBlockFraction,
  getBorgBlockCenter,
  getBorgBlockIndex,
  hasBorgPrecisionPin,
} from '../sim/experiments';

export interface BorgGhostMark {
  label: string;
  value: number;
  opacity: number;
}

export interface BorgFourBlockFieldProps {
  id: string;
  label: string;
  value: number;
  blocks: readonly BorgBlockSpec[];
  accentColor: string;
  ghostMarks?: BorgGhostMark[];
  onChange: (nextBorg: number) => void;
}

function formatBorgCompact(val: number): string {
  const rounded = Math.round(val * 20) / 20;
  if (Math.abs(rounded - Math.round(rounded)) < 1e-5) {
    return rounded.toFixed(1);
  }
  if (Math.abs(rounded * 10 - Math.round(rounded * 10)) < 1e-5) {
    return rounded.toFixed(1);
  }
  return rounded.toFixed(2);
}

function formatPctCompact(val: number): string {
  const pct = borgToPct(val);
  return Number.isInteger(pct) ? `${pct}%` : `${pct.toFixed(1)}%`;
}

export const BorgFourBlockField: React.FC<BorgFourBlockFieldProps> = ({
  id,
  label,
  value,
  blocks,
  accentColor,
  ghostMarks = [],
  onChange,
}) => {
  const activeBlockIdx = getBorgBlockIndex(value);
  const activeBlock = blocks[activeBlockIdx] ?? blocks[2];
  const isPinned = hasBorgPrecisionPin(value);

  const handleSingleClick = (block: BorgBlockSpec, e: React.MouseEvent<HTMLButtonElement>) => {
    // Ignore the second click of a double-click gesture so onDoubleClick sets the precision pin cleanly
    if (e.detail >= 2) return;
    // Single click selects canonical block center — or resets an existing precision pin back to block center!
    onChange(getBorgBlockCenter(block.index));
  };

  const handleDoubleClick = (block: BorgBlockSpec, e: React.MouseEvent<HTMLButtonElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    let relX = 0.72;
    if (rect.width > 0 && (e.clientX !== 0 || e.clientY !== 0)) {
      relX = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    }
    let nextVal = computeBorgFromBlockFraction(block.index, relX);
    // If double-clicked right on the dead center, nudge by +0.15 so precision pin visibly engages
    if (Math.abs(nextVal - block.centerBorg) < 0.02) {
      nextVal = computeBorgFromBlockFraction(block.index, Math.min(1, relX + 0.08));
    }
    onChange(nextVal);
  };

  return (
    <div className="space-y-1.5" data-testid={`${id}-four-blocks`} data-borg-value={value}>
      <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
        <span className="font-medium text-[#E2E8F0]">{label}</span>
        <div className="flex items-baseline gap-2 font-mono tabular-nums">
          <span className="text-[11px] text-[#94A3B8]">
            {activeBlock.titleRu}
            {isPinned ? ' · точная метка' : ''}
          </span>
          <span
            className="text-xs font-semibold"
            style={{ color: accentColor }}
            data-testid={`${id}-value-readout`}
          >
            {formatPctCompact(value)} ({formatBorgCompact(value)}/10)
          </span>
        </div>
      </div>

      <div
        role="group"
        aria-label={label}
        className="grid grid-cols-2 sm:grid-cols-4 gap-1.5"
      >
        {blocks.map((block) => {
          const isSelected = block.index === activeBlockIdx;
          const subBlockRatio = isSelected
            ? Math.max(0, Math.min(1, (value - block.minBorg) / 2.5))
            : 0;
          const blockGhosts = ghostMarks.filter((g) => getBorgBlockIndex(g.value) === block.index);

          return (
            <button
              key={block.index}
              type="button"
              data-testid={`${id}-block-${block.index}`}
              data-selected={isSelected ? 'true' : 'false'}
              data-pinned={isSelected && isPinned ? 'true' : 'false'}
              aria-pressed={isSelected}
              title={
                isSelected && isPinned
                  ? `${block.titleRu} (${formatPctCompact(value)}) — 1 клик сбросит точную метку к центру блока (${formatPctCompact(block.centerBorg)}), 2× клик передвинет метку`
                  : `${block.titleRu} (${block.rangePctLabel}) — 1 клик выберет блок, 2× клик поставит точную метку в месте клика`
              }
              onClick={(e) => handleSingleClick(block, e)}
              onDoubleClick={(e) => handleDoubleClick(block, e)}
              style={
                isSelected
                  ? {
                      borderColor: accentColor,
                      backgroundColor: '#162133',
                    }
                  : undefined
              }
              className={`relative text-left px-2.5 pt-2 pb-2.5 rounded-md border transition-colors cursor-pointer select-none overflow-hidden ${
                isSelected
                  ? 'text-white ring-1 ring-white/15'
                  : 'bg-[#0B0F17] border-[#1E293B] text-[#CBD5E1] hover:border-[#334155] hover:text-white'
              }`}
            >
              <div className="flex items-baseline justify-between gap-1">
                <span className="text-xs font-medium truncate">{block.titleRu}</span>
                <span className="text-[10px] font-mono tabular-nums text-[#64748B] shrink-0">
                  {block.rangePctLabel}
                </span>
              </div>
              <div className="text-[10px] text-[#94A3B8] truncate mt-0.5">{block.hintRu}</div>

              {/* Sub-block visual gauge + precision pin + optional -15m ghost tick */}
              <div className="relative h-1.5 mt-2 rounded-xs bg-[#1E293B]/90 overflow-visible">
                {isSelected && (
                  <div
                    className="h-full rounded-xs transition-all duration-100"
                    style={{
                      width: isPinned ? `${Math.max(6, subBlockRatio * 100)}%` : '100%',
                      backgroundColor: accentColor,
                      opacity: isPinned ? 0.92 : 0.72,
                    }}
                  />
                )}

                {/* Precision pin marker set by double-click */}
                {isSelected && isPinned && (
                  <span
                    aria-hidden="true"
                    data-testid={`${id}-precision-pin`}
                    style={{ left: `${subBlockRatio * 100}%` }}
                    className="absolute top-[-3px] bottom-[-3px] w-[3px] -translate-x-1/2 rounded-full bg-white shadow-[0_0_6px_rgba(255,255,255,0.95)] pointer-events-none"
                  />
                )}

                {/* Onion-skin -15m ghost marks inside this block */}
                {blockGhosts.map((g, gi) => {
                  const gRel = Math.max(0, Math.min(1, (g.value - block.minBorg) / 2.5));
                  return (
                    <span
                      key={`${g.label}-${gi}`}
                      aria-hidden="true"
                      title={`${g.label}: ${formatPctCompact(g.value)}`}
                      style={{
                        left: `${gRel * 100}%`,
                        opacity: g.opacity,
                      }}
                      className="absolute top-[-3px] bottom-[-3px] w-[2px] -translate-x-1/2 bg-white/90 pointer-events-none"
                    />
                  );
                })}
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
};
