import React, { useEffect, useRef } from 'react';
import { ACTION_META, ActionId, ActionMeta, SimState, TICKS_PER_DAY } from '../sim/types';

interface ColonyCanvasProps {
  state: SimState;
  goalHours: number;
  activeModelName: string;
  customClockLabel?: string;
  customBannerLabel?: string;
}

interface StationCoord {
  id: ActionMeta['station'];
  x: number; // 0..1 normalized
  y: number; // 0..1 normalized
  w: number;
  h: number;
  title: string;
  subtitle: string;
  accent: string;
}

const STATIONS: StationCoord[] = [
  {
    id: 'bed',
    x: 0.05,
    y: 0.09,
    w: 0.24,
    h: 0.34,
    title: 'Кровать',
    subtitle: 'Сон · Циркадный ритм',
    accent: '#6366F1',
  },
  {
    id: 'deep_desk',
    x: 0.35,
    y: 0.09,
    w: 0.28,
    h: 0.34,
    title: 'Стол глубокой работы',
    subtitle: 'Код / Архитектура (1.0×)',
    accent: '#10B981',
  },
  {
    id: 'shallow_desk',
    x: 0.69,
    y: 0.09,
    w: 0.26,
    h: 0.34,
    title: 'Рутина + Шар 10с/20с',
    subtitle: 'Shorts / Двойной фарм',
    accent: '#0EA5E9',
  },
  {
    id: 'practice_mat',
    x: 0.05,
    y: 0.56,
    w: 0.24,
    h: 0.35,
    title: 'Зона практики',
    subtitle: 'Медитация · Цель 2 000 ч',
    accent: '#38BDF8',
  },
  {
    id: 'kitchen',
    x: 0.33,
    y: 0.56,
    w: 0.22,
    h: 0.35,
    title: 'Кухня и магазин',
    subtitle: 'Готовка · Еда · Быт',
    accent: '#F59E0B',
  },
  {
    id: 'rest_zone',
    x: 0.59,
    y: 0.56,
    w: 0.17,
    h: 0.35,
    title: 'Чистый отдых',
    subtitle: 'Прогулка · Чай',
    accent: '#A78BFA',
  },
  {
    id: 'couch',
    x: 0.80,
    y: 0.56,
    w: 0.15,
    h: 0.35,
    title: 'Диван YouTube',
    subtitle: 'Дофаминовая яма',
    accent: '#EF4444',
  },
];

function getStationCenter(stationId: StationCoord['id']): { x: number; y: number } {
  const st = STATIONS.find((s) => s.id === stationId) ?? STATIONS[0];
  return { x: st.x + st.w * 0.5, y: st.y + st.h * 0.54 };
}

