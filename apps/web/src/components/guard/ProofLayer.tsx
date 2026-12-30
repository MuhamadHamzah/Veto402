'use client';

import { useEffect, useRef, useState } from 'react';
import type { Part } from './parts';

export type Verdict = 'checking' | 'genuine' | 'refused';

const GAP = 1;
/** The layers light up one after the other, like the contract follows them. */
const LAYER_MS = 300;
const SPREAD_MS = 280;
const LEVELS: Record<Verdict, number> = { checking: 0.34, genuine: 1, refused: 0.14 };

/** Looks random, but is the same for each square whenever it is drawn. */
const scatter = (i: number) => ((i * 7919) % 101) / 101;

/** One part of a proof, every byte as a square. With `onPick`, a click on one picks it. */
export function ProofLayer({
  part,
  rank,
  quote,
  changed,
  verdict,
  onPick,
}: {
  part: Part;
  /** Its place in the order in which the contract follows the proof. */
  rank: number;
  quote: Uint8Array;
  /** The byte that is not as the chip signed it. */
  changed?: number;
  verdict: Verdict;
  onPick?: (at: number) => void;
}) {
  const { title, meaning, from, to, columns, rgb } = part;
  const count = to - from;
  const rows = Math.ceil(count / columns);
  const canvas = useRef<HTMLCanvasElement>(null);
  const levels = useRef(new Float32Array(count));
  const [width, setWidth] = useState(0);
  const [hovered, setHovered] = useState<number>();
  const isChanged = changed !== undefined && changed >= from && changed < to;

  useEffect(() => {
    const observer = new ResizeObserver(([box]) => setWidth(box!.contentRect.width));
    observer.observe(canvas.current!);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const element = canvas.current!;
    const paper = element.getContext('2d');
    if (!paper || !width) return;
    const size = width / columns;
    const scale = window.devicePixelRatio || 1;
    element.width = Math.round(width * scale);
    element.height = Math.round(rows * size * scale);
    paper.scale(scale, scale);
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const target = LEVELS[verdict];
    const start = performance.now();
    let frame = 0;

    const square = (i: number, room = 0): [number, number, number, number] => {
      const [x, y] = [(i % columns) * size, Math.floor(i / columns) * size];
      return [x - room, y - room, size - GAP + 2 * room, size - GAP + 2 * room];
    };
    const draw = (now: number) => {
      const isWaving = verdict === 'checking' && !still;
      let isMoving = isWaving;
      paper.clearRect(0, 0, width, rows * size);
      for (let i = 0; i < count; i++) {
        const delay = verdict === 'genuine' ? rank * LAYER_MS + scatter(i) * SPREAD_MS : 0;
        const level = levels.current[i]!;
        if (still) levels.current[i] = target;
        else if (now - start < delay) isMoving = true;
        else if (Math.abs(target - level) > 0.01) {
          levels.current[i] = level + (target - level) * 0.16;
          isMoving = true;
        }
        const wave = isWaving ? 0.75 + 0.5 * Math.sin(now / 240 - rank * 1.1 - i / count) : 1;
        const shade = 0.2 + (0.8 * quote[from + i]!) / 255;
        paper.fillStyle = `rgb(${rgb} / ${shade * levels.current[i]! * wave})`;
        paper.fillRect(...square(i));
      }
      if (isChanged) {
        paper.fillStyle = '#ff453a';
        paper.fillRect(...square(changed - from, 2));
      }
      if (hovered !== undefined) {
        paper.strokeStyle = '#ffffff';
        paper.strokeRect(...square(hovered - from, 1));
      }
      if (isMoving) frame = requestAnimationFrame(draw);
    };
    draw(start);
    return () => cancelAnimationFrame(frame);
  }, [quote, width, verdict, changed, hovered]);

  const at = (e: React.PointerEvent | React.MouseEvent) => {
    const box = canvas.current!.getBoundingClientRect();
    const [x, y] = [e.clientX - box.left, e.clientY - box.top].map((distance) =>
      Math.floor((distance / box.width) * columns)
    );
    const i = y! * columns + x!;
    return x! >= 0 && x! < columns && i >= 0 && i < count ? from + i : undefined;
  };

  return (
    <li data-testid="proof-layer">
      <div className="mb-1.5 flex items-baseline gap-x-2 text-xs">
        <span className={`font-medium ${isChanged ? 'text-[#ff8a82]' : 'text-white'}`}>{title}</span>
        <span className="hidden min-w-0 truncate text-muted sm:inline">
          {hovered === undefined
            ? meaning
            : `Byte ${hovered.toLocaleString('en-US')}: ${quote[hovered]!.toString(16).padStart(2, '0')}`}
        </span>
        {onPick && (
          <button
            type="button"
            aria-label={`Change ${part.object}`}
            className="ml-auto shrink-0 text-[#38bdf8] hover:underline"
            onClick={() => onPick(from + Math.floor(Math.random() * count))}
          >
            Change it
          </button>
        )}
      </div>
      <canvas
        ref={canvas}
        aria-hidden
        className="block w-full cursor-pointer touch-manipulation"
        style={{ aspectRatio: `${columns} / ${rows}` }}
        onPointerMove={(e) => setHovered(e.pointerType === 'mouse' ? at(e) : undefined)}
        onPointerLeave={() => setHovered(undefined)}
        onClick={(e) => {
          const picked = at(e);
          if (picked !== undefined) onPick?.(picked);
        }}
      />
    </li>
  );
}