export const ColonyCanvas: React.FC<ColonyCanvasProps> = ({
  state,
  goalHours,
  activeModelName,
  customClockLabel,
  customBannerLabel,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stateRef = useRef(state);
  const goalRef = useRef(goalHours);
  const modelNameRef = useRef(activeModelName);
  const clockLabelRef = useRef(customClockLabel);
  const bannerLabelRef = useRef(customBannerLabel);

  stateRef.current = state;
  goalRef.current = goalHours;
  modelNameRef.current = activeModelName;
  clockLabelRef.current = customClockLabel;
  bannerLabelRef.current = customBannerLabel;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const initMeta = ACTION_META[stateRef.current.lastAction] ?? ACTION_META[ActionId.SLEEP];
    const startPt = getStationCenter(initMeta.station);
    let pawnX = startPt.x;
    let pawnY = startPt.y;
    let rafId = 0;

    const render = (nowMs: number) => {
      const s = stateRef.current;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      const width = Math.max(320, Math.round(rect.width));
      const height = Math.max(260, Math.round(rect.height));

      if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
      }

      ctx.save();
      ctx.scale(dpr, dpr);

      // 1. Floor background & subtle RimWorld tactical tile grid
      const hour = (s.tickInDay / TICKS_PER_DAY) * 24;
      const isNight = hour >= 23 || hour < 7;
      ctx.fillStyle = isNight ? '#0A0E16' : '#0E1420';
      ctx.fillRect(0, 0, width, height);

      const tile = 28;
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.05)';
      ctx.lineWidth = 1;
      for (let gx = 0; gx < width; gx += tile) {
        ctx.beginPath();
        ctx.moveTo(gx, 0);
        ctx.lineTo(gx, height);
        ctx.stroke();
      }
      for (let gy = 0; gy < height; gy += tile) {
        ctx.beginPath();
        ctx.moveTo(0, gy);
        ctx.lineTo(width, gy);
        ctx.stroke();
      }

      // Hallway runner line connecting top & bottom zones
      ctx.fillStyle = 'rgba(30, 41, 59, 0.45)';
      ctx.fillRect(width * 0.04, height * 0.46, width * 0.92, height * 0.07);

      const activeMeta = ACTION_META[s.lastAction] ?? ACTION_META[ActionId.CLEAN_REST];
      const activeStation = activeMeta.station;
      const isPulseActive = s.lastAction === ActionId.PULSE_WORK || s.lastAction === ActionId.PULSE_CHORES;
      const isDhyanaActive = s.lastAction === ActionId.DHYANA;
      const isMentalBreak = s.breakType !== 'NONE';

      // 2. Draw all 7 stations
      for (const st of STATIONS) {
        const sx = st.x * width;
        const sy = st.y * height;
        const sw = st.w * width;
        const sh = st.h * height;
        const isActive = st.id === activeStation;
        const stationAccent = isActive && isDhyanaActive ? '#D946EF' : st.accent;

        // Room floor plate
        ctx.fillStyle = isActive ? 'rgba(24, 34, 52, 0.95)' : 'rgba(17, 24, 38, 0.85)';
        ctx.strokeStyle = isActive ? stationAccent : 'rgba(51, 65, 85, 0.65)';
        ctx.lineWidth = isActive ? 1.75 : 1;

        ctx.beginPath();
        ctx.roundRect(sx, sy, sw, sh, 6);
        ctx.fill();
        ctx.stroke();

        // Subtle overhead light wash when active
        if (isActive) {
          const grad = ctx.createRadialGradient(
            sx + sw * 0.5,
            sy + sh * 0.5,
            6,
            sx + sw * 0.5,
            sy + sh * 0.5,
            Math.max(sw, sh) * 0.72
          );
          grad.addColorStop(0, `${stationAccent}24`);
          grad.addColorStop(1, 'rgba(0,0,0,0)');
          ctx.fillStyle = grad;
          ctx.fillRect(sx, sy, sw, sh);
        }

        // Furniture props inside each station (minimal architectural top-down geometry)
        ctx.save();
        const cx = sx + sw * 0.5;
        const cy = sy + sh * 0.54;
        if (st.id === 'bed') {
          ctx.fillStyle = '#1E293B';
          ctx.fillRect(cx - 28, cy - 18, 56, 36);
          ctx.fillStyle = '#4F46E5';
          ctx.fillRect(cx - 26, cy - 4, 52, 20);
          ctx.fillStyle = '#CBD5E1';
          ctx.fillRect(cx - 22, cy - 14, 18, 9);
          ctx.fillRect(cx + 4, cy - 14, 18, 9);
        } else if (st.id === 'deep_desk' || st.id === 'shallow_desk') {
          ctx.fillStyle = '#263247';
          ctx.fillRect(cx - 32, cy - 22, 64, 18);
          ctx.fillStyle = isActive ? st.accent : '#475569';
          ctx.fillRect(cx - 20, cy - 18, 18, 5);
          ctx.fillRect(cx + 2, cy - 18, 18, 5);
          // Chair
          ctx.fillStyle = '#1E293B';
          ctx.beginPath();
          ctx.arc(cx, cy + 12, 10, 0, Math.PI * 2);
          ctx.fill();
        } else if (st.id === 'practice_mat') {
          ctx.fillStyle = isDhyanaActive ? '#261738' : '#16283B';
          ctx.strokeStyle = isDhyanaActive ? '#D946EF88' : '#38BDF866';
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.roundRect(cx - 26, cy - 16, 52, 32, 8);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = isDhyanaActive ? '#D946EF55' : '#0EA5E955';
          ctx.beginPath();
          ctx.arc(cx, cy, 10, 0, Math.PI * 2);
          ctx.fill();
        } else if (st.id === 'kitchen') {
          ctx.fillStyle = '#293548';
          ctx.fillRect(cx - 28, cy - 20, 56, 14);
          ctx.fillStyle = '#F59E0B88';
          ctx.beginPath();
          ctx.arc(cx - 12, cy - 13, 4, 0, Math.PI * 2);
          ctx.arc(cx + 12, cy - 13, 4, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#1E293B';
          ctx.fillRect(cx - 18, cy + 4, 36, 14);
        } else if (st.id === 'rest_zone') {
          ctx.fillStyle = '#2A2344';
          ctx.beginPath();
          ctx.arc(cx, cy, 18, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#10B98188';
          ctx.beginPath();
          ctx.arc(cx + 18, cy - 14, 6, 0, Math.PI * 2);
          ctx.fill();
        } else if (st.id === 'couch') {
          ctx.fillStyle = '#3B1D24';
          ctx.beginPath();
          ctx.roundRect(cx - 22, cy - 10, 44, 20, 5);
          ctx.fill();
          // TV screen flickering if YouTube active
          const tvBright = isActive ? 0.55 + Math.sin(nowMs * 0.015) * 0.25 : 0.25;
          ctx.fillStyle = `rgba(239, 68, 68, ${tvBright})`;
          ctx.fillRect(cx - 16, cy - 24, 32, 4);
        }
        ctx.restore();

        // Station header label
        ctx.fillStyle = isActive ? '#F8FAFC' : '#94A3B8';
        ctx.font = '600 11px "Manrope", sans-serif';
        ctx.fillText(st.title, sx + 10, sy + 17);

        ctx.fillStyle = '#64748B';
        ctx.font = '400 10px "IBM Plex Sans", sans-serif';
        ctx.fillText(st.subtitle, sx + 10, sy + sh - 9);
      }

      // 3. Smoothly move colonist pawn toward active station
      const target = getStationCenter(activeStation);
      pawnX += (target.x - pawnX) * 0.14;
      pawnY += (target.y - pawnY) * 0.14;

      const px = pawnX * width;
      const py = pawnY * height + Math.sin(nowMs * 0.005) * 1.5;

      // 4. 10s/20s Pulse Expanding Cerulean Ring Aura or Dhyana Lotus Ring Aura
      if (isPulseActive) {
        const phase = (nowMs % 1800) / 1800;
        const radius = 14 + phase * 32;
        ctx.strokeStyle = `rgba(56, 189, 248, ${(1 - phase) * 0.85})`;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.arc(px, py, radius, 0, Math.PI * 2);
        ctx.stroke();

        const phase2 = ((nowMs + 900) % 1800) / 1800;
        ctx.strokeStyle = `rgba(34, 211, 238, ${(1 - phase2) * 0.6})`;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(px, py, 14 + phase2 * 32, 0, Math.PI * 2);
        ctx.stroke();
      } else if (isDhyanaActive) {
        const phase = (nowMs % 2800) / 2800;
        const breakthrough = (s.dhyanaBreakthroughTicks ?? 0) > 0;
        ctx.strokeStyle = breakthrough
          ? `rgba(240, 171, 252, ${(1 - phase) * 0.9})`
          : `rgba(217, 70, 239, ${(1 - phase) * 0.72})`;
        ctx.lineWidth = breakthrough ? 2.4 : 1.7;
        ctx.beginPath();
        ctx.arc(px, py, 13 + phase * 26, 0, Math.PI * 2);
        ctx.stroke();
      }

      // 5. RimWorld-style Colonist Pawn (shadow + torso + head)
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      ctx.beginPath();
      ctx.ellipse(px, py + 12, 12, 5, 0, 0, Math.PI * 2);
      ctx.fill();

      // Body
      ctx.fillStyle = isMentalBreak ? '#EF4444' : s.cnsComa ? '#F59E0B' : activeMeta.color;
      ctx.strokeStyle = '#0B0F17';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(px - 9, py - 2, 18, 14, 6);
      ctx.fill();
      ctx.stroke();

      // Head
      ctx.fillStyle = '#F1D4B3';
      ctx.beginPath();
      ctx.arc(px, py - 8, 8.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Eyes
      ctx.fillStyle = '#0F172A';
      if (s.lastAction === ActionId.SLEEP) {
        ctx.fillRect(px - 4.5, py - 8, 3, 1.2);
        ctx.fillRect(px + 1.5, py - 8, 3, 1.2);
      } else {
        ctx.beginPath();
        ctx.arc(px - 3, py - 8.5, 1.3, 0, Math.PI * 2);
        ctx.arc(px + 3, py - 8.5, 1.3, 0, Math.PI * 2);
        ctx.fill();
      }

      // 6. Floating action label + skill bar above pawn
      const bannerText = bannerLabelRef.current
        ? bannerLabelRef.current
        : isMentalBreak
          ? `СРЫВ (${s.breakType}): ${s.breakType === 'EXTREME' ? 'Истощение' : 'YouTube binge'}`
          : isPulseActive
            ? `Шар 10с/20с · Свежесть ${Math.round(s.pulseFreshness * 100)}%`
            : activeMeta.labelRu;

      ctx.font = '600 11px "IBM Plex Sans", sans-serif';
      const tw = ctx.measureText(bannerText).width;
      const bx = Math.max(12, Math.min(width - tw - 28, px - tw / 2 - 8));
      const by = py < height * 0.52 ? Math.min(height - 30, py + 18) : Math.max(36, py - 40);

      ctx.fillStyle = isMentalBreak ? 'rgba(127, 29, 29, 0.94)' : 'rgba(11, 15, 23, 0.9)';
      ctx.strokeStyle = isMentalBreak ? '#EF4444' : activeMeta.color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(bx, by, tw + 16, 20, 4);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = isMentalBreak ? '#FEE2E2' : '#F8FAFC';
      ctx.fillText(bannerText, bx + 8, by + 13.5);

      // 7. Top-left minimal HUD overlay: Clock + Day/Date + Practice Lv.1->20
      const hh = String(Math.floor((s.tickInDay / TICKS_PER_DAY) * 24)).padStart(2, '0');
      const mm = String((s.tickInDay % 4) * 15).padStart(2, '0');
      const practiceLv = Math.min(20, Math.max(1, Math.floor(1 + (s.totalPracticeHours / goalRef.current) * 19)));
      const clockText = clockLabelRef.current ?? `День ${s.day} · ${hh}:${mm}`;

      ctx.fillStyle = 'rgba(11, 15, 23, 0.82)';
      ctx.fillRect(0, 0, width, 28);
      ctx.strokeStyle = 'rgba(35, 46, 66, 0.9)';
      ctx.beginPath();
      ctx.moveTo(0, 28);
      ctx.lineTo(width, 28);
      ctx.stroke();

      ctx.fillStyle = '#E2E8F0';
      ctx.font = '600 11px "JetBrains Mono", monospace';
      ctx.fillText(clockText, 12, 18);
      const clockWidth = ctx.measureText(clockText).width;

      ctx.fillStyle = '#38BDF8';
      ctx.fillText(
        `Практика Lv.${practiceLv} · ${s.totalPracticeHours.toFixed(1)} / ${goalRef.current} ч`,
        Math.max(142, Math.round(clockWidth + 28)),
        18
      );

      ctx.fillStyle = '#94A3B8';
      ctx.textAlign = 'right';
      ctx.fillText(modelNameRef.current, width - 12, 18);
      ctx.textAlign = 'left';

      // CNS Coma alert bar along bottom if active in virtual simulation
      if (s.cnsComa) {
        ctx.fillStyle = 'rgba(127, 29, 29, 0.9)';
        ctx.fillRect(0, height - 24, width, 24);
        ctx.fillStyle = '#FCA5A5';
        ctx.font = '600 11px "IBM Plex Sans", sans-serif';
        ctx.fillText(
          `Истощение резерва ЦНС в симуляции: ${s.macroWill.toFixed(0)}% (выход при ≥45%)`,
          12,
          height - 8
        );
      }

      ctx.restore();
      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(rafId);
  }, []);

  return (
    <div className="relative w-full h-[360px] lg:h-[400px] bg-[#0A0E16] border border-[#232E42] rounded-lg overflow-hidden">
      <canvas
        ref={canvasRef}
        data-testid="colony-canvas"
        aria-label="2D-комната цифрового двойника"
        className="w-full h-full block"
      />
    </div>
  );
};
